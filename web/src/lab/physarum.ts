import type { CsrGraph } from "../graph/types.ts";
import { MinHeap } from "../search/heap.ts";
import { sssp } from "./sssp.ts";

/**
 * Physarum polycephalum (slime mould) adaptive transport network (Tero et al., Science 2010).
 *
 * Domain: runs on the ρ-corridor subgraph around (s, t) so it stays fast and responsive on
 * 150k+ node cities. Parallel/antiparallel corridor edges between {u, v} form undirected
 * hydraulic tubes of normalised length L_e and conductivity D_e.
 *
 * At each step:
 *   1. Solve the nodal pressure system L(D) p = b (b_s = +1, p_t = 0) using warm-started
 *      Jacobi-preconditioned Conjugate Gradient (PCG).
 *   2. Compute tube flux Q_e = (D_e / L_e) (p_u - p_v).
 *   3. Update conductivity D_e <- max(D_min, D_e + dt * (f(|Q_e|) - gamma * D_e)), where
 *      f(q) = 2 q^mu / (1 + q^mu) with mu = 1.8 gives super-linear reinforcement of main
 *      arteries and pruning of weak detours.
 *
 * Spine extraction: extracts a valid directed drivable path on the original road graph g
 * (respecting one-ways and closures) by minimising L_e / (D_e + eps) across corridor edges,
 * then reports its true road length and stretch vs exact Dijkstra d*.
 */

export interface PhysarumOptions {
  rho?: number;
  steps?: number;
  mu?: number;
  dt?: number;
  gamma?: number;
  blocked?: Uint8Array | null;
  onSnapshot?: (snap: PhysarumSnapshot) => void;
  snapshotMs?: number;
}

export interface PhysarumSnapshot {
  step: number;
  totalSteps: number;
  edges: Uint32Array;
  /** Normalised conductivity 0..1 per corridor forward edge. */
  conductivity: Float32Array;
}

export interface PhysarumResult {
  ok: boolean;
  note: string;
  dStar: number;
  corridorNodes: number;
  corridorEdges: number;
  tubes: number;
  steps: number;
  /** Forward edge ids in g. */
  edges: Uint32Array;
  /** Final normalised conductivity 0..1 per corridor edge. */
  conductivity: Float32Array;
  /** Surviving tubes with conductivity >= 0.1. */
  survivingTubes: number;
  /** Valid directed drivable spine path on g. */
  path: number[];
  pathCost: number;
  stretch: number;
  timeMs: number;
}

export function physarumRoute(g: CsrGraph, s: number, t: number, opts: PhysarumOptions = {}): PhysarumResult {
  const t0 = performance.now();
  const rho = opts.rho ?? 1.4;
  const steps = opts.steps ?? 40;
  const mu = opts.mu ?? 1.25;
  const dt = opts.dt ?? 0.22;
  const gamma = opts.gamma ?? 1.0;
  const blocked = opts.blocked ?? null;
  const dMin = 1e-4;

  const empty = (note: string): PhysarumResult => ({
    ok: false,
    note,
    dStar: Infinity,
    corridorNodes: 0,
    corridorEdges: 0,
    tubes: 0,
    steps: 0,
    edges: new Uint32Array(),
    conductivity: new Float32Array(),
    survivingTubes: 0,
    path: [],
    pathCost: Infinity,
    stretch: NaN,
    timeMs: performance.now() - t0,
  });

  if (s === t) return empty("Start and goal are the same node.");

  const ds = sssp(g, s, false, blocked, { target: t, factor: rho });
  const dStar = ds[t];
  if (!Number.isFinite(dStar) || dStar <= 0) return empty("Goal is not reachable.");
  const dtDist = sssp(g, t, true, blocked, { bound: dStar * rho });

  const limit = dStar * rho + 1e-9;
  const localOf = new Int32Array(g.n).fill(-1);
  const globalOf: number[] = [];
  for (let v = 0; v < g.n; v++) {
    if (ds[v] + dtDist[v] <= limit) {
      localOf[v] = globalOf.length;
      globalOf.push(v);
    }
  }
  const nc = globalOf.length;
  const sLoc = localOf[s];
  const tLoc = localOf[t];
  if (sLoc < 0 || tLoc < 0) return empty("Corridor is empty.");

  // Collect directed corridor edges and collapse antiparallel/parallel pairs into undirected tubes.
  const dirEdges: number[] = [];
  const dirTube: number[] = [];
  const tubeU: number[] = [];
  const tubeV: number[] = [];
  const tubeRawLen: number[] = [];
  const tubeKey = new Map<number, number>();
  let sumLen = 0;

  for (let i = 0; i < nc; i++) {
    const u = globalOf[i];
    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const v = g.fwdTo[e];
      const j = localOf[v];
      if (j < 0 || i === j) continue;
      const a = i < j ? i : j;
      const b = i < j ? j : i;
      const key = a * nc + b;
      let tid = tubeKey.get(key);
      const w = Math.max(1e-3, g.fwdW[e]);
      if (tid === undefined) {
        tid = tubeU.length;
        tubeKey.set(key, tid);
        tubeU.push(a);
        tubeV.push(b);
        tubeRawLen.push(w);
        sumLen += w;
      } else if (w < tubeRawLen[tid]) {
        tubeRawLen[tid] = w;
      }
      dirEdges.push(e);
      dirTube.push(tid);
    }
  }

  const nt = tubeU.length;
  if (nt === 0) return empty("No tubes in corridor.");
  const meanLen = sumLen / nt;
  const tubeL = new Float64Array(nt);
  const tubeD = new Float64Array(nt).fill(1.0);
  for (let k = 0; k < nt; k++) tubeL[k] = Math.max(0.05, tubeRawLen[k] / meanLen);

  // Build adjacency lists for fast matrix-vector products L(D) * x.
  const deg = new Uint32Array(nc);
  for (let k = 0; k < nt; k++) {
    deg[tubeU[k]]++;
    deg[tubeV[k]]++;
  }
  const adjOff = new Uint32Array(nc + 1);
  for (let i = 0; i < nc; i++) adjOff[i + 1] = adjOff[i] + deg[i];
  const adjTo = new Int32Array(nt * 2);
  const adjTube = new Int32Array(nt * 2);
  const fill = adjOff.slice();
  for (let k = 0; k < nt; k++) {
    const a = tubeU[k];
    const b = tubeV[k];
    let s1 = fill[a]++;
    adjTo[s1] = b;
    adjTube[s1] = k;
    let s2 = fill[b]++;
    adjTo[s2] = a;
    adjTube[s2] = k;
  }

  // PCG work buffers.
  const p = new Float64Array(nc);
  const r = new Float64Array(nc);
  const z = new Float64Array(nc);
  const dVec = new Float64Array(nc);
  const ap = new Float64Array(nc);
  const diag = new Float64Array(nc);
  const cond = new Float64Array(nt);

  // Warm-start pressure linearly along ds/(ds+dt) so the first PCG solve converges fast.
  for (let i = 0; i < nc; i++) {
    if (i === tLoc) p[i] = 0;
    else {
      const v = globalOf[i];
      p[i] = dtDist[v] / Math.max(1e-6, ds[v] + dtDist[v]);
    }
  }

  const mulLap = (x: Float64Array, out: Float64Array) => {
    for (let i = 0; i < nc; i++) {
      if (i === tLoc) {
        out[i] = 0;
        continue;
      }
      let sum = diag[i] * x[i];
      for (let a = adjOff[i]; a < adjOff[i + 1]; a++) {
        sum -= cond[adjTube[a]] * x[adjTo[a]];
      }
      out[i] = sum;
    }
  };

  const solvePressures = (maxIter: number) => {
    for (let k = 0; k < nt; k++) cond[k] = tubeD[k] / tubeL[k];
    for (let i = 0; i < nc; i++) {
      let sDiag = 0;
      for (let a = adjOff[i]; a < adjOff[i + 1]; a++) sDiag += cond[adjTube[a]];
      diag[i] = sDiag > 1e-12 ? sDiag : 1;
    }
    p[tLoc] = 0;
    mulLap(p, ap);
    let rz = 0;
    for (let i = 0; i < nc; i++) {
      if (i === tLoc) {
        r[i] = 0;
        z[i] = 0;
        dVec[i] = 0;
        continue;
      }
      const bi = i === sLoc ? 1.0 : 0.0;
      r[i] = bi - ap[i];
      z[i] = r[i] / diag[i];
      dVec[i] = z[i];
      rz += r[i] * z[i];
    }
    const tol = 1e-7;
    for (let it = 0; it < maxIter; it++) {
      if (rz < tol * tol) break;
      mulLap(dVec, ap);
      let dAp = 0;
      for (let i = 0; i < nc; i++) dAp += dVec[i] * ap[i];
      if (dAp <= 1e-20) break;
      const alpha = rz / dAp;
      let rzNew = 0;
      for (let i = 0; i < nc; i++) {
        if (i === tLoc) continue;
        p[i] += alpha * dVec[i];
        r[i] -= alpha * ap[i];
        z[i] = r[i] / diag[i];
        rzNew += r[i] * z[i];
      }
      if (rzNew < tol * tol) break;
      const beta = rzNew / rz;
      for (let i = 0; i < nc; i++) dVec[i] = z[i] + beta * dVec[i];
      rz = rzNew;
    }
  };

  const edgeIds = Uint32Array.from(dirEdges);
  const edgeCond = () => {
    let maxD = 0;
    for (let k = 0; k < nt; k++) if (tubeD[k] > maxD) maxD = tubeD[k];
    const inv = maxD > 0 ? 1 / maxD : 0;
    const out = new Float32Array(dirEdges.length);
    for (let i = 0; i < dirEdges.length; i++) out[i] = Math.sqrt(Math.max(0, tubeD[dirTube[i]] * inv));
    return out;
  };

  const snapMs = opts.snapshotMs ?? 90;
  let lastSnap = performance.now();

  for (let step = 1; step <= steps; step++) {
    solvePressures(step === 1 ? 500 : 160);
    for (let k = 0; k < nt; k++) {
      const q = Math.abs((tubeD[k] / tubeL[k]) * (p[tubeU[k]] - p[tubeV[k]])) * 2.5;
      const qMu = Math.pow(q, mu);
      const f = (2 * qMu) / (1 + qMu);
      let nextD = tubeD[k] + dt * (f - gamma * tubeD[k]);
      if (nextD < dMin) nextD = dMin;
      else if (nextD > 4) nextD = 4;
      tubeD[k] = nextD;
    }
    if (opts.onSnapshot && (step === 1 || step === steps || performance.now() - lastSnap >= snapMs)) {
      lastSnap = performance.now();
      opts.onSnapshot({ step, totalSteps: steps, edges: edgeIds, conductivity: edgeCond() });
    }
  }

  const finalCond = edgeCond();
  let survivingTubes = 0;
  let maxD = 0;
  for (let k = 0; k < nt; k++) if (tubeD[k] > maxD) maxD = tubeD[k];
  for (let k = 0; k < nt; k++) if (maxD > 0 && tubeD[k] / maxD >= 0.05) survivingTubes++;

  // Extract a valid directed drivable spine on g following the highest-conductivity tubes.
  const effDist = new Float64Array(nc).fill(Infinity);
  const realDist = new Float64Array(nc).fill(Infinity);
  const prevNode = new Int32Array(nc).fill(-1);
  const heap = new MinHeap(nc);
  effDist[sLoc] = 0;
  realDist[sLoc] = 0;
  heap.decrease(sLoc, 0);

  // Build directed corridor adjacency for spine extraction.
  const dOff = new Uint32Array(nc + 1);
  for (let i = 0; i < dirEdges.length; i++) dOff[localOf[g.fwdTail[dirEdges[i]]] + 1]++;
  for (let i = 0; i < nc; i++) dOff[i + 1] += dOff[i];
  const dTo = new Int32Array(dirEdges.length);
  const dW = new Float64Array(dirEdges.length);
  const dEff = new Float64Array(dirEdges.length);
  const dFill = dOff.slice();
  for (let i = 0; i < dirEdges.length; i++) {
    const e = dirEdges[i];
    const u = localOf[g.fwdTail[e]];
    const v = localOf[g.fwdTo[e]];
    const slot = dFill[u]++;
    dTo[slot] = v;
    dW[slot] = g.fwdW[e];
    const cNorm = finalCond[i];
    dEff[slot] = g.fwdW[e] / (cNorm * cNorm + 1e-4);
  }

  while (heap.size > 0) {
    const u = heap.pop();
    if (u === tLoc) break;
    const du = effDist[u];
    for (let a = dOff[u]; a < dOff[u + 1]; a++) {
      const v = dTo[a];
      const nd = du + dEff[a];
      if (nd < effDist[v]) {
        effDist[v] = nd;
        realDist[v] = realDist[u] + dW[a];
        prevNode[v] = u;
        heap.decrease(v, nd);
      }
    }
  }

  const path: number[] = [];
  if (prevNode[tLoc] >= 0) {
    for (let cur = tLoc; cur >= 0; cur = prevNode[cur]) path.push(globalOf[cur]);
    path.reverse();
  }
  const pathCost = realDist[tLoc];

  return {
    ok: path.length > 0,
    note: path.length > 0 ? "" : "No directed spine found.",
    dStar,
    corridorNodes: nc,
    corridorEdges: dirEdges.length,
    tubes: nt,
    steps,
    edges: edgeIds,
    conductivity: finalCond,
    survivingTubes,
    path,
    pathCost,
    stretch: path.length > 0 ? pathCost / dStar : NaN,
    timeMs: performance.now() - t0,
  };
}
