import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { graphFromEdges } from "../src/graph/build.ts";
import { haversine } from "../src/graph/haversine.ts";
import { compileGraph, type CsrGraph } from "../src/graph/types.ts";
import { runAlgorithm } from "../src/search/algorithms.ts";
import { validatePath } from "../src/search/validate.ts";
import { freeEnergyRoute } from "../src/lab/rsp.ts";
import { autoObstacles, crossTable, homotopyRoutes, pathSignature, type Obstacle } from "../src/lab/homotopy.ts";
import { formanCurvature } from "../src/lab/curvature.ts";
import { buildCh, queryCh } from "../src/lab/ch.ts";
import { sssp } from "../src/lab/sssp.ts";

function fixture(name: string): CsrGraph {
  const url = fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url));
  return graphFromEdges(JSON.parse(readFileSync(url, "utf8")));
}

/** Two-way grid, 100 m-ish spacing, optional rectangular hole of removed nodes. */
function grid(w: number, h: number, hole?: { x0: number; x1: number; y0: number; y1: number }): { g: CsrGraph; id: (x: number, y: number) => number } {
  const lat = new Float64Array(w * h);
  const lng = new Float64Array(w * h);
  const id = (x: number, y: number) => y * w + x;
  const gone = (x: number, y: number) => !!hole && x >= hole.x0 && x <= hole.x1 && y >= hole.y0 && y <= hole.y1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    lat[id(x, y)] = 45 + y * 0.0009;
    lng[id(x, y)] = -75 + x * 0.00127;
  }
  const edges: { tail: number; head: number; w: number; seg: number }[] = [];
  let seg = 0;
  const link = (a: number, b: number) => {
    const wt = haversine(lat[a], lng[a], lat[b], lng[b]);
    const s = seg++;
    edges.push({ tail: a, head: b, w: wt, seg: s }, { tail: b, head: a, w: wt, seg: s });
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (gone(x, y)) continue;
    if (x + 1 < w && !gone(x + 1, y)) link(id(x, y), id(x + 1, y));
    if (y + 1 < h && !gone(x, y + 1)) link(id(x, y), id(x, y + 1));
  }
  return { g: compileGraph(lat, lng, edges, seg), id };
}

function farPairs(g: CsrGraph, count: number): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 0; out.length < count && k < 400; k++) {
    const s = (k * 7919) % g.n;
    const t = (k * 104729 + 13) % g.n;
    const r = runAlgorithm("dijkstra", g, s, t);
    if (r.found && r.cost > 800 && r.path.length > 10) out.push([s, t]);
  }
  return out;
}

const TS = [1e-4, 3e-4, 1e-3, 3e-3, 0.01, 0.03, 0.1, 0.3];

test("RSP: as T → 0 the free-energy route collapses onto the exact Dijkstra shortest path", () => {
  for (const name of ["chicago", "rome", "lisbon"]) {
    const g = fixture(name);
    for (const [s, t] of farPairs(g, 4)) {
      const ref = runAlgorithm("dijkstra", g, s, t);
      const r = freeEnergyRoute(g, s, t, { T: 1e-5, rho: 1.4 });
      assert.ok(r.ok, r.note);
      assert.ok(Math.abs(r.modeCost - ref.cost) < 1e-6 * ref.cost, `${name} MAP ${r.modeCost} vs ${ref.cost}`);
      assert.ok(validatePath(g, r.mode, s, t).ok);
      assert.ok(r.expectedCost / ref.cost - 1 < 1e-3, `${name} E[C]/d* = ${r.expectedCost / ref.cost}`);
      // Every edge that still carries flow lies on some shortest path.
      const ds = sssp(g, s, false, null);
      const dt = sssp(g, t, true, null);
      for (let k = 0; k < r.edges.length; k++) {
        if (r.flow[k] < 1e-6) continue;
        const e = r.edges[k];
        const through = ds[g.fwdTail[e]] + g.fwdW[e] + dt[g.fwdTo[e]];
        assert.ok(through - ref.cost < 1e-6 * ref.cost, `${name} flow ${r.flow[k]} on an edge ${through - ref.cost} m off optimal`);
      }
      // When the shortest path is unique the MAP route is Dijkstra's route node for node.
      if (r.spreadLength < 1 + 1e-9) assert.deepEqual(r.mode, Array.from(ref.path));
    }
  }
});

test("RSP: E[C] rises and KL(P‖P_ref) falls with T, as the theory requires", () => {
  for (const name of ["chicago", "rome", "lisbon"]) {
    const g = fixture(name);
    for (const [s, t] of farPairs(g, 4)) {
      const runs = TS.map((T) => freeEnergyRoute(g, s, t, { T, rho: 1.4 }));
      for (const r of runs) {
        assert.ok(r.consistency < 1e-8, `${name} log Z mismatch ${r.consistency}`);
        assert.ok(r.kl >= -1e-7, `${name} KL ${r.kl}`);
        assert.ok(r.expectedCost >= r.dStar * (1 - 1e-9));
      }
      for (let i = 1; i < runs.length; i++) {
        const a = runs[i - 1];
        const b = runs[i];
        const at = `${name} T ${a.T}→${b.T}`;
        assert.ok(b.expectedCost >= a.expectedCost - 1e-6 * a.dStar, `${at} E[C]`);
        assert.ok(b.kl <= a.kl + 1e-7, `${at} KL`);
      }
      // Ends of the range: the hot ensemble is broader than the cold one.
      assert.ok(runs[runs.length - 1].entropy > runs[0].entropy, `${name} entropy, cold vs hot`);
      assert.ok(runs[runs.length - 1].spreadLength > runs[0].spreadLength, `${name} spread, cold vs hot`);
    }
  }
});

/** Dense Gaussian elimination of (I − W) on the same corridor, in ordinary floating point. */
function denseRsp(g: CsrGraph, s: number, t: number, T: number, rho: number) {
  const r = freeEnergyRoute(g, s, t, { T, rho, tol: 1e-13 });
  const ids = new Map<number, number>();
  for (const e of r.edges) for (const v of [g.fwdTail[e], g.fwdTo[e]]) if (!ids.has(v)) ids.set(v, ids.size);
  const N = ids.size;
  const outdeg = new Float64Array(N);
  for (const e of r.edges) outdeg[ids.get(g.fwdTail[e])!]++;
  const A = new Float64Array(N * N);
  for (let i = 0; i < N; i++) A[i * N + i] = 1;
  const w = (e: number) => Math.exp(-r.beta * g.fwdW[e]) / outdeg[ids.get(g.fwdTail[e])!];
  for (const e of r.edges) A[ids.get(g.fwdTail[e])! * N + ids.get(g.fwdTo[e])!] -= w(e);
  const solve = (M: Float64Array, rhs: Float64Array) => {
    const a = Float64Array.from(M);
    const b = Float64Array.from(rhs);
    for (let c = 0; c < N; c++) {
      let p = c;
      for (let r2 = c + 1; r2 < N; r2++) if (Math.abs(a[r2 * N + c]) > Math.abs(a[p * N + c])) p = r2;
      if (p !== c) {
        for (let k = 0; k < N; k++) [a[c * N + k], a[p * N + k]] = [a[p * N + k], a[c * N + k]];
        [b[c], b[p]] = [b[p], b[c]];
      }
      for (let r2 = c + 1; r2 < N; r2++) {
        const f = a[r2 * N + c] / a[c * N + c];
        if (f === 0) continue;
        for (let k = c; k < N; k++) a[r2 * N + k] -= f * a[c * N + k];
        b[r2] -= f * b[c];
      }
    }
    const x = new Float64Array(N);
    for (let c = N - 1; c >= 0; c--) {
      let acc = b[c];
      for (let k = c + 1; k < N; k++) acc -= a[c * N + k] * x[k];
      x[c] = acc / a[c * N + c];
    }
    return x;
  };
  const et = new Float64Array(N);
  et[ids.get(t)!] = 1;
  const zeta = solve(A, et);
  const AT = new Float64Array(N * N);
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) AT[j * N + i] = A[i * N + j];
  const es = new Float64Array(N);
  es[ids.get(s)!] = 1;
  const alpha = solve(AT, es);
  const Z = zeta[ids.get(s)!];
  let EC = 0;
  let refTerm = 0;
  for (const e of r.edges) {
    const i = ids.get(g.fwdTail[e])!;
    const n = (alpha[i] * w(e) * zeta[ids.get(g.fwdTo[e])!]) / Z;
    EC += n * g.fwdW[e];
    refTerm += n * Math.log(outdeg[i]);
  }
  const kl = -r.beta * EC - Math.log(Z);
  return { log: r, dense: { expectedCost: EC, kl, entropy: refTerm - kl } };
}

test("RSP: the log-domain solve matches a dense linear solve of (I − W)", () => {
  const g = fixture("rome");
  const [s, t] = farPairs(g, 1)[0];
  for (const T of [0.01, 0.05, 0.3]) {
    const { log, dense } = denseRsp(g, s, t, T, 1.2);
    for (const key of ["expectedCost", "kl", "entropy"] as const) {
      assert.ok(Math.abs(log[key] - dense[key]) <= 1e-7 * Math.max(1, Math.abs(dense[key])), `T=${T} ${key} ${log[key]} vs ${dense[key]}`);
    }
  }
});

test("RSP: path entropy is NOT monotone in T in general (documented counterexample, dense-verified)", () => {
  // Lisbon pair 1823 → 246: between T = 0.01 and 0.03 the ensemble moves most of its mass onto a
  // ~35% longer route with fewer junction choices, which the natural-random-walk reference favours.
  // Shannon entropy over paths falls from 28.36 to 18.64 nats while E[C] rises and KL falls.
  const g = fixture("lisbon");
  const cold = denseRsp(g, 1823, 246, 0.01, 1.4);
  const warm = denseRsp(g, 1823, 246, 0.03, 1.4);
  assert.ok(Math.abs(cold.log.entropy - cold.dense.entropy) < 1e-6 * cold.dense.entropy);
  assert.ok(Math.abs(warm.log.entropy - warm.dense.entropy) < 1e-6 * warm.dense.entropy);
  assert.ok(warm.dense.entropy < cold.dense.entropy - 5, "the counterexample no longer reproduces");
  assert.ok(warm.dense.expectedCost > cold.dense.expectedCost && warm.dense.kl < cold.dense.kl);
});

test("RSP: log-domain solve is finite at extreme temperatures and samples are real directed routes", () => {
  const g = fixture("lisbon");
  const [s, t] = farPairs(g, 1)[0];
  for (const T of [1e-7, 1e-3, 1]) {
    const r = freeEnergyRoute(g, s, t, { T, rho: 1.3, samples: 6, seed: 7 });
    for (const v of [r.expectedCost, r.kl, r.entropy, r.consistency]) assert.ok(Number.isFinite(v), `T=${T}`);
    assert.equal(r.samples.length, 6);
    for (const p of r.samples) {
      assert.ok(validatePath(g, p, s, t).ok, "sample is not a directed route");
      assert.equal(new Set(p).size, p.length, "loop erasure left a loop");
    }
  }
});

test("Homotopy: a grid with a hole has one shortest route per side, class 0 is Dijkstra", () => {
  const { g, id } = grid(15, 11, { x0: 5, x1: 9, y0: 3, y1: 7 });
  const s = id(0, 5);
  const t = id(14, 5);
  const obstacles = autoObstacles(g, s, t, { max: 3 });
  assert.equal(obstacles.length, 1, "the hole should be the only large road-free region");
  const o = obstacles[0];
  assert.ok(o.lat > g.lat[id(5, 3)] && o.lat < g.lat[id(5, 7)] && o.lng > g.lng[id(5, 3)] && o.lng < g.lng[id(9, 3)]);
  const r = homotopyRoutes(g, s, t, { K: 4, obstacles });
  const ref = runAlgorithm("dijkstra", g, s, t);
  assert.ok(r.routes.length >= 2);
  assert.ok(Math.abs(r.routes[0].cost - ref.cost) < 1e-6);
  // North and south of the hole: signatures differ by exactly one crossing of the hole's ray.
  assert.equal(Math.abs(r.routes[0].signature[0] - r.routes[1].signature[0]), 1);
  // Index-symmetric, but east–west spacing shrinks with latitude, so the north side is a bit shorter.
  assert.ok(r.routes[1].cost / ref.cost < 1.01, "the other side of the hole costs about the same");
});

test("Homotopy: every class route is a valid simple directed OSM path with its own signature", () => {
  for (const name of ["chicago", "rome", "lisbon"]) {
    const g = fixture(name);
    for (const [s, t] of farPairs(g, 3)) {
      const ref = runAlgorithm("dijkstra", g, s, t);
      // Auto obstacles, else two user-style points either side of the straight line.
      let obstacles: Obstacle[] = autoObstacles(g, s, t, { max: 3 });
      if (!obstacles.length) {
        const mlat = (g.lat[s] + g.lat[t]) / 2;
        const mlng = (g.lng[s] + g.lng[t]) / 2;
        const dlat = (g.lng[t] - g.lng[s]) * 0.15;
        const dlng = -(g.lat[t] - g.lat[s]) * 0.15;
        obstacles = [
          { lat: mlat + dlat + 1.3e-6, lng: mlng + dlng + 1.7e-6, source: "user" },
          { lat: mlat - dlat + 1.1e-6, lng: mlng - dlng + 1.9e-6, source: "user" },
        ];
      }
      const r = homotopyRoutes(g, s, t, { K: 4, obstacles });
      assert.ok(r.routes.length >= 1, `${name} no route`);
      assert.ok(Math.abs(r.routes[0].cost - ref.cost) < 1e-6 * ref.cost, `${name} class 0 ${r.routes[0].cost} vs ${ref.cost}`);
      const table = crossTable(g, s, t, obstacles);
      const sigs = new Set<string>();
      let last = 0;
      for (const route of r.routes) {
        const check = validatePath(g, route.path, s, t);
        assert.ok(check.ok, `${name} ${check.reason}`);
        assert.ok(Math.abs(check.cost - route.cost) < 1e-6 * route.cost);
        assert.equal(new Set(route.path).size, route.path.length, "route repeats a node");
        assert.deepEqual(pathSignature(g, route.path, table), route.signature, "search and replay disagree");
        sigs.add(route.signature.join(","));
        assert.ok(route.cost >= last - 1e-9, "classes come out in cost order");
        last = route.cost;
      }
      assert.equal(sigs.size, r.routes.length, `${name} duplicate signature`);
    }
  }
});

test("Forman–Ricci: a square grid is flat inside, a tree is 4 − deg − deg", () => {
  const { g, id } = grid(7, 7);
  const k = formanCurvature(g);
  // Interior junction: four edges, each in two squares → F = 4 − 4 − 4 + 2·2 = 0.
  assert.equal(k.node[id(3, 3)], 0);
  // Corners have degree 2, so they are shape points: each corner block closes as a triangle
  // between the two border junctions and their diagonal neighbour. The rest are squares.
  assert.equal(k.cells.tri, 4);
  assert.equal(k.cells.pent, 0);
  assert.equal(k.cells.quad, 6 * 6 - 4);
  // Star: centre with 4 leaves, no cycles.
  const lat = Float64Array.from([45, 45.001, 44.999, 45, 45]);
  const lng = Float64Array.from([-75, -75, -75, -75.001, -74.999]);
  const edges = [1, 2, 3, 4].flatMap((leaf, i) => [
    { tail: 0, head: leaf, w: 100, seg: i },
    { tail: leaf, head: 0, w: 100, seg: i },
  ]);
  const star = formanCurvature(compileGraph(lat, lng, edges, 4));
  for (let s = 0; s < 4; s++) assert.equal(star.seg[s], 4 - 4 - 1);
});

test("CH: all three orders are exact against Dijkstra on the fixtures", () => {
  for (const name of ["chicago", "rome", "lisbon"]) {
    const g = fixture(name);
    for (const order of ["edge-difference", "curvature", "hybrid"] as const) {
      const ch = buildCh(g, order);
      for (const [s, t] of farPairs(g, 12)) {
        const ref = runAlgorithm("dijkstra", g, s, t);
        const q = queryCh(ch, s, t);
        assert.ok(q.found);
        const check = validatePath(g, q.path, s, t);
        assert.ok(check.ok, `${name} ${order} ${check.reason}`);
        assert.ok(Math.abs(check.cost - ref.cost) < 1e-6 * ref.cost, `${name} ${order} ${check.cost} vs ${ref.cost}`);
      }
    }
  }
});
