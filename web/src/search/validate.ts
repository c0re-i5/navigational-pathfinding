import type { CsrGraph } from "../graph/types.ts";

export interface PathCheck {
  ok: boolean;
  cost: number;
  reason: string;
}

/** Minimum-weight unblocked forward edge u→v, or -1. */
export function findEdge(g: CsrGraph, u: number, v: number, blocked: Uint8Array | null): number {
  let best = -1;
  let bestW = Infinity;
  for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
    if (g.fwdTo[e] !== v) continue;
    if (blocked && blocked[g.fwdSeg[e]]) continue;
    if (g.fwdW[e] < bestW) {
      bestW = g.fwdW[e];
      best = e;
    }
  }
  return best;
}

/**
 * A path is valid when every step is a real forward edge on the directed graph
 * and the endpoints match. Cost is re-summed from those edges.
 */
export function validatePath(
  g: CsrGraph,
  path: ArrayLike<number>,
  start: number,
  goal: number,
  blocked: Uint8Array | null = null,
): PathCheck {
  if (path.length === 0) return { ok: false, cost: Infinity, reason: "no path" };
  if (path[0] !== start || path[path.length - 1] !== goal) {
    return { ok: false, cost: Infinity, reason: "endpoints do not match the pins" };
  }
  let cost = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const e = findEdge(g, path[i], path[i + 1], blocked);
    if (e < 0) return { ok: false, cost, reason: `missing directed edge ${path[i]} → ${path[i + 1]}` };
    cost += g.fwdW[e];
  }
  return { ok: true, cost, reason: "" };
}
