import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { nearestSegment, snapToNode } from "./graph/build.ts";
import { loadRoads, searchCity, windowAround, type Bbox } from "./graph/load.ts";
import type { CsrGraph } from "./graph/types.ts";
import { Overlay } from "./overlay.ts";
import { ALGORITHMS, type AlgoId, type SearchResult } from "./search/algorithms.ts";

const PRESETS: { name: string; lat: number; lng: number; dLat: number; dLng: number }[] = [
  { name: "Chicago", lat: 41.8835, lng: -87.632, dLat: 0.009, dLng: 0.011 },
  { name: "Rome", lat: 41.8982, lng: 12.4765, dLat: 0.008, dLng: 0.01 },
  { name: "Thunder Bay", lat: 48.3822, lng: -89.246, dLat: 0.014, dLng: 0.02 },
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
      void loadBox(windowAround(preset.lat, preset.lng, preset.dLat, preset.dLng), preset.name);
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

function syncOverlay(): void {
  overlay.graph = graph;
  overlay.blocked = blocked;
  overlay.start = startNode;
  overlay.goal = goalNode;
  overlay.results = results;
  overlay.shown = shown;
  overlay.colors = new Map(ALGORITHMS.map((a) => [a.id, a.color]));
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

async function loadBox(box: Bbox, label: string): Promise<void> {
  try {
    const g = await loadRoads(box, say);
    graph = g;
    graphId++;
    blocked = new Uint8Array(g.segCount);
    startNode = null;
    goalNode = null;
    place = "start";
    clearRun();
    const nodes = g.n.toLocaleString();
    const edges = g.fwdTo.length.toLocaleString();
    graphStat.textContent = `${label} · ${nodes} nodes · ${edges} directed edges`;
    say(`Loaded ${label}. Click a road for the start.`);
    map.fitBounds(
      [
        [box.west, box.south],
        [box.east, box.north],
      ],
      { padding: 36, duration: 700 },
    );
    syncOverlay();
  } catch (err) {
    say(err instanceof Error ? err.message : String(err));
  }
}

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./search/worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<{ type: string; results?: SearchResult[]; message?: string }>) => {
      if (ev.data.type === "error") {
        say(ev.data.message ?? "Search failed");
        return;
      }
      results = ev.data.results ?? [];
      shown = 0;
      playing = true;
      playNoted = false;
      pauseBtn.textContent = "Pause";
      renderTable();
      syncOverlay();
      const n = results.reduce((s, r) => s + r.explored, 0);
      say(`Computed ${results.length} searches, ${n.toLocaleString()} expansions. Playing the race.`);
    };
    worker.onerror = () => say("The search worker failed to start.");
  }
  return worker;
}

function race(): void {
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
  ensureWorker().postMessage({
    type: "run",
    graph,
    start: startNode,
    goal: goalNode,
    algos,
    blocked,
    graphId,
    blockKey: blockKey(),
  });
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
    syncOverlay();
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
          void loadBox(windowAround(hit.lat, hit.lng, 0.01, 0.012), hit.label.split(",")[0] || hit.label);
        });
        hitsEl.append(button);
      }
      say("Pick a match. A window around its center will load, not the whole city.");
    } catch (err) {
      say(err instanceof Error ? err.message : String(err));
    }
  })();
});

document.querySelector("#load-view")!.addEventListener("click", () => {
  const b = map.getBounds();
  void loadBox(
    { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() },
    "Current view",
  );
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
  syncOverlay();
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
