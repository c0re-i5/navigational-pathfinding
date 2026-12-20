import { haversine } from "../graph/haversine.ts";
import type { CsrGraph } from "../graph/types.ts";
import { sssp } from "./sssp.ts";

/**
 * Shortest route in each topologically distinct class, around point obstacles.
 *
 * Topology. Put obstacle points o_1..o_m in the plane and treat each as a puncture. From each
 * o_k cast a ray due north. A walk's signature is the vector of signed crossings of those rays
 * (west→east +1, east→west −1). For two walks p, q with the same ends, the closed loop p·q⁻¹ has
 * winding number sig_k(p) − sig_k(q) around o_k. So equal signatures ⇔ the loop winds zero times
 * around every obstacle ⇔ p and q are homologous in the punctured plane. This is the
 * h-signature of Bhattacharya, Likhachev and Kumar (2012) for point obstacles. It is the abelian
 * (homology) shadow of homotopy: homotopic walks always share a signature; the converse can fail
 * only for walks that wind around two or more obstacles in a non-commuting order, which is not a
 * shape a shortest route takes. We say "homotopy class" in the UI and "homology signature" here.
 *
 * Overpasses and tunnels need no planarity: a route is a curve in the plane and crossings are
 * geometric, so a bridge over a road is fine.
 *
 * Search. A* on the product graph (node, signature). An edge changes the signature by its ray
 * crossings, costs its length, and the haversine heuristic stays consistent. Goal states are
 * settled in order of cost, so the k-th distinct signature settled at the goal is the exact
 * shortest walk in that class. Counts are kept in [−maxWinding, maxWinding]; a walk whose
 * shortest representative repeats a node (it loops around an obstacle) is reported as skipped,
 * not returned, so every returned route is a simple directed path.
 */
export interface Obstacle {
  lat: number;
  lng: number;
  source: "user" | "auto" | "closure";
  /** For auto obstacles: road-free area of the region in m². */
  area?: number;
}

export interface ClassRoute {
  path: number[];
  cost: number;
  signature: number[];
  stretch: number;
}

export interface HomotopyResult {
  ok: boolean;
  note: string;
  dStar: number;
  routes: ClassRoute[];
  obstacles: Obstacle[];
  skippedNonSimple: number;
  statesSettled: number;
  timeMs: number;
}

interface Plane {
  lat0: number;
  lng0: number;
  kx: number;
  ky: number;
}

function planeAround(g: CsrGraph, s: number, t: number): Plane {
  const lat0 = (g.lat[s] + g.lat[t]) / 2;
  const lng0 = (g.lng[s] + g.lng[t]) / 2;
  const R = 6371008.8;
  return { lat0, lng0, ky: (Math.PI / 180) * R, kx: (Math.PI / 180) * R * Math.cos((lat0 * Math.PI) / 180) };
}

/** Signed crossings of edge (a→b) with the northward ray from each obstacle, as a flat list [k, sign, ...]. */
function edgeCrossings(ax: number, ay: number, bx: number, by: number, ox: Float64Array, oy: Float64Array): number[] | null {
  let out: number[] | null = null;
  for (let k = 0; k < ox.length; k++) {
    const aLeft = ax < ox[k];
    const bLeft = bx < ox[k];
    if (aLeft === bLeft) continue;
    const y = ay + ((ox[k] - ax) / (bx - ax)) * (by - ay);
    if (y <= oy[k]) continue;
    (out ??= []).push(k, aLeft ? 1 : -1);
  }
  return out;
}

export interface CrossTable {
  /** Per forward edge: null or [k, sign, k, sign, ...]. */
  cross: (number[] | null)[];
  m: number;
}

export function crossTable(g: CsrGraph, s: number, t: number, obstacles: Obstacle[]): CrossTable {
  const P = planeAround(g, s, t);
  const ox = Float64Array.from(obstacles, (o) => (o.lng - P.lng0) * P.kx);
  const oy = Float64Array.from(obstacles, (o) => (o.lat - P.lat0) * P.ky);
  const cross: (number[] | null)[] = new Array(g.fwdTo.length).fill(null);
  if (obstacles.length) {
    for (let e = 0; e < g.fwdTo.length; e++) {
      const a = g.fwdTail[e];
      const b = g.fwdTo[e];
      cross[e] = edgeCrossings(
        (g.lng[a] - P.lng0) * P.kx, (g.lat[a] - P.lat0) * P.ky,
        (g.lng[b] - P.lng0) * P.kx, (g.lat[b] - P.lat0) * P.ky, ox, oy,
      );
    }
  }
  return { cross, m: obstacles.length };
}

/** Signature of a node path, using the cheapest unblocked edge for each step. */
export function pathSignature(g: CsrGraph, path: ArrayLike<number>, table: CrossTable, blocked: Uint8Array | null = null): number[] {
  const sig = new Array(table.m).fill(0);
  for (let i = 0; i + 1 < path.length; i++) {
    let best = -1;
    for (let e = g.fwdOff[path[i]]; e < g.fwdOff[path[i] + 1]; e++) {
      if (g.fwdTo[e] !== path[i + 1] || (blocked && blocked[g.fwdSeg[e]])) continue;
      if (best < 0 || g.fwdW[e] < g.fwdW[best]) best = e;
    }
    const c = best >= 0 ? table.cross[best] : null;
    if (c) for (let j = 0; j < c.length; j += 2) sig[c[j]] += c[j + 1];
  }
  return sig;
}

/** Lazy binary heap of (key, id) pairs; duplicates allowed, stale entries skipped by the caller. */
class PairHeap {
  keys: number[] = [];
  ids: number[] = [];
  get size(): number {
    return this.keys.length;
  }
  push(k: number, id: number): void {
    const keys = this.keys;
    const ids = this.ids;
    let i = keys.length;
    keys.push(k);
    ids.push(id);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= k) break;
      keys[i] = keys[p];
      ids[i] = ids[p];
      i = p;
    }
    keys[i] = k;
    ids[i] = id;
  }
  pop(): [number, number] {
    const keys = this.keys;
    const ids = this.ids;
    const topK = keys[0];
    const topId = ids[0];
    const lastK = keys.pop()!;
    const lastId = ids.pop()!;
    const n = keys.length;
    if (n > 0) {
      let i = 0;
      while (true) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && keys[r] < keys[l] ? r : l;
        if (keys[c] >= lastK) break;
        keys[i] = keys[c];
        ids[i] = ids[c];
        i = c;
      }
      keys[i] = lastK;
      ids[i] = lastId;
    }
    return [topK, topId];
  }
}

export interface HomotopyOptions {
  K?: number;
  obstacles: Obstacle[];
  blocked?: Uint8Array | null;
  maxWinding?: number;
  maxStates?: number;
  /** Called as soon as each class representative is found, class 0 (the shortest route) first. */
  onRoute?: (route: ClassRoute, index: number) => void;
}

export function homotopyRoutes(g: CsrGraph, s: number, t: number, options: HomotopyOptions): HomotopyResult {
  const t0 = performance.now();
  const K = options.K ?? 4;
  const obstacles = options.obstacles.slice(0, 6);
  const blocked = options.blocked ?? null;
  const W = options.maxWinding ?? 2;
  const maxStates = options.maxStates ?? 3_000_000;
  const m = obstacles.length;
  const base = 2 * W + 1;
  const B = base ** m;
  const table = crossTable(g, s, t, obstacles);
  const zero = (base ** m - 1) / (base - 1) * W; // every digit = W, i.e. all counts 0
  const encodeShift: number[] = Array.from({ length: m }, (_, k) => base ** k);

  const h = (v: number) => haversine(g.lat[v], g.lng[v], g.lat[t], g.lng[t]);
  const gCost = new Map<number, number>();
  const parent = new Map<number, number>(); // state -> previous state
  const closed = new Set<number>();
  const heap = new PairHeap();
  const startState = s * B + (m ? zero : 0);
  gCost.set(startState, 0);
  heap.push(h(s), startState);

  const routes: ClassRoute[] = [];
  const seenCodes = new Set<number>();
  let skipped = 0;
  let dStar = NaN;
  let note = "";

  const decode = (code: number): number[] => {
    const sig: number[] = [];
    for (let k = 0; k < m; k++) {
      sig.push((Math.floor(code / encodeShift[k]) % base) - W);
    }
    return sig;
  };

  while (heap.size > 0) {
    const [, state] = heap.pop();
    if (closed.has(state)) continue;
    closed.add(state);
    if (closed.size > maxStates) {
      note = `stopped after ${maxStates.toLocaleString()} product states`;
      break;
    }
    const v = Math.floor(state / B);
    const code = state - v * B;
    const gv = gCost.get(state)!;
    if (v === t && !seenCodes.has(code)) {
      seenCodes.add(code);
      const path: number[] = [];
      let cur: number | undefined = state;
      while (cur !== undefined) {
        path.push(Math.floor(cur / B));
        cur = parent.get(cur);
      }
      path.reverse();
      if (Number.isNaN(dStar)) dStar = gv;
      if (new Set(path).size !== path.length) {
        skipped++;
      } else {
        const route = { path, cost: gv, signature: decode(code), stretch: gv / dStar };
        routes.push(route);
        options.onRoute?.(route, routes.length - 1);
        if (routes.length >= K) break;
      }
      continue; // do not extend past the goal
    }
    for (let e = g.fwdOff[v]; e < g.fwdOff[v + 1]; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const u = g.fwdTo[e];
      let next = code;
      const c = table.cross[e];
      let ok = true;
      if (c) {
        for (let j = 0; j < c.length; j += 2) {
          const k = c[j];
          const digit = Math.floor(next / encodeShift[k]) % base;
          const nd = digit + c[j + 1];
          if (nd < 0 || nd >= base) {
            ok = false;
            break;
          }
          next += c[j + 1] * encodeShift[k];
        }
      }
      if (!ok) continue;
      const ns = u * B + next;
      if (closed.has(ns)) continue;
      const ng = gv + g.fwdW[e];
      const old = gCost.get(ns);
      if (old === undefined || ng < old) {
        gCost.set(ns, ng);
        parent.set(ns, state);
        heap.push(ng + h(u), ns);
      }
    }
  }
  if (!routes.length && !note) note = "goal not reachable";
  return {
    ok: routes.length > 0,
    note,
    dStar,
    routes,
    obstacles,
    skippedNonSimple: skipped,
    statesSettled: closed.size,
    timeMs: performance.now() - t0,
  };
}

/**
 * Large road-free regions near the trip, as obstacle points.
 * Rasterise the roads inside the box around the ellipse { p : |ps| + |pt| ≤ ρ d* } (d* is the
 * road distance), flood-fill the empty cells (4-neighbour), and keep components whose deepest
 * cell (largest distance to any road cell) lies inside the ellipse. The obstacle is placed at that
 * deepest cell, which is guaranteed to be road-free. Parks, rivers, lakes, rail yards and
 * airports show up here; ordinary city blocks are smaller than the area threshold.
 */
export function autoObstacles(
  g: CsrGraph,
  s: number,
  t: number,
  opts: { max?: number; rho?: number; minAreaM2?: number; blocked?: Uint8Array | null } = {},
): Obstacle[] {
  const max = opts.max ?? 3;
  const rho = opts.rho ?? 1.5;
  const minArea = opts.minAreaM2 ?? 40_000;
  const blocked = opts.blocked ?? null;
  const ds = sssp(g, s, false, blocked, { target: t, factor: 1 });
  const dStar = ds[t];
  if (!Number.isFinite(dStar)) return [];
  const P = planeAround(g, s, t);
  const sx = (g.lng[s] - P.lng0) * P.kx;
  const sy = (g.lat[s] - P.lat0) * P.ky;
  const tx = -sx;
  const ty = -sy;
  const a = (rho * dStar) / 2; // semi-major
  const minX = -a, maxX = a, minY = -a, maxY = a;
  const cell = Math.max(25, (2 * a) / 220);
  const nx = Math.ceil((maxX - minX) / cell);
  const ny = Math.ceil((maxY - minY) / cell);
  const road = new Uint8Array(nx * ny);
  const mark = (x: number, y: number) => {
    const ix = Math.floor((x - minX) / cell);
    const iy = Math.floor((y - minY) / cell);
    if (ix >= 0 && iy >= 0 && ix < nx && iy < ny) road[iy * nx + ix] = 1;
  };
  for (let e = 0; e < g.fwdTo.length; e++) {
    const u = g.fwdTail[e];
    const v = g.fwdTo[e];
    const ux = (g.lng[u] - P.lng0) * P.kx, uy = (g.lat[u] - P.lat0) * P.ky;
    const vx = (g.lng[v] - P.lng0) * P.kx, vy = (g.lat[v] - P.lat0) * P.ky;
    if (Math.max(ux, vx) < minX || Math.min(ux, vx) > maxX || Math.max(uy, vy) < minY || Math.min(uy, vy) > maxY) continue;
    const len = Math.hypot(vx - ux, vy - uy);
    const steps = Math.max(1, Math.ceil(len / (cell / 2)));
    for (let i = 0; i <= steps; i++) mark(ux + ((vx - ux) * i) / steps, uy + ((vy - uy) * i) / steps);
  }
  // Chessboard distance to the nearest road cell (multi-source BFS).
  const depth = new Int32Array(nx * ny).fill(-1);
  const queue = new Int32Array(nx * ny);
  let qh = 0, qt = 0;
  for (let i = 0; i < road.length; i++) if (road[i]) { depth[i] = 0; queue[qt++] = i; }
  while (qh < qt) {
    const i = queue[qh++];
    const x = i % nx, y = (i - x) / nx;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = x + dx, Y = y + dy;
      if (X < 0 || Y < 0 || X >= nx || Y >= ny) continue;
      const j = Y * nx + X;
      if (depth[j] >= 0) continue;
      depth[j] = depth[i] + 1;
      queue[qt++] = j;
    }
  }
  const comp = new Int32Array(nx * ny).fill(-1);
  const found: Obstacle[] = [];
  const inside = (x: number, y: number) => Math.hypot(x - sx, y - sy) + Math.hypot(x - tx, y - ty) <= rho * dStar;
  for (let i0 = 0; i0 < road.length; i0++) {
    if (road[i0] || comp[i0] >= 0) continue;
    const id = found.length + 1e6; // any unique id
    let size = 0, deepest = i0;
    qh = 0; qt = 0;
    queue[qt++] = i0;
    comp[i0] = id;
    while (qh < qt) {
      const i = queue[qh++];
      size++;
      const x = i % nx, y = (i - x) / nx;
      const cx = minX + (x + 0.5) * cell, cy = minY + (y + 0.5) * cell;
      const dx0 = deepest % nx, dy0 = (deepest - dx0) / nx;
      const better = depth[i] > depth[deepest] || (depth[i] === depth[deepest] && inside(cx, cy) && !inside(minX + (dx0 + 0.5) * cell, minY + (dy0 + 0.5) * cell));
      if (better) deepest = i;
      const nb = [x > 0 ? i - 1 : -1, x < nx - 1 ? i + 1 : -1, y > 0 ? i - nx : -1, y < ny - 1 ? i + nx : -1];
      for (const j of nb) if (j >= 0 && !road[j] && comp[j] < 0) { comp[j] = id; queue[qt++] = j; }
    }
    const area = size * cell * cell;
    const dx = deepest % nx, dy = (deepest - dx) / nx;
    const px = minX + (dx + 0.5) * cell, py = minY + (dy + 0.5) * cell;
    if (area < minArea || !inside(px, py) || depth[deepest] < 2) { found.push({ lat: NaN, lng: NaN, source: "auto", area: -1 }); continue; }
    found.push({ lat: P.lat0 + py / P.ky, lng: P.lng0 + px / P.kx, source: "auto", area });
  }
  return found.filter((o) => (o.area ?? -1) > 0).sort((x, y) => (y.area ?? 0) - (x.area ?? 0)).slice(0, max);
}
