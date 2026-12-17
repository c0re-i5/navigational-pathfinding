/**
 * Lab benchmark: free-energy routing (RSP), homotopy-class alternatives, and contraction
 * hierarchies under three contraction orders. Runs on the saved fixtures, and on larger live
 * extracts if LAB_EXTRACTS points at a folder written by test/fetch-extract.ts.
 *
 *   npm run bench:lab
 *   LAB_EXTRACTS=/path/to/extracts npm run bench:lab
 *
 * Every optimal route is checked against Dijkstra; any mismatch is printed and counted.
 * Times are single-threaded Node on whatever machine runs this: compare rows, not machines.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GraphBuilder, graphFromEdges } from "../src/graph/build.ts";
import type { CsrGraph } from "../src/graph/types.ts";
import { prepareChain, runAlgorithm, type AlgoId } from "../src/search/algorithms.ts";
import { validatePath } from "../src/search/validate.ts";
import { freeEnergyRoute } from "../src/lab/rsp.ts";
import { autoObstacles, crossTable, homotopyRoutes, pathSignature } from "../src/lab/homotopy.ts";
import { penaltyAlternatives, setStats, yenKShortest } from "../src/lab/alternatives.ts";
import { formanCurvature } from "../src/lab/curvature.ts";
import { buildCh, queryCh, type ChOrder } from "../src/lab/ch.ts";
import { rng } from "../src/lab/sssp.ts";

const median = (xs: number[]) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const mean = (xs: number[]) => {
  const v = xs.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
};
const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "—");
const int = (x: number) => (Number.isFinite(x) ? Math.round(x).toLocaleString("en-CA") : "—");

interface Bench {
  name: string;
  kind: string;
  g: CsrGraph;
  big: boolean;
}

function graphs(): Bench[] {
  const out: Bench[] = [];
  for (const name of ["chicago", "rome", "lisbon"]) {
    const url = fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url));
    out.push({ name: `${name} fixture`, kind: "fixture", g: graphFromEdges(JSON.parse(readFileSync(url, "utf8"))), big: false });
  }
  const dir = process.env.LAB_EXTRACTS;
  if (dir && existsSync(dir)) {
    for (const file of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
      const raw = JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as { name: string; tiles: number; elements: never[] };
      const b = new GraphBuilder();
      b.add(raw.elements);
      out.push({ name: `${raw.name} (${raw.tiles} tiles)`, kind: "extract", g: b.finish(), big: true });
    }
  }
  return out;
}

function pairs(g: CsrGraph, count: number, seed: number, minM: number, maxM: number): [number, number, number][] {
  const rand = rng(seed);
  const out: [number, number, number][] = [];
  for (let k = 0; k < count * 60 && out.length < count; k++) {
    const s = Math.floor(rand() * g.n);
    const t = Math.floor(rand() * g.n);
    if (g.fwdOff[s + 1] === g.fwdOff[s]) continue;
    const r = runAlgorithm("dijkstra", g, s, t);
    if (!r.found || r.cost < minM || r.cost > maxM || r.path.length < 8) continue;
    out.push([s, t, r.cost]);
  }
  return out;
}

const mismatches: string[] = [];

function chSection(b: Bench, ps: [number, number, number][]): void {
  const g = b.g;
  const orders: ChOrder[] = b.big ? ["edge-difference", "curvature", "hybrid"] : ["edge-difference", "curvature", "hybrid", "curvature-naive"];
  console.log(`\n#### Contraction hierarchies (${ps.length} pairs)\n`);
  console.log("| Method | Preprocess s | Shortcuts | Shortcuts / edge | Median settled | Mean settled | Median query ms | Exact |");
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const order of orders) {
    const ch = buildCh(g, order);
    const settled: number[] = [];
    const ms: number[] = [];
    let exact = 0;
    for (const [s, t, d] of ps) {
      const t0 = performance.now();
      const q = queryCh(ch, s, t);
      ms.push(performance.now() - t0);
      settled.push(q.settled);
      const check = validatePath(g, q.path, s, t);
      if (check.ok && Math.abs(check.cost - d) <= 1e-6 * d) exact++;
      else mismatches.push(`${b.name} CH ${order} ${s}->${t}: ${check.reason || check.cost + " vs " + d}`);
    }
    console.log(`| CH · ${order} | ${f(ch.prepMs / 1000, 2)} | ${int(ch.shortcuts)} | ${f(ch.shortcuts / ch.originalEdges, 2)} | ${int(median(settled))} | ${int(mean(settled))} | ${f(median(ms), 3)} | ${exact}/${ps.length} |`);
  }
  const t0 = performance.now();
  const chain = prepareChain(g, null);
  const chainPrep = performance.now() - t0;
  for (const id of ["astar", "bi-astar", "chain"] as AlgoId[]) {
    const settled: number[] = [];
    const ms: number[] = [];
    let exact = 0;
    for (const [s, t, d] of ps) {
      const r = runAlgorithm(id, g, s, t, { chain: id === "chain" ? chain : null });
      settled.push(r.explored);
      ms.push(r.timeMs);
      if (r.found && Math.abs(r.cost - d) <= 1e-6 * d) exact++;
      else mismatches.push(`${b.name} ${id} ${s}->${t}`);
    }
    const prep = id === "chain" ? f(chainPrep / 1000, 2) : "0";
    const label = id === "astar" ? "A*" : id === "bi-astar" ? "Bidirectional A*" : "Chain Bi-A*";
    console.log(`| ${label} | ${prep} | — | — | ${int(median(settled))} | ${int(mean(settled))} | ${f(median(ms), 3)} | ${exact}/${ps.length} |`);
  }
}

function curvatureSection(b: Bench): void {
  const c = formanCurvature(b.g);
  const segs = [...c.seg].filter((x) => !Number.isNaN(x));
  const neg = segs.filter((x) => x < 0).length / segs.length;
  const zero = segs.filter((x) => x === 0).length / segs.length;
  const pos = segs.filter((x) => x > 0).length / segs.length;
  console.log(
    `\nGraph: ${int(b.g.n)} nodes, ${int(b.g.fwdTo.length)} directed edges, ${int(c.junctions)} junctions, ${int(c.junctionEdges)} junction edges. ` +
      `Blocks: ${int(c.cells.tri)} triangles, ${int(c.cells.quad)} quadrangles, ${int(c.cells.pent)} pentagons. ` +
      `Forman–Ricci F on segments: mean ${f(c.mean)}, range ${c.min}…${c.max}; ${f(100 * neg, 0)}% negative, ${f(100 * zero, 0)}% flat, ${f(100 * pos, 0)}% positive (${f(c.timeMs, 0)} ms).`,
  );
}

const T_GRID = [1e-3, 0.01, 0.03, 0.1, 0.3];

function rspSection(b: Bench, ps: [number, number, number][]): void {
  console.log(`\n#### Free-energy routing, ρ = 1.4 (${ps.length} pairs)\n`);
  let collapse = 0;
  for (const [s, t, d] of ps) {
    const r = freeEnergyRoute(b.g, s, t, { T: 1e-5, rho: 1.4 });
    if (Math.abs(r.modeCost - d) <= 1e-6 * d && validatePath(b.g, r.mode, s, t).ok) collapse++;
    else mismatches.push(`${b.name} RSP T→0 ${s}->${t}: ${r.modeCost} vs ${d}`);
  }
  console.log(`At T = 1e-5 the most probable route equals the Dijkstra length on ${collapse}/${ps.length} pairs.\n`);
  console.log("| T | Median E[C]/d* | Median H (nats) | Median KL | Median spread (length/d*) | Median corridor nodes | Median sweeps | Median ms |");
  console.log("|---:|---:|---:|---:|---:|---:|---:|---:|");
  const byT = T_GRID.map((T) => ps.map(([s, t]) => freeEnergyRoute(b.g, s, t, { T, rho: 1.4 })));
  T_GRID.forEach((T, i) => {
    const rs = byT[i];
    console.log(
      `| ${T} | ${f(median(rs.map((r) => r.expectedCost / r.dStar)), 3)} | ${f(median(rs.map((r) => r.entropy)), 2)} | ${f(median(rs.map((r) => r.kl)), 2)} | ${f(median(rs.map((r) => r.spreadLength)), 2)} | ${int(median(rs.map((r) => r.corridorNodes)))} | ${int(median(rs.map((r) => Math.max(r.sweepsBack, r.sweepsFwd))))} | ${f(median(rs.map((r) => r.timeMs)), 1)} |`,
    );
  });
  let hDrops = 0, sDrops = 0, eDrops = 0, kRises = 0, steps = 0;
  for (let p = 0; p < ps.length; p++) {
    for (let i = 1; i < T_GRID.length; i++) {
      const a = byT[i - 1][p];
      const c = byT[i][p];
      steps++;
      if (c.entropy < a.entropy - 1e-9) hDrops++;
      if (c.spreadLength < a.spreadLength - 1e-9) sDrops++;
      if (c.expectedCost < a.expectedCost - 1e-6) eDrops++;
      if (c.kl > a.kl + 1e-7) kRises++;
    }
  }
  console.log(`\nMonotonicity over ${steps} consecutive-T steps: E[C] fell ${eDrops}×, KL rose ${kRises}× (both must be 0); path entropy fell ${hDrops}×, spread fell ${sDrops}× (not guaranteed).`);
}

function homotopySection(b: Bench, ps: [number, number, number][]): void {
  const K = 4;
  const rows = { homotopy: [] as ReturnType<typeof setStats>[], yen: [] as ReturnType<typeof setStats>[], penalty: [] as ReturnType<typeof setStats>[] };
  const ms = { homotopy: [] as number[], yen: [] as number[], penalty: [] as number[] };
  let withObstacles = 0;
  let obstacleCount = 0;
  let classZeroExact = 0;
  for (const [s, t, d] of ps) {
    const obstacles = autoObstacles(b.g, s, t, { max: 3 });
    if (!obstacles.length) continue;
    withObstacles++;
    obstacleCount += obstacles.length;
    const table = crossTable(b.g, s, t, obstacles);
    const sig = (p: number[]) => pathSignature(b.g, p, table).join(",");
    let t0 = performance.now();
    const h = homotopyRoutes(b.g, s, t, { K, obstacles });
    ms.homotopy.push(performance.now() - t0);
    if (h.routes.length && Math.abs(h.routes[0].cost - d) <= 1e-6 * d) classZeroExact++;
    else mismatches.push(`${b.name} homotopy class 0 ${s}->${t}`);
    for (const r of h.routes) if (!validatePath(b.g, r.path, s, t).ok) mismatches.push(`${b.name} homotopy invalid route`);
    rows.homotopy.push(setStats(b.g, h.routes, d, sig));
    t0 = performance.now();
    const y = yenKShortest(b.g, s, t, K);
    ms.yen.push(performance.now() - t0);
    rows.yen.push(setStats(b.g, y, d, sig));
    t0 = performance.now();
    const pen = penaltyAlternatives(b.g, s, t, K);
    ms.penalty.push(performance.now() - t0);
    rows.penalty.push(setStats(b.g, pen, d, sig));
  }
  console.log(`\n#### Alternative routes, K = ${K} (${withObstacles} of ${ps.length} pairs had a road-free region ≥ 4 ha near the trip; ${obstacleCount} obstacles)\n`);
  if (!withObstacles) {
    console.log("No pair had a large road-free region inside its ellipse, so there is no topology to separate routes. Skipped.");
    return;
  }
  console.log(`Class 0 equals the Dijkstra length on ${classZeroExact}/${withObstacles} pairs.\n`);
  console.log("| Method | Mean routes | Mean distinct classes | Mean stretch of alternatives | Mean max stretch | Mean pairwise overlap | Median ms |");
  console.log("|---|---:|---:|---:|---:|---:|---:|");
  for (const key of ["homotopy", "yen", "penalty"] as const) {
    const rs = rows[key];
    const label = key === "homotopy" ? "Homotopy classes (exact per class)" : key === "yen" ? "Yen k-shortest (exact)" : "Edge penalty ×1.5";
    console.log(
      `| ${label} | ${f(mean(rs.map((r) => r.routes)), 2)} | ${f(mean(rs.map((r) => r.distinctClasses)), 2)} | ${f(mean(rs.map((r) => r.meanStretch)), 3)} | ${f(mean(rs.map((r) => r.maxStretch)), 3)} | ${f(mean(rs.map((r) => r.meanOverlap)), 3)} | ${f(median(ms[key]), 1)} |`,
    );
  }
}

for (const b of graphs()) {
  console.log(`\n### ${b.name}`);
  curvatureSection(b);
  const chPairs = pairs(b.g, b.big ? 60 : 40, 11, b.big ? 1000 : 500, Infinity);
  chSection(b, chPairs);
  const rspPairs = pairs(b.g, b.big ? 8 : 10, 23, b.big ? 1500 : 600, b.big ? 4000 : Infinity);
  rspSection(b, rspPairs);
  const hPairs = pairs(b.g, b.big ? 8 : 10, 37, b.big ? 2000 : 600, b.big ? 5000 : Infinity);
  homotopySection(b, hPairs);
}
console.log(`\nExactness failures: ${mismatches.length}`);
for (const m of mismatches.slice(0, 20)) console.log("  " + m);
