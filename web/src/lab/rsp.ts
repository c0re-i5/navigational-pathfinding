import type { CsrGraph } from "../graph/types.ts";
import { MinHeap } from "../search/heap.ts";
import { loopErase, rng, sssp } from "./sssp.ts";

/**
 * Randomized shortest paths (RSP), the free-energy / Boltzmann routing model of
 * Saerens, Achbany, Fouss and Yen (Neural Computation 2009) and Kivimäki, Shimbo and Saerens
 * (Physica A 2014), on a directed road graph.
 *
 * Model. Paths are walks from s that stop the first time they reach t. The reference measure
 * is the natural random walk: P_ref(walk) = product of 1/outdeg(i) over its steps. At inverse
 * temperature β the path distribution is the Gibbs measure
 *     P_β(walk) = P_ref(walk) · exp(-β C(walk)) / Z,   Z = Σ_walks P_ref · exp(-β C).
 * It is the unique minimiser of  E_P[C] + T · KL(P ‖ P_ref)  with T = 1/β.
 * The free energy of node i is φ(i) = -T log Z(i → t).
 *
 * Temperature is dimensionless here: β = 1 / (T · d*), where d* is the shortest s–t length.
 * A walk that is ΔC metres longer than the shortest is down-weighted by exp(-ΔC / (T d*)).
 *
 * Domain. The model is solved on the ρ-corridor V_ρ = { v : d(s,v) + d(v,t) ≤ ρ d* }, the
 * node-induced subgraph. Every corridor node keeps its shortest path to t inside the corridor
 * (each node w on it satisfies d(s,w)+d(w,t) ≤ d(s,v)+d(v,t)), so the walk is absorbed at t with
 * probability 1 and Z is finite for every T > 0. This truncation is a modelling choice and is
 * reported with every result.
 *
 * Numerics. Everything runs in the log domain with a gauge that removes the scale:
 *     log ζ_i = -β d(i,t) + ψ_i     (backward partition function, ζ_t = 1)
 *     log α_j = -β d(s,j) + χ_j     (forward, α_j = Σ walks s→j)
 * so the fixed-point updates only involve reduced costs c + d(j,t) - d(i,t) ≥ 0 and
 * c + d(s,i) - d(s,j) ≥ 0, and logs of 1/outdeg. Nothing ever exponentiates β·d*, so nothing
 * overflows or underflows for T down to 1e-6. The linear systems are solved by Gauss–Seidel
 * in d-order (a non-negative linear fixed point; iterates rise monotonically to the solution).
 *
 * Outputs (all exact functions of the converged ψ, χ):
 *     n_e = α_i w_ij ζ_j / ζ_s       expected passages through edge e = (i→j)
 *     E[C] = Σ n_e c_e,  KL = β (d* - E[C]) - ψ_s,  H = Σ n_e log outdeg(i) - KL   (nats)
 * E[C] is non-decreasing in T and KL non-increasing in T (dE/dβ = -Var C ≤ 0). The path entropy H
 * and the corridor spread are not guaranteed monotone by theory; the tests measure them.
 */
export interface RspOptions {
  T: number;
  rho?: number;
  samples?: number;
  seed?: number;
  tol?: number;
  maxSweeps?: number;
  blocked?: Uint8Array | null;
  /** Edges with at least this many expected passages count toward the corridor spread. */
  spreadThreshold?: number;
  /**
   * Called while the linear systems are solved, at most every snapshotMs. flow is a partial edge
   * flow on the corridor edges (same indexing as RspResult.edges): during the backward sweeps it is
   * the normalised weight exp(ψ_j − max ψ) of the edges that can still reach t; once the forward
   * sweeps run it is the expected passage count computed from the current χ and the final ψ.
   */
  onSnapshot?: (snap: RspSnapshot) => void;
  snapshotMs?: number;
}

export interface RspSnapshot {
  phase: "back" | "fwd";
  sweeps: number;
  edges: Uint32Array;
  flow: Float32Array;
}

export interface RspResult {
  ok: boolean;
  note: string;
  T: number;
  beta: number;
  rho: number;
  dStar: number;
  corridorNodes: number;
  corridorEdges: number;
  sweepsBack: number;
  sweepsFwd: number;
  /** |χ_t - ψ_s|: both equal log Z up to the gauge. A convergence check, ~0 when solved. */
  consistency: number;
  /** Forward edge ids of the corridor (indices into g.fwd*). */
  edges: Uint32Array;
  /** Expected passages n_e for each corridor edge. */
  flow: Float64Array;
  expectedCost: number;
  expectedSteps: number;
  kl: number;
  entropy: number;
  /** Number of corridor edges with n_e ≥ spreadThreshold. */
  spreadEdges: number;
  /** Length of those edges divided by d*. 1 means only one shortest route carries flow. */
  spreadLength: number;
  /** Most probable single walk under P_β (MAP). Collapses onto a shortest path as T → 0. */
  mode: number[];
  modeCost: number;
  /** Loop-erased walks drawn from the RSP Markov policy. */
  samples: number[][];
  timeMs: number;
}

function lse2(a: number, b: number): number {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  return a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b));
}

export function freeEnergyRoute(g: CsrGraph, s: number, t: number, options: RspOptions): RspResult {
  const t0 = performance.now();
  const T = options.T;
  const rho = options.rho ?? 1.4;
  const tol = options.tol ?? 1e-11;
  const maxSweeps = options.maxSweeps ?? 20000;
  const blocked = options.blocked ?? null;
  const threshold = options.spreadThreshold ?? 0.01;
  const empty = (note: string): RspResult => ({
    ok: false, note, T, beta: NaN, rho, dStar: NaN, corridorNodes: 0, corridorEdges: 0, sweepsBack: 0, sweepsFwd: 0,
    consistency: NaN, edges: new Uint32Array(), flow: new Float64Array(), expectedCost: NaN, expectedSteps: NaN, kl: NaN,
    entropy: NaN, spreadEdges: 0, spreadLength: 0, mode: [], modeCost: NaN, samples: [], timeMs: performance.now() - t0,
  });
  if (!(T > 0)) return empty("T must be positive");
  if (s === t) return empty("start and goal are the same node");

  const ds = sssp(g, s, false, blocked, { target: t, factor: rho });
  const dStar = ds[t];
  if (!Number.isFinite(dStar)) return empty("goal is not reachable");
  const dt = sssp(g, t, true, blocked, { bound: rho * dStar + 1e-9 });
  const beta = 1 / (T * dStar);
  const limit = rho * dStar * (1 + 1e-12) + 1e-9;

  // Corridor, local ids.
  const local = new Int32Array(g.n).fill(-1);
  const nodes: number[] = [];
  for (let v = 0; v < g.n; v++) {
    if (ds[v] + dt[v] <= limit) {
      local[v] = nodes.length;
      nodes.push(v);
    }
  }
  const N = nodes.length;
  const outCount = new Int32Array(N);
  const edgeList: number[] = [];
  for (let li = 0; li < N; li++) {
    const u = nodes[li];
    if (u === t) continue; // absorbing
    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      if (local[g.fwdTo[e]] < 0) continue;
      edgeList.push(e);
      outCount[li]++;
    }
  }
  const M = edgeList.length;
  const eTail = new Int32Array(M);
  const eHead = new Int32Array(M);
  const eW = new Float64Array(M);
  const logP = new Float64Array(M);
  for (let k = 0; k < M; k++) {
    const e = edgeList[k];
    eTail[k] = local[g.fwdTail[e]];
    eHead[k] = local[g.fwdTo[e]];
    eW[k] = g.fwdW[e];
    logP[k] = -Math.log(outCount[eTail[k]]);
  }
  // Local CSR out and in.
  const outOff = new Int32Array(N + 1);
  const inOff = new Int32Array(N + 1);
  for (let k = 0; k < M; k++) {
    outOff[eTail[k] + 1]++;
    inOff[eHead[k] + 1]++;
  }
  for (let i = 0; i < N; i++) {
    outOff[i + 1] += outOff[i];
    inOff[i + 1] += inOff[i];
  }
  const outE = new Int32Array(M);
  const inE = new Int32Array(M);
  {
    const fo = outOff.slice();
    const fi = inOff.slice();
    for (let k = 0; k < M; k++) {
      outE[fo[eTail[k]]++] = k;
      inE[fi[eHead[k]]++] = k;
    }
  }
  const DS = new Float64Array(N);
  const DT = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    DS[i] = ds[nodes[i]];
    DT[i] = dt[nodes[i]];
  }
  const ls = local[s];
  const lt = local[t];

  const corridorEdges = Uint32Array.from(edgeList);
  let lastSnap = -Infinity;
  const snapMs = options.snapshotMs ?? 120;
  const snapshot = (phase: "back" | "fwd", sweeps: number, force = false) => {
    if (!options.onSnapshot) return;
    const now = performance.now();
    if (!force && now - lastSnap < snapMs) return;
    lastSnap = now;
    const flow = new Float32Array(M);
    if (phase === "back") {
      let mx = -Infinity;
      for (let i = 0; i < N; i++) if (psi[i] > mx) mx = psi[i];
      for (let k = 0; k < M; k++) {
        const j = eHead[k];
        if (psi[j] > -Infinity) flow[k] = Math.exp(psi[j] - mx);
      }
    } else {
      const logZ = psi[ls];
      for (let k = 0; k < M; k++) {
        const i = eTail[k];
        const j = eHead[k];
        if (chi[i] === -Infinity || psi[j] === -Infinity) continue;
        const excess = Math.max(0, DS[i] + eW[k] + DT[j] - dStar);
        flow[k] = Math.exp(chi[i] + psi[j] - logZ + logP[k] - beta * excess);
      }
    }
    options.onSnapshot({ phase, sweeps, edges: corridorEdges, flow });
  };

  // Backward: ψ_i = LSE_j(logP - β(c + DT_j - DT_i) + ψ_j), ψ_t = 0.
  const psi = new Float64Array(N).fill(-Infinity);
  psi[lt] = 0;
  const byDT = Array.from({ length: N }, (_, i) => i).sort((a, b) => DT[a] - DT[b]);
  let sweepsBack = 0;
  for (; sweepsBack < maxSweeps; ) {
    sweepsBack++;
    let change = 0;
    for (const i of byDT) {
      if (i === lt) continue;
      let acc = -Infinity;
      for (let p = outOff[i]; p < outOff[i + 1]; p++) {
        const k = outE[p];
        const j = eHead[k];
        if (psi[j] === -Infinity) continue;
        const red = Math.max(0, eW[k] + DT[j] - DT[i]);
        acc = lse2(acc, logP[k] - beta * red + psi[j]);
      }
      const d = acc === -Infinity ? 0 : psi[i] === -Infinity ? Infinity : Math.abs(acc - psi[i]);
      if (d > change) change = d;
      psi[i] = acc;
    }
    snapshot("back", sweepsBack);
    if (change < tol) break;
  }

  // Forward: χ_j = LSE( [j = s] 0, LSE_i(χ_i + logP - β(c + DS_i - DS_j)) ).
  const chi = new Float64Array(N).fill(-Infinity);
  const byDS = Array.from({ length: N }, (_, i) => i).sort((a, b) => DS[a] - DS[b]);
  let sweepsFwd = 0;
  for (; sweepsFwd < maxSweeps; ) {
    sweepsFwd++;
    let change = 0;
    for (const j of byDS) {
      let acc = j === ls ? 0 : -Infinity;
      for (let p = inOff[j]; p < inOff[j + 1]; p++) {
        const k = inE[p];
        const i = eTail[k];
        if (chi[i] === -Infinity) continue;
        const red = Math.max(0, eW[k] + DS[i] - DS[j]);
        acc = lse2(acc, chi[i] + logP[k] - beta * red);
      }
      const d = acc === -Infinity ? 0 : chi[j] === -Infinity ? Infinity : Math.abs(acc - chi[j]);
      if (d > change) change = d;
      chi[j] = acc;
    }
    snapshot("fwd", sweepsBack + sweepsFwd);
    if (change < tol) break;
  }

  const logZ = psi[ls]; // gauge-shifted: log ζ_s + β d*
  const flow = new Float64Array(M);
  let expectedCost = 0;
  let expectedSteps = 0;
  let refTerm = 0;
  for (let k = 0; k < M; k++) {
    const i = eTail[k];
    const j = eHead[k];
    if (chi[i] === -Infinity || psi[j] === -Infinity) continue;
    const excess = Math.max(0, DS[i] + eW[k] + DT[j] - dStar);
    const logN = chi[i] + psi[j] - logZ + logP[k] - beta * excess;
    const nk = Math.exp(logN);
    flow[k] = nk;
    expectedCost += nk * eW[k];
    expectedSteps += nk;
    refTerm += nk * -logP[k];
  }
  const kl = beta * (dStar - expectedCost) - logZ;
  const entropy = refTerm - kl;

  let spreadEdges = 0;
  let spreadLen = 0;
  for (let k = 0; k < M; k++) {
    if (flow[k] >= threshold) {
      spreadEdges++;
      spreadLen += eW[k];
    }
  }

  // Mode route: the single most probable walk under P_β (MAP / Viterbi). Its log-probability is
  // Σ log π_ij along the walk, so it is a shortest path on weights -log π_ij ≥ 0.
  const mode: number[] = [];
  let modeCost = NaN;
  {
    const dist = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const done = new Uint8Array(N);
    const heap = new MinHeap(N);
    dist[ls] = 0;
    heap.decrease(ls, 0);
    while (heap.size > 0) {
      const i = heap.pop();
      done[i] = 1;
      if (i === lt) break;
      for (let p = outOff[i]; p < outOff[i + 1]; p++) {
        const k = outE[p];
        const j = eHead[k];
        if (done[j] || psi[j] === -Infinity) continue;
        const red = Math.max(0, eW[k] + DT[j] - DT[i]);
        const cost = Math.max(0, -(logP[k] - beta * red + psi[j] - psi[i]));
        if (dist[i] + cost < dist[j]) {
          dist[j] = dist[i] + cost;
          prev[j] = k;
          heap.decrease(j, dist[j]);
        }
      }
    }
    if (done[lt]) {
      modeCost = 0;
      const rev: number[] = [t];
      let cur = lt;
      while (cur !== ls) {
        const k = prev[cur];
        modeCost += eW[k];
        cur = eTail[k];
        rev.push(nodes[cur]);
      }
      mode.push(...rev.reverse());
    }
  }

  // Sample from the Markov policy π_ij = exp(logP - β c̃_ij + ψ_j - ψ_i), then loop-erase.
  const samples: number[][] = [];
  const draws = options.samples ?? 0;
  const rand = rng(options.seed ?? 1);
  const maxSteps = Math.max(200, 50 * mode.length);
  for (let d = 0; d < draws; d++) {
    let cur = ls;
    const walk = [s];
    for (let step = 0; step < maxSteps && cur !== lt; step++) {
      let u = rand();
      let pick = -1;
      for (let p = outOff[cur]; p < outOff[cur + 1]; p++) {
        const k = outE[p];
        const j = eHead[k];
        if (psi[j] === -Infinity) continue;
        const red = Math.max(0, eW[k] + DT[j] - DT[cur]);
        const pr = Math.exp(logP[k] - beta * red + psi[j] - psi[cur]);
        pick = k;
        u -= pr;
        if (u <= 0) break;
      }
      if (pick < 0) break;
      cur = eHead[pick];
      walk.push(nodes[cur]);
    }
    if (cur === lt) samples.push(loopErase(walk));
  }

  return {
    ok: true,
    note: `RSP on the ρ=${rho} corridor (${N} nodes, ${M} edges)`,
    T,
    beta,
    rho,
    dStar,
    corridorNodes: N,
    corridorEdges: M,
    sweepsBack,
    sweepsFwd,
    consistency: Math.abs(chi[lt] - psi[ls]),
    edges: Uint32Array.from(edgeList),
    flow,
    expectedCost,
    expectedSteps,
    kl,
    entropy,
    spreadEdges,
    spreadLength: spreadLen / dStar,
    mode,
    modeCost,
    samples,
    timeMs: performance.now() - t0,
  };
}
