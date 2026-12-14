/// <reference lib="webworker" />
import type { CsrGraph } from "../graph/types.ts";
import { buildAlt, runAlgorithm, type AlgoId, type AltData } from "./algorithms.ts";

let cache: { key: string; alt: AltData } | null = null;

interface RunMessage {
  type: "run";
  graph: CsrGraph;
  start: number;
  goal: number;
  algos: AlgoId[];
  blocked: Uint8Array | null;
  graphId: number;
  blockKey: string;
}

self.onmessage = (ev: MessageEvent<RunMessage>) => {
  const msg = ev.data;
  if (msg.type !== "run") return;
  try {
    const needsAlt = msg.algos.includes("alt");
    const key = `${msg.graphId}:${msg.blockKey}`;
    let prep = 0;
    if (needsAlt && (!cache || cache.key !== key)) {
      const t = performance.now();
      cache = { key, alt: buildAlt(msg.graph, msg.blocked) };
      prep = performance.now() - t;
    }
    const alt = needsAlt ? cache!.alt : null;
    const results = msg.algos.map((id) => {
      const result = runAlgorithm(id, msg.graph, msg.start, msg.goal, {
        record: true,
        blocked: msg.blocked,
        alt: id === "alt" ? alt : null,
      });
      if (id === "alt") result.preprocessMs = prep;
      return result;
    });
    self.postMessage({ type: "done", results });
  } catch (err) {
    self.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
