import type { CsrGraph } from "../graph/types.ts";
import { MinHeap } from "../search/heap.ts";

/**
 * Exact Arc Flags (Lauther 2004; Möhring et al. 2007) with 16-cell k-d spatial partitioning.
 *
 * Partition: splits nodes into K = 16 balanced spatial cells by alternating median latitude
 * and longitude cuts.
 *
 * Preprocessing (100% exact):
 *   1. Contract intra-region degree-2 chains into core edges (never contracting any node that
 *      has an incident edge crossing a region boundary, so every chain stays inside one cell).
 *   2. Mark every internal edge of region r with bit r.
 *   3. For each region r and each boundary node b in r (a node with an incoming unblocked edge
 *      from outside r), run a backward Dijkstra on the core from b and set bit r on every
 *      shortest-path tree edge leading into b.
 *   4. Propagate each core edge's 16-bit mask back to every original directed edge along its chain.
 *
 * Query: standard Dijkstra (or A*) that skips any edge with (flags[e] & (1 << region[goal])) === 0.
 * Guaranteed optimal on directed graphs with non-negative weights.
 */

export const ARC_FLAG_REGIONS = 16;

export type RegionBox = [south: number, west: number, north: number, east: number];

export interface ArcFlagsIndex {
  regions: number;
  /** Cell id 0..15 for each node in g. */
  region: Uint8Array;
  /** Bounding box [south, west, north, east] for each cell. */
  boxes: RegionBox[];
  /** 16-bit mask per forward edge of g. */
  flags: Uint16Array;
  boundaryTotal: number;
  coreNodes: number;
  buildMs: number;
}

export interface ArcFlagsProgress {
  doneRegions: number;
  totalRegions: number;
  doneBoundary: number;
  totalBoundary: number;
  boxes: RegionBox[];
}

export interface ArcFlagsHooks {
  onProgress?: (p: ArcFlagsProgress) => void;
  everyMs?: number;
}

function partitionKd(g: CsrGraph, depth = 4): { region: Uint8Array; boxes: RegionBox[] } {
  const n = g.n;
  const k = 1 << depth;
  const region = new Uint8Array(n);
  const boxes: RegionBox[] = Array.from({ length: k }, () => [Infinity, Infinity, -Infinity, -Infinity]);
  if (n === 0) return { region, boxes };

  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;

  const split = (lo: number, hi: number, level: number, cellId: number): void => {
    if (level === depth || hi - lo <= 1) {
      const id = cellId << (depth - level);
      let s = Infinity;
      let w = Infinity;
      let nn = -Infinity;
      let e = -Infinity;
      for (let i = lo; i < hi; i++) {
        const u = order[i];
        region[u] = id;
        const la = g.lat[u];
        const ln = g.lng[u];
        if (la < s) s = la;
        if (la > nn) nn = la;
        if (ln < w) w = ln;
        if (ln > e) e = ln;
      }
      boxes[id] = [s, w, nn, e];
      return;
    }
    const coord = level % 2 === 0 ? g.lat : g.lng;
    const slice = order.subarray(lo, hi);
    slice.sort((a, b) => coord[a] - coord[b]);
    const mid = (lo + hi) >> 1;
    split(lo, mid, level + 1, cellId * 2);
    split(mid, hi, level + 1, cellId * 2 + 1);
  };

  split(0, n, 0, 0);
  return { region, boxes };
}

/**
 * Builds an intra-region contracted core: any node that is a region boundary, or whose
 * undirected neighbor set (over unblocked edges) does not have size 2, stays in the core.
 * Degree-2 interior chains strictly inside a single region are collapsed into core edges,
 * recording which original forward edges belong to each core edge.
 */
interface CoreGraph {
  n: number;
  origToCore: Int32Array;
  coreToOrig: Int32Array;
  coreRegion: Uint8Array;
  revOff: Uint32Array;
  revTo: Uint32Array;
  revW: Float64Array;
  revCoreEdge: Uint32Array;
  coreEdgeCount: number;
  /** Original forward edge indices belonging to each core edge. */
  edgeOrigOff: Uint32Array;
  edgeOrig: Uint32Array;
}

function buildIntraRegionCore(g: CsrGraph, region: Uint8Array, blocked: Uint8Array | null): CoreGraph {
  const n = g.n;
  const keep = new Uint8Array(n);
  const nbrA = new Int32Array(n).fill(-1);
  const nbrB = new Int32Array(n).fill(-1);

  const noteNbr = (u: number, v: number) => {
    if (u === v) {
      keep[u] = 1;
      return;
    }
    if (region[u] !== region[v]) {
      keep[u] = 1;
      keep[v] = 1;
      return;
    }
    if (nbrA[u] === v || nbrB[u] === v) return;
    if (nbrA[u] === -1) nbrA[u] = v;
    else if (nbrB[u] === -1) nbrB[u] = v;
    else keep[u] = 1;
  };

  for (let u = 0; u < n; u++) {
    for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const v = g.fwdTo[e];
      noteNbr(u, v);
      noteNbr(v, u);
    }
  }

  for (let u = 0; u < n; u++) {
    if (nbrA[u] === -1 || nbrB[u] === -1) keep[u] = 1;
  }

  const origToCore = new Int32Array(n).fill(-1);
  let coreN = 0;
  for (let u = 0; u < n; u++) if (keep[u]) origToCore[u] = coreN++;
  const coreToOrig = new Int32Array(coreN);
  const coreRegion = new Uint8Array(coreN);
  for (let u = 0; u < n; u++) {
    const c = origToCore[u];
    if (c >= 0) {
      coreToOrig[c] = u;
      coreRegion[c] = region[u];
    }
  }

  // Trace each outgoing directed edge from a kept node until it hits the next kept node.
  const cTail: number[] = [];
  const cHead: number[] = [];
  const cW: number[] = [];
  const edgeOrigOffArr: number[] = [0];
  const edgeOrigArr: number[] = [];

  for (let cu = 0; cu < coreN; cu++) {
    const startU = coreToOrig[cu];
    for (let e0 = g.fwdOff[startU]; e0 < g.fwdOff[startU + 1]; e0++) {
      if (blocked && blocked[g.fwdSeg[e0]]) continue;
      let prev = startU;
      let cur = g.fwdTo[e0];
      let wSum = g.fwdW[e0];
      const chainEdges = [e0];
      let ok = true;
      while (origToCore[cur] === -1) {
        // Interior degree-2 node: follow the single unblocked outgoing edge not going back to prev.
        let nextE = -1;
        let nextV = -1;
        for (let e = g.fwdOff[cur]; e < g.fwdOff[cur + 1]; e++) {
          if (blocked && blocked[g.fwdSeg[e]]) continue;
          const v = g.fwdTo[e];
          if (v === prev) continue;
          if (nextE < 0 || g.fwdW[e] < g.fwdW[nextE]) {
            nextE = e;
            nextV = v;
          }
        }
        if (nextE < 0 || chainEdges.length > n) {
          ok = false;
          break;
        }
        chainEdges.push(nextE);
        wSum += g.fwdW[nextE];
        prev = cur;
        cur = nextV;
      }
      if (!ok) continue;
      const cv = origToCore[cur];
      cTail.push(cu);
      cHead.push(cv);
      cW.push(wSum);
      for (let i = 0; i < chainEdges.length; i++) edgeOrigArr.push(chainEdges[i]);
      edgeOrigOffArr.push(edgeOrigArr.length);
    }
  }

  const m = cTail.length;
  const revCount = new Uint32Array(coreN);
  for (let i = 0; i < m; i++) revCount[cHead[i]]++;
  const revOff = new Uint32Array(coreN + 1);
  for (let i = 0; i < coreN; i++) revOff[i + 1] = revOff[i] + revCount[i];
  const revTo = new Uint32Array(m);
  const revW = new Float64Array(m);
  const revCoreEdge = new Uint32Array(m);
  const fill = revOff.slice();
  for (let i = 0; i < m; i++) {
    const slot = fill[cHead[i]]++;
    revTo[slot] = cTail[i];
    revW[slot] = cW[i];
    revCoreEdge[slot] = i;
  }

  return {
    n: coreN,
    origToCore,
    coreToOrig,
    coreRegion,
    revOff,
    revTo,
    revW,
    revCoreEdge,
    coreEdgeCount: m,
    edgeOrigOff: Uint32Array.from(edgeOrigOffArr),
    edgeOrig: Uint32Array.from(edgeOrigArr),
  };
}

export function buildArcFlags(g: CsrGraph, blocked: Uint8Array | null = null, hooks?: ArcFlagsHooks): ArcFlagsIndex {
  const t0 = performance.now();
  const { region, boxes } = partitionKd(g, 4);
  const m = g.fwdTo.length;
  const flags = new Uint16Array(m);

  // Mark all internal edges of each region r.
  for (let e = 0; e < m; e++) {
    if (blocked && blocked[g.fwdSeg[e]]) continue;
    const ru = region[g.fwdTail[e]];
    const rv = region[g.fwdTo[e]];
    if (ru === rv) flags[e] |= 1 << ru;
  }

  const core = buildIntraRegionCore(g, region, blocked);
  const coreFlags = new Uint16Array(core.coreEdgeCount);

  // Collect boundary nodes in the core for each region r:
  // core node b in region r that has at least one incoming edge from a different region.
  const boundaries: number[][] = Array.from({ length: ARC_FLAG_REGIONS }, () => []);
  let boundaryTotal = 0;
  for (let b = 0; b < core.n; b++) {
    const r = core.coreRegion[b];
    let isBoundary = false;
    for (let k = core.revOff[b]; k < core.revOff[b + 1]; k++) {
      if (core.coreRegion[core.revTo[k]] !== r) {
        isBoundary = true;
        break;
      }
    }
    if (isBoundary) {
      boundaries[r].push(b);
      boundaryTotal++;
    }
  }

  // Reusable Dijkstra scratch buffers (stamp-based to avoid O(n) clears on small components).
  const dist = new Float64Array(core.n);
  const parentEdge = new Int32Array(core.n);
  const stamp = new Int32Array(core.n);
  const heap = new MinHeap(core.n);
  const touched: number[] = [];
  let runStamp = 0;

  const everyMs = hooks?.everyMs ?? 150;
  let lastEmit = performance.now();
  let doneBoundary = 0;

  for (let r = 0; r < ARC_FLAG_REGIONS; r++) {
    const bit = 1 << r;
    const bList = boundaries[r];
    for (let bi = 0; bi < bList.length; bi++) {
      const b = bList[bi];
      runStamp++;
      touched.length = 0;
      stamp[b] = runStamp;
      dist[b] = 0;
      parentEdge[b] = -1;
      heap.size = 0;
      heap.decrease(b, 0);

      while (heap.size > 0) {
        const u = heap.pop();
        const pe = parentEdge[u];
        if (pe >= 0) coreFlags[pe] |= bit;
        const du = dist[u];
        for (let k = core.revOff[u]; k < core.revOff[u + 1]; k++) {
          const v = core.revTo[k];
          const nd = du + core.revW[k];
          if (stamp[v] !== runStamp) {
            stamp[v] = runStamp;
            dist[v] = nd;
            parentEdge[v] = core.revCoreEdge[k];
            heap.decrease(v, nd);
          } else if (nd < dist[v]) {
            dist[v] = nd;
            parentEdge[v] = core.revCoreEdge[k];
            heap.decrease(v, nd);
          }
        }
      }

      doneBoundary++;
      if (hooks?.onProgress && performance.now() - lastEmit >= everyMs) {
        lastEmit = performance.now();
        hooks.onProgress({
          doneRegions: r,
          totalRegions: ARC_FLAG_REGIONS,
          doneBoundary,
          totalBoundary: boundaryTotal,
          boxes,
        });
      }
    }

    if (hooks?.onProgress) {
      lastEmit = performance.now();
      hooks.onProgress({
        doneRegions: r + 1,
        totalRegions: ARC_FLAG_REGIONS,
        doneBoundary,
        totalBoundary: boundaryTotal,
        boxes,
      });
    }
  }

  // Propagate core edge masks: the entry edge leaving a junction gets the exact core mask,
  // while interior edges of a degree-2 chain stay open so a search starting mid-chain can
  // reach the chain's exit junction before pruning takes effect.
  for (let ce = 0; ce < core.coreEdgeCount; ce++) {
    const startK = core.edgeOrigOff[ce];
    const endK = core.edgeOrigOff[ce + 1];
    if (startK >= endK) continue;
    flags[core.edgeOrig[startK]] |= coreFlags[ce];
    for (let k = startK + 1; k < endK; k++) {
      flags[core.edgeOrig[k]] = 0xffff;
    }
  }

  return {
    regions: ARC_FLAG_REGIONS,
    region,
    boxes,
    flags,
    boundaryTotal,
    coreNodes: core.n,
    buildMs: performance.now() - t0,
  };
}
