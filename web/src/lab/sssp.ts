import type { CsrGraph } from "../graph/types.ts";
import { MinHeap } from "../search/heap.ts";

/**
 * Plain Dijkstra distances from one source, on forward edges or (reverse = true) on the
 * transpose, so dist[v] is then the distance from v to the source.
 * Settling stops once the smallest key exceeds `bound`. If `target` is given, the bound is set
 * to `factor` times the target's distance as soon as the target is settled.
 */
export function sssp(
  g: CsrGraph,
  source: number,
  reverse: boolean,
  blocked: Uint8Array | null,
  opts: { bound?: number; target?: number; factor?: number } = {},
): Float64Array {
  const n = g.n;
  const dist = new Float64Array(n).fill(Infinity);
  const done = new Uint8Array(n);
  const heap = new MinHeap(n);
  let bound = opts.bound ?? Infinity;
  dist[source] = 0;
  heap.decrease(source, 0);
  const off = reverse ? g.revOff : g.fwdOff;
  const to = reverse ? g.revTo : g.fwdTo;
  const wt = reverse ? g.revW : g.fwdW;
  const seg = reverse ? g.revSeg : g.fwdSeg;
  while (heap.size > 0) {
    if (heap.peek() > bound) break;
    const u = heap.pop();
    done[u] = 1;
    if (opts.target === u && opts.factor !== undefined) bound = Math.min(bound, dist[u] * opts.factor + 1e-9);
    const du = dist[u];
    for (let e = off[u]; e < off[u + 1]; e++) {
      if (blocked && blocked[seg[e]]) continue;
      const v = to[e];
      if (done[v]) continue;
      const nd = du + wt[e];
      if (nd < dist[v]) {
        dist[v] = nd;
        heap.decrease(v, nd);
      }
    }
  }
  // Labels above the bound were never settled; they are upper bounds, not distances.
  for (let v = 0; v < n; v++) if (!done[v]) dist[v] = Infinity;
  return dist;
}

/** Deterministic PRNG for sampling (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Remove loops from a walk, keeping the order of first arrival (chronological loop erasure). */
export function loopErase(walk: number[]): number[] {
  const out: number[] = [];
  const at = new Map<number, number>();
  for (const v of walk) {
    const seen = at.get(v);
    if (seen !== undefined) {
      for (let i = seen + 1; i < out.length; i++) at.delete(out[i]);
      out.length = seen + 1;
    } else {
      at.set(v, out.length);
      out.push(v);
    }
  }
  return out;
}

/** Cheapest unblocked forward edge u→v, or -1. */
export function edgeBetween(g: CsrGraph, u: number, v: number, blocked: Uint8Array | null): number {
  let best = -1;
  for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
    if (g.fwdTo[e] !== v || (blocked && blocked[g.fwdSeg[e]])) continue;
    if (best < 0 || g.fwdW[e] < g.fwdW[best]) best = e;
  }
  return best;
}
