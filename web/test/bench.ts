import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { haversine } from "../src/graph/haversine.ts";
import { graphFromEdges } from "../src/graph/build.ts";
import { compileGraph, type CsrGraph } from "../src/graph/types.ts";
import { buildAlt, prepareChain, runAlgorithm, type AlgoId, type AltData, type ChainIndex } from "../src/search/algorithms.ts";

/**
 * Honest timing against A* and bidirectional A*.
 * Query time excludes ALT landmark construction; that cost is reported once per graph.
 * Chain Bi-A* includes contraction in the query time. Expanded counts heap settlements
 * on the graph that algorithm searches (junctions, after contraction, for Chain Bi-A*).
 */

const QUERY: AlgoId[] = ["dijkstra", "astar", "bi-astar", "chain", "bounded", "greedy"];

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

function loadFixture(name: string): CsrGraph {
  const url = fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url));
  const raw = JSON.parse(readFileSync(url, "utf8")) as { nodes: [number, number][]; edges: [number, number][] };
  return graphFromEdges(raw);
}

/** Grid of junctions with a string of shape-points on every block, like a road centerline. */
function chainGrid(w: number, h: number, shape: number): CsrGraph {
  const cols = w;
  const rows = h;
  const span = shape + 1;
  const horiz = (cols - 1) * rows * shape;
  const vert = (rows - 1) * cols * shape;
  const junctions = cols * rows;
  const n = junctions + horiz + vert;
  const lat = new Float64Array(n);
  const lng = new Float64Array(n);
  const jid = (x: number, y: number) => y * cols + x;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      lat[jid(x, y)] = 43 + y * 0.004;
      lng[jid(x, y)] = -79 + x * 0.005;
    }
  }
  let cursor = junctions;
  const place = (lat1: number, lng1: number, lat2: number, lng2: number, i: number) => {
    const t = i / span;
    const id = cursor++;
    lat[id] = lat1 + (lat2 - lat1) * t;
    lng[id] = lng1 + (lng2 - lng1) * t;
    return id;
  };
  const edges: { tail: number; head: number; w: number; seg: number }[] = [];
  let seg = 0;
  const add = (a: number, b: number) => {
    const w = haversine(lat[a], lng[a], lat[b], lng[b]);
    const s = seg++;
    edges.push({ tail: a, head: b, w, seg: s }, { tail: b, head: a, w, seg: s });
  };
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (x + 1 < cols) {
        const seq = [jid(x, y)];
        for (let i = 1; i <= shape; i++) seq.push(place(lat[jid(x, y)], lng[jid(x, y)], lat[jid(x + 1, y)], lng[jid(x + 1, y)], i));
        seq.push(jid(x + 1, y));
        for (let i = 0; i < seq.length - 1; i++) add(seq[i], seq[i + 1]);
      }
      if (y + 1 < rows) {
        const seq = [jid(x, y)];
        for (let i = 1; i <= shape; i++) seq.push(place(lat[jid(x, y)], lng[jid(x, y)], lat[jid(x, y + 1)], lng[jid(x, y + 1)], i));
        seq.push(jid(x, y + 1));
        for (let i = 0; i < seq.length - 1; i++) add(seq[i], seq[i + 1]);
      }
    }
  }
  return compileGraph(lat, lng, edges, seg);
}

function samplePairs(g: CsrGraph, count: number, seed: number): [number, number][] {
  const rnd = mulberry32(seed);
  const out: [number, number][] = [];
  for (let k = 0; k < count * 50 && out.length < count; k++) {
    const s = Math.floor(rnd() * g.n);
    const t = Math.floor(rnd() * g.n);
    const ref = runAlgorithm("dijkstra", g, s, t);
    if (ref.found && ref.cost > 200 && ref.path.length > 5) out.push([s, t]);
  }
  return out;
}

function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function mean(xs: number[]): number {
  if (!xs.length) return NaN;
  return xs.reduce((s, v) => s + v, 0) / xs.length;
}

function benchGraph(name: string, g: CsrGraph, seed: number): void {
  const pairs = samplePairs(g, 24, seed);
  const altT = performance.now();
  const alt: AltData = buildAlt(g, null);
  const prep = performance.now() - altT;
  const chainT = performance.now();
  const chain: ChainIndex = prepareChain(g, null);
  const chainPrep = performance.now() - chainT;
  const stat = new Map<AlgoId, { exp: number[]; ms: number[]; gap: number[] }>();
  for (const id of QUERY) stat.set(id, { exp: [], ms: [], gap: [] });
  stat.set("alt", { exp: [], ms: [], gap: [] });
  for (const [s, t] of pairs) {
    const ref = runAlgorithm("dijkstra", g, s, t);
    for (const id of [...QUERY, "alt" as AlgoId]) {
      let ms = 0;
      let result = ref;
      if (id !== "dijkstra") {
        const t0 = performance.now();
        result = runAlgorithm(id, g, s, t, { alt: id === "alt" ? alt : null, chain: id === "chain" ? chain : null });
        ms = performance.now() - t0;
      } else {
        const t0 = performance.now();
        result = runAlgorithm(id, g, s, t);
        ms = performance.now() - t0;
      }
      const bucket = stat.get(id)!;
      bucket.exp.push(result.explored);
      bucket.ms.push(ms);
      bucket.gap.push(ref.cost > 0 ? ((result.cost - ref.cost) / ref.cost) * 100 : 0);
    }
  }
  console.log(`\n### ${name}  (${g.n} nodes, ${g.fwdTo.length} edges, ${pairs.length} pairs)`);
  console.log(`ALT landmark preprocess: ${prep.toFixed(1)} ms. Chain contraction: ${chainPrep.toFixed(1)} ms. Both are excluded from the query columns.`);
  console.log("| Algorithm | Median expanded | Median ms | Median Δ% | Mean Δ% |");
  console.log("|---|---:|---:|---:|---:|");
  for (const id of [...QUERY, "alt" as AlgoId]) {
    const bucket = stat.get(id)!;
    console.log(
      `| ${id} | ${median(bucket.exp).toFixed(0)} | ${median(bucket.ms).toFixed(3)} | ${median(bucket.gap).toFixed(2)} | ${mean(bucket.gap).toFixed(2)} |`,
    );
  }
}

benchGraph("Directed grid 14×14", loadGrid(), 3);
benchGraph("Chain grid 8×8 × 6 shape points", chainGrid(8, 8, 6), 5);
benchGraph("Large chain grid 30×30 × 6 shape points", chainGrid(30, 30, 6), 4);
benchGraph("Chicago extract", loadFixture("chicago"), 9);
benchGraph("Rome extract", loadFixture("rome"), 9);
benchGraph("Lisbon extract", loadFixture("lisbon"), 9);

function loadGrid(): CsrGraph {
  const w = 14;
  const h = 14;
  const n = w * h;
  const lat = new Float64Array(n);
  const lng = new Float64Array(n);
  const rnd = mulberry32(7);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      lat[y * w + x] = 41.8 + y * 0.00045;
      lng[y * w + x] = -87.7 + x * 0.0006;
    }
  }
  const edges: { tail: number; head: number; w: number; seg: number }[] = [];
  let seg = 0;
  const link = (a: number, b: number) => {
    const wt = haversine(lat[a], lng[a], lat[b], lng[b]);
    const r = rnd();
    if (r < 0.18) edges.push({ tail: a, head: b, w: wt, seg: seg++ });
    else if (r < 0.36) edges.push({ tail: b, head: a, w: wt, seg: seg++ });
    else {
      const s = seg++;
      edges.push({ tail: a, head: b, w: wt, seg: s }, { tail: b, head: a, w: wt, seg: s });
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
