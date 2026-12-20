import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { nearestSegment, snapToNode } from "./graph/build.ts";
import { assertCoverage, fetchTiles, reversePlace, searchCity, shortPlace, type Bbox, type GeocodeHit } from "./graph/load.ts";
import { TILE_DEG, expandBox, tileKey, unionBox, type Coverage } from "./graph/tiles.ts";
import type { CsrGraph } from "./graph/types.ts";
import { Overlay, type LabCanvasLine, type LabLine, type LabPoint } from "./overlay.ts";
import type { RspResult } from "./lab/rsp.ts";
import type { Obstacle } from "./lab/homotopy.ts";
import type { PhysarumResult } from "./lab/physarum.ts";
import type { AcoResult } from "./lab/aco.ts";
import type { RegionBox } from "./lab/arcflags.ts";
import { ALGORITHMS, type AlgoId, type SearchResult } from "./search/algorithms.ts";

/** City boundaries from Nominatim. These are whole municipalities, not a downtown window. */
const PRESETS: { name: string; place: string; box: Bbox }[] = [
  { name: "Chicago", place: "Chicago, United States", box: { south: 41.644531, west: -87.940088, north: 42.023053, east: -87.524124 } },
  { name: "Rome", place: "Rome, Italy", box: { south: 41.655642, west: 12.234442, north: 42.141029, east: 12.85576 } },
  { name: "Lisbon", place: "Lisbon, Portugal", box: { south: 38.691399, west: -9.229836, north: 38.796758, east: -9.086333 } },
];

const DEFAULT_ON = new Set<AlgoId>(["dijkstra", "astar", "bi-astar", "greedy", "chain"]);

// Lab state (declared early: loading and New run reset it).
type LabMode = "off" | "rsp" | "hom" | "physarum" | "aco";
let labMode: LabMode = "off";
let labCurv = false;
let labPlacing = false;
let labHoles: Obstacle[] = [];
let labAutoHoles: Obstacle[] = [];
let labModeLines: LabLine[] = [];
let labCurvLines: LabLine[] = [];
let labSeq = 0;
let labTimer = 0;
const labOut = document.querySelector<HTMLElement>("#lab-out")!;
const labT = document.querySelector<HTMLInputElement>("#lab-t")!;
const labTRead = document.querySelector<HTMLElement>("#lab-t-read")!;
const labK = document.querySelector<HTMLInputElement>("#lab-k")!;
const labKRead = document.querySelector<HTMLElement>("#lab-k-read")!;
const labAuto = document.querySelector<HTMLInputElement>("#lab-auto")!;
const labClosureHoles = document.querySelector<HTMLInputElement>("#lab-closure-holes")!;
const CLASS_COLOURS = ["#ffffff", "#22d3ee", "#f472b6", "#a3e635", "#fb923c"];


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
/** Dijkstra cost for the current run; always computed so Δ% works even when Dijkstra is hidden. */
let refCost: number | null = null;
let playing = false;
let playNoted = false;
let worker: Worker | null = null;
let loading = false;
let loadedBox: Bbox | null = null;
let loadedTiles = new Set<string>();
/** Bumped by Clear loaded roads so a load still in flight cannot bring the old roads back. */
let loadEpoch = 0;
let junctions = 0;
let placeName = "";
let runToken = 0;
let hashLock = false;
let hashTimer = 0;
const rpcWait = new Map<number, (msg: WorkerReply) => void>();
let rpcSeq = 0;

interface ProgressMsg extends WorkerReply {
  kind: "ch-build" | "af-build" | "rsp" | "hom-holes" | "hom-route" | "physarum" | "aco";
  doneRegions?: number;
  totalRegions?: number;
  doneBoundary?: number;
  totalBoundary?: number;
  boxes?: RegionBox[];
  step?: number;
  totalSteps?: number;
  conductivity?: Float32Array;
  iteration?: number;
  totalIterations?: number;
  pheromone?: Float32Array;
  bestCost?: number;
  bestPath?: number[];
  token?: number;
  algo?: AlgoId;
  contracted?: number;
  total?: number;
  shortcuts?: number;
  nodes?: Uint32Array;
  arcs?: Uint32Array;
  phase?: "back" | "fwd";
  sweeps?: number;
  T?: number;
  edges?: Uint32Array;
  flow?: Float32Array;
  obstacles?: Obstacle[];
  route?: { path: number[]; cost: number; signature: number[]; stretch: number };
  index?: number;
}

interface WorkerReply {
  id: number;
  type: string;
  message?: string;
  results?: SearchResult[];
  graph?: CsrGraph;
  buildMs?: number;
  chainMs?: number;
  junctions?: number;
  lab?: unknown;
}

const selected = new Set<AlgoId>(DEFAULT_ON);

function say(text: string): void {
  statusEl.textContent = text;
}

function setPlace(name: string): void {
  placeName = name;
  const hud = document.querySelector<HTMLElement>("#place-name")!;
  hud.textContent = name || "No place loaded";
  document.title = name ? `${name} · Pathfinder` : "Pathfinder";
  renderTable();
  writeHash();
}

function pinPair(node: number | null): string {
  if (!graph || node === null) return "—";
  return `${graph.lat[node].toFixed(4)}, ${graph.lng[node].toFixed(4)}`;
}

function showRunHint(on: boolean): void {
  document.querySelector<HTMLElement>("#run-hint")!.hidden = !on;
}

/** True while a synchronous preprocessing build (CH / Arc Flags) occupies the worker. */
let blockingBuild = false;
/** Set after the worker is terminated; the next request re-seeds it with the loaded graph. */
let workerNeedsGraph = false;

/**
 * A CH build runs synchronously inside the worker, so a posted "cancel" would sit in its queue
 * until the build finishes (many minutes for CH · curvature on a big load). Terminating the worker
 * stops it instantly; it is respawned and re-seeded from the main-thread copy of the graph.
 */
function terminateWorker(): void {
  if (worker) worker.terminate();
  worker = null;
  blockingBuild = false;
  const waiters = [...rpcWait.values()];
  rpcWait.clear();
  for (const w of waiters) w({ id: -1, type: "cancelled" });
  workerNeedsGraph = !!graph;
  chLive = null;
  chFadeFrame = 0;
  overlay.setLabCanvas({ lines: [], dots: [], dotColor: "#fff", peak: -1 });
  pauseBtn.textContent = "Pause";
}

function cancelSearch(): void {
  runToken++;
  playing = false;
  if (blockingBuild) {
    terminateWorker();
    return;
  }
  if (worker) worker.postMessage({ type: "cancel", id: ++rpcSeq });
}

function clearResults(): void {
  cancelSearch();
  raceLive = false;
  playNoted = false;
  results = [];
  shown = 0;
  pauseBtn.textContent = "Pause";
  renderTable();
  syncOverlay(true);
  renderLab();
}

function newRun(): void {
  labMode = "off";
  labModeLines = [];
  syncLabButtons();
  renderLab();
  const keep = document.querySelector<HTMLInputElement>("#keep-closures")!.checked;
  clearResults();
  startNode = null;
  goalNode = null;
  place = "start";
  closureMode = false;
  modeBtn.setAttribute("aria-pressed", "false");
  modeBtn.textContent = "Close roads";
  if (!keep && blocked && graph) blocked = new Uint8Array(graph.segCount);
  syncOverlay(true);
  writeHash();
  showRunHint(true);
  say(graph ? "New run. Click the map to set the start." : "New run. Load roads, then click the map to set the start.");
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
    box.addEventListener("change", () => {
      if (box.checked) selected.add(algo.id);
      else selected.delete(algo.id);
      writeHash();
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
      void loadBox(preset.box, preset.place, false);
    });
    host.append(button);
  }
}

function renderTable(): void {
  const meta = document.querySelector<HTMLElement>("#result-meta");
  if (meta) meta.textContent = `${placeName || "No place"} · S ${pinPair(startNode)} · G ${pinPair(goalNode)}`;
  rowsEl.replaceChildren();
  for (const result of results) {
    const spec = ALGORITHMS.find((a) => a.id === result.id)!;
    const tr = document.createElement("tr");
    const delta = refCost !== null && result.found && refCost > 0 ? ((result.cost - refCost) / refCost) * 100 : null;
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
      if (reply.type === "progress") {
        onProgress(reply as ProgressMsg);
        return;
      }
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
    const w = ensureWorker();
    if (workerNeedsGraph && graph && !loading && msg.type !== "restore" && msg.type !== "reset") {
      workerNeedsGraph = false;
      w.postMessage({ type: "restore", graph, graphId, id: -1 });
    }
    if (msg.type === "reset") workerNeedsGraph = false;
    w.postMessage({ ...msg, id });
  });
}

async function loadBox(box: Bbox, label: string, expand: boolean, opts?: { fit?: boolean }): Promise<void> {
  if (loading) {
    say("A load is already running.");
    return;
  }
  loading = true;
  syncRoadsButtons();
  const epoch = loadEpoch;
  const started = performance.now();
  try {
    const target = expand && loadedBox ? unionBox(loadedBox, box) : box;
    const { tiles, failed, lastError, plan } = await fetchTiles(target, (msg) => {
      if (epoch === loadEpoch) say(msg);
    }, 3, expand ? loadedTiles : undefined);
    if (epoch !== loadEpoch) return;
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
      if (epoch !== loadEpoch) return;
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
    if (epoch !== loadEpoch) return;
    if (!ready.graph || ready.graph.fwdTo.length === 0) {
      throw new Error(
        failed
          ? `No roads: ${failed} tile${failed === 1 ? "" : "s"} failed on every mirror after two retries. Last error: ${lastError}`
          : "No drivable roads in this area.",
      );
    }
    graph = ready.graph;
    resetLab(false);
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
    const failNote = failed
      ? ` ${failed} tile${failed === 1 ? "" : "s"} failed on every mirror and ${failed === 1 ? "was" : "were"} skipped (last error: ${lastError.slice(0, 160)}). Load more retries them.`
      : "";
    say(
      `Loaded ${label} in ${secs} s (${added} new tiles, chain contraction ${(ready.chainMs ?? 0).toFixed(0)} ms).${failNote} Click a road for the start.`,
    );
    if (!expand && opts?.fit !== false) {
      map.fitBounds(
        [
          [box.west, box.south],
          [box.east, box.north],
        ],
        { padding: 36, duration: 700 },
      );
    }
    void adoptPlace(label, loadedBox, epoch);
    syncOverlay(true);
    writeHash();
  } catch (err) {
    if (epoch === loadEpoch) say(err instanceof Error ? err.message : String(err));
  } finally {
    // A clear during this load may already have started a newer load; leave its flag alone.
    if (epoch === loadEpoch) loading = false;
    syncRoadsButtons();
  }
}

function writeHash(): void {
  if (hashLock) return;
  window.clearTimeout(hashTimer);
  hashTimer = window.setTimeout(commitHash, 180);
}

function commitHash(): void {
  if (hashLock) return;
  const center = map.getCenter();
  const params = new URLSearchParams();
  params.set("lat", center.lat.toFixed(5));
  params.set("lng", center.lng.toFixed(5));
  params.set("z", map.getZoom().toFixed(2));
  if (placeName) params.set("place", placeName);
  if (loadedBox) {
    params.set(
      "box",
      [loadedBox.south, loadedBox.west, loadedBox.north, loadedBox.east].map((n) => n.toFixed(5)).join(","),
    );
  }
  if (graph && startNode !== null) params.set("s", `${graph.lat[startNode].toFixed(5)},${graph.lng[startNode].toFixed(5)}`);
  if (graph && goalNode !== null) params.set("g", `${graph.lat[goalNode].toFixed(5)},${graph.lng[goalNode].toFixed(5)}`);
  const algos = ALGORITHMS.filter((algo) => selected.has(algo.id)).map((algo) => algo.id);
  params.set("a", algos.join(","));
  const next = `#${params.toString()}`;
  if (location.hash !== next) history.replaceState(null, "", next);
}

async function adoptPlace(label: string, box: Bbox, epoch = loadEpoch): Promise<void> {
  const generic = label === "Current view" || label === "Around here" || label === "Saved view" || !label;
  let name = label;
  if (generic) {
    try {
      const found = await reversePlace((box.south + box.north) / 2, (box.west + box.east) / 2);
      if (!found || epoch !== loadEpoch) return;
      name = found;
    } catch {
      return;
    }
  }
  if (epoch !== loadEpoch) return;
  setPlace(name);
  rememberRecent(name, box);
}

interface RecentPlace {
  name: string;
  box: Bbox;
}

function readRecent(): RecentPlace[] {
  try {
    const raw = localStorage.getItem("pathfinder-recent");
    const parsed = raw ? (JSON.parse(raw) as RecentPlace[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rememberRecent(name: string, box: Bbox): void {
  const list = readRecent().filter((item) => item.name !== name);
  list.unshift({ name, box });
  try {
    localStorage.setItem("pathfinder-recent", JSON.stringify(list.slice(0, 5)));
  } catch {
    /* ignore quota */
  }
  renderRecent();
}

let recentOpen = false;

function renderRecent(): void {
  const host = document.querySelector<HTMLElement>("#recent")!;
  const toggle = document.querySelector<HTMLButtonElement>("#recent-toggle")!;
  const listEl = document.querySelector<HTMLElement>("#recent-list")!;
  const list = readRecent();
  host.hidden = list.length === 0;
  if (!list.length) recentOpen = false;
  toggle.textContent = `${list.length} recent ${list.length === 1 ? "place" : "places"} ${recentOpen ? "▴" : "▾"}`;
  toggle.setAttribute("aria-expanded", recentOpen ? "true" : "false");
  listEl.hidden = !recentOpen;
  listEl.replaceChildren();
  for (const item of list) {
    const row = document.createElement("div");
    row.className = "recent-item";
    const load = document.createElement("button");
    load.type = "button";
    load.className = "recent-load";
    load.textContent = item.name;
    load.title = item.name;
    load.addEventListener("click", () => {
      recentOpen = false;
      renderRecent();
      void loadBox(item.box, item.name, false);
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "recent-remove";
    remove.textContent = "×";
    remove.title = `Remove ${item.name} from recent places`;
    remove.setAttribute("aria-label", remove.title);
    remove.addEventListener("click", (ev) => {
      ev.stopPropagation(); // the row is re-rendered away, so the outside-click check would miss it
      try {
        localStorage.setItem("pathfinder-recent", JSON.stringify(readRecent().filter((other) => other.name !== item.name)));
      } catch {
        /* ignore */
      }
      renderRecent();
    });
    row.append(load, remove);
    listEl.append(row);
  }
}

function syncRoadsButtons(): void {
  const clear = document.querySelector<HTMLButtonElement>("#clear-roads");
  if (clear) clear.disabled = !graph && !loadedBox && !loading;
}

/** Drop every loaded road, area, pin, closure and result, in memory, in the worker and on the map. */
async function clearLoadedRoads(): Promise<void> {
  loadEpoch++;
  loading = false;
  cancelSearch();
  graph = null;
  blocked = null;
  resetLab(true);
  loadedBox = null;
  loadedTiles = new Set();
  junctions = 0;
  startNode = null;
  goalNode = null;
  place = "start";
  refCost = null;
  closureMode = false;
  modeBtn.setAttribute("aria-pressed", "false");
  modeBtn.textContent = "Close roads";
  hitsEl.hidden = true;
  hitsEl.replaceChildren();
  clearResults();
  setPlace("");
  graphStat.textContent = "No network loaded";
  showRunHint(false);
  syncOverlay(true);
  syncRoadsButtons();
  writeHash();
  say("Loaded roads cleared. Search a city or load the roads in view.");
  try {
    await rpc({ type: "reset" });
  } catch {
    /* worker will be reset again by the next load */
  }
}

async function restoreHash(): Promise<void> {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  if (!params.has("lat")) {
    say("Search a city or load the roads in view.");
    return;
  }
  hashLock = true;
  const lat = Number(params.get("lat"));
  const lng = Number(params.get("lng"));
  const zoom = Number(params.get("z") || "12");
  if (Number.isFinite(lat) && Number.isFinite(lng)) map.jumpTo({ center: [lng, lat], zoom: Number.isFinite(zoom) ? zoom : 12 });
  if (params.has("a")) {
    selected.clear();
    for (const id of (params.get("a") || "").split(",")) {
      if (ALGORITHMS.some((algo) => algo.id === id)) selected.add(id as AlgoId);
    }
    renderAlgos();
  }
  const savedPlace = params.get("place") || "";
  if (savedPlace) setPlace(savedPlace);
  const boxRaw = params.get("box");
  if (boxRaw) {
    const [south, west, north, east] = boxRaw.split(",").map(Number);
    if ([south, west, north, east].every((n) => Number.isFinite(n))) {
      await loadBox({ south, west, north, east }, savedPlace || "Saved view", false, { fit: false });
      const apply = (raw: string | null): number | null => {
        if (!raw || !graph) return null;
        const [plat, plng] = raw.split(",").map(Number);
        const snap = snapToNode(graph, plat, plng);
        return snap && snap.meters < 150 ? snap.node : null;
      };
      startNode = apply(params.get("s"));
      goalNode = apply(params.get("g"));
      place = startNode === null ? "start" : "goal";
      showRunHint(startNode === null);
      renderTable();
      syncOverlay(true);
    }
  }
  hashLock = false;
  writeHash();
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
  // Dijkstra always runs as the hidden reference for Δ%; it is only drawn and listed when checked.
  const algos = ALGORITHMS.map((a) => a.id).filter((id) => id === "dijkstra" || selected.has(id));
  if (blockingBuild) terminateWorker();
  say("Searching…");
  playing = false;
  const token = ++runToken;
  try {
    const chAlgos = algos.filter((id) => id.startsWith("ch-") && selected.has(id));
    if (chAlgos.length) {
      // Build (or fetch cached) hierarchies first, streaming contraction progress to the map.
      chLive = { nodes: [], arcs: [] };
      blockingBuild = true;
      pauseBtn.textContent = "Stop";
      chWarn = chAlgos.includes("ch-curv") && graph.n > 80000;
      if (chWarn) say(`CH · curvature on ${graph.n.toLocaleString()} nodes takes several minutes — hit Stop or uncheck it to skip.`);
      let built: WorkerReply;
      try {
        built = await rpc({ type: "ch-build", algos: chAlgos, blocked, graphId, blockKey: blockKey(), token });
      } finally {
        blockingBuild = false;
        chWarn = false;
        pauseBtn.textContent = "Pause";
      }
      chLive = null;
      chFadeFrame = 0;
      if (built.type === "cancelled" || token !== runToken) {
        overlay.setLabCanvas({ lines: [], dots: [], dotColor: "#fff", peak: -1 });
        say("Preprocessing stopped.");
        return;
      }
      overlay.setLabCanvas({ lines: [], dots: [], dotColor: "#fff", peak: -1 });
      if (token !== runToken) return;
    }
    if (selected.has("arc-flags")) {
      blockingBuild = true;
      pauseBtn.textContent = "Stop";
      let builtAf: WorkerReply;
      try {
        builtAf = await rpc({ type: "af-build", blocked, graphId, blockKey: blockKey(), token });
      } finally {
        blockingBuild = false;
        pauseBtn.textContent = "Pause";
      }
      overlay.setLabCanvas({ lines: [], dots: [], dotColor: "#fff", peak: -1 });
      if (builtAf.type === "cancelled" || token !== runToken) {
        say("Preprocessing stopped.");
        return;
      }
    }
    const reply = await rpc({
      type: "run",
      start: startNode,
      goal: goalNode,
      algos,
      blocked,
      graphId,
      blockKey: blockKey(),
    });
    if (token !== runToken || reply.type === "cancelled") return;
    const all = reply.results ?? [];
    const ref = all.find((r) => r.id === "dijkstra" && r.found);
    refCost = ref ? ref.cost : null;
    results = all.filter((r) => selected.has(r.id));
    shown = 0;
    raceLive = true;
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
        raceLive = false;
        renderLab();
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
  if (labPlacing) {
    labHoles.push({ lat: ev.lngLat.lat, lng: ev.lngLat.lng, source: "user" });
    say(`Hole placed. ${labHoles.length} placed.`);
    renderLab();
    if (labMode === "hom") void runLab();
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
    if (labMode !== "off") void runLab();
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
    showRunHint(false);
  } else {
    goalNode = snap.node;
    place = "start";
    say("Goal set. Race when ready. The next click moves the start.");
    showRunHint(false);
  }
  if (labMode !== "off") void runLab();
  renderTable();
  writeHash();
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
          void loadBox(boxForHit(hit), shortPlace(hit.label), false);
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
  if (blockingBuild) {
    cancelSearch();
    say("Preprocessing stopped.");
    return;
  }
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
  const typing = document.activeElement?.tagName === "INPUT";
  if (ev.key === " " && !typing) {
    ev.preventDefault();
    pauseBtn.click();
  }
  if (ev.key === "Escape" && !typing) {
    ev.preventDefault();
    newRun();
  }
});

document.querySelector("#new-run")!.addEventListener("click", () => newRun());
document.querySelector("#clear-roads")!.addEventListener("click", () => {
  void clearLoadedRoads();
});
document.querySelector("#recent-toggle")!.addEventListener("click", () => {
  recentOpen = !recentOpen;
  renderRecent();
});
document.addEventListener("click", (ev) => {
  if (!recentOpen) return;
  if ((ev.target as HTMLElement).closest("#recent")) return;
  recentOpen = false;
  renderRecent();
});
document.querySelector("#clear-results")!.addEventListener("click", () => {
  clearResults();
  say("Results cleared. Pins and roads are unchanged.");
});
document.querySelector("#panel-toggle")!.addEventListener("click", () => {
  const hidden = document.body.classList.toggle("panel-hidden");
  const button = document.querySelector<HTMLButtonElement>("#panel-toggle")!;
  button.setAttribute("aria-pressed", hidden ? "true" : "false");
  button.textContent = hidden ? "Show" : "Hide";
  map.resize();
  requestAnimationFrame(() => map.resize());
});
window.addEventListener("resize", () => map.resize());
document.querySelector<HTMLInputElement>("#fade")!.addEventListener("input", (ev) => {
  const value = Number((ev.target as HTMLInputElement).value);
  document.querySelector("#fade-read")!.textContent = String(value);
  overlay.opacity = value / 100;
  syncOverlay(true);
});

// Results panel: collapse to its header, and drag the top-left grip to resize.
const resultsPanel = document.querySelector<HTMLElement>("#results-panel")!;
const resultsToggle = document.querySelector<HTMLButtonElement>("#results-toggle")!;
resultsToggle.addEventListener("click", () => {
  const collapsed = resultsPanel.classList.toggle("collapsed");
  resultsToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  resultsToggle.textContent = collapsed ? "Expand" : "Collapse";
});
const resultsGrip = document.querySelector<HTMLElement>("#results-grip")!;
resultsGrip.addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  const rect = resultsPanel.getBoundingClientRect();
  const stage = document.querySelector<HTMLElement>("#stage")!.getBoundingClientRect();
  const startX = ev.clientX;
  const startY = ev.clientY;
  resultsGrip.setPointerCapture(ev.pointerId);
  const move = (e: PointerEvent): void => {
    const maxW = rect.right - stage.left - 12;
    const maxH = rect.bottom - stage.top - 72;
    const w = Math.min(maxW, Math.max(300, rect.width + startX - e.clientX));
    const h = Math.min(maxH, Math.max(120, rect.height + startY - e.clientY));
    resultsPanel.style.width = `${Math.round(w)}px`;
    resultsPanel.style.height = `${Math.round(h)}px`;
  };
  const up = (): void => {
    resultsGrip.removeEventListener("pointermove", move);
    resultsGrip.removeEventListener("pointerup", up);
    resultsGrip.removeEventListener("pointercancel", up);
  };
  resultsGrip.addEventListener("pointermove", move);
  resultsGrip.addEventListener("pointerup", up);
  resultsGrip.addEventListener("pointercancel", up);
});

map.on("moveend", () => writeHash());

renderAlgos();
renderPresets();
renderRecent();
syncRoadsButtons();
requestAnimationFrame(tick);
void restoreHash();

// ---------------------------------------------------------------------------
// Lab: free-energy routing, route classes (homology signatures), Forman–Ricci curvature.

/** Slider 0…100 maps to T = 10^-4 … 10^-0.5 on a log scale. */
function labTemperature(): number {
  return 10 ** (-4 + (3.5 * Number(labT.value)) / 100);
}

function fmt(x: number, d = 3): string {
  return Number.isFinite(x) ? x.toFixed(d) : "—";
}

function syncLabButtons(): void {
  const set = (id: string, on: boolean) => document.querySelector<HTMLButtonElement>(id)!.setAttribute("aria-pressed", on ? "true" : "false");
  set("#lab-rsp", labMode === "rsp");
  set("#lab-hom", labMode === "hom");
  set("#lab-physarum", labMode === "physarum");
  set("#lab-aco", labMode === "aco");
  set("#lab-curv", labCurv);
  set("#lab-place", labPlacing);
  labTRead.textContent = labTemperature().toPrecision(2);
  labKRead.textContent = labK.value;
}

function resetLab(dropHoles: boolean): void {
  labSeq++;
  labLiveLines = [];
  homStream = [];
  annealToken++;
  annealRunning = false;
  labModeLines = [];
  labCurvLines = [];
  labAutoHoles = [];
  if (dropHoles) labHoles = [];
  labCurv = false;
  labMode = "off";
  labOut.replaceChildren();
  syncLabButtons();
  renderLab();
}

/** Midpoints of up to three closed segments, as punctures. */
function closureHoles(): Obstacle[] {
  if (!labClosureHoles.checked || !graph || !blocked) return [];
  const out: Obstacle[] = [];
  for (let s = 0; s < blocked.length && out.length < 3; s++) {
    if (!blocked[s]) continue;
    const e = graph.fwdSeg.indexOf(s);
    if (e < 0) continue;
    const a = graph.fwdTail[e];
    const b = graph.fwdTo[e];
    out.push({ lat: (graph.lat[a] + graph.lat[b]) / 2, lng: (graph.lng[a] + graph.lng[b]) / 2, source: "closure" });
  }
  return out;
}

function renderLab(): void {
  const points: LabPoint[] = labHoles.map((h) => ({ lat: h.lat, lng: h.lng, color: "#f87171" }));
  if (labMode === "hom") {
    for (const h of labAutoHoles) points.push({ lat: h.lat, lng: h.lng, color: h.source === "closure" ? "#fb923c" : "#fbbf24" });
  }
  const dim = raceLive || labMode !== "off";
  const curv = dim ? labCurvLines.map((l) => ({ ...l, opacity: l.opacity * 0.35 })) : labCurvLines;
  overlay.setLab([...curv, ...labModeLines], points, holeRays());
  if (!chLive) syncLabCanvas();
}

function edgeLine(g: CsrGraph, e: number): number[][] {
  const a = g.fwdTail[e];
  const b = g.fwdTo[e];
  return [
    [g.lng[a], g.lat[a]],
    [g.lng[b], g.lat[b]],
  ];
}

function pathLine(g: CsrGraph, path: number[]): number[][] {
  return path.map((v) => [g.lng[v], g.lat[v]]);
}

function scheduleLab(): void {
  clearTimeout(labTimer);
  labTimer = window.setTimeout(() => void runLab(), 90);
}

async function runLab(): Promise<void> {
  const g = graph;
  if (!g) {
    labOut.textContent = "Load roads first.";
    return;
  }
  const seq = ++labSeq;
  const common = { graphId, blocked };
  try {
    if (labCurv && !labCurvLines.length) {
      const reply = await rpc({ type: "lab-curvature", ...common });
      if (seq !== labSeq) return;
      const c = reply.lab as { seg: Float64Array; mean: number; min: number; max: number; junctions: number; cells: { tri: number; quad: number; pent: number }; timeMs: number };
      labCurvLines = curvatureLines(g, c.seg);
      fadeInCurvature(seq);
      let neg = 0;
      let n = 0;
      for (const f of c.seg) {
        if (Number.isNaN(f)) continue;
        n++;
        if (f < 0) neg++;
      }
      say(`Curvature: mean F ${fmt(c.mean, 2)}, range ${c.min}…${c.max}, ${Math.round((100 * neg) / Math.max(1, n))}% of streets negative; ${c.cells.tri} triangles, ${c.cells.quad} quadrangles, ${c.cells.pent} pentagons over ${c.junctions.toLocaleString()} junctions (${Math.round(c.timeMs)} ms).`);
    }
    if (labMode === "off") {
      labModeLines = [];
      renderLab();
      return;
    }
    if (startNode === null || goalNode === null) {
      labOut.textContent = "Place a start and a goal on the map.";
      labModeLines = [];
      renderLab();
      return;
    }
    if (labMode === "rsp") {
      const T = labTemperature();
      labModeLines = [];
      renderLab();
      const reply = await rpc({ type: "lab-rsp", ...common, start: startNode, goal: goalNode, T, rho: 1.4, samples: 6, token: seq, stream: true });
      if (seq !== labSeq) return;
      showRsp(g, reply.lab as RspResult);
    } else if (labMode === "physarum") {
      labModeLines = [];
      renderLab();
      const reply = await rpc({ type: "lab-physarum", ...common, start: startNode, goal: goalNode, rho: 1.4, token: seq, stream: true });
      if (seq !== labSeq) return;
      showPhysarum(g, reply.lab as PhysarumResult);
    } else if (labMode === "aco") {
      labModeLines = [];
      renderLab();
      const reply = await rpc({ type: "lab-aco", ...common, start: startNode, goal: goalNode, rho: 1.4, token: seq, stream: true });
      if (seq !== labSeq) return;
      showAco(g, reply.lab as AcoResult);
    } else {
      const obstacles = [...labHoles, ...closureHoles()];
      const reply = await rpc({ type: "lab-homotopy", ...common, start: startNode, goal: goalNode, K: Number(labK.value), obstacles, auto: labAuto.checked, token: seq });
      if (seq !== labSeq) return;
      // Let the streamed reveals finish, then hand the routes to the map layers.
      setTimeout(() => {
        if (seq !== labSeq || labMode !== "hom") return;
        labLiveLines = [];
        syncLabCanvas();
        showClasses(g, reply.lab as HomReply);
        renderLab();
      }, 520);
    }
    renderLab();
  } catch (err) {
    if (seq === labSeq) labOut.textContent = `Lab failed: ${(err as Error).message}`;
  }
}

function curvatureLines(g: CsrGraph, seg: Float64Array): LabLine[] {
  const buckets = new Map<number, number[][][]>();
  const seen = new Uint8Array(g.segCount);
  for (let e = 0; e < g.fwdTo.length; e++) {
    const s = g.fwdSeg[e];
    if (seen[s] || Number.isNaN(seg[s])) continue;
    seen[s] = 1;
    const k = Math.max(-6, Math.min(4, Math.round(seg[s])));
    let list = buckets.get(k);
    if (!list) buckets.set(k, (list = []));
    list.push(edgeLine(g, e));
  }
  const colour = (k: number): string => {
    if (k === 0) return "#9ca3af";
    if (k < 0) return ["#fca5a5", "#f87171", "#ef4444", "#dc2626", "#b91c1c", "#7f1d1d"][-k - 1];
    return ["#67e8f9", "#22d3ee", "#06b6d4", "#0891b2"][k - 1];
  };
  return [...buckets].map(([k, coords]) => ({ coords, color: colour(k), width: 2.5, opacity: 0.85 }));
}

function showRsp(g: CsrGraph, r: RspResult): void {
  const lines: LabLine[] = [];
  const steps = [0.002, 0.01, 0.03, 0.1, 0.25, 0.5, 0.8];
  const colours = ["#3b0764", "#6d28d9", "#a21caf", "#db2777", "#f97316", "#facc15", "#fef9c3"];
  const buckets: number[][][][] = steps.map(() => []);
  for (let i = 0; i < r.edges.length; i++) {
    const f = r.flow[i];
    let b = -1;
    for (let j = 0; j < steps.length; j++) if (f >= steps[j]) b = j;
    if (b >= 0) buckets[b].push(edgeLine(g, r.edges[i]));
  }
  buckets.forEach((coords, j) => {
    if (coords.length) lines.push({ coords, color: colours[j], width: 2 + j * 0.9, opacity: 0.9 });
  });
  if (r.samples.length) lines.push({ coords: r.samples.map((p) => pathLine(g, p)), color: "#f0abfc", width: 1.6, opacity: 0.75 });
  if (r.mode.length) lines.push({ coords: [pathLine(g, r.mode)], color: "#ffffff", width: 2.2, opacity: 0.95 });
  labModeLines = lines;
  labOut.innerHTML =
    `T = ${r.T.toPrecision(2)} · expected length ${fmt(r.expectedCost / r.dStar)}× shortest<br>` +
    `Path entropy ${fmt(r.entropy, 2)} nats · KL to random walk ${fmt(r.kl, 2)}<br>` +
    `Roads carrying ≥ 1% of trips: ${fmt(r.spreadLength, 2)}× the shortest length<br>` +
    `Most probable route ${fmt(r.modeCost / r.dStar)}× shortest · corridor ${r.corridorNodes.toLocaleString()} nodes · ${r.sweepsBack}+${r.sweepsFwd} sweeps · ${Math.round(r.timeMs)} ms`;
}

interface SetStats {
  routes: number;
  distinctClasses: number;
  meanStretch: number;
  maxStretch: number;
  meanOverlap: number;
}

interface HomReply {
  ok: boolean;
  note: string;
  dStar: number;
  routes: { path: number[]; cost: number; signature: number[]; stretch: number }[];
  obstacles: Obstacle[];
  skippedNonSimple: number;
  timeMs: number;
  autoMs: number;
  overlaps: number[];
  homotopyStats: SetStats;
  penaltyStats: SetStats;
}

function showClasses(g: CsrGraph, r: HomReply): void {
  labAutoHoles = r.obstacles.filter((o) => o.source !== "user");
  labModeLines = r.routes
    .map((route, i) => ({ coords: [pathLine(g, route.path)], color: CLASS_COLOURS[i % CLASS_COLOURS.length], width: i === 0 ? 5 : 3.5, opacity: 0.9 }))
    .reverse();
  if (!r.routes.length) {
    labOut.textContent = r.note || "No route.";
    return;
  }
  const rows = r.routes
    .map(
      (route, i) =>
        `<tr><td><span class="lab-swatch" style="background:${CLASS_COLOURS[i % CLASS_COLOURS.length]}"></span>${i === 0 ? "fastest" : "class " + i}</td><td>[${route.signature.join(",")}]</td><td>${(route.cost / 1000).toFixed(2)} km</td><td>${fmt(route.stretch)}</td><td>${fmt(r.overlaps[i], 2)}</td></tr>`,
    )
    .join("");
  const st = (x: SetStats) => `${x.routes} routes, ${x.distinctClasses} classes, mean stretch ${fmt(x.meanStretch)}, mean shared ${fmt(x.meanOverlap, 2)}`;
  labOut.innerHTML =
    `${r.obstacles.length} holes (${labHoles.length} yours) · ${Math.round(r.timeMs + r.autoMs)} ms` +
    (r.note ? ` · ${r.note}` : "") +
    `<table><thead><tr><th>Route</th><th>Crossings</th><th>Length</th><th>Stretch</th><th>Shared</th></tr></thead><tbody>${rows}</tbody></table>` +
    `Classes: ${st(r.homotopyStats)}.<br>Edge penalty ×1.5: ${st(r.penaltyStats)}.`;
}

function physarumLines(g: CsrGraph, edges: Uint32Array, conductivity: ArrayLike<number>): LabLine[] {
  const steps = [0.02, 0.06, 0.14, 0.28, 0.48, 0.72, 0.9];
  const colours = ["#451a03", "#92400e", "#b45309", "#d97706", "#f59e0b", "#facc15", "#fef08a"];
  const buckets: number[][][][] = steps.map(() => []);
  for (let i = 0; i < edges.length; i++) {
    const c = conductivity[i];
    let b = -1;
    for (let j = 0; j < steps.length; j++) if (c >= steps[j]) b = j;
    if (b >= 0) buckets[b].push(edgeLine(g, edges[i]));
  }
  const lines: LabLine[] = [];
  buckets.forEach((coords, j) => {
    if (coords.length) lines.push({ coords, color: colours[j], width: 1.8 + j * 0.95, opacity: 0.9 });
  });
  return lines;
}

function showPhysarum(g: CsrGraph, r: PhysarumResult): void {
  if (!r.ok) {
    labModeLines = [];
    labOut.textContent = r.note || "No Physarum spine found.";
    return;
  }
  const lines = physarumLines(g, r.edges, r.conductivity);
  if (r.path.length) lines.push({ coords: [pathLine(g, r.path)], color: "#ffffff", width: 2.6, opacity: 0.96 });
  labModeLines = lines;
  labOut.innerHTML =
    `Physarum slime mould (heuristic) · ${r.steps} adaptive steps · ${Math.round(r.timeMs)} ms<br>` +
    `Surviving spine: ${(r.pathCost / 1000).toFixed(2)} km (${fmt(r.stretch)}× Dijkstra ${(r.dStar / 1000).toFixed(2)} km)<br>` +
    `Active veins ≥ 10%: ${r.survivingTubes.toLocaleString()} / ${r.tubes.toLocaleString()} tubes · corridor ${r.corridorNodes.toLocaleString()} nodes`;
}

function acoLines(g: CsrGraph, edges: Uint32Array, pheromone: ArrayLike<number>): LabLine[] {
  const steps = [0.04, 0.12, 0.25, 0.42, 0.62, 0.8, 0.92];
  const colours = ["#022c22", "#065f46", "#059669", "#10b981", "#2dd4bf", "#67e8f9", "#ecfeff"];
  const buckets: number[][][][] = steps.map(() => []);
  for (let i = 0; i < edges.length; i++) {
    const p = pheromone[i];
    let b = -1;
    for (let j = 0; j < steps.length; j++) if (p >= steps[j]) b = j;
    if (b >= 0) buckets[b].push(edgeLine(g, edges[i]));
  }
  const lines: LabLine[] = [];
  buckets.forEach((coords, j) => {
    if (coords.length) lines.push({ coords, color: colours[j], width: 1.8 + j * 0.9, opacity: 0.9 });
  });
  return lines;
}

function showAco(g: CsrGraph, r: AcoResult): void {
  if (!r.ok) {
    labModeLines = [];
    labOut.textContent = r.note || "Ants did not reach the goal.";
    return;
  }
  const lines = acoLines(g, r.edges, r.pheromone);
  if (r.bestPath.length) lines.push({ coords: [pathLine(g, r.bestPath)], color: "#ffffff", width: 2.6, opacity: 0.96 });
  labModeLines = lines;
  labOut.innerHTML =
    `Ant Colony Optimization (MMAS heuristic) · ${r.iterations} waves × ${r.antsPerIter} ants · ${Math.round(r.timeMs)} ms<br>` +
    `Best trail: ${(r.bestCost / 1000).toFixed(2)} km (${fmt(r.stretch)}× Dijkstra ${(r.dStar / 1000).toFixed(2)} km)<br>` +
    `Ants reached goal: ${r.antsReached.toLocaleString()} / ${(r.iterations * r.antsPerIter).toLocaleString()} · corridor ${r.corridorNodes.toLocaleString()} nodes`;
}

for (const [id, mode] of [
  ["#lab-rsp", "rsp"],
  ["#lab-hom", "hom"],
  ["#lab-physarum", "physarum"],
  ["#lab-aco", "aco"],
] as const) {
  document.querySelector<HTMLButtonElement>(id)!.addEventListener("click", () => {
    labMode = labMode === mode ? "off" : mode;
    if (labMode === "off") labModeLines = [];
    labLiveLines = [];
    homStream = [];
    annealToken++;
    annealRunning = false;
    syncLabCanvas();
    syncLabButtons();
    renderLab();
    void runLab();
  });
}
document.querySelector<HTMLButtonElement>("#lab-curv")!.addEventListener("click", () => {
  labCurv = !labCurv;
  if (!labCurv) labCurvLines = [];
  syncLabButtons();
  renderLab();
  if (labCurv) void runLab();
});
document.querySelector<HTMLButtonElement>("#lab-place")!.addEventListener("click", () => {
  labPlacing = !labPlacing;
  if (labPlacing && closureMode) document.querySelector<HTMLButtonElement>("#mode")!.click();
  syncLabButtons();
  renderLab();
  say(labPlacing ? "Click the map to drop holes. Click Place holes again to go back to pins." : "Click the map to place pins.");
});
document.querySelector<HTMLButtonElement>("#lab-clear-holes")!.addEventListener("click", () => {
  labHoles = [];
  renderLab();
  if (labMode === "hom") void runLab();
});
document.querySelector<HTMLButtonElement>("#lab-off")!.addEventListener("click", () => {
  labPlacing = false;
  resetLab(false);
});
labT.addEventListener("input", () => {
  syncLabButtons();
  if (labMode === "rsp") scheduleLab();
});
labK.addEventListener("input", () => {
  syncLabButtons();
  if (labMode === "hom") scheduleLab();
});
for (const el of [labAuto, labClosureHoles]) el.addEventListener("change", () => labMode === "hom" && void runLab());
syncLabButtons();

// ---------------------------------------------------------------------------
// Live views: CH contraction progress, streamed lab results, annealing.

let raceLive = false;
let chLive: { nodes: { id: number; at: number }[]; arcs: { nodes: number[]; at: number }[] } | null = null;
let chFadeFrame = 0;
let chWarn = false;
/** Contraction points and local shortcuts fade out over this long. */
const CH_FADE_MS = 1100;
const CH_MAX_ARCS = 80;
const CH_LOCAL_DEG = 0.015;
let labLiveLines: LabCanvasLine[] = [];
let homStream: { path: number[]; at: number }[] = [];
let homStreamFrame = 0;
let annealToken = 0;
let annealPaused = false;
let annealRunning = false;

let chLiveColour = "#fff";

/** Draws recently contracted nodes and short local shortcuts, fading with age; keeps animating while anything is fading. */
function drawChLive(): void {
  const live = chLive;
  if (!live) return;
  const now = performance.now();
  live.nodes = live.nodes.filter((p) => now - p.at < CH_FADE_MS);
  live.arcs = live.arcs.filter((a) => now - a.at < CH_FADE_MS);
  void chLiveColour;
  const lines: LabCanvasLine[] = [];
  const alpha = Float32Array.from(live.nodes, (p) => 1 - (now - p.at) / CH_FADE_MS);
  overlay.setLabCanvas({ lines, dots: live.nodes.map((p) => p.id), dotAlpha: alpha, dotColor: "#ffffff", peak: -1 });
  if ((live.nodes.length || live.arcs.length) && !chFadeFrame) {
    chFadeFrame = requestAnimationFrame(() => {
      chFadeFrame = 0;
      drawChLive();
    });
  }
}

const CH_COLOURS: Record<string, string> = { "ch-ed": "#e879f9", "ch-curv": "#2dd4bf", "ch-hybrid": "#facc15" };

function onProgress(msg: ProgressMsg): void {
  const g = graph;
  if (!g) return;
  if (msg.kind === "ch-build") {
    if (!chLive) return;
    const now = performance.now();
    const nodes = msg.nodes ?? new Uint32Array();
    for (let i = 0; i < nodes.length; i++) chLive.nodes.push({ id: nodes[i], at: now });
    const arcs = msg.arcs ?? new Uint32Array();
    for (let i = 0; i + 2 < arcs.length; i += 3) {
      const u = arcs[i];
      const x = arcs[i + 1];
      // Only short, local shortcuts: long-range chords would flash across the whole map.
      const dLat = g.lat[u] - g.lat[x];
      const dLng = (g.lng[u] - g.lng[x]) * Math.cos((g.lat[u] * Math.PI) / 180);
      if (dLat * dLat + dLng * dLng > CH_LOCAL_DEG * CH_LOCAL_DEG) continue;
      chLive.arcs.push({ nodes: [u, arcs[i + 2], x], at: now });
    }
    if (chLive.arcs.length > CH_MAX_ARCS) chLive.arcs.splice(0, chLive.arcs.length - CH_MAX_ARCS);
    if (chLive.nodes.length > 1200) chLive.nodes.splice(0, chLive.nodes.length - 1200);
    const pct = msg.total ? (100 * (msg.contracted ?? 0)) / msg.total : 0;
    const name = ALGORITHMS.find((a) => a.id === msg.algo)?.name ?? "CH";
    say(
      "" + name + ": contracting… " + pct.toFixed(0) + "% of " + g.n.toLocaleString() + " nodes, " + (msg.shortcuts ?? 0).toLocaleString() + " shortcuts." +
        (chWarn ? " This can take several minutes — hit Stop to cancel." : ""),
    );
    chLiveColour = CH_COLOURS[msg.algo ?? ""] ?? "#fff";
    drawChLive();
    return;
  }
  if (msg.kind === "af-build") {
    const done = msg.doneRegions ?? 0;
    const total = msg.totalRegions ?? 16;
    const bDone = msg.doneBoundary ?? 0;
    const bTot = msg.totalBoundary ?? 0;
    const pct = bTot ? Math.round((100 * bDone) / bTot) : Math.round((100 * done) / total);
    say(`Arc Flags: building 16 spatial cells… ${pct}% (cell ${Math.min(done + 1, total)}/${total}, ${bDone}/${bTot} boundary searches).`);
    const boxes = (msg.boxes ?? []).map((box, i) => ({
      box,
      color: i < done ? "#22d3ee" : "#64748b",
      fillAlpha: i < done ? 0.14 : 0.03,
    }));
    overlay.setLabCanvas({ lines: [], dots: [], dotColor: "#22d3ee", peak: -1, boxes });
    return;
  }
  if (msg.token !== labSeq) return;
  if (msg.kind === "physarum" && labMode === "physarum" && msg.edges && msg.conductivity) {
    labModeLines = physarumLines(g, msg.edges, msg.conductivity);
    renderLab();
    labOut.textContent = `Physarum: step ${msg.step ?? 0}/${msg.totalSteps ?? 48} · thickening veins and pruning detours…`;
    return;
  }
  if (msg.kind === "aco" && labMode === "aco" && msg.edges && msg.pheromone) {
    const lines = acoLines(g, msg.edges, msg.pheromone);
    if (msg.bestPath && msg.bestPath.length) lines.push({ coords: [pathLine(g, msg.bestPath)], color: "#ffffff", width: 2.2, opacity: 0.9 });
    labModeLines = lines;
    renderLab();
    const best = Number.isFinite(msg.bestCost ?? Infinity) ? ` · best ${((msg.bestCost ?? 0) / 1000).toFixed(2)} km` : "";
    labOut.textContent = `Ant colony: wave ${msg.iteration ?? 0}/${msg.totalIterations ?? 40}${best} · laying pheromones…`;
    return;
  }
  if (msg.kind === "rsp" && labMode === "rsp" && msg.edges && msg.flow) {
    labModeLines = flowLines(g, msg.edges, msg.flow, msg.phase === "back");
    renderLab();
    labOut.textContent = "T = " + (msg.T ?? 0).toPrecision(2) + " · " + (msg.phase === "back" ? "backward" : "forward") + " sweep " + (msg.sweeps ?? 0).toLocaleString() + " · settling the probability field…";
    return;
  }
  if (msg.kind === "hom-holes" && labMode === "hom") {
    labAutoHoles = (msg.obstacles ?? []).filter((o) => o.source !== "user");
    homStream = [];
    labLiveLines = [];
    syncLabCanvas();
    renderLab();
    return;
  }
  if (msg.kind === "hom-route" && labMode === "hom" && msg.route) {
    homStream.push({ path: msg.route.path, at: performance.now() });
    animateHomStream();
  }
}

function animateHomStream(): void {
  if (homStreamFrame) return;
  const step = () => {
    homStreamFrame = 0;
    const now = performance.now();
    let busy = false;
    labLiveLines = homStream.map((r, i) => {
      const reveal = Math.min(1, (now - r.at) / 450);
      if (reveal < 1) busy = true;
      return { nodes: r.path, color: CLASS_COLOURS[i % CLASS_COLOURS.length], width: i === 0 ? 5 : 3.5, opacity: 0.95, reveal };
    });
    labModeLines = [];
    syncLabCanvas();
    renderLab();
    if (busy) homStreamFrame = requestAnimationFrame(step);
  };
  homStreamFrame = requestAnimationFrame(step);
}

function syncLabCanvas(): void {
  overlay.setLabCanvas({ lines: chLive ? overlay.labCanvas.lines : labLiveLines, dots: chLive ? overlay.labCanvas.dots : [], dotColor: "#fff", peak: -1 });
}

/** Flow heat lines. During the backward sweeps the values are a normalised reach weight, shown dimmer. */
function flowLines(g: CsrGraph, edges: Uint32Array, flow: ArrayLike<number>, partial: boolean): LabLine[] {
  const steps = [0.002, 0.01, 0.03, 0.1, 0.25, 0.5, 0.8];
  const colours = ["#3b0764", "#6d28d9", "#a21caf", "#db2777", "#f97316", "#facc15", "#fef9c3"];
  const buckets: number[][][][] = steps.map(() => []);
  let mx = 0;
  if (partial) for (let i = 0; i < flow.length; i++) mx = Math.max(mx, flow[i]);
  for (let i = 0; i < edges.length; i++) {
    const f = partial ? (mx > 0 ? (flow[i] / mx) * 0.3 : 0) : flow[i];
    let b = -1;
    for (let j = 0; j < steps.length; j++) if (f >= steps[j]) b = j;
    if (b >= 0) buckets[b].push(edgeLine(g, edges[i]));
  }
  const lines: LabLine[] = [];
  buckets.forEach((coords, j) => {
    if (coords.length) lines.push({ coords, color: colours[j], width: 2 + j * 0.9, opacity: partial ? 0.6 : 0.9 });
  });
  return lines;
}

/** Dashed reference rays: north from each hole, the ray the crossing count is measured against. */
function holeRays(): LabLine[] {
  if (labMode !== "hom" || !graph) return [];
  const holes = [...labHoles, ...labAutoHoles];
  if (!holes.length) return [];
  let north = -90;
  for (let i = 0; i < graph.n; i++) if (graph.lat[i] > north) north = graph.lat[i];
  return [
    {
      coords: holes.map((h) => [
        [h.lng, h.lat],
        [h.lng, Math.max(north, h.lat) + 0.002],
      ]),
      color: "#fde68a",
      width: 1.2,
      opacity: 0.55,
    },
  ];
}

async function anneal(): Promise<void> {
  const btn = document.querySelector<HTMLButtonElement>("#lab-anneal")!;
  if (annealRunning) {
    annealPaused = !annealPaused;
    btn.textContent = annealPaused ? "Resume anneal" : "Pause anneal";
    return;
  }
  if (!graph || startNode === null || goalNode === null) {
    say("Load roads and place both pins before annealing.");
    return;
  }
  if (labMode !== "rsp") {
    labMode = "rsp";
    syncLabButtons();
  }
  annealRunning = true;
  annealPaused = false;
  btn.setAttribute("aria-pressed", "true");
  btn.textContent = "Pause anneal";
  const mine = ++annealToken;
  const steps = 28;
  const hot = Math.log10(0.3);
  const cold = Math.log10(0.0005);
  try {
    for (let k = 0; k <= steps; k++) {
      while (annealPaused && mine === annealToken) await new Promise((r) => setTimeout(r, 120));
      if (mine !== annealToken || labMode !== "rsp") break;
      const T = 10 ** (hot + ((cold - hot) * k) / steps);
      labT.value = String(Math.round(((Math.log10(T) + 4) / 3.5) * 100));
      syncLabButtons();
      const seq = ++labSeq;
      const g = graph;
      const reply = await rpc({ type: "lab-rsp", graphId, blocked, start: startNode, goal: goalNode, T, rho: 1.4, samples: k === steps ? 6 : 0, token: seq, stream: k === 0 });
      if (mine !== annealToken || seq !== labSeq) break;
      showRsp(g, reply.lab as RspResult);
      renderLab();
      await new Promise((r) => setTimeout(r, 160));
    }
  } catch (err) {
    labOut.textContent = "Anneal failed: " + (err as Error).message;
  }
  if (mine === annealToken) {
    annealRunning = false;
    annealPaused = false;
    btn.setAttribute("aria-pressed", "false");
    btn.textContent = "Anneal";
  }
}

document.querySelector<HTMLButtonElement>("#lab-anneal")!.addEventListener("click", () => void anneal());

/** Curvature sweep: fade the colour overlay in over ~600 ms by stepping its opacity. */
function fadeInCurvature(seq: number): void {
  const target = labCurvLines.map((l) => l.opacity);
  const t0 = performance.now();
  const step = () => {
    if (seq !== labSeq || !labCurv) return;
    const f = Math.min(1, (performance.now() - t0) / 600);
    const e = 1 - (1 - f) * (1 - f);
    const lines = labCurvLines;
    labCurvLines = lines.map((l, i) => ({ ...l, opacity: target[i] * e }));
    renderLab();
    labCurvLines = lines;
    if (f < 1) requestAnimationFrame(step);
    else renderLab();
  };
  requestAnimationFrame(step);
}
