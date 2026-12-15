import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { haversine } from "../src/graph/haversine.ts";
import { GraphBuilder, buildFromOverpass, graphFromEdges, type OverpassElement } from "../src/graph/build.ts";
import { tilesCovering } from "../src/graph/tiles.ts";
import { compileGraph } from "../src/graph/types.ts";
import type { CsrGraph } from "../src/graph/types.ts";
import { ALGORITHMS, buildAlt, runAlgorithm, type AlgoId } from "../src/search/algorithms.ts";
import { validatePath } from "../src/search/validate.ts";

const OPTIMAL = new Set(ALGORITHMS.filter((a) => a.optimal).map((a) => a.id));

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= 0.05 + 1e-6 * Math.max(Math.abs(a), Math.abs(b));
}

function loadFixture(name: string): CsrGraph {
  const url = fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url));
  const raw = JSON.parse(readFileSync(url, "utf8")) as { nodes: [number, number][]; edges: [number, number][] };
  return graphFromEdges(raw);
}

function directedGrid(w: number, h: number, seed: number): CsrGraph {
  const n = w * h;
  const lat = new Float64Array(n);
  const lng = new Float64Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const id = y * w + x;
      lat[id] = 41.8 + y * 0.00045;
      lng[id] = -87.7 + x * 0.0006;
    }
  }
  const rnd = mulberry32(seed);
  const edges: { tail: number; head: number; w: number; seg: number }[] = [];
  let seg = 0;
  const link = (a: number, b: number) => {
    const wgt = haversine(lat[a], lng[a], lat[b], lng[b]);
    const r = rnd();
    if (r < 0.18) edges.push({ tail: a, head: b, w: wgt, seg: seg++ });
    else if (r < 0.36) edges.push({ tail: b, head: a, w: wgt, seg: seg++ });
    else {
      const s = seg++;
      edges.push({ tail: a, head: b, w: wgt, seg: s }, { tail: b, head: a, w: wgt, seg: s });
    }
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const id = y * w + x;
      if (x + 1 < w) link(id, id + 1);
      if (y + 1 < h) link(id, id + w);
    }
  }
  return compileGraph(lat, lng, edges, seg);
}

function pairs(g: CsrGraph, count: number, seed: number): [number, number][] {
  const rnd = mulberry32(seed);
  const out: [number, number][] = [];
  const guard = count * 40;
  for (let k = 0; k < guard && out.length < count; k++) {
    const s = Math.floor(rnd() * g.n);
    const ref = runAlgorithm("dijkstra", g, s, Math.floor(rnd() * g.n), { record: false });
    // Pick a goal that Dijkstra can actually reach, and that is not a trivial hop.
    const reachable = runAlgorithm("dijkstra", g, s, s, { record: false });
    void reachable;
    const goal = Math.floor(rnd() * g.n);
    const there = runAlgorithm("dijkstra", g, s, goal, { record: false });
    if (!there.found || there.cost < 150 || there.path.length < 4) continue;
    void ref;
    out.push([s, goal]);
  }
  return out;
}

function assertSuite(g: CsrGraph, cases: [number, number][], label: string): void {
  const alt = buildAlt(g, null);
  for (const [s, t] of cases) {
    const ref = runAlgorithm("dijkstra", g, s, t);
    assert.equal(ref.found, true, `${label} Dijkstra missed ${s}->${t}`);
    const check = validatePath(g, ref.path, s, t);
    assert.equal(check.ok, true, check.reason);
    assert.ok(close(check.cost, ref.cost));
    for (const spec of ALGORITHMS) {
      const result = runAlgorithm(spec.id, g, s, t, { alt: spec.id === "alt" ? alt : null });
      if (spec.optimal) {
        assert.equal(result.found, true, `${label} ${spec.name} missed a path ${s}->${t}`);
        const got = validatePath(g, result.path, s, t);
        assert.equal(got.ok, true, `${label} ${spec.name} invalid: ${got.reason}`);
        assert.ok(close(got.cost, ref.cost), `${label} ${spec.name} cost ${got.cost} vs Dijkstra ${ref.cost}`);
      } else if (result.found) {
        const got = validatePath(g, result.path, s, t);
        assert.equal(got.ok, true, `${label} ${spec.name} invalid: ${got.reason}`);
        assert.ok(got.cost + 0.05 >= ref.cost, `${label} ${spec.name} beat Dijkstra`);
      }
    }
  }
}

test("city-scale windows tile onto a stable grid and stay under the cap", () => {
  const chicago = tilesCovering({ south: 41.644531, west: -87.940088, north: 42.023053, east: -87.524124 });
  const rome = tilesCovering({ south: 41.655642, west: 12.234442, north: 42.141029, east: 12.85576 });
  const lisbon = tilesCovering({ south: 38.691399, west: -9.229836, north: 38.796758, east: -9.086333 });
  assert.ok(chicago.length >= 40 && chicago.length <= 180, String(chicago.length));
  assert.ok(rome.length >= 70 && rome.length <= 180, String(rome.length));
  assert.ok(lisbon.length >= 4 && lisbon.length <= 20, String(lisbon.length));
  const again = tilesCovering({ south: 41.7, west: -87.8, north: 41.73, east: -87.76 });
  const shifted = tilesCovering({ south: 41.701, west: -87.799, north: 41.729, east: -87.761 });
  assert.deepEqual(again.map((b) => [b.south, b.west]), shifted.map((b) => [b.south, b.west]));
});

test("tiles that share a border merge into one directed graph", () => {
  const west: OverpassElement[] = [
    {
      type: "way",
      id: 1,
      tags: { highway: "residential" },
      nodes: [1, 2],
      geometry: [
        { lat: 41.88, lon: -87.64 },
        { lat: 41.88, lon: -87.63 },
      ],
    },
  ];
  const east: OverpassElement[] = [
    {
      type: "way",
      id: 1,
      tags: { highway: "residential" },
      nodes: [1, 2],
      geometry: [
        { lat: 41.88, lon: -87.64 },
        { lat: 41.88, lon: -87.63 },
      ],
    },
    {
      type: "way",
      id: 2,
      tags: { highway: "residential", oneway: "yes" },
      nodes: [2, 3],
      geometry: [
        { lat: 41.88, lon: -87.63 },
        { lat: 41.881, lon: -87.62 },
      ],
    },
  ];
  const builder = new GraphBuilder();
  builder.add(west);
  builder.add(east);
  const g = builder.finish();
  assert.equal(g.n, 3);
  assert.equal(g.fwdTo.length, 3);
  const ref = runAlgorithm("dijkstra", g, 0, 2);
  assert.equal(ref.found, true);
  assert.equal(runAlgorithm("chain", g, 0, 2).found, true);
  assert.ok(Math.abs(runAlgorithm("chain", g, 0, 2).cost - ref.cost) < 0.05);
});

test("haversine is about 83 m per 0.001 degree of longitude at Chicago", () => {
  const d = haversine(41.88, -87.63, 41.88, -87.629);
  assert.ok(d > 80 && d < 86, String(d));
});

test("oneway tags become a single direction, roundabouts included", () => {
  const elements: OverpassElement[] = [
    {
      type: "way",
      tags: { highway: "residential", oneway: "yes" },
      nodes: [1, 2],
      geometry: [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 0.001 },
      ],
    },
    {
      type: "way",
      tags: { highway: "residential", oneway: "-1" },
      nodes: [2, 3],
      geometry: [
        { lat: 0, lon: 0.001 },
        { lat: 0, lon: 0.002 },
      ],
    },
    {
      type: "way",
      tags: { highway: "residential", junction: "roundabout" },
      nodes: [3, 1],
      geometry: [
        { lat: 0, lon: 0.002 },
        { lat: 0, lon: 0 },
      ],
    },
  ];
  const g = buildFromOverpass(elements);
  assert.equal(g.fwdTo.length, 3);
  assert.ok(edge(g, 0, 1));
  assert.equal(edge(g, 1, 0), false);
  assert.ok(edge(g, 2, 1), "reverse oneway follows the tag, not the way order");
  assert.equal(edge(g, 1, 2), false);
  assert.ok(edge(g, 2, 0));
});

test("backward search does not drive the wrong way up a one-way street", () => {
  const g = graphFromEdges({
    nodes: [
      [41.88, -87.63],
      [41.881, -87.63],
      [41.882, -87.63],
      [41.881, -87.628],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [0, 3],
      [2, 3],
    ],
  });
  const ref = runAlgorithm("dijkstra", g, 0, 2);
  assert.deepEqual([...ref.path], [0, 1, 2]);
  for (const id of ["bi-dijkstra", "bi-astar", "chain", "bounded", "alt"] as AlgoId[]) {
    const result = runAlgorithm(id, g, 0, 2);
    assert.equal(result.found, true, id);
    assert.deepEqual([...result.path], [0, 1, 2], id);
    assert.equal(validatePath(g, result.path, 0, 2).ok, true);
  }
});

test("greedy and corridor can be strictly longer; weighted A* is not labeled optimal", () => {
  const slow = graphFromEdges({
    nodes: [
      [41.88, -87.63],
      [41.88, -87.629],
      [41.88, -87.628],
      [41.8816, -87.63],
    ],
    edges: [
      [0, 1, 700],
      [1, 2, 700],
      [0, 3, haversine(41.88, -87.63, 41.8816, -87.63)],
      [3, 2, haversine(41.8816, -87.63, 41.88, -87.628)],
    ],
  });
  const ref = runAlgorithm("dijkstra", slow, 0, 2);
  const greedy = runAlgorithm("greedy", slow, 0, 2);
  const corridor = runAlgorithm("corridor", slow, 0, 2);
  assert.ok(greedy.found && greedy.cost > ref.cost + 50, `greedy ${greedy.cost} ref ${ref.cost}`);
  assert.ok(corridor.found && corridor.cost > ref.cost + 50, `corridor ${corridor.cost} ref ${ref.cost}`);
  assert.equal(ALGORITHMS.find((a) => a.id === "greedy")!.optimal, false);
  assert.equal(ALGORITHMS.find((a) => a.id === "corridor")!.optimal, false);
  assert.equal(ALGORITHMS.find((a) => a.id === "weighted")!.optimal, false);

  const g = graphFromEdges({
    nodes: [
      [41.88, -87.63],
      [41.8815, -87.629],
      [41.88, -87.6278],
    ],
    edges: [
      [0, 2, 500],
      [0, 1, 230],
      [1, 2, 230],
    ],
  });
  const best = runAlgorithm("dijkstra", g, 0, 2);
  const weighted = runAlgorithm("weighted", g, 0, 2);
  assert.ok(weighted.found);
  assert.ok(validatePath(g, weighted.path, 0, 2).ok);
  assert.ok(weighted.cost > best.cost + 20, `weighted ${weighted.cost} best ${best.cost} path ${[...weighted.path]}`);
  assert.ok(close(runAlgorithm("astar", g, 0, 2).cost, best.cost));
  assert.ok(close(runAlgorithm("bounded", g, 0, 2).cost, best.cost));
});

test("start equals goal is a trivial valid path", () => {
  const g = directedGrid(6, 6, 2);
  for (const spec of ALGORITHMS) {
    const result = runAlgorithm(spec.id, g, 3, 3);
    assert.equal(result.found, true, spec.name);
    assert.deepEqual([...result.path], [3]);
    assert.equal(result.cost, 0);
  }
});

test("optimal algorithms match Dijkstra on a directed grid", () => {
  const g = directedGrid(14, 14, 7);
  const cases = pairs(g, 12, 11);
  assert.ok(cases.length >= 8, `only ${cases.length} reachable pairs`);
  assertSuite(g, cases, "grid");
});

test("optimal algorithms match Dijkstra on Chicago, Rome, and Lisbon extracts", () => {
  for (const name of ["chicago", "rome", "lisbon"]) {
    const g = loadFixture(name);
    const cases = pairs(g, 10, 21);
    assert.ok(cases.length >= 8, `${name} only produced ${cases.length} pairs`);
    assertSuite(g, cases, name);
    const oneWay = g.fwdTo.length;
    assert.ok(oneWay > 100, name);
  }
});

test("a closed segment is not used, and the remaining route stays optimal", () => {
  const g = loadFixture("lisbon");
  const [s, t] = pairs(g, 1, 4)[0];
  const open = runAlgorithm("dijkstra", g, s, t);
  assert.equal(open.found, true);
  const blocked = new Uint8Array(g.segCount);
  const cut = g.fwdSeg[findFirstEdge(g, open.path)];
  blocked[cut] = 1;
  for (const id of [...OPTIMAL] as AlgoId[]) {
    const result = runAlgorithm(id, g, s, t, { blocked });
    if (!result.found) continue;
    const check = validatePath(g, result.path, s, t, blocked);
    assert.equal(check.ok, true, `${id} ${check.reason}`);
    const ref = runAlgorithm("dijkstra", g, s, t, { blocked });
    assert.ok(close(check.cost, ref.cost), id);
  }
});

test("searches are deterministic", () => {
  const g = loadFixture("rome");
  const [s, t] = pairs(g, 1, 8)[0];
  for (const spec of ALGORITHMS) {
    const a = runAlgorithm(spec.id, g, s, t);
    const b = runAlgorithm(spec.id, g, s, t);
    assert.deepEqual([...a.path], [...b.path], spec.name);
    assert.equal(a.explored, b.explored);
  }
});

function edge(g: CsrGraph, u: number, v: number): boolean {
  for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) if (g.fwdTo[e] === v) return true;
  return false;
}

function findFirstEdge(g: CsrGraph, path: Uint32Array): number {
  for (let e = g.fwdOff[path[0]]; e < g.fwdOff[path[0] + 1]; e++) {
    if (g.fwdTo[e] === path[1]) return e;
  }
  throw new Error("path edge missing");
}
