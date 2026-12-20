import { havNodes, type CsrGraph } from "../graph/types.ts";

/**
 * Exact directed D* Lite (Koenig & Likhachev, AAAI 2002).
 *
 * Searches backward from goal to start with one-step lookahead rhs[u] and consistent
 * haversine heuristic h(start, u). When road segments are closed or reopened on the same
 * (graph, start, goal), applyBlocked() updates only the affected vertices and compute()
 * repairs the shortest path locally instead of restarting from scratch.
 */

function keyLess(a1: number, a2: number, b1: number, b2: number): boolean {
  return a1 < b1 || (a1 === b1 && a2 < b2);
}

class DStarHeap {
  private readonly heap: Int32Array;
  private readonly pos: Int32Array;
  private readonly k1: Float64Array;
  private readonly k2: Float64Array;
  size = 0;

  constructor(n: number) {
    this.heap = new Int32Array(n);
    this.pos = new Int32Array(n);
    this.pos.fill(-1);
    this.k1 = new Float64Array(n);
    this.k2 = new Float64Array(n);
  }

  contains(u: number): boolean {
    return this.pos[u] !== -1;
  }

  topK1(): number {
    return this.size === 0 ? Infinity : this.k1[this.heap[0]];
  }

  topK2(): number {
    return this.size === 0 ? Infinity : this.k2[this.heap[0]];
  }

  insertOrUpdate(u: number, a: number, b: number): void {
    const p = this.pos[u];
    this.k1[u] = a;
    this.k2[u] = b;
    if (p === -1) {
      const i = this.size++;
      this.heap[i] = u;
      this.pos[u] = i;
      this.up(i);
    } else {
      this.up(p);
      this.down(this.pos[u]);
    }
  }

  remove(u: number): void {
    const p = this.pos[u];
    if (p === -1) return;
    const last = --this.size;
    this.pos[u] = -1;
    if (p < last) {
      const moved = this.heap[last];
      this.heap[p] = moved;
      this.pos[moved] = p;
      this.up(p);
      this.down(this.pos[moved]);
    }
  }

  pop(): number {
    const u = this.heap[0];
    const last = --this.size;
    this.pos[u] = -1;
    if (last > 0) {
      const moved = this.heap[last];
      this.heap[0] = moved;
      this.pos[moved] = 0;
      this.down(0);
    }
    return u;
  }

  private up(i: number): void {
    const h = this.heap;
    const pos = this.pos;
    const k1 = this.k1;
    const k2 = this.k2;
    const u = h[i];
    const a = k1[u];
    const b = k2[u];
    while (i > 0) {
      const p = (i - 1) >> 1;
      const pu = h[p];
      if (!keyLess(a, b, k1[pu], k2[pu])) break;
      h[i] = pu;
      pos[pu] = i;
      i = p;
    }
    h[i] = u;
    pos[u] = i;
  }

  private down(i: number): void {
    const h = this.heap;
    const pos = this.pos;
    const k1 = this.k1;
    const k2 = this.k2;
    const u = h[i];
    const a = k1[u];
    const b = k2[u];
    const n = this.size;
    while (true) {
      const l = i * 2 + 1;
      if (l >= n) break;
      let best = l;
      const r = l + 1;
      if (r < n && keyLess(k1[h[r]], k2[h[r]], k1[h[l]], k2[h[l]])) best = r;
      const bu = h[best];
      if (!keyLess(k1[bu], k2[bu], a, b)) break;
      h[i] = bu;
      pos[bu] = i;
      i = best;
    }
    h[i] = u;
    pos[u] = i;
  }
}

export interface DStarRunResult {
  found: boolean;
  path: number[];
  explored: number;
  order: number[];
  parent: number[];
  side: number[];
  repaired: boolean;
  changedSegs: number;
  note: string;
}

export class DStarLite {
  readonly g: CsrGraph;
  readonly start: number;
  readonly goal: number;
  readonly blocked: Uint8Array;
  private readonly gVal: Float64Array;
  private readonly rhs: Float64Array;
  private readonly next: Int32Array;
  private readonly heap: DStarHeap;
  private km = 0;
  private hasRun = false;

  constructor(g: CsrGraph, start: number, goal: number, blocked: Uint8Array | null) {
    this.g = g;
    this.start = start;
    this.goal = goal;
    this.blocked = new Uint8Array(g.segCount);
    if (blocked) this.blocked.set(blocked.subarray(0, Math.min(blocked.length, g.segCount)));
    this.gVal = new Float64Array(g.n).fill(Infinity);
    this.rhs = new Float64Array(g.n).fill(Infinity);
    this.next = new Int32Array(g.n).fill(-1);
    this.heap = new DStarHeap(g.n);
    this.rhs[goal] = 0;
    this.heap.insertOrUpdate(goal, havNodes(g, start, goal), 0);
  }

  private calcK1(u: number): number {
    const m = this.gVal[u] < this.rhs[u] ? this.gVal[u] : this.rhs[u];
    return m === Infinity ? Infinity : m + havNodes(this.g, this.start, u) + this.km;
  }

  private calcK2(u: number): number {
    return this.gVal[u] < this.rhs[u] ? this.gVal[u] : this.rhs[u];
  }

  private updateVertex(u: number): void {
    const g = this.g;
    if (u !== this.goal) {
      let best = Infinity;
      let bestV = -1;
      for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
        if (this.blocked[g.fwdSeg[e]]) continue;
        const v = g.fwdTo[e];
        const gv = this.gVal[v];
        if (gv === Infinity) continue;
        const cand = g.fwdW[e] + gv;
        if (cand < best) {
          best = cand;
          bestV = v;
        }
      }
      this.rhs[u] = best;
      this.next[u] = bestV;
    }
    if (this.heap.contains(u)) this.heap.remove(u);
    if (this.gVal[u] !== this.rhs[u]) {
      this.heap.insertOrUpdate(u, this.calcK1(u), this.calcK2(u));
    }
  }

  /** Diffs blocked segments against the cached state. Returns count of changed segments. */
  diffBlocked(newBlocked: Uint8Array | null): number {
    const len = this.blocked.length;
    let changed = 0;
    for (let i = 0; i < len; i++) {
      const nv = newBlocked && i < newBlocked.length && newBlocked[i] ? 1 : 0;
      if (this.blocked[i] !== nv) changed++;
    }
    return changed;
  }

  /** Applies closure changes incrementally and updates only affected tail vertices. */
  applyBlocked(newBlocked: Uint8Array | null): { changed: number; closed: number; reopened: number } {
    const len = this.blocked.length;
    const changedSeg = new Uint8Array(len);
    let changed = 0;
    let closed = 0;
    let reopened = 0;
    for (let i = 0; i < len; i++) {
      const nv = newBlocked && i < newBlocked.length && newBlocked[i] ? 1 : 0;
      if (this.blocked[i] !== nv) {
        this.blocked[i] = nv;
        changedSeg[i] = 1;
        changed++;
        if (nv) closed++;
        else reopened++;
      }
    }
    if (changed === 0) return { changed: 0, closed: 0, reopened: 0 };

    const g = this.g;
    const touched = new Uint8Array(g.n);
    const list: number[] = [];
    for (let e = 0; e < g.fwdTo.length; e++) {
      if (!changedSeg[g.fwdSeg[e]]) continue;
      const u = g.fwdTail[e];
      if (!touched[u]) {
        touched[u] = 1;
        list.push(u);
      }
    }
    for (let i = 0; i < list.length; i++) this.updateVertex(list[i]);
    return { changed, closed, reopened };
  }

  /** Runs or repairs the shortest path and returns the trace of nodes processed in this pass. */
  compute(record: boolean, repaired = false, changedSegs = 0): DStarRunResult {
    const g = this.g;
    const order: number[] = [];
    const parent: number[] = [];
    const side: number[] = [];
    const seen = record ? new Uint8Array(g.n) : null;
    let explored = 0;

    while (this.heap.size > 0) {
      const sm = this.gVal[this.start] < this.rhs[this.start] ? this.gVal[this.start] : this.rhs[this.start];
      const sk1 = sm === Infinity ? Infinity : sm + this.km;
      const sk2 = sm;
      const tk1 = this.heap.topK1();
      const tk2 = this.heap.topK2();
      if (!keyLess(tk1, tk2, sk1, sk2) && this.rhs[this.start] === this.gVal[this.start]) break;

      const u = this.heap.pop();
      const nk1 = this.calcK1(u);
      const nk2 = this.calcK2(u);
      if (keyLess(tk1, tk2, nk1, nk2)) {
        this.heap.insertOrUpdate(u, nk1, nk2);
      } else if (this.gVal[u] > this.rhs[u]) {
        this.gVal[u] = this.rhs[u];
        explored++;
        if (record && (!seen || !seen[u])) {
          if (seen) seen[u] = 1;
          order.push(u);
          parent.push(u === this.goal ? -1 : this.next[u]);
          side.push(1);
        }
        for (let r = g.revOff[u]; r < g.revOff[u + 1]; r++) {
          if (this.blocked[g.revSeg[r]]) continue;
          this.updateVertex(g.revTo[r]);
        }
      } else {
        this.gVal[u] = Infinity;
        explored++;
        this.updateVertex(u);
        for (let r = g.revOff[u]; r < g.revOff[u + 1]; r++) {
          if (this.blocked[g.revSeg[r]]) continue;
          this.updateVertex(g.revTo[r]);
        }
      }
    }

    this.hasRun = true;
    const path = this.extractPath();
    const found = path.length > 0;
    const note = repaired
      ? `Incremental repair: ${explored} nodes after ${changedSegs} road change${changedSegs === 1 ? "" : "s"}`
      : "Initial backward search (cached for closure repairs)";
    return { found, path, explored, order, parent, side, repaired, changedSegs, note };
  }

  get ran(): boolean {
    return this.hasRun;
  }

  private extractPath(): number[] {
    if (this.gVal[this.start] === Infinity) return [];
    const g = this.g;
    const path = [this.start];
    let cur = this.start;
    for (let step = 0; step < g.n && cur !== this.goal; step++) {
      let bestV = -1;
      let bestCost = Infinity;
      for (let e = g.fwdOff[cur]; e < g.fwdOff[cur + 1]; e++) {
        if (this.blocked[g.fwdSeg[e]]) continue;
        const v = g.fwdTo[e];
        const gv = this.gVal[v];
        if (gv === Infinity) continue;
        const c = g.fwdW[e] + gv;
        if (c < bestCost) {
          bestCost = c;
          bestV = v;
        }
      }
      if (bestV < 0) return [];
      path.push(bestV);
      cur = bestV;
    }
    return cur === this.goal ? path : [];
  }
}
