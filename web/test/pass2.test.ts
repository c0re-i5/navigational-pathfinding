import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { graphFromEdges } from "../src/graph/build.ts";
import type { CsrGraph } from "../src/graph/types.ts";
import { runAlgorithm } from "../src/search/algorithms.ts";
import { validatePath } from "../src/search/validate.ts";
import { DStarLite } from "../src/search/dstar.ts";
import { buildArcFlags, ARC_FLAG_REGIONS } from "../src/lab/arcflags.ts";
import { physarumRoute } from "../src/lab/physarum.ts";
import { acoRoute } from "../src/lab/aco.ts";

function fixture(name: string): CsrGraph {
  const url = fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url));
  return graphFromEdges(JSON.parse(readFileSync(url, "utf8")));
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= 0.05 + 1e-6 * Math.max(Math.abs(a), Math.abs(b));
}

function pickReachablePair(g: CsrGraph): [number, number] {
  for (let i = 10; i < g.n; i += 37) {
    for (let j = g.n - 11; j >= 0; j -= 53) {
      const r = runAlgorithm("dijkstra", g, i, j);
      if (r.found && r.cost > 400 && r.path.length >= 12) return [i, j];
    }
  }
  throw new Error("no reachable pair found");
}

function segOnPath(g: CsrGraph, path: ArrayLike<number>, idx: number): number {
  const u = path[idx];
  const v = path[idx + 1];
  for (let e = g.fwdOff[u]; e < g.fwdOff[u + 1]; e++) {
    if (g.fwdTo[e] === v) return g.fwdSeg[e];
  }
  throw new Error("edge not found");
}

test("D* Lite matches Dijkstra initially, repairs locally on closure, and matches after reopening", () => {
  for (const city of ["chicago", "rome", "lisbon"]) {
    const g = fixture(city);
    const [s, t] = pickReachablePair(g);

    const ref0 = runAlgorithm("dijkstra", g, s, t);
    const ds = new DStarLite(g, s, t, null);
    const r0 = runAlgorithm("dstar-lite", g, s, t, { record: true, dstar: ds });
    assert.equal(r0.found, true, `${city} initial D* Lite found`);
    assert.ok(close(r0.cost, ref0.cost), `${city} initial D* Lite cost ${r0.cost} vs ${ref0.cost}`);
    assert.equal(validatePath(g, r0.path, s, t).ok, true);

    // Close a segment in the middle of the shortest path and verify incremental repair.
    const blocked = new Uint8Array(g.segCount);
    const midSeg = segOnPath(g, ref0.path, Math.floor(ref0.path.length / 2));
    blocked[midSeg] = 1;

    const ref1 = runAlgorithm("dijkstra", g, s, t, { blocked });
    const r1 = runAlgorithm("dstar-lite", g, s, t, { record: true, blocked, dstar: ds });
    assert.equal(r1.found, ref1.found, `${city} post-closure reachability`);
    if (ref1.found) {
      assert.ok(close(r1.cost, ref1.cost), `${city} post-closure cost ${r1.cost} vs ${ref1.cost}`);
      assert.equal(validatePath(g, r1.path, s, t, blocked).ok, true);
      assert.ok(r1.note.startsWith("Incremental repair:"), `${city} note reports incremental repair: ${r1.note}`);
      assert.ok(r1.explored < ref1.explored, `${city} repair explored (${r1.explored}) < Dijkstra (${ref1.explored})`);
    }

    // Reopen the segment and verify D* Lite repairs back to original optimal cost.
    blocked[midSeg] = 0;
    const r2 = runAlgorithm("dstar-lite", g, s, t, { record: true, blocked, dstar: ds });
    assert.equal(r2.found, true);
    assert.ok(close(r2.cost, ref0.cost), `${city} reopened cost ${r2.cost} vs ${ref0.cost}`);
    assert.equal(validatePath(g, r2.path, s, t, blocked).ok, true);
  }
});

test("Arc Flags matches Dijkstra 100%, streams 16-region progress, and prunes edges", () => {
  const g = fixture("lisbon");
  const [s, t] = pickReachablePair(g);
  const progress: number[] = [];
  const af = buildArcFlags(g, null, {
    everyMs: 0,
    onProgress: (p) => progress.push(p.doneRegions),
  });
  assert.equal(af.regions, ARC_FLAG_REGIONS);
  assert.ok(progress.length >= ARC_FLAG_REGIONS);
  assert.equal(progress[progress.length - 1], ARC_FLAG_REGIONS);
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i] >= progress[i - 1]);

  const ref = runAlgorithm("dijkstra", g, s, t);
  const res = runAlgorithm("arc-flags", g, s, t, { record: true, arcFlags: af });
  assert.equal(res.found, true);
  assert.ok(close(res.cost, ref.cost), `Arc Flags cost ${res.cost} vs Dijkstra ${ref.cost}`);
  assert.equal(validatePath(g, res.path, s, t).ok, true);
  assert.ok(res.regionBox && res.regionBox.length === 4);
  assert.ok(res.explored <= ref.explored, `Arc Flags explored (${res.explored}) <= Dijkstra (${ref.explored})`);
});

test("Delta-Stepping matches Dijkstra 100% with and without closures", () => {
  for (const city of ["chicago", "rome", "lisbon"]) {
    const g = fixture(city);
    const [s, t] = pickReachablePair(g);
    const ref = runAlgorithm("dijkstra", g, s, t);
    const res = runAlgorithm("delta-stepping", g, s, t, { record: true });
    assert.equal(res.found, true);
    assert.ok(close(res.cost, ref.cost), `${city} Delta-Stepping cost ${res.cost} vs ${ref.cost}`);
    assert.equal(validatePath(g, res.path, s, t).ok, true);
    assert.ok(res.note.includes("buckets"));

    const blocked = new Uint8Array(g.segCount);
    blocked[segOnPath(g, ref.path, Math.floor(ref.path.length / 2))] = 1;
    const refB = runAlgorithm("dijkstra", g, s, t, { blocked });
    const resB = runAlgorithm("delta-stepping", g, s, t, { record: true, blocked });
    assert.equal(resB.found, refB.found);
    if (refB.found) {
      assert.ok(close(resB.cost, refB.cost), `${city} blocked Delta-Stepping cost ${resB.cost} vs ${refB.cost}`);
      assert.equal(validatePath(g, resB.path, s, t, blocked).ok, true);
    }
  }
});

test("Physarum slime mould prunes veins, streams snapshots, and yields a valid directed route", () => {
  const g = fixture("rome");
  const [s, t] = pickReachablePair(g);
  const snaps: number[] = [];
  const r = physarumRoute(g, s, t, {
    steps: 36,
    snapshotMs: 0,
    onSnapshot: (snap) => snaps.push(snap.step),
  });
  assert.equal(r.ok, true, r.note);
  assert.ok(snaps.length >= 2);
  assert.equal(snaps[snaps.length - 1], 36);
  const check = validatePath(g, r.path, s, t);
  assert.equal(check.ok, true, check.reason);
  assert.ok(close(check.cost, r.pathCost));
  assert.ok(r.stretch >= 1 - 1e-6, `stretch ${r.stretch} >= 1`);
  assert.ok(r.survivingTubes < r.tubes, `Physarum pruned tubes (${r.survivingTubes} < ${r.tubes})`);
});

test("Ant Colony Optimization streams pheromone waves and yields a valid directed route", () => {
  const g = fixture("lisbon");
  const [s, t] = pickReachablePair(g);
  const snaps: number[] = [];
  const r = acoRoute(g, s, t, {
    iterations: 28,
    ants: 24,
    snapshotMs: 0,
    onSnapshot: (snap) => snaps.push(snap.iteration),
  });
  assert.equal(r.ok, true, r.note);
  assert.ok(snaps.length >= 2);
  assert.equal(snaps[snaps.length - 1], 28);
  assert.ok(r.antsReached > 0);
  const check = validatePath(g, r.bestPath, s, t);
  assert.equal(check.ok, true, check.reason);
  assert.ok(close(check.cost, r.bestCost));
  assert.ok(r.stretch >= 1 - 1e-6, `stretch ${r.stretch} >= 1`);
});
