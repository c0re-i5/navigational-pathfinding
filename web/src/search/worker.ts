/// <reference lib="webworker" />
import { GraphBuilder, type OverpassElement } from "../graph/build.ts";
import type { CsrGraph } from "../graph/types.ts";
import { buildAlt, prepareChain, runAlgorithm, type AlgoId, type AltData, type ChainIndex } from "./algorithms.ts";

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
  blockKey?: string;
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
