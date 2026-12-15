import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { nearestSegment, snapToNode } from "./graph/build.ts";
import { assertCoverage, fetchTiles, searchCity, type Bbox, type GeocodeHit } from "./graph/load.ts";
import { TILE_DEG, expandBox, tileKey, unionBox, type Coverage } from "./graph/tiles.ts";
import type { CsrGraph } from "./graph/types.ts";
import { Overlay } from "./overlay.ts";
import { ALGORITHMS, type AlgoId, type SearchResult } from "./search/algorithms.ts";

/** City boundaries from Nominatim. These are whole municipalities, not a downtown window. */
const PRESETS: { name: string; box: Bbox }[] = [
  { name: "Chicago", box: { south: 41.644531, west: -87.940088, north: 42.023053, east: -87.524124 } },
  { name: "Rome", box: { south: 41.655642, west: 12.234442, north: 42.141029, east: 12.85576 } },
  { name: "Lisbon", box: { south: 38.691399, west: -9.229836, north: 38.796758, east: -9.086333 } },
];

const DEFAULT_ON = new Set<AlgoId>(["dijkstra", "astar", "bi-astar", "greedy", "chain"]);

const statusEl = document.querySelector<HTMLElement>("#status")!;
const graphStat = document.querySelector<HTMLElement>("#graph-stat")!;
const rowsEl = document.querySelector<HTMLElement>("#rows")!;
const hitsEl = document.querySelector<HTMLElement>("#hits")!;
const cityInput = document.querySelector<HTMLInputElement>("#city")!;
const speedInput = document.querySelector<HTMLInputElement>("#speed")!;
const speedRead = document.querySelector<HTMLElement>("#speed-read")!;
const modeBtn = document.querySelector<HTMLButtonElement>("#mode")!;
const pauseBtn = document.querySelector<HTMLButtonElement>("#pause")!;

const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/dark",
  center: [0, 20],
  zoom: 1.5,
  fadeDuration: 0,
});

const canvas = document.querySelector<HTMLCanvasElement>("#overlay")!;
const overlay = new Overlay(map, canvas);

let graph: CsrGraph | null = null;
let graphId = 0;
let blocked: Uint8Array | null = null;
let startNode: number | null = null;
let goalNode: number | null = null;
let closureMode = false;
let place: "start" | "goal" = "start";
let results: SearchResult[] = [];
let shown = 0;
let playing = false;
let playNoted = false;
let worker: Worker | null = null;
let loading = false;
let loadedBox: Bbox | null = null;
let loadedTiles = new Set<string>();
let junctions = 0;
const rpcWait = new Map<number, (msg: WorkerReply) => void>();
let rpcSeq = 0;

interface WorkerReply {
  id: number;
  type: string;
  message?: string;
  results?: SearchResult[];
  graph?: CsrGraph;
  buildMs?: number;
  chainMs?: number;
  junctions?: number;
}

const selected = new Set<AlgoId>(DEFAULT_ON);

function say(text: string): void {
  statusEl.textContent = text;
}

function fmtM(meters: number): string {
  if (!Number.isFinite(meters)) return "—";
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${meters.toFixed(0)} m`;
}

function blockKey(): string {
  if (!blocked) return "0";
  let n = 0;
  let h = 0;
  for (let i = 0; i < blocked.length; i++) {
    if (!blocked[i]) continue;
    n++;
    h = (Math.imul(h, 33) + i) >>> 0;
  }
  return `${n}:${h}`;
}

function renderAlgos(): void {
  const host = document.querySelector<HTMLElement>("#algos")!;
  host.replaceChildren();
  for (const algo of ALGORITHMS) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = selected.has(algo.id);
    box.disabled = algo.id === "dijkstra";
    box.addEventListener("change", () => {
      if (box.checked) selected.add(algo.id);
      else selected.delete(algo.id);
    });
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = algo.color;
    const name = document.createElement("span");
    name.textContent = algo.name;
    name.title = algo.summary;
    label.append(box, swatch, name);
    if (!algo.optimal) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "not optimal";
      label.append(badge);
    } else if (algo.experimental) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "experimental";
      label.append(badge);
    }
    host.append(label);
  }
}

function renderPresets(): void {
  const host = document.querySelector<HTMLElement>("#presets")!;
  for (const preset of PRESETS) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = preset.name;
    button.addEventListener("click", () => {
      void loadBox(preset.box, preset.name, false);
    });
    host.append(button);
  }
}

function renderTable(): void {
  const ref = results.find((r) => r.id === "dijkstra" && r.found);
  rowsEl.replaceChildren();
  for (const result of results) {
    const spec = ALGORITHMS.find((a) => a.id === result.id)!;
    const tr = document.createElement("tr");
    const delta = ref && result.found && ref.cost > 0 ? ((result.cost - ref.cost) / ref.cost) * 100 : null;
    const valid = result.found ? "yes" : "no";
    const deltaText = !result.found ? "—" : delta === null ? "—" : delta < 0.05 && delta > -0.05 ? "0" : delta.toFixed(1);
    const ms = result.preprocessMs > 0 ? `${result.timeMs.toFixed(1)}+${result.preprocessMs.toFixed(0)}` : result.timeMs.toFixed(1);
    const cells = [spec.name, result.explored.toLocaleString(), ms, result.found ? fmtM(result.cost) : "—", deltaText, valid];
    cells.forEach((text, i) => {
      const td = document.createElement("td");
      if (i === 0) td.className = "name";
      td.textContent = text;
      if (i === 0) td.title = result.note ? `${spec.summary} ${result.note}` : spec.summary;
      tr.append(td);
    });
    rowsEl.append(tr);
  }
}

function syncOverlay(full = true): void {
  overlay.graph = graph;
  overlay.blocked = blocked;
  overlay.start = startNode;
  overlay.goal = goalNode;
  overlay.results = results;
  overlay.shown = shown;
  overlay.colors = new Map(ALGORITHMS.map((a) => [a.id, a.color]));
  if (full) {
    overlay.epoch++;
    overlay.pushRoads();
  }
  overlay.repaint();
}

function clearRun(): void {
  playing = false;
  playNoted = false;
  results = [];
  shown = 0;
  pauseBtn.textContent = "Pause";
  renderTable();
  syncOverlay();
}

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./search/worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<WorkerReply>) => {
      const reply = ev.data;
      const waiter = rpcWait.get(reply.id);
      if (!waiter) return;
      rpcWait.delete(reply.id);
      waiter(reply);
    };
    worker.onerror = () => say("The search worker failed to start.");
  }
  return worker;
}

function rpc(msg: Record<string, unknown>): Promise<WorkerReply> {
  const id = ++rpcSeq;
  return new Promise((resolve, reject) => {
    rpcWait.set(id, (reply) => {
      if (reply.type === "error") reject(new Error(reply.message ?? "Search failed"));
      else resolve(reply);
    });
    ensureWorker().postMessage({ ...msg, id });
  });
}

async function loadBox(box: Bbox, label: string, expand: boolean): Promise<void> {
  if (loading) {
    say("A load is already running.");
    return;
  }
  loading = true;
  const started = performance.now();
  try {
    const target = expand && loadedBox ? unionBox(loadedBox, box) : box;
    const { tiles, failed, plan } = await fetchTiles(target, say, 3, expand ? loadedTiles : undefined);
    if (!expand) {
      await rpc({ type: "reset" });
      loadedTiles = new Set();
      loadedBox = null;
    }
    let added = 0;
    for (const tile of tiles) {
      if (!tile.ok) continue;
      loadedTiles.add(tileKey(tile.box));
      if (!tile.elements.length) continue;
      await rpc({ type: "add", elements: tile.elements });
      added++;
    }
    if (!expand) {
      for (const tile of plan.tiles) {
        if (tiles.some((got) => got.ok && tileKey(got.box) === tileKey(tile))) loadedTiles.add(tileKey(tile));
      }
    }
    graphId++;
    say(`${label}: building the graph in the worker…`);
    const ready = await rpc({ type: "finish", graphId });
    if (!ready.graph || ready.graph.fwdTo.length === 0) {
      throw new Error(failed.length ? `No roads. ${failed[0]}` : "No drivable roads in this area.");
    }
    graph = ready.graph;
    junctions = ready.junctions ?? 0;
    loadedBox = coverOf(plan);
    const previousBlocked = blocked;
    blocked = new Uint8Array(graph.segCount);
    if (expand && previousBlocked) {
      blocked.set(previousBlocked.subarray(0, Math.min(previousBlocked.length, blocked.length)));
    }
    if (!expand) {
      startNode = null;
      goalNode = null;
      place = "start";
    }
    clearRun();
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    graphStat.textContent = `${label} · ${graph.n.toLocaleString()} nodes · ${graph.fwdTo.length.toLocaleString()} edges · ${junctions.toLocaleString()} junctions`;
    const failNote = failed.length ? ` ${failed.length} tiles failed and were skipped.` : "";
    say(
      `Loaded ${label} in ${secs} s (${added} new tiles, chain contraction ${(ready.chainMs ?? 0).toFixed(0)} ms).${failNote} Click a road for the start.`,
    );
    if (!expand) {
      map.fitBounds(
        [
          [box.west, box.south],
          [box.east, box.north],
        ],
        { padding: 36, duration: 700 },
      );
    }
    syncOverlay(true);
  } catch (err) {
    say(err instanceof Error ? err.message : String(err));
  } finally {
    loading = false;
  }
}

function coverOf(plan: Coverage): Bbox {
  let south = Infinity;
  let west = Infinity;
  let north = -Infinity;
  let east = -Infinity;
  for (const tile of plan.tiles) {
    south = Math.min(south, tile.south);
    west = Math.min(west, tile.west);
    north = Math.max(north, tile.north);
    east = Math.max(east, tile.east);
  }
  return { south, west, north, east };
}

async function race(): Promise<void> {
  if (!graph || startNode === null || goalNode === null) {
    say("Load roads, then set a start and a goal.");
    return;
  }
  if (startNode === goalNode) {
    say("Start and goal are the same intersection.");
    return;
  }
  const algos = ALGORITHMS.map((a) => a.id).filter((id) => selected.has(id));
  say("Searching…");
  playing = false;
  try {
    const reply = await rpc({
      type: "run",
      start: startNode,
      goal: goalNode,
      algos,
      blocked,
      graphId,
      blockKey: blockKey(),
    });
    results = reply.results ?? [];
    shown = 0;
    playing = true;
    playNoted = false;
    pauseBtn.textContent = "Pause";
    renderTable();
    syncOverlay(true);
    const n = results.reduce((s, r) => s + r.explored, 0);
    say(`Computed ${results.length} searches, ${n.toLocaleString()} expansions. Playing the race.`);
  } catch (err) {
    say(err instanceof Error ? err.message : String(err));
  }
}

function maxFrame(): number {
  return results.reduce((m, r) => Math.max(m, r.order.length), 0);
}

function tick(): void {
  if (playing && results.length) {
    const speed = Number(speedInput.value);
    shown = Math.min(maxFrame(), shown + speed);
    if (shown >= maxFrame()) {
      playing = false;
      pauseBtn.textContent = "Pause";
      if (!playNoted) {
        playNoted = true;
        say("Playback finished.");
      }
    }
    syncOverlay(false);
  }
  requestAnimationFrame(tick);
}

map.on("click", (ev) => {
  if (!graph) {
    say("Load roads before placing pins.");
    return;
  }
  if (closureMode) {
    const seg = nearestSegment(graph, ev.lngLat.lat, ev.lngLat.lng, (lat, lng) => map.project([lng, lat]), 18);
    if (seg === null || !blocked) {
      say("No road segment under the cursor.");
      return;
    }
    blocked[seg] = blocked[seg] ? 0 : 1;
    const closed = blocked.reduce((s, v) => s + v, 0);
    say(blocked[seg] ? `Closed a segment. ${closed} closed.` : `Reopened a segment. ${closed} closed.`);
    syncOverlay();
    if (startNode !== null && goalNode !== null && results.length) race();
    return;
  }
  const snap = snapToNode(graph, ev.lngLat.lat, ev.lngLat.lng);
  if (!snap || snap.meters > 80) {
    say("No loaded road within 80 m.");
    return;
  }
  if (place === "start" || startNode === null) {
    startNode = snap.node;
    place = "goal";
    say("Start set. Click the goal.");
  } else {
    goalNode = snap.node;
    place = "start";
    say("Goal set. Race when ready. The next click moves the start.");
  }
  syncOverlay();
});

document.querySelector<HTMLFormElement>("#search-form")!.addEventListener("submit", (ev) => {
  ev.preventDefault();
  void (async () => {
    try {
      say("Asking Nominatim…");
      const hits = await searchCity(cityInput.value);
      hitsEl.replaceChildren();
      if (!hits.length) {
        hitsEl.hidden = true;
        say("No matching place.");
        return;
      }
      hitsEl.hidden = false;
      for (const hit of hits) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = hit.label;
        button.addEventListener("click", () => {
          hitsEl.hidden = true;
          const name = hit.label.split(",")[0] || hit.label;
          void loadBox(boxForHit(hit), name, false);
        });
        hitsEl.append(button);
      }
      say("Pick a match. A city loads its boundary when that fits; a huge region loads a window around the center.");
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
    }
  })();
});

function viewBox(): Bbox {
  const b = map.getBounds();
  return { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
}

function boxForHit(hit: GeocodeHit): Bbox {
  if (hit.box) {
    try {
      assertCoverage(hit.box);
      return hit.box;
    } catch {
      /* boundary is past the tile cap; fall back to a window on the center */
    }
  }
  return {
    south: hit.lat - 0.08,
    north: hit.lat + 0.08,
    west: hit.lng - 0.1,
    east: hit.lng + 0.1,
  };
}

document.querySelector("#load-view")!.addEventListener("click", () => {
  void loadBox(viewBox(), "Current view", false);
});

document.querySelector("#load-more")!.addEventListener("click", () => {
  const view = viewBox();
  if (!loadedBox) {
    void loadBox(view, "Current view", false);
    return;
  }
  const viewInside =
    view.south >= loadedBox.south &&
    view.north <= loadedBox.north &&
    view.west >= loadedBox.west &&
    view.east <= loadedBox.east;
  const target = viewInside ? expandBox(loadedBox, TILE_DEG) : unionBox(loadedBox, view);
  void loadBox(target, "Around here", true);
});

modeBtn.addEventListener("click", () => {
  closureMode = !closureMode;
  modeBtn.setAttribute("aria-pressed", closureMode ? "true" : "false");
  modeBtn.textContent = closureMode ? "Placing pins" : "Close roads";
  say(closureMode ? "Click a road to close or reopen it. A finished race reruns." : "Click the map to place pins.");
});

document.querySelector("#race")!.addEventListener("click", race);
pauseBtn.addEventListener("click", () => {
  if (!results.length) return;
  playing = !playing;
  pauseBtn.textContent = playing ? "Pause" : "Play";
});
document.querySelector("#step")!.addEventListener("click", () => {
  if (!results.length) return;
  playing = false;
  pauseBtn.textContent = "Play";
  shown = Math.min(maxFrame(), shown + 1);
  syncOverlay(false);
});
speedInput.addEventListener("input", () => {
  speedRead.textContent = speedInput.value;
});

window.addEventListener("keydown", (ev) => {
  if (ev.key === " " && document.activeElement?.tagName !== "INPUT") {
    ev.preventDefault();
    pauseBtn.click();
  }
});

renderAlgos();
renderPresets();
requestAnimationFrame(tick);
say("Search a city or load the roads in view.");
