import type { CsrGraph } from "../graph/types.ts";

/**
 * Forman–Ricci curvature of the road network's junction graph.
 *
 * Graph. Undirected and simple: two nodes are adjacent if a drivable edge joins them in either
 * direction (closed segments removed). Shape points (undirected degree 2) are suppressed: each
 * maximal chain becomes one edge between its end junctions, and parallel chains / loops collapse.
 * Curvature is a property of how streets meet, so it is measured on junctions, not on bends.
 *
 * Formula. Forman (2003) for a weighted CW complex, with all weights 1, gives for an edge e:
 *     F(e) = #{2-cells ⊃ e} + #{vertices ⊂ e} − #{parallel neighbours of e}
 * where e' is a parallel neighbour if it shares a vertex with e or lies in a common 2-cell, but not
 * both. We take as 2-cells the chordless cycles of length 3, 4 and 5 (city blocks). An n-gon
 * through e = (u,v) holds 2 edges that touch e (not parallel) and n − 3 that do not (parallel).
 * Edges at u or v outside every 2-cell through e are parallel. So, if no adjacent edge belongs to
 * two of e's cells,
 *     F(e) = 4 − deg(u) − deg(v) + 3·#triangles + 2·#quadrangles + 1·#pentagons.
 * With only triangles this is the augmented Forman curvature used in network science
 * (Samal et al., Sci. Rep. 2018). Examples: a dead-end into a 4-way junction scores −1; an interior
 * edge of a square grid scores 4 − 4 − 4 + 2·2 = 0 (flat); a bridge between two 4-way junctions
 * with no block around it scores −4.
 *
 * Node curvature is the mean F over a junction's edges. A shape point takes the F of its chain.
 */
export interface Curvature {
  /** Per original node; NaN for isolated nodes. */
  node: Float64Array;
  /** 1 where the node is a junction of the junction graph, 0 for shape points. */
  junction: Uint8Array;
  /** Per road segment id (g.fwdSeg); NaN if unused. */
  seg: Float64Array;
  junctions: number;
  junctionEdges: number;
  cells: { tri: number; quad: number; pent: number };
  /** Histogram helpers. */
  min: number;
  max: number;
  mean: number;
  timeMs: number;
}

export function formanCurvature(g: CsrGraph, blocked: Uint8Array | null = null): Curvature {
  const t0 = performance.now();
  const n = g.n;
  // Undirected neighbour sets with one representative segment per neighbour.
  const nb: Map<number, number>[] = Array.from({ length: n }, () => new Map());
  for (let e = 0; e < g.fwdTo.length; e++) {
    if (blocked && blocked[g.fwdSeg[e]]) continue;
    const a = g.fwdTail[e];
    const b = g.fwdTo[e];
    if (a === b) continue;
    nb[a].set(b, g.fwdSeg[e]);
    nb[b].set(a, g.fwdSeg[e]);
  }
  const isJ = new Uint8Array(n);
  for (let v = 0; v < n; v++) isJ[v] = nb[v].size !== 2 && nb[v].size > 0 ? 1 : 0;
  // A cycle made only of degree-2 nodes has no junction; promote one node per such cycle.
  const visited = new Uint8Array(n);
  for (let v = 0; v < n; v++) {
    if (isJ[v] || visited[v] || nb[v].size !== 2) continue;
    // walk the chain; if it never meets a junction, promote v
    let prev = v, cur = [...nb[v].keys()][0], ok = false;
    visited[v] = 1;
    for (let guard = 0; guard < n; guard++) {
      if (isJ[cur]) { ok = true; break; }
      if (cur === v) break;
      visited[cur] = 1;
      const next = [...nb[cur].keys()].find((x) => x !== prev);
      if (next === undefined) break;
      prev = cur;
      cur = next;
    }
    if (!ok) isJ[v] = 1;
  }
  // Junction graph: trace chains, remembering their segments and interior nodes.
  const jid = new Int32Array(n).fill(-1);
  const jn: number[] = [];
  for (let v = 0; v < n; v++) if (isJ[v]) { jid[v] = jn.length; jn.push(v); }
  const J = jn.length;
  const adj: Map<number, number>[] = Array.from({ length: J }, () => new Map()); // neighbour -> edge id
  const edgeSegs: number[][] = [];
  const edgeNodes: number[][] = [];
  const eu: number[] = [];
  const ev: number[] = [];
  for (let a = 0; a < J; a++) {
    const start = jn[a];
    for (const [first, seg0] of nb[start]) {
      const segs = [seg0];
      const inner: number[] = [];
      let prev = start, cur = first;
      for (let guard = 0; guard < n && !isJ[cur]; guard++) {
        inner.push(cur);
        const next = [...nb[cur].entries()].find(([x]) => x !== prev);
        if (!next) break;
        segs.push(next[1]);
        prev = cur;
        cur = next[0];
      }
      if (!isJ[cur]) continue;
      const b = jid[cur];
      if (b === a || b < a) continue; // each chain once (from its lower end); loops dropped
      if (adj[a].has(b)) {
        // parallel chain: keep it as the same junction edge for colouring
        const id = adj[a].get(b)!;
        edgeSegs[id].push(...segs);
        edgeNodes[id].push(...inner);
        continue;
      }
      const id = eu.length;
      eu.push(a);
      ev.push(b);
      edgeSegs.push(segs);
      edgeNodes.push(inner);
      adj[a].set(b, id);
      adj[b].set(a, id);
    }
  }
  const E = eu.length;
  const has = (x: number, y: number) => adj[x].has(y);
  const F = new Float64Array(E);
  let tri = 0, quad = 0, pent = 0;
  for (let id = 0; id < E; id++) {
    const u = eu[id], v = ev[id];
    let t3 = 0, q4 = 0, p5 = 0;
    for (const a of adj[u].keys()) {
      if (a === v) continue;
      if (has(a, v)) { t3++; continue; }
      for (const b of adj[v].keys()) {
        if (b === u || b === a || has(b, u)) continue;
        if (has(a, b)) { q4++; continue; }
        // pentagon u-a-c-b-v, chordless
        for (const c of adj[a].keys()) {
          if (c === u || c === v || c === b || !has(c, b)) continue;
          if (has(c, u) || has(c, v)) continue;
          p5++;
        }
      }
    }
    tri += t3; quad += q4; pent += p5;
    F[id] = 4 - adj[u].size - adj[v].size + 3 * t3 + 2 * q4 + p5;
  }
  const node = new Float64Array(n).fill(NaN);
  const seg = new Float64Array(g.segCount).fill(NaN);
  let min = Infinity, max = -Infinity, sum = 0;
  for (let id = 0; id < E; id++) {
    min = Math.min(min, F[id]);
    max = Math.max(max, F[id]);
    sum += F[id];
    for (const s of edgeSegs[id]) seg[s] = F[id];
    for (const v of edgeNodes[id]) node[v] = F[id];
  }
  for (let a = 0; a < J; a++) {
    if (!adj[a].size) continue;
    let acc = 0;
    for (const id of adj[a].values()) acc += F[id];
    node[jn[a]] = acc / adj[a].size;
  }
  return {
    node,
    junction: isJ,
    seg,
    junctions: J,
    junctionEdges: E,
    cells: { tri: tri / 3, quad: quad / 4, pent: pent / 5 },
    min,
    max,
    mean: E ? sum / E : NaN,
    timeMs: performance.now() - t0,
  };
}
