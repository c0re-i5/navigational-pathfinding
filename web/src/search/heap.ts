/** Binary heap with decrease-key. At most one entry per node. */
export class MinHeap {
  private readonly heap: Int32Array;
  private readonly pos: Int32Array;
  private readonly key: Float64Array;
  size = 0;

  constructor(n: number) {
    this.heap = new Int32Array(n);
    this.pos = new Int32Array(n);
    this.pos.fill(-1);
    this.key = new Float64Array(n);
  }

  peek(): number {
    return this.size === 0 ? Infinity : this.key[this.heap[0]];
  }

  decrease(node: number, k: number): void {
    const p = this.pos[node];
    if (p === -1) {
      const i = this.size++;
      this.heap[i] = node;
      this.pos[node] = i;
      this.key[node] = k;
      this.up(i);
    } else if (k < this.key[node]) {
      this.key[node] = k;
      this.up(p);
    }
  }

  pop(): number {
    const node = this.heap[0];
    const last = --this.size;
    this.pos[node] = -1;
    if (last > 0) {
      const moved = this.heap[last];
      this.heap[0] = moved;
      this.pos[moved] = 0;
      this.down(0);
    }
    return node;
  }

  private up(i: number): void {
    const heap = this.heap;
    const pos = this.pos;
    const key = this.key;
    const node = heap[i];
    const k = key[node];
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pn = heap[parent];
      if (key[pn] <= k) break;
      heap[i] = pn;
      pos[pn] = i;
      i = parent;
    }
    heap[i] = node;
    pos[node] = i;
  }

  private down(i: number): void {
    const heap = this.heap;
    const pos = this.pos;
    const key = this.key;
    const n = this.size;
    const node = heap[i];
    const k = key[node];
    while (true) {
      const l = i * 2 + 1;
      if (l >= n) break;
      const r = l + 1;
      let best = l;
      if (r < n && key[heap[r]] < key[heap[l]]) best = r;
      const bn = heap[best];
      if (key[bn] >= k) break;
      heap[i] = bn;
      pos[bn] = i;
      i = best;
    }
    heap[i] = node;
    pos[node] = i;
  }
}
