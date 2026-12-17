import type { CsrGraph } from "../graph/types.ts";
import { MinHeap } from "../search/heap.ts";
import { edgeBetween } from "./sssp.ts";

/** Baselines for alternative routes, and the metrics used to compare them. */

export interface AltRoute {
  path: number[];
  cost: number;
}

/** Dijkstra with per-edge weight multipliers and node/edge bans. */
function dijkstraPath(
  g: CsrGraph,
  s: number,
  t: number,
  blocked: Uint8Array | null,
  mult: Float64Array | null,
  bannedNode: Uint8Array | null,
  bannedEdge: Set<number> | null,
): number[] | null {
  const dist = new Float64Array(g.n).fill(Infinity);
  const prev = new Int32Array(g.n).fill(-1);
  const done = new Uint8Array(g.n);
  const heap = new MinHeap(g.n);
  dist[s] = 0;
  heap.decrease(s, 0);
  while (heap.size > 0) {
    const u = heap.pop();
    done[u] = 1;
    if (u === t) break;
    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      if (bannedEdge && bannedEdge.has(e)) continue;
      const v = g.fwdTo[e];
      if (done[v] || (bannedNode && bannedNode[v])) continue;
      const nd = dist[u] + g.fwdW[e] * (mult ? mult[e] : 1);
      if (nd < dist[v]) {
        dist[v] = nd;
        prev[v] = e;
        heap.decrease(v, nd);
      }
    }
  }
  if (!done[t]) return null;
  const path = [t];
  let cur = t;
  while (cur !== s) {
    const e = prev[cur];
    cur = g.fwdTail[e];
    path.push(cur);
  }
  return path.reverse();
}

export function routeCost(g: CsrGraph, path: number[], blocked: Uint8Array | null = null): number {
  let c = 0;
  for (let i = 0; i + 1 < path.length; i++) {
    const e = edgeBetween(g, path[i], path[i + 1], blocked);
    if (e < 0) return Infinity;
    c += g.fwdW[e];
  }
  return c;
}

/** Yen (1971): the K shortest loopless paths, exact. */
export function yenKShortest(g: CsrGraph, s: number, t: number, K: number, blocked: Uint8Array | null = null): AltRoute[] {
  const first = dijkstraPath(g, s, t, blocked, null, null, null);
  if (!first) return [];
  const A: AltRoute[] = [{ path: first, cost: routeCost(g, first, blocked) }];
  const B: AltRoute[] = [];
  const key = (p: number[]) => p.join(",");
  const seen = new Set([key(first)]);
  for (let k = 1; k < K; k++) {
    const last = A[k - 1].path;
    for (let i = 0; i + 1 < last.length; i++) {
      const spur = last[i];
      const root = last.slice(0, i + 1);
      const bannedEdge = new Set<number>();
      for (const r of A) {
        if (r.path.length > i && r.path.slice(0, i + 1).every((v, j) => v === root[j])) {
          for (let e = g.fwdOff[spur]; e < g.fwdOff[spur + 1]; e++) if (g.fwdTo[e] === r.path[i + 1]) bannedEdge.add(e);
        }
      }
      const bannedNode = new Uint8Array(g.n);
      for (let j = 0; j < i; j++) bannedNode[root[j]] = 1;
      const tail = dijkstraPath(g, spur, t, blocked, null, bannedNode, bannedEdge);
      if (!tail) continue;
      const path = root.slice(0, -1).concat(tail);
      const kk = key(path);
      if (seen.has(kk)) continue;
      seen.add(kk);
      B.push({ path, cost: routeCost(g, path, blocked) });
    }
    if (!B.length) break;
    B.sort((x, y) => x.cost - y.cost);
    A.push(B.shift()!);
  }
  return A;
}

/** Iterative penalty: multiply the weight of every used edge by `factor`, re-run, keep new routes. */
export function penaltyAlternatives(
  g: CsrGraph,
  s: number,
  t: number,
  K: number,
  blocked: Uint8Array | null = null,
  factor = 1.5,
): AltRoute[] {
  const mult = new Float64Array(g.fwdTo.length).fill(1);
  const out: AltRoute[] = [];
  const seen = new Set<string>();
  for (let iter = 0; iter < 4 * K && out.length < K; iter++) {
    const path = dijkstraPath(g, s, t, blocked, mult, null, null);
    if (!path) break;
    const kk = path.join(",");
    if (!seen.has(kk)) {
      seen.add(kk);
      out.push({ path, cost: routeCost(g, path, blocked) });
    }
    for (let i = 0; i + 1 < path.length; i++) {
      const e = edgeBetween(g, path[i], path[i + 1], blocked);
      if (e >= 0) {
        // Penalise both directions of the street so the detour is not the same street backwards.
        const seg = g.fwdSeg[e];
        for (let f = g.fwdOff[path[i]]; f < g.fwdOff[path[i] + 1]; f++) if (g.fwdSeg[f] === seg) mult[f] *= factor;
        for (let f = g.fwdOff[path[i + 1]]; f < g.fwdOff[path[i + 1] + 1]; f++) if (g.fwdSeg[f] === seg) mult[f] *= factor;
      }
    }
  }
  return out;
}

/** Shared length of two routes (by road segment) divided by the shorter route's length. 1 = one contains the other. */
export function overlap(g: CsrGraph, a: number[], b: number[], blocked: Uint8Array | null = null): number {
  const segLen = (p: number[]) => {
    const m = new Map<number, number>();
    for (let i = 0; i + 1 < p.length; i++) {
      const e = edgeBetween(g, p[i], p[i + 1], blocked);
      if (e >= 0) m.set(g.fwdSeg[e], g.fwdW[e]);
    }
    return m;
  };
  const A = segLen(a);
  const B = segLen(b);
  let shared = 0;
  for (const [seg, w] of A) if (B.has(seg)) shared += w;
  const la = [...A.values()].reduce((x, y) => x + y, 0);
  const lb = [...B.values()].reduce((x, y) => x + y, 0);
  const denom = Math.min(la, lb);
  return denom > 0 ? shared / denom : 1;
}

export interface SetStats {
  routes: number;
  meanStretch: number;
  maxStretch: number;
  meanOverlap: number;
  distinctClasses: number;
}

export function setStats(
  g: CsrGraph,
  routes: { path: number[]; cost: number }[],
  dStar: number,
  signatureOf: (p: number[]) => string,
  blocked: Uint8Array | null = null,
): SetStats {
  const alts = routes.slice(1);
  let ov = 0, pairs = 0;
  for (let i = 0; i < routes.length; i++)
    for (let j = i + 1; j < routes.length; j++) {
      ov += overlap(g, routes[i].path, routes[j].path, blocked);
      pairs++;
    }
  return {
    routes: routes.length,
    meanStretch: alts.length ? alts.reduce((x, r) => x + r.cost / dStar, 0) / alts.length : NaN,
    maxStretch: alts.length ? Math.max(...alts.map((r) => r.cost / dStar)) : NaN,
    meanOverlap: pairs ? ov / pairs : NaN,
    distinctClasses: new Set(routes.map((r) => signatureOf(r.path))).size,
  };
}
