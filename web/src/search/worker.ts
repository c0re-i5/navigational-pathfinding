/// <reference lib="webworker" />
import { GraphBuilder, type OverpassElement } from "../graph/build.ts";
import type { CsrGraph } from "../graph/types.ts";
import { buildAlt, prepareChain, runAlgorithm, type AlgoId, type AltData, type ChainIndex } from "./algorithms.ts";
import { freeEnergyRoute } from "../lab/rsp.ts";
import { autoObstacles, crossTable, homotopyRoutes, pathSignature, type Obstacle } from "../lab/homotopy.ts";
import { overlap, penaltyAlternatives, setStats } from "../lab/alternatives.ts";
import { formanCurvature } from "../lab/curvature.ts";
import { arcFlagsFor, chFor } from "./algorithms.ts";
import { physarumRoute } from "../lab/physarum.ts";
import { acoRoute } from "../lab/aco.ts";
import type { ChOrder } from "../lab/ch.ts";

let builder = new GraphBuilder();
let graph: CsrGraph | null = null;
let chain: ChainIndex | null = null;
let graphId = -1;
let altCache: { key: string; alt: AltData } | null = null;
/** Bumped by cancel and by each run. An in-flight search stops posting when this moves. */
let job = 0;

interface Envelope {
  id: number;
  type: string;
  elements?: OverpassElement[];
  start?: number;
  goal?: number;
  algos?: AlgoId[];
  blocked?: Uint8Array | null;
  graphId?: number;
  graph?: CsrGraph;
  blockKey?: string;
  T?: number;
  rho?: number;
  samples?: number;
  K?: number;
  obstacles?: Obstacle[];
  auto?: boolean;
  /** Main-thread token echoed on streamed progress messages. */
  token?: number;
  stream?: boolean;
}

self.onmessage = (ev: MessageEvent<Envelope>) => {
  const msg = ev.data;
  try {
    if (msg.type === "cancel") {
      job++;
      self.postMessage({ id: msg.id, type: "cancelled" });
      return;
    }
    if (msg.type === "run") {
      void runSearch(msg);
      return;
    }
    if (msg.type === "ch-build") {
      if (!graph || msg.graphId !== graphId) {
        self.postMessage({ id: msg.id, type: "error", message: "The road graph is not in the worker yet." });
        return;
      }
      const builds = [];
      for (const id of msg.algos ?? []) {
        const order: ChOrder = id === "ch-ed" ? "edge-difference" : id === "ch-curv" ? "curvature" : "hybrid";
        const t0 = performance.now();
        const { ch, built } = chFor(graph, order, msg.blocked && msg.blocked.some((v) => v) ? msg.blocked : null, {
          everyMs: 150,
          onProgress: (p) => self.postMessage({ id: msg.id, type: "progress", kind: "ch-build", token: msg.token, algo: id, ...p }),
        });
        builds.push({ id, built, shortcuts: ch.shortcuts, ms: performance.now() - t0 });
      }
      self.postMessage({ id: msg.id, type: "ch-build", builds });
      return;
    }
    if (msg.type === "af-build") {
      if (!graph || msg.graphId !== graphId) {
        self.postMessage({ id: msg.id, type: "error", message: "The road graph is not in the worker yet." });
        return;
      }
      const t0 = performance.now();
      const { af, built } = arcFlagsFor(graph, msg.blocked && msg.blocked.some((v) => v) ? msg.blocked : null, {
        everyMs: 120,
        onProgress: (p) => self.postMessage({ id: msg.id, type: "progress", kind: "af-build", token: msg.token, ...p }),
      });
      self.postMessage({ id: msg.id, type: "af-build", built, ms: performance.now() - t0, boundaryTotal: af.boundaryTotal, coreNodes: af.coreNodes });
      return;
    }
    if (msg.type === "lab-rsp" || msg.type === "lab-homotopy" || msg.type === "lab-curvature" || msg.type === "lab-physarum" || msg.type === "lab-aco") {
      if (!graph || msg.graphId !== graphId) {
        self.postMessage({ id: msg.id, type: "error", message: "The road graph is not in the worker yet." });
        return;
      }
      self.postMessage({ id: msg.id, type: msg.type, lab: runLab(graph, msg) });
      return;
    }
    if (msg.type === "restore") {
      // Re-seed a freshly spawned worker after the previous one was terminated mid-build.
      graph = msg.graph ?? null;
      graphId = msg.graphId ?? 0;
      chain = graph && graph.fwdTo.length ? prepareChain(graph, null) : null;
      altCache = null;
      self.postMessage({ id: msg.id, type: "restored" });
      return;
    }
    if (msg.type === "reset") {
      builder = new GraphBuilder();
      graph = null;
      chain = null;
      graphId = -1;
      altCache = null;
      self.postMessage({ id: msg.id, type: "reset" });
      return;
    }
    if (msg.type === "add") {
      builder.add(msg.elements ?? []);
      self.postMessage({ id: msg.id, type: "added", ways: builder.ways });
      return;
    }
    if (msg.type === "finish") {
      const t0 = performance.now();
      graph = builder.finish();
      const built = performance.now();
      chain = graph.fwdTo.length ? prepareChain(graph, null) : null;
      const contracted = performance.now();
      graphId = msg.graphId ?? 0;
      altCache = null;
      self.postMessage({
        id: msg.id,
        type: "ready",
        graph,
        buildMs: built - t0,
        chainMs: contracted - built,
        junctions: chain ? chain.junctions : 0,
      });
      return;
    }
  } catch (err) {
    self.postMessage({ id: msg.id, type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};

async function runSearch(msg: Envelope): Promise<void> {
  const mine = ++job;
  try {
    if (!graph || msg.graphId !== graphId) {
      self.postMessage({ id: msg.id, type: "error", message: "The road graph is not in the worker yet." });
      return;
    }
    const needsAlt = (msg.algos ?? []).includes("alt");
    const key = `${msg.graphId}:${msg.blockKey ?? "0"}`;
    let prep = 0;
    if (needsAlt && (!altCache || altCache.key !== key)) {
      const t = performance.now();
      altCache = { key, alt: buildAlt(graph, msg.blocked ?? null) };
      prep = performance.now() - t;
    }
    const alt = needsAlt && altCache ? altCache.alt : null;
    const results = [];
    for (const id of msg.algos ?? []) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (job !== mine) {
        self.postMessage({ id: msg.id, type: "cancelled" });
        return;
      }
      const result = runAlgorithm(id, graph, msg.start ?? 0, msg.goal ?? 0, {
        record: true,
        blocked: msg.blocked ?? null,
        alt: id === "alt" ? alt : null,
        chain: id === "chain" ? chain : null,
      });
      if (id === "alt") result.preprocessMs = prep;
      results.push(result);
    }
    if (job !== mine) {
      self.postMessage({ id: msg.id, type: "cancelled" });
      return;
    }
    self.postMessage({ id: msg.id, type: "done", results });
  } catch (err) {
    self.postMessage({ id: msg.id, type: "error", message: err instanceof Error ? err.message : String(err) });
  }
}

function runLab(g: CsrGraph, msg: Envelope): unknown {
  const blocked = msg.blocked ?? null;
  if (msg.type === "lab-curvature") {
    const c = formanCurvature(g, blocked);
    return { seg: c.seg, mean: c.mean, min: c.min, max: c.max, junctions: c.junctions, cells: c.cells, timeMs: c.timeMs };
  }
  const s = msg.start ?? 0;
  const t = msg.goal ?? 0;
  if (msg.type === "lab-rsp") {
    const r = freeEnergyRoute(g, s, t, {
      T: msg.T ?? 0.01,
      rho: msg.rho ?? 1.4,
      samples: msg.samples ?? 5,
      seed: 1,
      blocked,
      snapshotMs: 110,
      onSnapshot: msg.stream
        ? (snap) => self.postMessage({ id: msg.id, type: "progress", kind: "rsp", token: msg.token, T: msg.T ?? 0.01, ...snap })
        : undefined,
    });
    return r;
  }
  if (msg.type === "lab-physarum") {
    return physarumRoute(g, s, t, {
      rho: msg.rho ?? 1.4,
      steps: 36,
      blocked,
      snapshotMs: 90,
      onSnapshot: msg.stream
        ? (snap) => self.postMessage({ id: msg.id, type: "progress", kind: "physarum", token: msg.token, ...snap })
        : undefined,
    });
  }
  if (msg.type === "lab-aco") {
    return acoRoute(g, s, t, {
      rho: msg.rho ?? 1.4,
      iterations: 40,
      ants: 28,
      blocked,
      snapshotMs: 90,
      onSnapshot: msg.stream
        ? (snap) => self.postMessage({ id: msg.id, type: "progress", kind: "aco", token: msg.token, ...snap })
        : undefined,
    });
  }
  // Homotopy classes plus the edge-penalty baseline (cheap enough to run live; Yen is in the benchmark).
  const t0 = performance.now();
  const user = msg.obstacles ?? [];
  const auto = msg.auto ? autoObstacles(g, s, t, { max: 3, blocked }) : [];
  const obstacles = [...user, ...auto].slice(0, 5);
  const autoMs = performance.now() - t0;
  self.postMessage({ id: msg.id, type: "progress", kind: "hom-holes", token: msg.token, obstacles });
  const h = homotopyRoutes(g, s, t, {
    K: msg.K ?? 4,
    obstacles,
    blocked,
    onRoute: (route, index) => self.postMessage({ id: msg.id, type: "progress", kind: "hom-route", token: msg.token, route, index }),
  });
  const table = crossTable(g, s, t, obstacles);
  const sig = (p: number[]) => pathSignature(g, p, table, blocked).join(",");
  const base = h.routes.length ? h.routes[0].cost : NaN;
  const overlaps = h.routes.map((r) => (h.routes.length ? overlap(g, h.routes[0].path, r.path, blocked) : NaN));
  const pen = penaltyAlternatives(g, s, t, msg.K ?? 4, blocked);
  return {
    ...h,
    autoMs,
    overlaps,
    homotopyStats: setStats(g, h.routes, base, sig, blocked),
    penaltyStats: setStats(g, pen, base, sig, blocked),
  };
}
