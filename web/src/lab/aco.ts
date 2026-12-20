import { havNodes, type CsrGraph } from "../graph/types.ts";
import { loopErase, rng, sssp } from "./sssp.ts";

/**
 * Ant Colony Optimization (Max-Min Ant System, Stützle & Hoos 2000) on the directed ρ-corridor.
 *
 * Heuristic: each ant moves from s toward t choosing outgoing corridor edges with probability
 * proportional to tau_e^alpha * eta_e^beta, where eta_e uses local geometric progress toward t
 * (haversine decrease plus edge length) without peeking at Dijkstra distances. Loop erasure
 * removes cycles from each ant's walk. After each wave, pheromones evaporate by (1 - evap) and
 * the iteration-best and global-best ants reinforce their trails clamped to [tauMin, tauMax].
 */

export interface AcoOptions {
  rho?: number;
  iterations?: number;
  ants?: number;
  alpha?: number;
  beta?: number;
  evap?: number;
  seed?: number;
  blocked?: Uint8Array | null;
  onSnapshot?: (snap: AcoSnapshot) => void;
  snapshotMs?: number;
}

export interface AcoSnapshot {
  iteration: number;
  totalIterations: number;
  edges: Uint32Array;
  /** Normalised pheromone intensity 0..1 per corridor edge. */
  pheromone: Float32Array;
  bestCost: number;
  bestPath: number[];
}

export interface AcoResult {
  ok: boolean;
  note: string;
  dStar: number;
  corridorNodes: number;
  corridorEdges: number;
  iterations: number;
  antsPerIter: number;
  antsReached: number;
  edges: Uint32Array;
  pheromone: Float32Array;
  bestPath: number[];
  bestCost: number;
  stretch: number;
  timeMs: number;
}

export function acoRoute(g: CsrGraph, s: number, t: number, opts: AcoOptions = {}): AcoResult {
  const t0 = performance.now();
  const rho = opts.rho ?? 1.4;
  const iterations = opts.iterations ?? 40;
  const ants = opts.ants ?? 28;
  const alpha = opts.alpha ?? 1.2;
  const beta = opts.beta ?? 2.4;
  const evap = opts.evap ?? 0.18;
  const blocked = opts.blocked ?? null;
  const rand = rng(opts.seed ?? 42);

  const empty = (note: string): AcoResult => ({
    ok: false,
    note,
    dStar: Infinity,
    corridorNodes: 0,
    corridorEdges: 0,
    iterations: 0,
    antsPerIter: ants,
    antsReached: 0,
    edges: new Uint32Array(),
    pheromone: new Float32Array(),
    bestPath: [],
    bestCost: Infinity,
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

  // Build local directed CSR of corridor edges.
  const outDeg = new Uint32Array(nc);
  let m = 0;
  for (let i = 0; i < nc; i++) {
    const u = globalOf[i];
    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const j = localOf[g.fwdTo[e]];
      if (j < 0 || j === i) continue;
      outDeg[i]++;
      m++;
    }
  }
  if (m === 0) return empty("No corridor edges.");

  const cOff = new Uint32Array(nc + 1);
  for (let i = 0; i < nc; i++) cOff[i + 1] = cOff[i] + outDeg[i];
  const cTo = new Int32Array(m);
  const cW = new Float64Array(m);
  const cOrig = new Uint32Array(m);
  const cEta = new Float64Array(m);

  const havToT = new Float64Array(nc);
  for (let i = 0; i < nc; i++) havToT[i] = havNodes(g, globalOf[i], t);

  let cursor = 0;
  for (let i = 0; i < nc; i++) {
    const u = globalOf[i];
    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const j = localOf[g.fwdTo[e]];
      if (j < 0 || j === i) continue;
      const w = Math.max(0.5, g.fwdW[e]);
      cTo[cursor] = j;
      cW[cursor] = w;
      cOrig[cursor] = e;
      // Local geometric heuristic: prefers shorter steps that reduce straight-line distance to goal.
      const detour = Math.max(0.5, w + 0.85 * (havToT[j] - havToT[i]));
      cEta[cursor] = Math.pow(1 / detour, beta);
      cursor++;
    }
  }

  const tauMin = 0.05;
  const tauMax = 8.0;
  const tau = new Float64Array(m).fill(1.0);
  const visited = new Int32Array(nc);
  let visitStamp = 0;

  let globalBestPath: number[] = [];
  let globalBestEdges: number[] = [];
  let globalBestCost = Infinity;
  let antsReached = 0;

  const maxSteps = Math.min(nc * 3, Math.max(400, Math.round(nc * 1.5)));
  const snapMs = opts.snapshotMs ?? 90;
  let lastSnap = performance.now();

  const normPheromone = (): Float32Array => {
    let mx = tauMin;
    for (let i = 0; i < m; i++) if (tau[i] > mx) mx = tau[i];
    const span = Math.max(1e-6, mx - tauMin);
    const out = new Float32Array(m);
    for (let i = 0; i < m; i++) out[i] = Math.max(0, (tau[i] - tauMin) / span);
    return out;
  };

  for (let it = 1; it <= iterations; it++) {
    let iterBestEdges: number[] = [];
    let iterBestCost = Infinity;

    for (let a = 0; a < ants; a++) {
      visitStamp++;
      let cur = sLoc;
      let prev = -1;
      visited[cur] = visitStamp;
      const walkNodes = [cur];

      for (let step = 0; step < maxSteps && cur !== tLoc; step++) {
        const startE = cOff[cur];
        const endE = cOff[cur + 1];
        if (startE === endE) break;

        // Prefer unvisited neighbors; if all visited, prefer non-backtracking edges.
        let sumUnvis = 0;
        let sumNoBack = 0;
        let sumAll = 0;
        for (let e = startE; e < endE; e++) {
          const wgt = Math.pow(tau[e], alpha) * cEta[e];
          sumAll += wgt;
          if (cTo[e] !== prev) sumNoBack += wgt;
          if (visited[cTo[e]] !== visitStamp) sumUnvis += wgt;
        }
        const mode = sumUnvis > 0 ? 0 : sumNoBack > 0 ? 1 : 2;
        const total = mode === 0 ? sumUnvis : mode === 1 ? sumNoBack : sumAll;
        let pick = rand() * total;
        let chosen = startE;
        for (let e = startE; e < endE; e++) {
          if (mode === 0 && visited[cTo[e]] === visitStamp) continue;
          if (mode === 1 && cTo[e] === prev) continue;
          pick -= Math.pow(tau[e], alpha) * cEta[e];
          chosen = e;
          if (pick <= 0) break;
        }
        prev = cur;
        cur = cTo[chosen];
        visited[cur] = visitStamp;
        walkNodes.push(cur);
      }

      if (cur !== tLoc) continue;
      antsReached++;
      const simple = loopErase(walkNodes);
      // Reconstruct exact edges and cost along the loop-erased simple path.
      let cost = 0;
      const edgesUsed: number[] = [];
      let valid = true;
      for (let i = 0; i + 1 < simple.length; i++) {
        const u = simple[i];
        const v = simple[i + 1];
        let bestE = -1;
        for (let e = cOff[u]; e < cOff[u + 1]; e++) {
          if (cTo[e] === v && (bestE < 0 || cW[e] < cW[bestE])) bestE = e;
        }
        if (bestE < 0) {
          valid = false;
          break;
        }
        edgesUsed.push(bestE);
        cost += cW[bestE];
      }
      if (!valid) continue;
      if (cost < iterBestCost) {
        iterBestCost = cost;
        iterBestEdges = edgesUsed;
      }
      if (cost < globalBestCost) {
        globalBestCost = cost;
        globalBestEdges = edgesUsed;
        globalBestPath = simple;
      }
    }

    // Evaporate pheromones.
    const keep = 1 - evap;
    for (let e = 0; e < m; e++) {
      const nv = tau[e] * keep;
      tau[e] = nv < tauMin ? tauMin : nv;
    }

    // Reinforce iteration-best and global-best trails.
    if (iterBestEdges.length > 0) {
      const delta = (dStar / iterBestCost) * 1.4;
      for (let i = 0; i < iterBestEdges.length; i++) {
        const e = iterBestEdges[i];
        tau[e] = Math.min(tauMax, tau[e] + delta);
      }
    }
    if (globalBestEdges.length > 0) {
      const delta = (dStar / globalBestCost) * 1.8;
      for (let i = 0; i < globalBestEdges.length; i++) {
        const e = globalBestEdges[i];
        tau[e] = Math.min(tauMax, tau[e] + delta);
      }
    }

    if (opts.onSnapshot && (it === 1 || it === iterations || performance.now() - lastSnap >= snapMs)) {
      lastSnap = performance.now();
      opts.onSnapshot({
        iteration: it,
        totalIterations: iterations,
        edges: cOrig,
        pheromone: normPheromone(),
        bestCost: globalBestCost,
        bestPath: globalBestPath.map((x) => globalOf[x]),
      });
    }
  }

  const finalPath = globalBestPath.map((x) => globalOf[x]);
  return {
    ok: finalPath.length > 0,
    note: finalPath.length > 0 ? "" : "Ants did not reach the goal within the step limit.",
    dStar,
    corridorNodes: nc,
    corridorEdges: m,
    iterations,
    antsPerIter: ants,
    antsReached,
    edges: cOrig,
    pheromone: normPheromone(),
    bestPath: finalPath,
    bestCost: globalBestCost,
    stretch: finalPath.length > 0 ? globalBestCost / dStar : NaN,
    timeMs: performance.now() - t0,
  };
}
