import { haversine } from "../graph/haversine.ts";
import { havNodes, type CsrGraph } from "../graph/types.ts";
import { MinHeap } from "./heap.ts";
import { findEdge, validatePath } from "./validate.ts";
import { buildCh, queryCh, type ChBuildHooks, type ChIndex, type ChOrder } from "../lab/ch.ts";
import { buildArcFlags, type ArcFlagsHooks, type ArcFlagsIndex, type RegionBox } from "../lab/arcflags.ts";
import { DStarLite } from "./dstar.ts";

const afCache = new WeakMap<CsrGraph, Map<string, ArcFlagsIndex>>();
const dstarCache = new WeakMap<CsrGraph, DStarLite>();

const chCache = new WeakMap<CsrGraph, Map<string, ChIndex>>();

function blockedKey(blocked: Uint8Array | null): string {
  if (!blocked) return "0";
  let n = 0;
  let h = 0;
  for (let i = 0; i < blocked.length; i++) {
    if (!blocked[i]) continue;
    n++;
    h = (Math.imul(h, 33) + i) >>> 0;
  }
  return `${n}:${h}`;
}

/** Contraction hierarchy for this graph, order and closure set, built once and cached. */
export function chFor(g: CsrGraph, order: ChOrder, blocked: Uint8Array | null, hooks?: ChBuildHooks): { ch: ChIndex; built: boolean } {
  let byKey = chCache.get(g);
  if (!byKey) {
    byKey = new Map();
    chCache.set(g, byKey);
  }
  const key = `${order}:${blockedKey(blocked)}`;
  const hit = byKey.get(key);
  if (hit) return { ch: hit, built: false };
  const ch = buildCh(g, order, blocked, hooks);
  byKey.set(key, ch);
  return { ch, built: true };
}

/** 16-region Arc Flags index for this graph and closure set, built once and cached. */
export function arcFlagsFor(
  g: CsrGraph,
  blocked: Uint8Array | null,
  hooks?: ArcFlagsHooks,
): { af: ArcFlagsIndex; built: boolean } {
  let byKey = afCache.get(g);
  if (!byKey) {
    byKey = new Map();
    afCache.set(g, byKey);
  }
  const key = blockedKey(blocked);
  const hit = byKey.get(key);
  if (hit) return { af: hit, built: false };
  const af = buildArcFlags(g, blocked, hooks);
  byKey.set(key, af);
  return { af, built: true };
}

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
  | "chain"
  | "ch-ed"
  | "ch-curv"
  | "ch-hybrid"
  | "dstar-lite"
  | "arc-flags"
  | "delta-stepping";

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
  {
    id: "ch-ed",
    name: "CH · edge difference",
    optimal: true,
    experimental: true,
    color: "#e879f9",
    summary: "Lab. Contraction hierarchy built for this load with the standard edge-difference order. Query is bidirectional upward Dijkstra; build time is shown as preprocessing.",
  },
  {
    id: "ch-curv",
    name: "CH · curvature order",
    optimal: true,
    experimental: true,
    color: "#2dd4bf",
    summary: "Lab. Same hierarchy and query. Shape points are contracted first, then junctions in order of Forman–Ricci curvature: positive (blocks, grids) first, negative (bottlenecks, hubs) last. Slow on big loads: on a 155k-node Lisbon extract it took 134 s to build and made 2.2× the shortcuts of edge difference (docs/LAB.md).",
  },
  {
    id: "ch-hybrid",
    name: "CH · ED + curvature",
    optimal: true,
    experimental: true,
    color: "#facc15",
    summary: "Lab. Edge-difference priority minus the node's Forman–Ricci curvature, lazily updated.",
  },
  {
    id: "dstar-lite",
    name: "D* Lite",
    optimal: true,
    experimental: false,
    color: "#fb923c",
    summary: "Exact incremental replanner (Koenig & Likhachev). Searches backward from goal and repairs locally when roads are closed or reopened.",
  },
  {
    id: "arc-flags",
    name: "Arc Flags",
    optimal: true,
    experimental: true,
    color: "#22d3ee",
    summary: "Exact 16-region spatial pruning (Lauther / Möhring). Pre-tags directed edges by target region so queries laser down flagged arterials.",
  },
  {
    id: "delta-stepping",
    name: "Delta-Stepping",
    optimal: true,
    experimental: false,
    color: "#a78bfa",
    summary: "Exact bucketed shortest path (Meyer & Sanders). Relaxes light edges (≤ Δ) inside each distance bucket, then heavy edges (> Δ), pulsing in quantized waves.",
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
  /**
   * Road-hugging filament for each recorded settled node: the road polyline from the node it was
   * reached from to the node itself, in travel direction. links[i] indexes linkNodes; filament i is
   * linkNodes[links[i] .. links[i+1]). Empty for roots and when the search was not recorded.
   * linkKind[i]: 0 = original road, 1 = chain edge (drawn through its shape points), 2 = CH shortcut arc.
   */
  links: Uint32Array;
  linkNodes: Uint32Array;
  linkKind: Uint8Array;
  /** CH meeting node of the two upward cones, or -1. */
  meet: number;
  /** Arc Flags target region bounding box [south, west, north, east], when applicable. */
  regionBox?: RegionBox;
  optimal: boolean;
  note: string;
}

export interface RunOptions {
  record?: boolean;
  alt?: AltData | null;
  blocked?: Uint8Array | null;
  /** Precomputed at load time. Ignored when any road is closed. */
  chain?: ChainIndex | null;
  /** Progress reports while a contraction hierarchy is built. */
  chHooks?: ChBuildHooks;
  /** Progress reports while Arc Flags regions are built. */
  afHooks?: ArcFlagsHooks;
  /** Precomputed Arc Flags index. */
  arcFlags?: ArcFlagsIndex | null;
  /** Explicit D* Lite instance for testing incremental repairs. */
  dstar?: DStarLite | null;
}

interface PartialResult {
  found: boolean;
  path: number[];
  explored: number;
  order: number[];
  note: string;
  /** Set by searches that know their search tree; absent means "derive from the road graph". */
  trace?: Trace;
  /** CH meeting node, highlighted by the overlay. */
  meet?: number;
  regionBox?: RegionBox;
  shortcutCheck?: (a: number, b: number) => boolean;
}

/** Parallel to PartialResult.order. parent[i] is the node order[i] was reached from (-1 for a root). */
interface Trace {
  parent: number[];
  /** 0 forward tree, 1 backward tree. */
  side: number[];
  /** Graph the parents live on (the chain core for Chain Bi-A*), with via interiors. */
  graph: CsrGraph;
  /** Core id -> original node id, or null when the search ran on the road graph. */
  toOrig: Uint32Array | null;
  /** Shape points inside each edge, when the graph's own via arrays are empty (chain core). */
  viaOff?: Uint32Array;
  via?: Uint32Array;
  /** Node ids parallel to order, in the trace graph's ids (core ids for chains). */
  nodes?: ArrayLike<number>;
}

function findForwardEdge(g: CsrGraph, a: number, b: number): number {
  for (let e = g.fwdOff[a]; e < g.fwdOff[a + 1]; e++) if (g.fwdTo[e] === b) return e;
  return -1;
}

/** Builds the flat filament arrays for a finished result. */
function buildLinks(g: CsrGraph, part: PartialResult): { links: Uint32Array; linkNodes: Uint32Array; linkKind: Uint8Array } {
  const order = part.order;
  const n = order.length;
  const links = new Uint32Array(n + 1);
  const kind = new Uint8Array(n);
  const nodes: number[] = [];
  if (!n) return { links, linkNodes: new Uint32Array(), linkKind: kind };
  const trace = part.trace;
  const shortcutCheck = part.shortcutCheck;
  const settledAt = new Map<number, number>();
  for (let i = 0; i < n; i++) if (!settledAt.has(order[i])) settledAt.set(order[i], i);
  // Last edge that improved each node, for searches without their own trace.
  let lastIn: Int32Array | null = null;
  let lastOut: Int32Array | null = null;
  if (!trace) {
    lastIn = new Int32Array(g.n).fill(-1);
    lastOut = new Int32Array(g.n).fill(-1);
  }
  for (let i = 0; i < n; i++) {
    const u = order[i];
    if (trace) {
      const p = trace.parent[i];
      const self = trace.nodes ? trace.nodes[i] : u;
      if (p >= 0 && p !== self) {
        const tg = trace.graph;
        const map = (x: number) => (trace.toOrig ? trace.toOrig[x] : x);
        const back = trace.side[i] === 1;
        // Forward tree: edge parent -> u. Backward tree: edge u -> parent (travel direction).
        const e = back ? findForwardEdge(tg, self, p) : findForwardEdge(tg, p, self);
        if (e >= 0) {
          nodes.push(map(tg.fwdTail[e]));
          const viaOff = trace.viaOff ?? tg.viaOff;
          const via = trace.via ?? tg.via;
          for (let k = viaOff[e]; k < viaOff[e + 1]; k++) nodes.push(via[k]);
          nodes.push(map(tg.fwdTo[e]));
          kind[i] = trace.toOrig ? 1 : 0;
        } else {
          nodes.push(map(back ? self : p), map(back ? p : self));
          kind[i] = 2;
        }
        if (!trace.toOrig && e >= 0 && kind[i] === 0 && shortcutCheck) {
          const a = back ? self : p;
          const b = back ? p : self;
          if (shortcutCheck(a, b)) kind[i] = 2;
        }
      }
    } else if (lastIn && lastOut) {
      // A node is settled from the side whose tree reached it first.
      const prev = i > 0 && order[i - 1] === u;
      if (!prev) {
        const a = lastIn[u];
        const b = lastOut[u];
        const ia = a >= 0 ? settledAt.get(g.fwdTail[a]) ?? Infinity : Infinity;
        const ib = b >= 0 ? settledAt.get(g.fwdTo[b]) ?? Infinity : Infinity;
        if (ia < i && ia <= ib) nodes.push(g.fwdTail[a], u);
        else if (ib < i) nodes.push(u, g.fwdTo[b]);
      }
      for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
        const v = g.fwdTo[e];
        if (lastIn[v] < 0 || (settledAt.get(v) ?? Infinity) > i) lastIn[v] = e;
      }
      for (let r = g.revOff[u]; r < g.revOff[u + 1]; r++) {
        const y = g.revTo[r];
        if (lastOut[y] < 0 || (settledAt.get(y) ?? Infinity) > i) lastOut[y] = g.revFwd[r];
      }
    }
    links[i + 1] = nodes.length;
  }
  return { links, linkNodes: Uint32Array.from(nodes), linkKind: kind };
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
    links: new Uint32Array(),
    linkNodes: new Uint32Array(),
    linkKind: new Uint8Array(),
    meet: -1,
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
      ...buildLinks(g, part),
      meet: part.meet ?? -1,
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
      ...buildLinks(g, part),
      meet: part.meet ?? -1,
      timeMs,
      preprocessMs,
      note: specNote ? `${specNote} · rejected: ${check.reason}` : `rejected: ${check.reason}`,
    };
  }
  return {
    id,
    found: true,
    path: Uint32Array.from(part.path),
    regionBox: part.regionBox,
    cost: check.cost,
    explored: part.explored,
    timeMs,
    preprocessMs,
    order: Uint32Array.from(part.order),
    ...buildLinks(g, part),
    meet: part.meet ?? -1,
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
  const tParent: number[] = [];
  let explored = 0;
  let guard = 0;
  const limit = n + 2;

  while (heap.size > 0 && guard++ < limit) {
    const u = heap.pop();
    if (settled[u]) continue;
    settled[u] = 1;
    explored++;
    if (record) {
      order.push(u);
      tParent.push(prev[u] >= 0 ? g.fwdTail[prev[u]] : -1);
    }
    if (u === goal) {
      return { found: true, path: walkPrev(g, prev, start, goal), explored, order, trace: traceOf(g, tParent, order), note: "" };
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
  return { found: false, path: [], explored, order, trace: traceOf(g, tParent, order), note: "" };
}

function traceOf(g: CsrGraph, parent: number[], nodes?: number[]): Trace {
  return { parent, side: parent.map(() => 0), graph: g, toOrig: null, nodes };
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

function walkToRoot(g: CsrGraph, prev: Int32Array, meet: number): { path: number[]; root: number } | null {
  const stack = [meet];
  let cur = meet;
  let guard = 0;
  while (prev[cur] >= 0) {
    const e = prev[cur];
    if (++guard > g.n + 2 || g.fwdTo[e] !== cur) return null;
    const a = g.viaOff[e];
    const b = g.viaOff[e + 1];
    for (let i = b - 1; i >= a; i--) stack.push(g.via[i]);
    cur = g.fwdTail[e];
    stack.push(cur);
  }
  stack.reverse();
  return { path: stack, root: cur };
}

function walkToTip(g: CsrGraph, next: Int32Array, meet: number): { path: number[]; tip: number } | null {
  const out = [meet];
  let cur = meet;
  let guard = 0;
  while (next[cur] >= 0) {
    const e = next[cur];
    if (++guard > g.n + 2 || g.fwdTail[e] !== cur) return null;
    const a = g.viaOff[e];
    const b = g.viaOff[e + 1];
    for (let i = a; i < b; i++) out.push(g.via[i]);
    cur = g.fwdTo[e];
    out.push(cur);
  }
  return { path: out, tip: cur };
}

/**
 * Bidirectional Dijkstra. With `potential`, edge costs are reduced by
 * π(v) = (h(v, goal) - h(v, start)) / 2, which stays non-negative when h is consistent.
 * Backward relaxation walks `rev*`, the transpose, never the forward adjacency.
 * Stop when the sum of the two frontier keys is at least the best meeting path
 * in reduced cost (Nicholson, made exact for A* by the feasible potential).
 */
interface CoreSeed {
  node: number;
  cost: number;
}

interface SeededEnds {
  seedsF: CoreSeed[];
  seedsB: CoreSeed[];
  sLat: number;
  sLng: number;
  tLat: number;
  tLng: number;
}

function bidirectional(
  g: CsrGraph,
  start: number,
  goal: number,
  blocked: Uint8Array | null,
  potential: boolean,
  hOf: (node: number, target: number) => number,
  record: boolean,
  ends?: SeededEnds,
): PartialResult {
  if (!ends && start === goal) return trivial(start);
  const n = g.n;
  const pi = potential ? new Float64Array(n) : null;
  const piSeen = potential ? new Uint8Array(n) : null;
  const piAt = (v: number): number => {
    if (!pi || !piSeen) return 0;
    if (piSeen[v]) return pi[v];
    piSeen[v] = 1;
    pi[v] = ends
      ? 0.5 * (haversine(g.lat[v], g.lng[v], ends.tLat, ends.tLng) - haversine(g.lat[v], g.lng[v], ends.sLat, ends.sLng))
      : 0.5 * (hOf(v, goal) - hOf(v, start));
    return pi[v];
  };
  const piS = ends ? 0.5 * haversine(ends.sLat, ends.sLng, ends.tLat, ends.tLng) : piAt(start);
  const piT = ends ? -piS : piAt(goal);

  const gF = new Float64Array(n).fill(INF);
  const gB = new Float64Array(n).fill(INF);
  const prev = new Int32Array(n).fill(-1);
  const next = new Int32Array(n).fill(-1);
  const doneF = new Uint8Array(n);
  const doneB = new Uint8Array(n);
  const keyF = (v: number) => gF[v] - piS + piAt(v);
  const keyB = (v: number) => gB[v] - piAt(v) + piT;
  const heapF = new MinHeap(n);
  const heapB = new MinHeap(n);
  const seedSide = (seeds: CoreSeed[], dist: Float64Array, heap: MinHeap, key: (v: number) => number) => {
    for (const seed of seeds) {
      if (seed.cost < dist[seed.node]) {
        dist[seed.node] = seed.cost;
        heap.decrease(seed.node, key(seed.node));
      }
    }
  };
  if (ends) {
    seedSide(ends.seedsF, gF, heapF, keyF);
    seedSide(ends.seedsB, gB, heapB, keyB);
  } else {
    gF[start] = 0;
    gB[goal] = 0;
    heapF.decrease(start, keyF(start));
    heapB.decrease(goal, keyB(goal));
  }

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
  const tParent: number[] = [];
  const tSide: number[] = [];
  let explored = 0;

  const settleF = () => {
    const u = heapF.pop();
    if (doneF[u]) return;
    doneF[u] = 1;
    explored++;
    if (record) {
      order.push(u);
      tParent.push(prev[u] >= 0 ? g.fwdTail[prev[u]] : -1);
      tSide.push(0);
    }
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
    if (record) {
      order.push(x);
      // Backward parent: the node that relaxed x, i.e. the head of the last edge that improved x.
      tParent.push(next[x] >= 0 ? g.fwdTo[next[x]] : -1);
      tSide.push(1);
    }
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

  const trace: Trace = { parent: tParent, side: tSide, graph: g, toOrig: null, nodes: order };
  if (meet < 0 || bestOrig >= INF) return { found: false, path: [], explored, order, trace, note: "" };
  const up = walkToRoot(g, prev, meet);
  const down = walkToTip(g, next, meet);
  if (!up || !down) return { found: false, path: [], explored, order, trace, note: "" };
  if (!ends && (up.root !== start || down.tip !== goal)) return { found: false, path: [], explored, order, trace, note: "" };
  return { found: true, path: up.path.concat(down.path.slice(1)), explored, order, trace, note: "" };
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

/** Chain parents are core ids on the packed junction graph; its via arrays hold original nodes. */
function coreTrace(trace: Trace | undefined, pack: CorePack): Trace | undefined {
  if (!trace) return undefined;
  return { parent: trace.parent, side: trace.side, graph: pack.g, toOrig: pack.toOrig, viaOff: pack.viaOff, via: pack.via, nodes: trace.nodes };
}

function concatTrace(a?: Trace, b?: Trace): Trace | undefined {
  if (!a || !b) return a ?? b;
  return { parent: a.parent.concat(b.parent), side: a.side.concat(b.side), graph: a.graph, toOrig: a.toOrig, nodes: a.nodes && b.nodes ? [...Array.from(a.nodes), ...Array.from(b.nodes)] : undefined };
}

function boundedAstar(g: CsrGraph, start: number, goal: number, blocked: Uint8Array | null, record: boolean): PartialResult {
  const sprint = greedySprint(g, start, goal, blocked, record);
  const bound = sprint.found ? validatePath(g, sprint.path, start, goal, blocked).cost : INF;
  const astar = bestFirst(g, start, goal, blocked, "astar", bound, null, haversineTo(g, goal), record);
  const order = sprint.order.concat(astar.order);
  const trace = concatTrace(sprint.trace, astar.trace);
  const explored = sprint.explored + astar.explored;
  if (astar.found) return { ...astar, order, trace, explored, note: "" };
  if (sprint.found && bound < INF) return { ...sprint, order, trace, explored, note: "" };
  return { found: false, path: [], explored, order, trace, note: "" };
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
    trace: concatTrace(sprint.trace, astar.trace),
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

interface RawChain {
  nodes: number[];
  coreA: number;
  coreB: number;
}

interface CorePack {
  g: CsrGraph;
  viaOff: Uint32Array;
  via: Uint32Array;
  toOrig: Uint32Array;
  origToCore: Int32Array;
  /** Every degree-2 walk, even if a shorter parallel edge won between the same junctions. */
  raw: RawChain[];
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
  const pinned = (u: number) => (start >= 0 && u === start) || (goal >= 0 && u === goal);
  for (let u = 0; u < n; u++) {
    if (pinned(u)) continue;
    const { outs, ins } = directedEnds(g, u, blocked);
    const all = new Set<number>([...outs, ...ins]);
    const through =
      all.size === 2 &&
      ((outs.length === 1 && ins.length === 1 && outs[0] !== ins[0]) || (outs.length === 2 && ins.length === 2));
    if (!through) continue;
    isLine[u] = 1;
    pair[u] = [...all];
  }

  const minW = (u: number, v: number): number => {
    const e = findEdge(g, u, v, blocked);
    return e < 0 ? INF : g.fwdW[e];
  };

  const walked: { origin: number; head: number; via: number[]; cost: number }[] = [];
  const inChain = new Uint8Array(n);
  for (let origin = 0; origin < n; origin++) {
    if (isLine[origin]) continue;
    const seenStart = new Set<number>();
    for (let e = g.fwdOff[origin]; e < g.fwdOff[origin + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const first = g.fwdTo[e];
      if (!isLine[first] || seenStart.has(first)) continue;
      seenStart.add(first);
      const via: number[] = [];
      const seen = new Set<number>();
      let prev = origin;
      let cur = first;
      let cost = minW(origin, first);
      let broken = cost >= INF;
      while (!broken && isLine[cur]) {
        if (seen.has(cur) || via.length > n) {
          broken = true;
          break;
        }
        seen.add(cur);
        via.push(cur);
        const ns = pair[cur];
        if (ns.length !== 2) {
          broken = true;
          break;
        }
        const nxt = ns[0] === prev ? ns[1] : ns[0];
        const step = minW(cur, nxt);
        if (step >= INF) {
          broken = true;
          break;
        }
        cost += step;
        prev = cur;
        cur = nxt;
      }
      if (broken || isLine[cur] || cur === origin) continue;
      walked.push({ origin, head: cur, via, cost });
      for (const node of via) inChain[node] = 1;
    }
  }

  const toOrig: number[] = [];
  const origToCore = new Int32Array(n);
  origToCore.fill(-1);
  for (let u = 0; u < n; u++) {
    if (inChain[u]) continue;
    if (!pinned(u) && g.fwdOff[u + 1] === g.fwdOff[u] && g.revOff[u + 1] === g.revOff[u]) continue;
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
  const raw: RawChain[] = [];
  for (const item of walked) {
    if (inChain[item.origin] || inChain[item.head]) continue;
    const coreA = origToCore[item.origin];
    const coreB = origToCore[item.head];
    if (coreA < 0 || coreB < 0 || coreA === coreB) continue;
    raw.push({ nodes: [item.origin, ...item.via, item.head], coreA, coreB });
    keep(best, coreA, coreB, item.cost, item.via);
  }
  for (let u = 0; u < n; u++) {
    if (origToCore[u] < 0) continue;
    const seenStart = new Set<number>();
    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const v = g.fwdTo[e];
      if (inChain[v] || seenStart.has(v)) continue;
      seenStart.add(v);
      const coreB = origToCore[v];
      if (coreB < 0 || coreB === origToCore[u]) continue;
      keep(best, origToCore[u], coreB, g.fwdW[e], []);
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
  return { g: core, viaOff, via, toOrig: Uint32Array.from(toOrig), origToCore, raw };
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

interface ChainRec {
  nodes: number[];
  /** Cost from this node to the far junction, along the chain direction. */
  toB: number[];
  /** Cost from the far junction back to this node. Null when the chain is one-way. */
  fromB: number[] | null;
  coreA: number;
  coreB: number;
}

export interface ChainIndex {
  pack: CorePack;
  nodeChain: Int32Array;
  nodePos: Int32Array;
  chains: ChainRec[];
  junctions: number;
}

interface Hop {
  core: number;
  cost: number;
  via: number[];
}

const chainCache = new WeakMap<CsrGraph, ChainIndex>();

function edgeW(g: CsrGraph, u: number, v: number): number {
  const e = findEdge(g, u, v, null);
  return e < 0 ? INF : g.fwdW[e];
}

/** Contract every degree-2 chain once. Queries reuse this, including when the pin sits mid-block. */
export function prepareChain(g: CsrGraph, blocked: Uint8Array | null): ChainIndex {
  if (!blocked) {
    const hit = chainCache.get(g);
    if (hit) return hit;
  }
  const pack = buildCore(g, -1, -1, blocked);
  const chains: ChainRec[] = [];
  const nodeChain = new Int32Array(g.n).fill(-1);
  const nodePos = new Int32Array(g.n).fill(-1);
  const seen = new Set<string>();

  for (const raw of pack.raw) {
    const key = raw.nodes.join(",");
    const reversed = [...raw.nodes].reverse().join(",");
    if (seen.has(key) || seen.has(reversed)) continue;
    seen.add(key);
    const nodes = raw.nodes;
    const toB = new Array<number>(nodes.length).fill(0);
    let broken = false;
    for (let i = nodes.length - 2; i >= 0; i--) {
      const w = edgeW(g, nodes[i], nodes[i + 1]);
      if (w >= INF) {
        broken = true;
        break;
      }
      toB[i] = w + toB[i + 1];
    }
    if (broken) continue;
    const fromB = new Array<number>(nodes.length).fill(0);
    let rev = true;
    for (let i = nodes.length - 2; i >= 0; i--) {
      const w = edgeW(g, nodes[i + 1], nodes[i]);
      if (w >= INF) {
        rev = false;
        break;
      }
      fromB[i] = w + fromB[i + 1];
    }
    const id = chains.length;
    chains.push({ nodes, toB, fromB: rev ? fromB : null, coreA: raw.coreA, coreB: raw.coreB });
    for (let i = 1; i < nodes.length - 1; i++) {
      if (nodeChain[nodes[i]] >= 0) continue;
      nodeChain[nodes[i]] = id;
      nodePos[nodes[i]] = i;
    }
  }

  const index: ChainIndex = { pack, nodeChain, nodePos, chains, junctions: pack.g.n };
  if (!blocked) chainCache.set(g, index);
  return index;
}

function hops(index: ChainIndex, node: number, towardGoal: boolean): Hop[] {
  const core = index.pack.origToCore[node];
  if (core >= 0) return [{ core, cost: 0, via: [] }];
  const id = index.nodeChain[node];
  if (id < 0) return [];
  const chain = index.chains[id];
  const i = index.nodePos[node];
  const last = chain.nodes.length - 1;
  const out: Hop[] = [];
  if (!towardGoal) {
    out.push({
      core: chain.coreA,
      cost: chain.toB[0] - chain.toB[i],
      via: chain.nodes.slice(1, i),
    });
    if (chain.fromB) {
      out.push({
        core: chain.coreB,
        cost: chain.fromB[i],
        via: chain.nodes.slice(i + 1, last).reverse(),
      });
    }
    return out;
  }
  out.push({
    core: chain.coreB,
    cost: chain.toB[i],
    via: chain.nodes.slice(i + 1, last),
  });
  if (chain.fromB) {
    out.push({
      core: chain.coreA,
      cost: chain.fromB[0] - chain.fromB[i],
      via: chain.nodes.slice(1, i).reverse(),
    });
  }
  return out;
}

function directChain(index: ChainIndex, start: number, goal: number): number[] | null {
  const id = index.nodeChain[start];
  if (id < 0 || index.nodeChain[goal] !== id) {
    if (index.pack.origToCore[start] >= 0 || index.pack.origToCore[goal] >= 0) return null;
    return null;
  }
  const chain = index.chains[id];
  const a = index.nodePos[start];
  const b = index.nodePos[goal];
  if (a < 0 || b < 0) return null;
  if (a < b) return chain.nodes.slice(a, b + 1);
  if (a > b && chain.fromB) return chain.nodes.slice(b, a + 1).reverse();
  return null;
}

function chainOnIndex(g: CsrGraph, index: ChainIndex, start: number, goal: number, record: boolean): PartialResult {
  const note = `${index.junctions} junctions / ${g.n} nodes`;
  const direct = directChain(index, start, goal);
  const forward = hops(index, start, true);
  const backward = hops(index, goal, false);
  if (forward.length === 0 || backward.length === 0) {
    return direct ? { found: true, path: direct, explored: 0, order: [], note } : { found: false, path: [], explored: 0, order: [], note };
  }
  const search = bidirectional(
    index.pack.g,
    forward[0].core,
    backward[0].core,
    null,
    true,
    (node, target) => havNodes(index.pack.g, node, target),
    record,
    {
      seedsF: forward.map((h) => ({ node: h.core, cost: h.cost })),
      seedsB: backward.map((h) => ({ node: h.core, cost: h.cost })),
      sLat: g.lat[start],
      sLng: g.lng[start],
      tLat: g.lat[goal],
      tLng: g.lng[goal],
    },
  );
  const order = search.order.map((coreId) => index.pack.toOrig[coreId]);
  const trace = coreTrace(search.trace, index.pack);
  let bestPath: number[] | null = direct;
  let bestCost = direct ? pathWeight(g, direct) : INF;
  if (search.found && search.path.length > 0) {
    const unpacked = unpackCore(index.pack, search.path);
    if (unpacked.length > 0) {
      const root = search.path[0];
      const tip = search.path[search.path.length - 1];
      const seedF = lowest(forward, root);
      const seedB = lowest(backward, tip);
      if (seedF && seedB) {
        let full = unpacked;
        if (seedF.via.length > 0 || full[0] !== start) full = [start, ...seedF.via, ...full];
        if (seedB.via.length > 0 || full[full.length - 1] !== goal) full = [...full, ...seedB.via, goal];
        const cost = pathWeight(g, full);
        if (cost < bestCost) {
          bestCost = cost;
          bestPath = full;
        }
      }
    }
  }
  if (!bestPath || bestCost >= INF) return { found: false, path: [], explored: search.explored, order, trace, note };
  return { found: true, path: bestPath, explored: search.explored, order, trace, note };
}

function lowest(hopsList: Hop[], core: number): Hop | null {
  let best: Hop | null = null;
  for (const hop of hopsList) {
    if (hop.core !== core) continue;
    if (!best || hop.cost < best.cost) best = hop;
  }
  return best;
}

function pathWeight(g: CsrGraph, path: number[]): number {
  let cost = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const w = edgeW(g, path[i], path[i + 1]);
    if (w >= INF) return INF;
    cost += w;
  }
  return cost;
}

function chainPinned(g: CsrGraph, start: number, goal: number, blocked: Uint8Array | null, record: boolean): PartialResult {
  const pack = buildCore(g, start, goal, blocked);
  const cs = pack.origToCore[start];
  const ct = pack.origToCore[goal];
  if (cs < 0 || ct < 0) return { found: false, path: [], explored: 0, order: [], note: "" };
  const search = bidirectional(pack.g, cs, ct, null, true, (node, target) => havNodes(pack.g, node, target), record);
  if (!search.found)
    return { ...search, order: search.order.map((coreId) => pack.toOrig[coreId]), trace: coreTrace(search.trace, pack), note: `${pack.g.n} junctions / ${g.n} nodes` };
  const path = unpackCore(pack, search.path);
  return {
    found: path.length > 0,
    path,
    explored: search.explored,
    order: search.order.map((coreId) => pack.toOrig[coreId]),
    trace: coreTrace(search.trace, pack),
    note: `${pack.g.n} junctions / ${g.n} nodes`,
  };
}

function chainBiAstar(
  g: CsrGraph,
  start: number,
  goal: number,
  blocked: Uint8Array | null,
  record: boolean,
  prepared: ChainIndex | null,
): PartialResult {
  if (start === goal) return trivial(start);
  if (hasBlocked(blocked)) return chainPinned(g, start, goal, blocked, record);
  const index = prepared ?? prepareChain(g, null);
  return chainOnIndex(g, index, start, goal, record);
}

function hasBlocked(blocked: Uint8Array | null): boolean {
  if (!blocked) return false;
  for (let i = 0; i < blocked.length; i++) if (blocked[i]) return true;
  return false;
}

function unwindParent(parent: Int32Array, start: number, goal: number): number[] {
  const path: number[] = [];
  let cur = goal;
  let guard = 0;
  while (cur >= 0 && guard++ <= parent.length) {
    path.push(cur);
    if (cur === start) {
      path.reverse();
      return path;
    }
    cur = parent[cur];
  }
  return [];
}

function autoDelta(g: CsrGraph, blocked: Uint8Array | null): number {
  const m = g.fwdW.length;
  if (m === 0) return 50;
  const step = Math.max(1, Math.floor(m / 512));
  const sample: number[] = [];
  for (let e = 0; e < m; e += step) {
    if (blocked && blocked[g.fwdSeg[e]]) continue;
    const w = g.fwdW[e];
    if (w > 0 && Number.isFinite(w)) sample.push(w);
  }
  if (sample.length === 0) return 50;
  sample.sort((a, b) => a - b);
  const med = sample[sample.length >> 1];
  return Math.max(15, med * 1.5);
}

function deltaStepping(
  g: CsrGraph,
  start: number,
  goal: number,
  blocked: Uint8Array | null,
  record: boolean,
): PartialResult {
  if (start === goal) return trivial(start);
  const n = g.n;
  const delta = autoDelta(g, blocked);
  const dist = new Float64Array(n).fill(INF);
  const parent = new Int32Array(n).fill(-1);
  const settledStamp = new Uint8Array(n);
  const buckets = new Map<number, number[]>();
  const heap: number[] = [];

  const pushBucket = (bi: number) => {
    let i = heap.length;
    heap.push(bi);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p] <= heap[i]) break;
      const tmp = heap[p];
      heap[p] = heap[i];
      heap[i] = tmp;
      i = p;
    }
  };

  const popBucket = (): number => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      const len = heap.length;
      while (true) {
        const l = i * 2 + 1;
        if (l >= len) break;
        let best = l;
        const r = l + 1;
        if (r < len && heap[r] < heap[l]) best = r;
        if (heap[best] >= heap[i]) break;
        const tmp = heap[i];
        heap[i] = heap[best];
        heap[best] = tmp;
        i = best;
      }
    }
    return top;
  };

  const insert = (v: number, d: number) => {
    const bi = Math.floor(d / delta);
    let b = buckets.get(bi);
    if (!b) {
      b = [];
      buckets.set(bi, b);
      pushBucket(bi);
    }
    b.push(v);
  };

  dist[start] = 0;
  insert(start, 0);

  const order: number[] = [];
  const traceParent: number[] = [];
  const traceSide: number[] = [];
  let explored = 0;
  let waves = 0;
  let reachedGoal = false;

  while (heap.length > 0) {
    const bi = popBucket();
    if (!buckets.has(bi)) continue;
    waves++;
    const waveSet: number[] = [];
    const inWave = new Set<number>();

    while (true) {
      const cur = buckets.get(bi);
      if (!cur || cur.length === 0) break;
      buckets.delete(bi);
      for (let i = 0; i < cur.length; i++) {
        const u = cur[i];
        if (settledStamp[u]) continue;
        if (Math.floor(dist[u] / delta) !== bi) continue;
        if (!inWave.has(u)) {
          inWave.add(u);
          waveSet.push(u);
        }
        const du = dist[u];
        for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
          if (blocked && blocked[g.fwdSeg[e]]) continue;
          const w = g.fwdW[e];
          if (w > delta) continue;
          const v = g.fwdTo[e];
          const nd = du + w;
          if (nd < dist[v]) {
            dist[v] = nd;
            parent[v] = u;
            insert(v, nd);
          }
        }
      }
    }

    // Finalize every node settled in bucket bi in ascending distance order so parents precede children.
    const finalized: number[] = [];
    for (let i = 0; i < waveSet.length; i++) {
      const u = waveSet[i];
      if (!settledStamp[u] && Math.floor(dist[u] / delta) === bi) {
        settledStamp[u] = 1;
        finalized.push(u);
      }
    }
    finalized.sort((a, b) => dist[a] - dist[b]);

    for (let i = 0; i < finalized.length; i++) {
      const u = finalized[i];
      explored++;
      if (record) {
        order.push(u);
        traceParent.push(parent[u]);
        traceSide.push(0);
      }
      if (u === goal) reachedGoal = true;
    }
    if (reachedGoal) break;

    for (let i = 0; i < finalized.length; i++) {
      const u = finalized[i];
      const du = dist[u];
      for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
        if (blocked && blocked[g.fwdSeg[e]]) continue;
        const w = g.fwdW[e];
        if (w <= delta) continue;
        const v = g.fwdTo[e];
        const nd = du + w;
        if (nd < dist[v]) {
          dist[v] = nd;
          parent[v] = u;
          insert(v, nd);
        }
      }
    }
  }

  const found = dist[goal] < INF;
  const path = found ? unwindParent(parent, start, goal) : [];
  return {
    found,
    path,
    explored,
    order,
    trace: record ? { parent: traceParent, side: traceSide, graph: g, toOrig: null } : undefined,
    note: `Δ = ${Math.round(delta)} m · ${waves} buckets`,
  };
}

function arcFlagsSearch(
  g: CsrGraph,
  af: ArcFlagsIndex,
  start: number,
  goal: number,
  blocked: Uint8Array | null,
  record: boolean,
): PartialResult {
  const goalRegion = af.region[goal];
  const mask = 1 << goalRegion;
  const regionBox = af.boxes[goalRegion];
  if (start === goal) return { ...trivial(start), regionBox };

  const n = g.n;
  const dist = new Float64Array(n).fill(INF);
  const parent = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const heap = new MinHeap(n);
  dist[start] = 0;
  heap.decrease(start, 0);

  const order: number[] = [];
  const traceParent: number[] = [];
  const traceSide: number[] = [];
  let explored = 0;
  let pruned = 0;

  while (heap.size > 0) {
    const u = heap.pop();
    if (closed[u]) continue;
    closed[u] = 1;
    explored++;
    if (record) {
      order.push(u);
      traceParent.push(parent[u]);
      traceSide.push(0);
    }
    if (u === goal) break;
    const du = dist[u];
    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if ((af.flags[e] & mask) === 0) {
        pruned++;
        continue;
      }
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const v = g.fwdTo[e];
      if (closed[v]) continue;
      const nd = du + g.fwdW[e];
      if (nd < dist[v]) {
        dist[v] = nd;
        parent[v] = u;
        heap.decrease(v, nd);
      }
    }
  }

  const found = dist[goal] < INF;
  const path = found ? unwindParent(parent, start, goal) : [];
  return {
    found,
    path,
    explored,
    order,
    trace: record ? { parent: traceParent, side: traceSide, graph: g, toOrig: null } : undefined,
    regionBox,
    note: `cell ${goalRegion + 1}/${af.regions} · ${pruned.toLocaleString()} edges pruned`,
  };
}

function dstarSearch(
  g: CsrGraph,
  start: number,
  goal: number,
  blocked: Uint8Array | null,
  record: boolean,
  explicit: DStarLite | null,
): PartialResult {
  if (start === goal) return trivial(start);
  let inst = explicit;
  let repaired = false;
  let changed = 0;
  if (inst) {
    if (inst.ran) {
      const diff = inst.applyBlocked(blocked);
      if (diff.changed > 0) {
        repaired = true;
        changed = diff.changed;
      } else {
        inst = new DStarLite(g, start, goal, blocked);
      }
    }
  } else {
    const cached = dstarCache.get(g);
    if (cached && cached.start === start && cached.goal === goal && cached.ran && cached.diffBlocked(blocked) > 0) {
      const diff = cached.applyBlocked(blocked);
      inst = cached;
      repaired = true;
      changed = diff.changed;
    } else {
      inst = new DStarLite(g, start, goal, blocked);
      dstarCache.set(g, inst);
    }
  }
  const r = inst.compute(record, repaired, changed);
  return {
    found: r.found,
    path: r.path,
    explored: r.explored,
    order: r.order,
    trace: record ? { parent: r.parent, side: r.side, graph: g, toOrig: null } : undefined,
    note: r.note,
  };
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

  if (id === "ch-ed" || id === "ch-curv" || id === "ch-hybrid") {
    const order: ChOrder = id === "ch-ed" ? "edge-difference" : id === "ch-curv" ? "curvature" : "hybrid";
    const { ch, built } = chFor(g, order, hasBlocked(blocked) ? blocked : null, options.chHooks);
    const t1 = performance.now();
    const q = queryCh(ch, start, goal, record);
    const part: PartialResult = {
      found: q.found,
      path: q.path,
      explored: q.settled,
      order: q.order,
      trace: {
        parent: q.parent,
        side: q.side,
        graph: g,
        toOrig: null,
      },
      meet: q.meet,
      shortcutCheck: (a: number, b: number) => (ch.mid.get(a * ch.n + b) ?? -1) >= 0,
      note: `${ch.shortcuts.toLocaleString()} shortcuts`,
    };
    return finish(id, true, g, start, goal, part, blocked, performance.now() - t1, built ? ch.prepMs : 0);
  }

  if (id === "arc-flags") {
    let af = options.arcFlags ?? null;
    let built = false;
    if (!af) {
      const res = arcFlagsFor(g, hasBlocked(blocked) ? blocked : null, options.afHooks);
      af = res.af;
      built = res.built;
    }
    const t1 = performance.now();
    const part = arcFlagsSearch(g, af, start, goal, blocked, record);
    return finish(id, true, g, start, goal, part, blocked, performance.now() - t1, built ? af.buildMs : 0);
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
  else if (id === "dstar-lite") part = dstarSearch(g, start, goal, blocked, record, options.dstar ?? null);
  else if (id === "delta-stepping") part = deltaStepping(g, start, goal, blocked, record);
  else part = chainBiAstar(g, start, goal, blocked, record, options.chain ?? null);

  return finish(id, spec.optimal, g, start, goal, part, blocked, performance.now() - t0);
}
