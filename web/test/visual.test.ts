import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { graphFromEdges } from "../src/graph/build.ts";
import type { CsrGraph } from "../src/graph/types.ts";
import { ALGORITHMS, runAlgorithm, type SearchResult } from "../src/search/algorithms.ts";
import { buildCh, queryCh } from "../src/lab/ch.ts";
import { freeEnergyRoute } from "../src/lab/rsp.ts";
import { autoObstacles, homotopyRoutes } from "../src/lab/homotopy.ts";

function extract(name: string): CsrGraph {
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/" + name + ".json", import.meta.url)), "utf8"));
  return graphFromEdges(raw);
}

function hasEdge(g: CsrGraph, a: number, b: number): boolean {
  for (let e = g.fwdOff[a]; e < g.fwdOff[a + 1]; e++) if (g.fwdTo[e] === b) return true;
  for (let e = g.fwdOff[b]; e < g.fwdOff[b + 1]; e++) if (g.fwdTo[e] === a) return true;
  return false;
}

/** Every filament is a walk on road segments (consecutive nodes joined by an edge), except CH shortcuts. */
function checkLinks(g: CsrGraph, r: SearchResult, chShortcuts = false): { filaments: number; shortcuts: number } {
  assert.equal(r.links.length, r.order.length + 1, r.id + " links parallel to order");
  assert.equal(r.linkKind.length, r.order.length);
  let filaments = 0;
  let shortcuts = 0;
  const seen = new Set<number>();
  for (let i = 0; i < r.order.length; i++) {
    const a = r.links[i];
    const b = r.links[i + 1];
    const u = r.order[i];
    const repeat = seen.has(u);
    seen.add(u);
    if (b === a) {
      continue;
    }
    filaments++;
    const first = r.linkNodes[a];
    const last = r.linkNodes[b - 1];
    assert.ok(first === u || last === u, r.id + " filament " + i + " touches its settled node");
    if (r.linkKind[i] === 2) {
      shortcuts++;
      assert.ok(chShortcuts, r.id + " drew a shortcut outside CH");
      continue;
    }
    assert.ok(!repeat || r.id === "bounded" || r.id === "corridor", r.id + " repeat settle has a filament");
    for (let k = a; k + 1 < b; k++) {
      assert.ok(hasEdge(g, r.linkNodes[k], r.linkNodes[k + 1]), r.id + " filament leaves the roads");
    }
  }
  return { filaments, shortcuts };
}

for (const name of ["chicago", "rome", "lisbon"]) {
  test("search filaments follow the roads and point back to a parent: " + name, () => {
    const g = extract(name);
    let s = 0;
    let t = 0;
    let best = -1;
    for (let i = 0; i < g.n; i += 7) {
      for (let j = 3; j < g.n; j += 11) {
        const d = (g.lat[i] - g.lat[j]) ** 2 + (g.lng[i] - g.lng[j]) ** 2;
        if (d > best) {
          best = d;
          s = i;
          t = j;
        }
      }
    }
    for (const spec of ALGORITHMS) {
      const r = runAlgorithm(spec.id, g, s, t, { record: true });
      const { filaments } = checkLinks(g, r, spec.id.startsWith("ch-"));
      if (r.order.length > 1) assert.ok(filaments > r.order.length * 0.8, spec.id + " has filaments for most settled nodes (" + filaments + "/" + r.order.length + ")");
      // Each non-root settled node is reached from a node settled no later than itself.
      const at = new Map<number, number>();
      r.order.forEach((u, i) => {
        if (!at.has(u)) at.set(u, i);
      });
      for (let i = 0; i < r.order.length; i++) {
        const a = r.links[i];
        if (r.links[i + 1] === a) continue;
        const u = r.order[i];
        const p = r.linkNodes[a] === u ? r.linkNodes[r.links[i + 1] - 1] : r.linkNodes[a];
        if (spec.id === "chain") continue; // parents are junctions; shape points are interiors
        assert.ok((at.get(p) ?? Infinity) <= i, spec.id + " parent settled after its child");
      }
    }
  });
}

test("CH build progress reports grow monotonically and end at 100%", () => {
  const g = extract("lisbon");
  const reports: { c: number; n: number }[] = [];
  let nodes = 0;
  const ch = buildCh(g, "edge-difference", null, {
    everyMs: 0,
    onProgress: (p) => {
      reports.push({ c: p.contracted, n: p.total });
      nodes += p.nodes.length;
      assert.equal(p.arcs.length % 3, 0);
    },
  });
  assert.ok(reports.length > 1);
  for (let i = 1; i < reports.length; i++) assert.ok(reports[i].c >= reports[i - 1].c);
  assert.equal(reports[reports.length - 1].c, g.n);
  assert.equal(nodes, g.n);
  const q = queryCh(ch, 10, 2000, true);
  assert.equal(q.parent.length, q.order.length);
  assert.equal(q.side.length, q.order.length);
  if (q.found) assert.ok(q.meet >= 0);
});

test("RSP sweep snapshots arrive and the last forward snapshot matches the final flow", () => {
  const g = extract("rome");
  const snaps: { phase: string; flow: Float32Array }[] = [];
  const r = freeEnergyRoute(g, 5, 800, { T: 0.05, snapshotMs: 0, onSnapshot: (s) => snaps.push({ phase: s.phase, flow: s.flow }) });
  assert.ok(snaps.length >= 2);
  assert.equal(snaps[0].phase, "back");
  const last = snaps[snaps.length - 1];
  assert.equal(last.phase, "fwd");
  assert.equal(last.flow.length, r.flow.length);
  for (let i = 0; i < r.flow.length; i++) assert.ok(Math.abs(last.flow[i] - r.flow[i]) < 1e-5);
});

test("homotopy classes stream out in the same order as the final list", () => {
  const g = extract("lisbon");
  const s = 1823;
  const t = 246;
  const obstacles = autoObstacles(g, s, t, { max: 3 });
  const streamed: string[] = [];
  const h = homotopyRoutes(g, s, t, { K: 4, obstacles, onRoute: (route, i) => streamed.push(i + ":" + route.signature.join(",")) });
  assert.deepEqual(streamed, h.routes.map((r, i) => i + ":" + r.signature.join(",")));
});
