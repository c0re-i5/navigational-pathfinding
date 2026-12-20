import type { CsrGraph } from "../graph/types.ts";
import { MinHeap } from "../search/heap.ts";
import { formanCurvature } from "./curvature.ts";

/**
 * A plain contraction hierarchy (Geisberger, Sanders, Schultes, Delling 2008) built per road load,
 * so the only thing that differs between the variants is the contraction order:
 *
 *  - "edge-difference": the standard lazy-updated priority
 *        ED(v) + deleted(v),  ED = shortcuts added − edges removed,
 *    deleted = neighbours already contracted (spreads contraction uniformly).
 *  - "curvature": shape points first (lazy edge difference among them; they carry no curvature of
 *    their own), then junctions in a static order by Forman–Ricci node curvature κ(v) (see
 *    curvature.ts), most positive first, most negative last, ED breaking ties (weight 1e-3).
 *    The hypothesis: blocks and grid interiors (κ ≥ 0) are unimportant; bottlenecks and hubs
 *    (κ ≪ 0) belong on top. A first version that also ranked shape points by their chain's κ was
 *    catastrophic (Chicago 2×2 tiles: 1,633,887 shortcuts and 528 s, against 107,546 and 2.9 s).
 *  - "curvature-naive": that first version, kept for the benchmark only.
 *  - "hybrid": ED(v) + deleted(v) − λ·κ(v) with λ = 1, lazily updated like the standard one.
 *
 * Shortcuts u→x (weight w(u,v)+w(v,x)) are added when contracting v unless a witness search from u,
 * avoiding v and limited to 500 settled nodes, finds a path no longer. A limited witness search can
 * only add unnecessary shortcuts, never drop needed ones, so the hierarchy is exact for every
 * order. Queries are bidirectional Dijkstra on upward edges; each side stops when its smallest key
 * is at least the best meeting cost. No stall-on-demand, so settled counts are a little higher than
 * a production CH; the same query runs for every order.
 */
export type ChOrder = "edge-difference" | "curvature" | "hybrid" | "curvature-naive";

export interface ChIndex {
  order: ChOrder;
  n: number;
  rank: Int32Array;
  upOff: Uint32Array;
  upTo: Uint32Array;
  upW: Float64Array;
  downOff: Uint32Array;
  downTo: Uint32Array;
  downW: Float64Array;
  /** (tail * n + head) -> middle node, or -1 for an original edge. */
  mid: Map<number, number>;
  shortcuts: number;
  originalEdges: number;
  prepMs: number;
}

interface Arc {
  w: number;
  mid: number;
}

export interface ChBuildProgress {
  contracted: number;
  total: number;
  shortcuts: number;
  /** Nodes contracted since the previous report, in contraction order. */
  nodes: Uint32Array;
  /** Sample of shortcut arcs added since the previous report, as flat triples [u, x, middle, ...]. */
  arcs: Uint32Array;
}

export interface ChBuildHooks {
  onProgress?: (p: ChBuildProgress) => void;
  /** Minimum time between progress reports. */
  everyMs?: number;
}

export function buildCh(g: CsrGraph, order: ChOrder, blocked: Uint8Array | null = null, hooks?: ChBuildHooks): ChIndex {
  const t0 = performance.now();
  const n = g.n;
  const out: Map<number, Arc>[] = Array.from({ length: n }, () => new Map());
  const inn: Map<number, Arc>[] = Array.from({ length: n }, () => new Map());
  const mid = new Map<number, number>();
  let originalEdges = 0;
  for (let e = 0; e < g.fwdTo.length; e++) {
    if (blocked && blocked[g.fwdSeg[e]]) continue;
    const u = g.fwdTail[e];
    const v = g.fwdTo[e];
    if (u === v) continue;
    const w = g.fwdW[e];
    const cur = out[u].get(v);
    if (cur && cur.w <= w) continue;
    if (!cur) originalEdges++;
    out[u].set(v, { w, mid: -1 });
    inn[v].set(u, { w, mid: -1 });
    mid.set(u * n + v, -1);
  }
  const curv = order === "edge-difference" ? null : formanCurvature(g, blocked);
  const kap = (v: number) => {
    const k = curv ? curv.node[v] : 0;
    return Number.isNaN(k) ? 0 : k;
  };
  const isShape = (v: number) => !!curv && !curv.junction[v];
  const contracted = new Uint8Array(n);
  const deleted = new Int32Array(n);

  // Witness search state, reused.
  const dist = new Float64Array(n).fill(Infinity);
  const touched: number[] = [];
  const wheap = new MinHeap(n);
  const witness = (source: number, avoid: number, bound: number, limit: number) => {
    for (const x of touched) dist[x] = Infinity;
    touched.length = 0;
    while (wheap.size) wheap.pop();
    dist[source] = 0;
    touched.push(source);
    wheap.decrease(source, 0);
    let settled = 0;
    while (wheap.size && settled < limit) {
      if (wheap.peek() > bound) break;
      const u = wheap.pop();
      settled++;
      for (const [x, arc] of out[u]) {
        if (x === avoid || contracted[x]) continue;
        const nd = dist[u] + arc.w;
        if (nd < dist[x]) {
          if (dist[x] === Infinity) touched.push(x);
          dist[x] = nd;
          wheap.decrease(x, nd);
        }
      }
    }
  };

  /** Shortcuts needed to contract v (computed against the current remaining graph). */
  const needed = (v: number): [number, number, number][] => {
    const res: [number, number, number][] = [];
    const outs = [...out[v]].filter(([x]) => !contracted[x]);
    if (!outs.length) return res;
    for (const [u, a1] of inn[v]) {
      if (contracted[u]) continue;
      let maxW = 0;
      for (const [x, a2] of outs) if (x !== u) maxW = Math.max(maxW, a1.w + a2.w);
      if (maxW === 0) continue;
      witness(u, v, maxW, 500);
      for (const [x, a2] of outs) {
        if (x === u) continue;
        const via = a1.w + a2.w;
        if (dist[x] <= via + 1e-9) continue;
        res.push([u, x, via]);
      }
    }
    return res;
  };
  const degree = (v: number) => {
    let d = 0;
    for (const x of out[v].keys()) if (!contracted[x]) d++;
    for (const x of inn[v].keys()) if (!contracted[x]) d++;
    return d;
  };
  const SHAPE_BAND = -1e6;
  const priority = (v: number): number => {
    if (order === "curvature-naive") return -kap(v) + 1e-3 * (needed(v).length - degree(v));
    if (order === "curvature") {
      const ed = needed(v).length - degree(v);
      return isShape(v) ? SHAPE_BAND + ed + deleted[v] : -kap(v) + 1e-3 * ed;
    }
    const ed = needed(v).length - degree(v) + deleted[v];
    return order === "hybrid" ? ed - kap(v) : ed;
  };

  const pq = new MinHeap(n);
  for (let v = 0; v < n; v++) pq.decrease(v, priority(v));
  const rank = new Int32Array(n).fill(-1);
  let next = 0;
  let shortcuts = 0;
  let recentNodes: number[] = [];
  let recentArcs: number[] = [];
  // Progress reports carry only a small sample, so a hub that adds thousands of shortcuts in one
  // 150 ms tick never posts a huge buffer.
  const MAX_REPORT_NODES = 400;
  const MAX_REPORT_ARCS = 60;
  let nodesSinceReport = 0;
  let shortArcsSinceReport = 0;
  const LOCAL_ARC_DEG2 = 0.015 * 0.015;
  let lastReport = performance.now();
  const everyMs = hooks?.everyMs ?? 150;
  while (pq.size) {
    const v = pq.pop();
    // Lazy updates for every dynamic key; the junction part of the curvature orders is static.
    const lazy = order === "edge-difference" || order === "hybrid" || (order === "curvature" && isShape(v));
    if (lazy && pq.size) {
      const p = priority(v);
      if (p > pq.peek() + 1e-12) {
        pq.decrease(v, p);
        continue;
      }
    }
    for (const [u, x, w] of needed(v)) {
      const cur = out[u].get(x);
      if (cur && cur.w <= w) continue;
      out[u].set(x, { w, mid: v });
      inn[x].set(u, { w, mid: v });
      mid.set(u * n + x, v);
      shortcuts++;
      if (hooks?.onProgress) {
        const dLat = g.lat[u] - g.lat[x];
        const dLng = (g.lng[u] - g.lng[x]) * Math.cos((g.lat[u] * Math.PI) / 180);
        if (dLat * dLat + dLng * dLng <= LOCAL_ARC_DEG2) {
          // Reservoir sample of short (local) shortcuts only; long-range chords are never drawn.
          shortArcsSinceReport++;
          if (recentArcs.length < MAX_REPORT_ARCS * 3) recentArcs.push(u, x, v);
          else {
            const slot = Math.floor(Math.random() * shortArcsSinceReport);
            if (slot < MAX_REPORT_ARCS) recentArcs.splice(slot * 3, 3, u, x, v);
          }
        }
      }
    }
    contracted[v] = 1;
    if (hooks?.onProgress) {
      nodesSinceReport++;
      if (recentNodes.length < MAX_REPORT_NODES) recentNodes.push(v);
      else {
        const slot = Math.floor(Math.random() * nodesSinceReport);
        if (slot < MAX_REPORT_NODES) recentNodes[slot] = v;
      }
      const now = performance.now();
      if (now - lastReport >= everyMs) {
        lastReport = now;
        hooks.onProgress({ contracted: next + 1, total: n, shortcuts, nodes: Uint32Array.from(recentNodes), arcs: Uint32Array.from(recentArcs) });
        recentNodes = [];
        recentArcs = [];
        nodesSinceReport = 0;
        shortArcsSinceReport = 0;
      }
    }
    rank[v] = next++;
    for (const x of out[v].keys()) if (!contracted[x]) deleted[x]++;
    for (const x of inn[v].keys()) if (!contracted[x]) deleted[x]++;
  }

  // Upward graph (forward search) and downward-reversed graph (backward search).
  const upOff = new Uint32Array(n + 1);
  const downOff = new Uint32Array(n + 1);
  for (let u = 0; u < n; u++) {
    for (const x of out[u].keys()) if (rank[x] > rank[u]) upOff[u + 1]++;
    for (const x of inn[u].keys()) if (rank[x] > rank[u]) downOff[u + 1]++;
  }
  for (let u = 0; u < n; u++) {
    upOff[u + 1] += upOff[u];
    downOff[u + 1] += downOff[u];
  }
  const upTo = new Uint32Array(upOff[n]);
  const upW = new Float64Array(upOff[n]);
  const downTo = new Uint32Array(downOff[n]);
  const downW = new Float64Array(downOff[n]);
  for (let u = 0; u < n; u++) {
    let i = upOff[u];
    for (const [x, a] of out[u]) if (rank[x] > rank[u]) { upTo[i] = x; upW[i++] = a.w; }
    let j = downOff[u];
    for (const [x, a] of inn[u]) if (rank[x] > rank[u]) { downTo[j] = x; downW[j++] = a.w; }
  }
  if (hooks?.onProgress) hooks.onProgress({ contracted: n, total: n, shortcuts, nodes: Uint32Array.from(recentNodes), arcs: Uint32Array.from(recentArcs) });
  return {
    order, n, rank, upOff, upTo, upW, downOff, downTo, downW, mid,
    shortcuts, originalEdges, prepMs: performance.now() - t0,
  };
}

export interface ChQuery {
  found: boolean;
  cost: number;
  path: number[];
  settled: number;
  order: number[];
  /** Parallel to order: the node it was reached from (-1 for s and t). */
  parent: number[];
  /** Parallel to order: 0 forward cone, 1 backward cone. */
  side: number[];
  /** The meeting node, or -1. */
  meet: number;
}

export function queryCh(ch: ChIndex, s: number, t: number, record = false): ChQuery {
  const n = ch.n;
  const df = new Float64Array(n).fill(Infinity);
  const db = new Float64Array(n).fill(Infinity);
  const pf = new Int32Array(n).fill(-1);
  const pb = new Int32Array(n).fill(-1);
  const hf = new MinHeap(n);
  const hb = new MinHeap(n);
  df[s] = 0;
  db[t] = 0;
  hf.decrease(s, 0);
  hb.decrease(t, 0);
  let best = Infinity;
  let meet = -1;
  let settled = 0;
  const order: number[] = [];
  const parent: number[] = [];
  const side: number[] = [];
  let fDone = false;
  let bDone = false;
  let turn = 0;
  while (!(fDone && bDone)) {
    const forward = bDone ? true : fDone ? false : turn++ % 2 === 0;
    const heap = forward ? hf : hb;
    if (!heap.size || heap.peek() >= best) {
      if (forward) fDone = true;
      else bDone = true;
      continue;
    }
    const u = heap.pop();
    settled++;
    if (record) {
      order.push(u);
      parent.push(forward ? pf[u] : pb[u]);
      side.push(forward ? 0 : 1);
    }
    const d = forward ? df : db;
    const other = forward ? db : df;
    if (d[u] + other[u] < best) {
      best = d[u] + other[u];
      meet = u;
    }
    const off = forward ? ch.upOff : ch.downOff;
    const to = forward ? ch.upTo : ch.downTo;
    const wt = forward ? ch.upW : ch.downW;
    const prev = forward ? pf : pb;
    for (let i = off[u]; i < off[u + 1]; i++) {
      const x = to[i];
      const nd = d[u] + wt[i];
      if (nd < d[x]) {
        d[x] = nd;
        prev[x] = u;
        heap.decrease(x, nd);
      }
    }
  }
  if (meet < 0) return { found: s === t, cost: s === t ? 0 : Infinity, path: s === t ? [s] : [], settled, order, parent, side, meet };
  // Hierarchy path s ... meet ... t, then unpack shortcuts.
  const up: number[] = [];
  for (let v = meet; v !== -1; v = pf[v]) up.push(v);
  up.reverse();
  const down: number[] = [];
  for (let v = pb[meet]; v !== -1; v = pb[v]) down.push(v);
  const hier = up.concat(down);
  const path: number[] = [hier[0]];
  const unpack = (a: number, b: number) => {
    const stack: [number, number][] = [[a, b]];
    while (stack.length) {
      const [x, y] = stack.pop()!;
      const m = ch.mid.get(x * n + y);
      if (m === undefined || m < 0) path.push(y);
      else {
        stack.push([m, y]);
        stack.push([x, m]);
      }
    }
  };
  for (let i = 0; i + 1 < hier.length; i++) unpack(hier[i], hier[i + 1]);
  return { found: true, cost: best, path, settled, order, parent, side, meet };
}
