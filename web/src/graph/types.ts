import { haversine } from "./haversine.ts";

/**
 * Directed road graph in compressed sparse row form.
 * `fwd*` is the drivable graph. `rev*` is its transpose, used by backward search
 * so one-way streets are not driven the wrong way.
 * `via` is empty on the road graph. Chain contraction stores shortcut interiors there.
 */
export interface CsrGraph {
  n: number;
  lat: Float64Array;
  lng: Float64Array;
  segCount: number;
  fwdOff: Uint32Array;
  fwdTo: Uint32Array;
  fwdW: Float64Array;
  fwdTail: Uint32Array;
  fwdSeg: Uint32Array;
  revOff: Uint32Array;
  revTo: Uint32Array;
  revW: Float64Array;
  revSeg: Uint32Array;
  /** Forward-edge index represented by each reverse entry. */
  revFwd: Uint32Array;
  viaOff: Uint32Array;
  via: Uint32Array;
}

export interface TmpEdge {
  tail: number;
  head: number;
  w: number;
  seg: number;
  via?: number[];
}

export function havNodes(g: CsrGraph, a: number, b: number): number {
  return haversine(g.lat[a], g.lng[a], g.lat[b], g.lng[b]);
}

export function compileGraph(lat: Float64Array, lng: Float64Array, edges: TmpEdge[], segCount: number): CsrGraph {
  const n = lat.length;
  const buckets: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < edges.length; i++) buckets[edges[i].tail].push(i);

  const m = edges.length;
  const fwdOff = new Uint32Array(n + 1);
  for (let u = 0; u < n; u++) fwdOff[u + 1] = fwdOff[u] + buckets[u].length;

  const fwdTo = new Uint32Array(m);
  const fwdW = new Float64Array(m);
  const fwdTail = new Uint32Array(m);
  const fwdSeg = new Uint32Array(m);
  let viaCount = 0;
  for (const e of edges) viaCount += e.via?.length ?? 0;
  const viaOff = new Uint32Array(m + 1);
  const via = new Uint32Array(viaCount);

  const revCount = new Uint32Array(n);
  let cursor = 0;
  let viaCursor = 0;
  for (let u = 0; u < n; u++) {
    for (const ei of buckets[u]) {
      const e = edges[ei];
      fwdTo[cursor] = e.head;
      fwdW[cursor] = e.w;
      fwdTail[cursor] = e.tail;
      fwdSeg[cursor] = e.seg;
      const vias = e.via;
      if (vias) {
        via.set(vias, viaCursor);
        viaCursor += vias.length;
      }
      viaOff[cursor + 1] = viaCursor;
      revCount[e.head]++;
      cursor++;
    }
  }

  const revOff = new Uint32Array(n + 1);
  for (let u = 0; u < n; u++) revOff[u + 1] = revOff[u] + revCount[u];
  const revTo = new Uint32Array(m);
  const revW = new Float64Array(m);
  const revSeg = new Uint32Array(m);
  const revFwd = new Uint32Array(m);
  const revFill = revOff.slice();
  for (let e = 0; e < m; e++) {
    const head = fwdTo[e];
    const slot = revFill[head]++;
    revTo[slot] = fwdTail[e];
    revW[slot] = fwdW[e];
    revSeg[slot] = fwdSeg[e];
    revFwd[slot] = e;
  }

  return {
    n,
    lat,
    lng,
    segCount,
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
    viaOff,
    via,
  };
}
