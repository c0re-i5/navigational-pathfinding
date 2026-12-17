import { overpassQuery, type OverpassElement } from "./build.ts";
import { MAX_TILES, WARN_TILES, coverage, tileKey, type Bbox } from "./tiles.ts";

export type { Bbox } from "./tiles.ts";
export { MAX_TILES, WARN_TILES, coverage, tileKey } from "./tiles.ts";

export function windowAround(lat: number, lng: number, dLat: number, dLng: number): Bbox {
  return { south: lat - dLat, north: lat + dLat, west: lng - dLng, east: lng + dLng };
}

interface Region {
  id: string;
  url: string;
  south: number;
  north: number;
  west: number;
  east: number;
}

/**
 * Free, keyless Overpass servers.
 * Dresel serves Geofabrik continent extracts and allows unauthenticated use.
 * VK Maps publishes a global instance for any project.
 * private.coffee (formerly kumi) allows projects; on 2026-12-17 both it and the kumi host
 * answered every query with a database error, so the duplicate kumi entry was dropped. The FOSSGIS instance is last: it discourages app
 * traffic and rejects some networks outright.
 */
const REGIONS: Region[] = [
  { id: "North America", url: "https://ovp.dresel.systems/api-na/interpreter", south: 12, north: 84, west: -170, east: -50 },
  { id: "Central America", url: "https://ovp.dresel.systems/api-ca/interpreter", south: 7, north: 27, west: -105, east: -60 },
  { id: "South America", url: "https://ovp.dresel.systems/api-sa/interpreter", south: -56, north: 13, west: -82, east: -34 },
  { id: "Europe", url: "https://ovp.dresel.systems/api/interpreter", south: 34, north: 72, west: -25, east: 45 },
  { id: "Africa", url: "https://ovp.dresel.systems/api-af/interpreter", south: -35, north: 37, west: -25, east: 52 },
  { id: "Asia", url: "https://ovp.dresel.systems/api-as/interpreter", south: -10, north: 78, west: 26, east: 180 },
  { id: "Oceania", url: "https://ovp.dresel.systems/api-oc/interpreter", south: -50, north: 5, west: 110, east: 180 },
];

const GLOBAL_MIRRORS: { id: string; url: string }[] = [
  { id: "VK Maps", url: "https://maps.mail.ru/osm/tools/overpass/api/interpreter" },
  { id: "VK Maps (vk.com)", url: "https://maps.vk.com/osm/tools/overpass/api/interpreter" },
  { id: "private.coffee", url: "https://overpass.private.coffee/api/interpreter" },
  { id: "FOSSGIS", url: "https://overpass-api.de/api/interpreter" },
];

export interface Mirror {
  id: string;
  url: string;
  /** A regional extract only knows its own continent. An empty answer there is not evidence of no roads. */
  regional: boolean;
}

/**
 * Regional extracts that contain the tile centre, smallest first, then the global mirrors.
 * Region boxes overlap (Central America's box reaches Caracas and Barranquilla; Africa's reaches
 * Tel Aviv), so a regional server can answer HTTP 200 with zero ways for a tile outside its
 * extract. `fetchTileVia` treats that as "try the next mirror", never as an empty tile.
 */
export function endpointsFor(b: Bbox): Mirror[] {
  const lat = (b.south + b.north) / 2;
  const lng = (b.west + b.east) / 2;
  const regional = REGIONS.filter((r) => lat >= r.south && lat <= r.north && lng >= r.west && lng <= r.east)
    .map((r) => ({ ...r, area: (r.north - r.south) * (r.east - r.west) }))
    .sort((a, c) => a.area - c.area)
    .map(({ id, url }) => ({ id: `Dresel ${id}`, url, regional: true }));
  return [...regional, ...GLOBAL_MIRRORS.map((m) => ({ ...m, regional: false }))];
}

const QUERY_VERSION = "drive-v3";

function cacheKey(b: Bbox): string {
  return `${QUERY_VERSION}:${tileKey(b)}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("pathfinder-v2", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("areas")) db.createObjectStore("areas");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function cacheGet(key: string): Promise<OverpassElement[] | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction("areas", "readonly");
      const req = tx.objectStore("areas").get(key);
      req.onsuccess = () => {
        const value = req.result as { elements?: OverpassElement[] } | undefined;
        resolve(value?.elements?.length ? value.elements : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function cachePut(key: string, elements: OverpassElement[]): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction("areas", "readwrite");
      tx.objectStore("areas").put({ elements, saved: Date.now() }, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    /* cache misses are not fatal */
  }
}

function stripHtml(text: string): string {
  return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 220);
}

async function queryMirror(url: string, query: string, allowEmpty: boolean): Promise<OverpassElement[]> {
  const ctrl = new AbortController();
  // The query asks the server for [timeout:30]. Aborting earlier threw away answers that were
  // still coming (Dresel South America took 22–25 s per tile under load in testing).
  const timer = setTimeout(() => ctrl.abort(), 35_000);
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      Accept: "application/json",
    };
    if (typeof window === "undefined") headers["User-Agent"] = "pathfinder-v2/0.2 (educational static demo)";
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: `data=${encodeURIComponent(query)}`,
      signal: ctrl.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ${stripHtml(text) || resp.statusText}`);
    }
    const trimmed = text.trimStart();
    if (trimmed.startsWith("<") || trimmed.startsWith("<!")) {
      const plain = stripHtml(trimmed);
      const marked = plain.match(/Error\s*:\s*(.{0,180})/i);
      throw new Error(marked?.[1]?.trim() || plain.slice(0, 180) || "HTML error page");
    }
    const data = JSON.parse(text) as {
      elements?: OverpassElement[];
      remark?: string;
      error?: string;
    };
    if (data.error) throw new Error(data.error);
    if (!data.elements) throw new Error(data.remark || "Response had no elements");
    if (data.elements.length === 0 && !allowEmpty) throw new Error(data.remark || "No roads in this window");
    return data.elements;
  } finally {
    clearTimeout(timer);
  }
}

export interface TileFetch {
  box: Bbox;
  elements: OverpassElement[];
  fromCache: boolean;
  ok: boolean;
}

/**
 * Fetch every grid tile that intersects `box`. Tiles already cached are free.
 * `limit` concurrent requests. Empty tiles are kept (a lake has no roads).
 * A tile that fails every mirror is reported; successful tiles stay cached.
 */
export function assertCoverage(box: Bbox): ReturnType<typeof coverage> {
  const plan = coverage(box);
  if (plan.tiles.length === 0 || plan.widthKm < 0.05 || plan.heightKm < 0.05) {
    throw new Error("This window is too small to contain a road network. Zoom out a little.");
  }
  if (plan.tiles.length > MAX_TILES) {
    throw new Error(
      `This is ${plan.widthKm.toFixed(0)} × ${plan.heightKm.toFixed(0)} km, ${plan.tiles.length} tiles. The cap is ${MAX_TILES} tiles, enough for a large city. Zoom in.`,
    );
  }
  return plan;
}

export async function fetchTiles(
  box: Bbox,
  onStatus: (msg: string) => void,
  concurrency = 3,
  skip?: ReadonlySet<string>,
): Promise<{ tiles: TileFetch[]; failed: number; lastError: string; plan: ReturnType<typeof coverage> }> {
  const plan = assertCoverage(box);
  const wanted = plan.tiles.filter((tile) => !skip?.has(tileKey(tile)));
  const warn =
    plan.tiles.length >= WARN_TILES
      ? `${plan.widthKm.toFixed(0)} × ${plan.heightKm.toFixed(0)} km, ${plan.tiles.length} tiles. `
      : "";
  onStatus(`${warn}${wanted.length ? "Checking the road cache…" : "Tiles already loaded."}`);

  const tiles: TileFetch[] = new Array(wanted.length);
  let lastError = "";
  let done = 0;
  let cursor = 0;

  const runOne = async (index: number): Promise<void> => {
    const tile = wanted[index];
    const key = cacheKey(tile);
    const cached = await cacheGet(key);
    if (cached) {
      tiles[index] = { box: tile, elements: cached, fromCache: true, ok: true };
    } else {
      const fetched = await fetchTile(tile, (msg) => onStatus(`${warn}Tile ${done + 1}/${wanted.length}. ${msg}`));
      if (fetched.ok) {
        await cachePut(key, fetched.elements);
        tiles[index] = { box: tile, elements: fetched.elements, fromCache: false, ok: true };
      } else {
        tiles[index] = { box: tile, elements: [], fromCache: false, ok: false };
        lastError = fetched.error;
      }
    }
    done++;
    const ways = tiles[index].elements.length;
    onStatus(
      `${warn}Tile ${done}/${wanted.length}${tiles[index].fromCache ? " cached" : ""}, ${ways.toLocaleString()} ways.`,
    );
  };

  async function worker(): Promise<void> {
    while (cursor < wanted.length) {
      const index = cursor++;
      await runOne(index);
    }
  }

  const n = Math.min(concurrency, wanted.length);
  await Promise.all(Array.from({ length: n }, () => worker()));
  // Public mirrors fail in bursts (VK answers 504 for a few seconds, then recovers). Two retry
  // rounds with a growing pause recover most tiles without hammering a server that is struggling.
  for (const pause of RETRY_PAUSES_MS) {
    if (tiles.every((tile) => tile?.ok)) break;
    onStatus(`${warn}Waiting ${(pause / 1000).toFixed(0)} s, then retrying failed tiles…`);
    await new Promise((resolve) => setTimeout(resolve, pause));
    for (let index = 0; index < tiles.length; index++) {
      if (tiles[index]?.ok) continue;
      const tile = wanted[index];
      const fetched = await fetchTile(tile, (msg) => onStatus(`${warn}Retry. ${msg}`));
      if (!fetched.ok) {
        lastError = fetched.error;
        continue;
      }
      await cachePut(cacheKey(tile), fetched.elements);
      tiles[index] = { box: tile, elements: fetched.elements, fromCache: false, ok: true };
    }
  }
  const remaining = tiles.filter((tile) => !tile.ok).length;
  return { tiles, failed: remaining, lastError, plan };
}

const RETRY_PAUSES_MS = [2_000, 6_000];

/** Session memory of regional extracts that came back empty near a point (½° cells). A hint for speed only. */
const regionalMiss = new Set<string>();

async function fetchTile(tile: Bbox, onStatus: (msg: string) => void): Promise<TileOutcome> {
  return fetchTileVia(tile, endpointsFor(tile), (url, query) => queryMirror(url, query, true), onStatus, regionalMiss);
}

function missKey(mirror: Mirror, tile: Bbox): string {
  return `${mirror.id}:${Math.floor(tile.south * 2)},${Math.floor(tile.west * 2)}`;
}

export type TileOutcome = { ok: true; elements: OverpassElement[]; via: string } | { ok: false; error: string };

/**
 * Try mirrors in order. A regional extract that answers with zero ways is skipped, because the
 * tile may sit outside that extract. An empty answer is accepted only from a global mirror.
 * If only regional extracts answered (all empty) and every global mirror failed, the tile is
 * reported as failed so the loader retries it, instead of silently loading no roads.
 */
export async function fetchTileVia(
  tile: Bbox,
  mirrors: Mirror[],
  query: (url: string, query: string) => Promise<OverpassElement[]>,
  onStatus: (msg: string) => void,
  misses?: Set<string>,
): Promise<TileOutcome> {
  const q = overpassQuery(tile.south, tile.west, tile.north, tile.east);
  const errors: string[] = [];
  for (let i = 0; i < mirrors.length; i++) {
    const mirror = mirrors[i];
    if (mirror.regional && misses?.has(missKey(mirror, tile))) continue;
    onStatus(`${mirror.id} (${i + 1}/${mirrors.length})…`);
    try {
      const elements = await query(mirror.url, q);
      if (elements.length === 0 && mirror.regional) {
        misses?.add(missKey(mirror, tile));
        errors.push(`${mirror.id}: empty (tile may be outside this extract)`);
        onStatus(`${mirror.id} has no roads here; asking a global mirror.`);
        continue;
      }
      return { ok: true, elements, via: mirror.id };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const short = reason.includes("abort") ? "timed out" : reason;
      errors.push(`${mirror.id}: ${short}`);
      onStatus(`${mirror.id} failed (${short}).`);
    }
  }
  return { ok: false, error: errors.join("; ") };
}

export interface GeocodeHit {
  label: string;
  lat: number;
  lng: number;
  /** Nominatim order: south, north, west, east. */
  box: Bbox | null;
}

let lastGeocode = 0;
const geocodeCache = new Map<string, GeocodeHit[]>();
const reverseCache = new Map<string, string>();

/** "Chicago, Cook County, Illinois, United States" → "Chicago, United States". */
export function shortPlace(label: string): string {
  const parts = label.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? label;
  return `${parts[0]}, ${parts[parts.length - 1]}`;
}

async function paceNominatim(): Promise<void> {
  const wait = 1100 - (Date.now() - lastGeocode);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastGeocode = Date.now();
}

/**
 * Nominatim usage policy: at most one request per second, and identify the
 * application. The browser sends the page Referer; we also wait out the second.
 * Results are cached so a pan never issues another call.
 */
export async function searchCity(query: string): Promise<GeocodeHit[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const hit = geocodeCache.get(q.toLowerCase());
  if (hit) return hit;
  await paceNominatim();
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`;
  const resp = await fetch(url, { headers: { Accept: "application/json" } });
  if (resp.status === 429) throw new Error("Nominatim asked us to slow down. Wait a moment and search again.");
  if (!resp.ok) throw new Error(`Nominatim HTTP ${resp.status}`);
  const data = (await resp.json()) as { display_name?: string; lat?: string; lon?: string; boundingbox?: string[] }[];
  const hits = data
    .filter((d) => d.lat && d.lon && d.display_name)
    .map((d) => {
      const b = d.boundingbox;
      const box =
        b && b.length === 4
          ? { south: Number(b[0]), north: Number(b[1]), west: Number(b[2]), east: Number(b[3]) }
          : null;
      return { label: d.display_name as string, lat: Number(d.lat), lng: Number(d.lon), box };
    });
  geocodeCache.set(q.toLowerCase(), hits);
  return hits;
}

/**
 * One reverse lookup for a loaded area's center. Cached by ~1 km so reopening
 * the same city does not call Nominatim again.
 */
export async function reversePlace(lat: number, lng: number): Promise<string | null> {
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  const remembered = reverseCache.get(key) ?? readReverseStore()[key];
  if (remembered) {
    reverseCache.set(key, remembered);
    return remembered;
  }
  await paceNominatim();
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=10`;
  const resp = await fetch(url, { headers: { Accept: "application/json" } });
  if (!resp.ok) return null;
  const data = (await resp.json()) as {
    display_name?: string;
    name?: string;
    address?: Record<string, string>;
  };
  const locality =
    data.address?.city ||
    data.address?.town ||
    data.address?.village ||
    data.address?.municipality ||
    data.name;
  const country = data.address?.country;
  const name = locality && country ? `${locality}, ${country}` : data.display_name ? shortPlace(data.display_name) : null;
  if (!name) return null;
  reverseCache.set(key, name);
  const store = readReverseStore();
  const keys = Object.keys(store);
  if (keys.length > 40) delete store[keys[0]];
  store[key] = name;
  try {
    localStorage.setItem("pathfinder-geocode", JSON.stringify(store));
  } catch {
    /* private mode */
  }
  return name;
}

function readReverseStore(): Record<string, string> {
  try {
    const raw = localStorage.getItem("pathfinder-geocode");
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}
