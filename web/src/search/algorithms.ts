import { havNodes, type CsrGraph } from "../graph/types.ts";
import { MinHeap } from "./heap.ts";
import { findEdge, validatePath } from "./validate.ts";

export type AlgoId =
  | "dijkstra"
  | "astar"
  | "weighted"
  | "greedy"
  | "bi-dijkstra"
  | "bi-astar"
  | "alt"
  | "bounded"
  | "corridor"
  | "chain";

export interface AlgoSpec {
  id: AlgoId;
  name: string;
  optimal: boolean;
  experimental: boolean;
  color: string;
  /** What the row is claiming, in one sentence. */
  summary: string;
}

export const ALGORITHMS: AlgoSpec[] = [
  {
    id: "dijkstra",
    name: "Dijkstra",
    optimal: true,
    experimental: false,
    color: "#f4f4f5",
    summary: "Reference. Settles nodes by distance traveled. Optimal for non-negative weights.",
  },
  {
    id: "astar",
    name: "A*",
    optimal: true,
    experimental: false,
    color: "#7dd3fc",
    summary: "Dijkstra ordered by g + h. Haversine is consistent because every edge is at least that long.",
  },
  {
    id: "weighted",
    name: "Weighted A*",
    optimal: false,
    experimental: false,
    color: "#fbbf24",
    summary: "Priority g + 1.5h. The heuristic is not admissible, so the route can be longer than optimal.",
  },
  {
    id: "greedy",
    name: "Greedy best-first",
    optimal: false,
    experimental: false,
    color: "#f87171",
    summary: "Priority is h alone. Fast, and often longer than the shortest route.",
  },
  {
    id: "bi-dijkstra",
    name: "Bidirectional Dijkstra",
    optimal: true,
    experimental: false,
    color: "#c4b5fd",
    summary: "Dijkstra from the start on forward edges and from the goal on the reversed graph.",
  },
  {
    id: "bi-astar",
    name: "Bidirectional A*",
    optimal: true,
    experimental: false,
    color: "#34d399",
    summary: "Same search on haversine-reduced costs (Goldberg–Harrelson). Optimal when the potential is feasible.",
  },
  {
    id: "alt",
    name: "ALT",
    optimal: true,
    experimental: false,
    color: "#fb7185",
    summary: "A* with landmark distances and the triangle inequality. Landmarks are built once per road load.",
  },
  {
    id: "bounded",
    name: "Bounded A*",
    optimal: true,
    experimental: false,
    color: "#38bdf8",
    summary: "A forward greedy search produces a feasible ceiling. A* then discards any node that cannot beat it.",
  },
  {
    id: "corridor",
    name: "Corridor A*",
    optimal: false,
    experimental: false,
    color: "#a3e635",
    summary: "A* restricted to a band around the greedy route. The band can exclude the shortest path.",
  },
  {
    id: "chain",
    name: "Chain Bi-A*",
    optimal: true,
    experimental: true,
    color: "#f472b6",
    summary: "Experimental. Contracts degree-2 road chains, then runs bidirectional A* on the junctions.",
  },
];

export interface SearchResult {
  id: AlgoId;
  found: boolean;
  path: Uint32Array;
  cost: number;
  explored: number;
  timeMs: number;
  preprocessMs: number;
  order: Uint32Array;
  optimal: boolean;
  note: string;
}

export interface RunOptions {
  record?: boolean;
  alt?: AltData | null;
  blocked?: Uint8Array | null;
}

interface PartialResult {
  found: boolean;
  path: number[];
  explored: number;
  order: number[];
  note: string;
}

const INF = Infinity;
const EPS = 1e-6;

function emptyResult(id: AlgoId, optimal: boolean): SearchResult {
  return {
    id,
    found: false,
    path: new Uint32Array(),
    cost: INF,
    explored: 0,
    timeMs: 0,
    preprocessMs: 0,
    order: new Uint32Array(),
    optimal,
    note: "",
  };
}

function finish(
  id: AlgoId,
  optimal: boolean,
  g: CsrGraph,
  start: number,
  goal: number,
  part: PartialResult,
  blocked: Uint8Array | null,
  timeMs: number,
  preprocessMs = 0,
): SearchResult {
  const specNote = part.note;
  if (!part.found || part.path.length === 0) {
    return {
      ...emptyResult(id, optimal),
      explored: part.explored,
      order: Uint32Array.from(part.order),
      timeMs,
      preprocessMs,
      note: specNote,
    };
  }
  const check = validatePath(g, part.path, start, goal, blocked);
  if (!check.ok) {
    return {
      ...emptyResult(id, optimal),
      explored: part.explored,
      order: Uint32Array.from(part.order),
      timeMs,
      preprocessMs,
      note: specNote ? `${specNote} · rejected: ${check.reason}` : `rejected: ${check.reason}`,
    };
  }
  return {
    id,
    found: true,
    path: Uint32Array.from(part.path),
    cost: check.cost,
    explored: part.explored,
    timeMs,
    preprocessMs,
    order: Uint32Array.from(part.order),
    optimal,
    note: specNote,
  };
}

function trivial(start: number): PartialResult {
  return { found: true, path: [start], explored: 0, order: [], note: "" };
}

type Mode = "dijkstra" | "astar" | "weighted" | "greedy";

/**
 * One-direction best-first search.
 * Consistent modes (Dijkstra, A*) settle a node once: with haversine edge weights,
 * h(u) <= w(u,v) + h(v), so the first pop is final.
 * Weighted A* and greedy are not consistent. They also settle once and are labeled suboptimal.
 */
function bestFirst(
  g: CsrGraph,
  start: number,
  goal: number,
  blocked: Uint8Array | null,
  mode: Mode,
  bound: number,
  allowed: Uint8Array | null,
  hOf: (node: number) => number,
  record: boolean,
): PartialResult {
  if (start === goal) return trivial(start);
  const n = g.n;
  const gCost = new Float64Array(n);
  gCost.fill(INF);
  const prev = new Int32Array(n);
  prev.fill(-1);
  const settled = new Uint8Array(n);
  gCost[start] = 0;
  const heap = new MinHeap(n);
  const weight = mode === "weighted" ? 1.5 : 1;
  const hAt = (node: number) => (mode === "dijkstra" ? 0 : hOf(node));
  const priority = (node: number): number => (mode === "greedy" ? hAt(node) : gCost[node] + weight * hAt(node));
  heap.decrease(start, priority(start));
  const order: number[] = [];
  let explored = 0;
  let guard = 0;
  const limit = n + 2;

  while (heap.size > 0 && guard++ < limit) {
    const u = heap.pop();
    if (settled[u]) continue;
    settled[u] = 1;
    explored++;
    if (record) order.push(u);
    if (u === goal) {
      return { found: true, path: walkPrev(g, prev, start, goal), explored, order, note: "" };
    }
    const admissible = hAt(u);
    if ((mode === "dijkstra" || mode === "astar") && gCost[u] + admissible >= bound) break;

    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const v = g.fwdTo[e];
      if (settled[v]) continue;
      if (allowed && !allowed[v] && v !== goal) continue;
      const ng = gCost[u] + g.fwdW[e];
      const h = hAt(v);
      if ((mode === "dijkstra" || mode === "astar") && ng + h >= bound) continue;
      if (ng < gCost[v]) {
        gCost[v] = ng;
        prev[v] = e;
        heap.decrease(v, mode === "greedy" ? h : ng + weight * h);
      }
    }
  }
  return { found: false, path: [], explored, order, note: "" };
}

function walkPrev(g: CsrGraph, prev: Int32Array, start: number, meet: number): number[] {
  const stack = [meet];
  let cur = meet;
  let guard = 0;
  while (cur !== start) {
    const e = prev[cur];
    if (e < 0 || ++guard > g.n + 2) return [];
    if (g.fwdTo[e] !== cur) return [];
    const a = g.viaOff[e];
    const b = g.viaOff[e + 1];
    for (let i = b - 1; i >= a; i--) stack.push(g.via[i]);
    cur = g.fwdTail[e];
    stack.push(cur);
  }
  stack.reverse();
  return stack;
}

function walkNext(g: CsrGraph, next: Int32Array, meet: number, goal: number): number[] {
  const out = [meet];
  let cur = meet;
  let guard = 0;
  while (cur !== goal) {
    const e = next[cur];
    if (e < 0 || ++guard > g.n + 2) return [];
    if (g.fwdTail[e] !== cur) return [];
    const a = g.viaOff[e];
    const b = g.viaOff[e + 1];
    for (let i = a; i < b; i++) out.push(g.via[i]);
    cur = g.fwdTo[e];
    out.push(cur);
  }
  return out;
}

/**
 * Bidirectional Dijkstra. With `potential`, edge costs are reduced by
 * π(v) = (h(v, goal) - h(v, start)) / 2, which stays non-negative when h is consistent.
 * Backward relaxation walks `rev*`, the transpose, never the forward adjacency.
 * Stop when the sum of the two frontier keys is at least the best meeting path
 * in reduced cost (Nicholson, made exact for A* by the feasible potential).
 */
function bidirectional(
  g: CsrGraph,
  start: number,
  goal: number,
  blocked: Uint8Array | null,
  potential: boolean,
  hOf: (node: number, target: number) => number,
  record: boolean,
): PartialResult {
  if (start === goal) return trivial(start);
  const n = g.n;
  const pi = potential ? new Float64Array(n) : null;
  if (pi) {
    for (let v = 0; v < n; v++) pi[v] = 0.5 * (hOf(v, goal) - hOf(v, start));
  }
  const piS = pi ? pi[start] : 0;
  const piT = pi ? pi[goal] : 0;
  const piOf = (v: number) => (pi ? pi[v] : 0);

  const gF = new Float64Array(n).fill(INF);
  const gB = new Float64Array(n).fill(INF);
  const prev = new Int32Array(n).fill(-1);
  const next = new Int32Array(n).fill(-1);
  const doneF = new Uint8Array(n);
  const doneB = new Uint8Array(n);
  gF[start] = 0;
  gB[goal] = 0;

  const keyF = (v: number) => gF[v] - piS + piOf(v);
  const keyB = (v: number) => gB[v] - piOf(v) + piT;
  const heapF = new MinHeap(n);
  const heapB = new MinHeap(n);
  heapF.decrease(start, keyF(start));
  heapB.decrease(goal, keyB(goal));

  let bestOrig = INF;
  let meet = -1;
  const consider = (node: number) => {
    if (gF[node] >= INF || gB[node] >= INF) return;
    const total = gF[node] + gB[node];
    if (total < bestOrig) {
      bestOrig = total;
      meet = node;
    }
  };

  const order: number[] = [];
  let explored = 0;

  const settleF = () => {
    const u = heapF.pop();
    if (doneF[u]) return;
    doneF[u] = 1;
    explored++;
    if (record) order.push(u);
    consider(u);
    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const v = g.fwdTo[e];
      if (doneF[v]) continue;
      const ng = gF[u] + g.fwdW[e];
      if (ng < gF[v]) {
        gF[v] = ng;
        prev[v] = e;
        heapF.decrease(v, keyF(v));
        consider(v);
      }
    }
  };

  const settleB = () => {
    const x = heapB.pop();
    if (doneB[x]) return;
    doneB[x] = 1;
    explored++;
    if (record) order.push(x);
    consider(x);
    for (let r = g.revOff[x]; r < g.revOff[x + 1]; r++) {
      if (blocked && blocked[g.revSeg[r]]) continue;
      const y = g.revTo[r];
      if (doneB[y]) continue;
      const ng = gB[x] + g.revW[r];
      if (ng < gB[y]) {
        gB[y] = ng;
        next[y] = g.revFwd[r];
        heapB.decrease(y, keyB(y));
        consider(y);
      }
    }
  };

  let guard = 0;
  const limit = n * 2 + 4;
  while ((heapF.size > 0 || heapB.size > 0) && guard++ < limit) {
    const topF = heapF.peek();
    const topB = heapB.peek();
    const bestReduced = bestOrig - piS + piT;
    // Infinity >= Infinity is true in JS. Only stop once a real meeting path exists.
    if (bestOrig < INF && topF + topB >= bestReduced - EPS) break;
    if (heapB.size === 0 || (heapF.size > 0 && topF <= topB)) settleF();
    else settleB();
  }

  if (meet < 0 || bestOrig >= INF) return { found: false, path: [], explored, order, note: "" };
  const left = walkPrev(g, prev, start, meet);
  if (left.length === 0) return { found: false, path: [], explored, order, note: "" };
  if (meet === goal) return { found: true, path: left, explored, order, note: "" };
  const right = walkNext(g, next, meet, goal);
  if (right.length === 0) return { found: false, path: [], explored, order, note: "" };
  return { found: true, path: left.concat(right.slice(1)), explored, order, note: "" };
}

export interface AltData {
  landmarks: number[];
  from: Float64Array[];
  to: Float64Array[];
}

function distancesFrom(g: CsrGraph, source: number, reverse: boolean, blocked: Uint8Array | null): Float64Array {
  const dist = new Float64Array(g.n);
  dist.fill(INF);
  dist[source] = 0;
  const heap = new MinHeap(g.n);
  heap.decrease(source, 0);
  const off = reverse ? g.revOff : g.fwdOff;
  const to = reverse ? g.revTo : g.fwdTo;
  const w = reverse ? g.revW : g.fwdW;
  const seg = reverse ? g.revSeg : g.fwdSeg;
  while (heap.size > 0) {
    const u = heap.pop();
    const du = dist[u];
    for (let e = off[u]; e < off[u + 1]; e++) {
      if (blocked && blocked[seg[e]]) continue;
      const v = to[e];
      const nd = du + w[e];
      if (nd < dist[v]) {
        dist[v] = nd;
        heap.decrease(v, nd);
      }
    }
  }
  return dist;
}

/** Farthest-point landmarks, then exact distances from and to each one. */
export function buildAlt(g: CsrGraph, blocked: Uint8Array | null, k = 4): AltData {
  const chosen: number[] = [];
  let seed = -1;
  for (let i = 0; i < g.n; i++) {
    if (g.fwdOff[i + 1] > g.fwdOff[i]) {
      seed = i;
      break;
    }
  }
  if (seed < 0) return { landmarks: [], from: [], to: [] };
  chosen.push(seed);
  const minD = new Float64Array(g.n);
  minD.fill(INF);
  while (chosen.length < k) {
    const last = chosen[chosen.length - 1];
    let far = -1;
    let farD = -1;
    for (let v = 0; v < g.n; v++) {
      if (g.fwdOff[v + 1] === g.fwdOff[v] && g.revOff[v + 1] === g.revOff[v]) continue;
      const d = havNodes(g, last, v);
      if (d < minD[v]) minD[v] = d;
      if (minD[v] > farD) {
        farD = minD[v];
        far = v;
      }
    }
    if (far < 0 || chosen.includes(far)) break;
    chosen.push(far);
  }
  return {
    landmarks: chosen,
    from: chosen.map((L) => distancesFrom(g, L, false, blocked)),
    to: chosen.map((L) => distancesFrom(g, L, true, blocked)),
  };
}

export function altHeuristic(alt: AltData, g: CsrGraph, v: number, goal: number): number {
  let h = havNodes(g, v, goal);
  for (let i = 0; i < alt.landmarks.length; i++) {
    const fromV = alt.from[i][v];
    const fromT = alt.from[i][goal];
    if (fromV < INF && fromT < INF) h = Math.max(h, fromT - fromV);
    const toV = alt.to[i][v];
    const toT = alt.to[i][goal];
    if (toV < INF && toT < INF) h = Math.max(h, toV - toT);
  }
  return h < 0 ? 0 : h;
}

function haversineTo(g: CsrGraph, goal: number): (node: number) => number {
  return (node) => havNodes(g, node, goal);
}

function pointSegDistance(lat: number, lng: number, lat1: number, lng1: number, lat2: number, lng2: number): number {
  const ky = 111_320;
  const kx = 111_320 * Math.cos((lat1 * Math.PI) / 180);
  const x = (lng - lng1) * kx;
  const y = (lat - lat1) * ky;
  const x2 = (lng2 - lng1) * kx;
  const y2 = (lat2 - lat1) * ky;
  const len2 = x2 * x2 + y2 * y2;
  let t = len2 > 0 ? (x * x2 + y * y2) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(x - t * x2, y - t * y2);
}

function greedySprint(
  g: CsrGraph,
  start: number,
  goal: number,
  blocked: Uint8Array | null,
  record: boolean,
): PartialResult {
  return bestFirst(g, start, goal, blocked, "greedy", INF, null, haversineTo(g, goal), record);
}

function boundedAstar(g: CsrGraph, start: number, goal: number, blocked: Uint8Array | null, record: boolean): PartialResult {
  const sprint = greedySprint(g, start, goal, blocked, record);
  const bound = sprint.found ? validatePath(g, sprint.path, start, goal, blocked).cost : INF;
  const astar = bestFirst(g, start, goal, blocked, "astar", bound, null, haversineTo(g, goal), record);
  const order = sprint.order.concat(astar.order);
  const explored = sprint.explored + astar.explored;
  if (astar.found) return { ...astar, order, explored, note: "" };
  if (sprint.found && bound < INF) return { ...sprint, order, explored, note: "" };
  return { found: false, path: [], explored, order, note: "" };
}

function corridorAstar(g: CsrGraph, start: number, goal: number, blocked: Uint8Array | null, record: boolean): PartialResult {
  const sprint = greedySprint(g, start, goal, blocked, record);
  if (!sprint.found) {
    return { found: false, path: [], explored: sprint.explored, order: sprint.order, note: "no greedy route to build a corridor" };
  }
  const straight = havNodes(g, start, goal);
  const band = Math.max(35, straight * 0.07);
  const allowed = new Uint8Array(g.n);
  const path = sprint.path;
  for (let i = 0; i < path.length; i++) allowed[path[i]] = 1;
  for (let v = 0; v < g.n; v++) {
    if (allowed[v]) continue;
    const lat = g.lat[v];
    const lng = g.lng[v];
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      if (pointSegDistance(lat, lng, g.lat[a], g.lng[a], g.lat[b], g.lng[b]) <= band) {
        allowed[v] = 1;
        break;
      }
    }
  }
  allowed[start] = 1;
  allowed[goal] = 1;
  const astar = bestFirst(g, start, goal, blocked, "astar", INF, allowed, haversineTo(g, goal), record);
  return {
    ...astar,
    explored: sprint.explored + astar.explored,
    order: sprint.order.concat(astar.order),
    note: "",
  };
}

function directedEnds(g: CsrGraph, u: number, blocked: Uint8Array | null): { outs: number[]; ins: number[] } {
  const outs: number[] = [];
  const ins: number[] = [];
  const seenO = new Set<number>();
  const seenI = new Set<number>();
  for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
    if (blocked && blocked[g.fwdSeg[e]]) continue;
    const v = g.fwdTo[e];
    if (v !== u && !seenO.has(v)) {
      seenO.add(v);
      outs.push(v);
    }
  }
  for (let r = g.revOff[u]; r < g.revOff[u + 1]; r++) {
    if (blocked && blocked[g.revSeg[r]]) continue;
    const v = g.revTo[r];
    if (v !== u && !seenI.has(v)) {
      seenI.add(v);
      ins.push(v);
    }
  }
  return { outs, ins };
}

interface CorePack {
  g: CsrGraph;
  viaOff: Uint32Array;
  via: Uint32Array;
  toOrig: Uint32Array;
}

/**
 * Contract nodes whose unblocked neighborhood is exactly two junctions.
 * What remains is the branch graph. Shortcut weights are sums of haversine
 * segments, so they still dominate the straight-line distance between junctions.
 */
function buildCore(g: CsrGraph, start: number, goal: number, blocked: Uint8Array | null): CorePack {
  const n = g.n;
  const pair: number[][] = Array.from({ length: n }, () => []);
  const isLine = new Uint8Array(n);
  for (let u = 0; u < n; u++) {
    if (u === start || u === goal) continue;
    const { outs, ins } = directedEnds(g, u, blocked);
    const all = new Set<number>([...outs, ...ins]);
    const through =
      all.size === 2 &&
      ((outs.length === 1 && ins.length === 1 && outs[0] !== ins[0]) || (outs.length === 2 && ins.length === 2));
    if (!through) continue;
    isLine[u] = 1;
    pair[u] = [...all];
  }

  const toOrig: number[] = [];
  const origToCore = new Int32Array(n);
  origToCore.fill(-1);
  for (let u = 0; u < n; u++) {
    if (isLine[u]) continue;
    if (u !== start && u !== goal && g.fwdOff[u + 1] === g.fwdOff[u] && g.revOff[u + 1] === g.revOff[u]) continue;
    origToCore[u] = toOrig.length;
    toOrig.push(u);
  }

  interface Sc {
    tail: number;
    head: number;
    w: number;
    via: number[];
  }
  const best = new Map<string, Sc>();

  const minW = (u: number, v: number): number => {
    const e = findEdge(g, u, v, blocked);
    return e < 0 ? INF : g.fwdW[e];
  };

  for (const origin of toOrig) {
    const seenStart = new Set<number>();
    for (let e = g.fwdOff[origin]; e < g.fwdOff[origin + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const first = g.fwdTo[e];
      if (seenStart.has(first)) continue;
      seenStart.add(first);
      if (!isLine[first]) {
        keep(best, origToCore[origin], origToCore[first], minW(origin, first), []);
        continue;
      }
      const via: number[] = [];
      const seen = new Set<number>();
      let prev = origin;
      let cur = first;
      let cost = minW(origin, first);
      let broken = false;
      while (isLine[cur]) {
        if (seen.has(cur)) {
          broken = true;
          break;
        }
        seen.add(cur);
        via.push(cur);
        const ns = pair[cur];
        const nxt = ns[0] === prev ? ns[1] : ns[0];
        const step = minW(cur, nxt);
        if (step >= INF) {
          broken = true;
          break;
        }
        cost += step;
        prev = cur;
        cur = nxt;
        if (via.length > n) {
          broken = true;
          break;
        }
      }
      if (broken) continue;
      const headCore = origToCore[cur];
      if (headCore < 0 || headCore === origToCore[origin]) continue;
      keep(best, origToCore[origin], headCore, cost, via);
    }
  }

  const edges = [...best.values()];
  const cn = toOrig.length;
  const lat = new Float64Array(cn);
  const lng = new Float64Array(cn);
  for (let i = 0; i < cn; i++) {
    lat[i] = g.lat[toOrig[i]];
    lng[i] = g.lng[toOrig[i]];
  }
  const buckets: number[][] = Array.from({ length: cn }, () => []);
  for (let i = 0; i < edges.length; i++) buckets[edges[i].tail].push(i);
  const m = edges.length;
  const fwdOff = new Uint32Array(cn + 1);
  for (let u = 0; u < cn; u++) fwdOff[u + 1] = fwdOff[u] + buckets[u].length;
  const fwdTo = new Uint32Array(m);
  const fwdW = new Float64Array(m);
  const fwdTail = new Uint32Array(m);
  const fwdSeg = new Uint32Array(m);
  let viaCount = 0;
  for (const e of edges) viaCount += e.via.length;
  const viaOff = new Uint32Array(m + 1);
  const via = new Uint32Array(viaCount);
  const revCount = new Uint32Array(cn);
  let cursor = 0;
  let viaCursor = 0;
  for (let u = 0; u < cn; u++) {
    for (const ei of buckets[u]) {
      const e = edges[ei];
      fwdTo[cursor] = e.head;
      fwdW[cursor] = e.w;
      fwdTail[cursor] = e.tail;
      via.set(e.via, viaCursor);
      viaCursor += e.via.length;
      viaOff[cursor + 1] = viaCursor;
      revCount[e.head]++;
      cursor++;
    }
  }
  const revOff = new Uint32Array(cn + 1);
  for (let u = 0; u < cn; u++) revOff[u + 1] = revOff[u] + revCount[u];
  const revTo = new Uint32Array(m);
  const revW = new Float64Array(m);
  const revSeg = new Uint32Array(m);
  const revFwd = new Uint32Array(m);
  const fill = revOff.slice();
  for (let e = 0; e < m; e++) {
    const slot = fill[fwdTo[e]]++;
    revTo[slot] = fwdTail[e];
    revW[slot] = fwdW[e];
    revSeg[slot] = 0;
    revFwd[slot] = e;
  }
  const emptyVia = new Uint32Array(m + 1);
  const core: CsrGraph = {
    n: cn,
    lat,
    lng,
    segCount: 1,
    fwdOff,
    fwdTo,
    fwdW,
    fwdTail,
    fwdSeg,
    revOff,
    revTo,
    revW,
    revSeg,
    revFwd,
    viaOff: emptyVia,
    via: new Uint32Array(),
  };
  return { g: core, viaOff, via, toOrig: Uint32Array.from(toOrig) };
}

function keep(best: Map<string, { tail: number; head: number; w: number; via: number[] }>, tail: number, head: number, w: number, via: number[]): void {
  if (tail < 0 || head < 0 || !(w < INF)) return;
  const key = `${tail}:${head}`;
  const prev = best.get(key);
  if (!prev || w < prev.w) best.set(key, { tail, head, w, via });
}

function unpackCore(pack: CorePack, corePath: number[]): number[] {
  if (corePath.length === 0) return [];
  const out: number[] = [];
  const push = (id: number) => {
    if (out.length === 0 || out[out.length - 1] !== id) out.push(id);
  };
  push(pack.toOrig[corePath[0]]);
  const cg = pack.g;
  for (let i = 0; i < corePath.length - 1; i++) {
    const u = corePath[i];
    const v = corePath[i + 1];
    let e = -1;
    for (let k = cg.fwdOff[u]; k < cg.fwdOff[u + 1]; k++) {
      if (cg.fwdTo[k] === v) {
        e = k;
        break;
      }
    }
    if (e < 0) return [];
    for (let k = pack.viaOff[e]; k < pack.viaOff[e + 1]; k++) push(pack.via[k]);
    push(pack.toOrig[v]);
  }
  return out;
}

function chainBiAstar(g: CsrGraph, start: number, goal: number, blocked: Uint8Array | null, record: boolean): PartialResult {
  if (start === goal) return trivial(start);
  const pack = buildCore(g, start, goal, blocked);
  const cs = indexOfOrig(pack, start);
  const ct = indexOfOrig(pack, goal);
  if (cs < 0 || ct < 0) return { found: false, path: [], explored: 0, order: [], note: "" };
  const search = bidirectional(pack.g, cs, ct, null, true, (node, target) => havNodes(pack.g, node, target), record);
  if (!search.found) {
    return { ...search, note: `${pack.g.n} junctions / ${g.n} nodes` };
  }
  const path = unpackCore(pack, search.path);
  return {
    found: path.length > 0,
    path,
    explored: search.explored,
    order: search.order.map((coreId) => pack.toOrig[coreId]),
    note: `${pack.g.n} junctions / ${g.n} nodes`,
  };
}

function indexOfOrig(pack: CorePack, orig: number): number {
  for (let i = 0; i < pack.toOrig.length; i++) if (pack.toOrig[i] === orig) return i;
  return -1;
}

export function runAlgorithm(
  id: AlgoId,
  g: CsrGraph,
  start: number,
  goal: number,
  options: RunOptions = {},
): SearchResult {
  const blocked = options.blocked ?? null;
  const record = options.record ?? false;
  const spec = ALGORITHMS.find((a) => a.id === id)!;
  const t0 = performance.now();

  if (start < 0 || goal < 0 || start >= g.n || goal >= g.n) {
    return { ...emptyResult(id, spec.optimal), note: "pin is not on the graph" };
  }

  if (id === "alt") {
    let prep = 0;
    let alt = options.alt ?? null;
    if (!alt) {
      const p0 = performance.now();
      alt = buildAlt(g, blocked);
      prep = performance.now() - p0;
    }
    const t1 = performance.now();
    const h = (node: number) => altHeuristic(alt, g, node, goal);
    const part = bestFirst(g, start, goal, blocked, "astar", INF, null, h, record);
    return finish(id, true, g, start, goal, part, blocked, performance.now() - t1, prep);
  }

  let part: PartialResult;
  if (id === "dijkstra") part = bestFirst(g, start, goal, blocked, "dijkstra", INF, null, () => 0, record);
  else if (id === "astar") part = bestFirst(g, start, goal, blocked, "astar", INF, null, haversineTo(g, goal), record);
  else if (id === "weighted") part = bestFirst(g, start, goal, blocked, "weighted", INF, null, haversineTo(g, goal), record);
  else if (id === "greedy") part = greedySprint(g, start, goal, blocked, record);
  else if (id === "bi-dijkstra") part = bidirectional(g, start, goal, blocked, false, (node, target) => havNodes(g, node, target), record);
  else if (id === "bi-astar") part = bidirectional(g, start, goal, blocked, true, (node, target) => havNodes(g, node, target), record);
  else if (id === "bounded") part = boundedAstar(g, start, goal, blocked, record);
  else if (id === "corridor") part = corridorAstar(g, start, goal, blocked, record);
  else part = chainBiAstar(g, start, goal, blocked, record);

  return finish(id, spec.optimal, g, start, goal, part, blocked, performance.now() - t0);
}
