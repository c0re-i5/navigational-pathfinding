import { buildFromOverpass, overpassQuery, type OverpassElement } from "./build.ts";
import type { CsrGraph } from "./types.ts";

export interface Bbox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** Longest side we will ask a public Overpass server to build, in kilometers. */
export const MAX_SIDE_KM = 3.2;

export interface BoxSize {
  widthKm: number;
  heightKm: number;
}

export function boxSize(b: Bbox): BoxSize {
  const mid = ((b.south + b.north) / 2) * (Math.PI / 180);
  const heightKm = Math.abs(b.north - b.south) * 111.32;
  const widthKm = Math.abs(b.east - b.west) * 111.32 * Math.cos(mid);
  return { widthKm, heightKm };
}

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
 * private.coffee (formerly kumi) allows projects and is often the healthy mirror
 * when the others are down. The FOSSGIS instance is last: it discourages app
 * traffic and rejects some networks outright.
 */
const REGIONS: Region[] = [
  { id: "North America", url: "https://ovp.dresel.systems/api-na/interpreter", south: 12, north: 84, west: -170, east: -50 },
  { id: "Central America", url: "https://ovp.dresel.systems/api-ca/interpreter", south: 5, north: 22, west: -105, east: -60 },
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
  { id: "kumi", url: "https://overpass.kumi.systems/api/interpreter" },
  { id: "FOSSGIS", url: "https://overpass-api.de/api/interpreter" },
];

function endpointsFor(b: Bbox): { id: string; url: string }[] {
  const lat = (b.south + b.north) / 2;
  const lng = (b.west + b.east) / 2;
  const regional = REGIONS.filter((r) => lat >= r.south && lat <= r.north && lng >= r.west && lng <= r.east)
    .map((r) => ({ ...r, area: (r.north - r.south) * (r.east - r.west) }))
    .sort((a, c) => a.area - c.area)
    .map(({ id, url }) => ({ id: `Dresel ${id}`, url }));
  return [...regional, ...GLOBAL_MIRRORS];
}

const QUERY_VERSION = "drive-v1";

function cacheKey(b: Bbox): string {
  const r = (v: number) => (Math.round(v * 1e4) / 1e4).toFixed(4);
  return `${QUERY_VERSION}:${r(b.south)},${r(b.west)},${r(b.north)},${r(b.east)}`;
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

async function queryMirror(url: string, query: string): Promise<OverpassElement[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 22_000);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        Accept: "application/json",
      },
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
    if (data.elements.length === 0) throw new Error(data.remark || "No roads in this window");
    return data.elements;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadRoads(b: Bbox, onStatus: (msg: string) => void): Promise<CsrGraph> {
  const size = boxSize(b);
  if (size.widthKm > MAX_SIDE_KM || size.heightKm > MAX_SIDE_KM) {
    throw new Error(
      `This window is ${size.widthKm.toFixed(1)} × ${size.heightKm.toFixed(1)} km. Zoom in to ${MAX_SIDE_KM} km or less on the long side, or pick a city.`,
    );
  }
  if (size.widthKm < 0.05 || size.heightKm < 0.05) {
    throw new Error("This window is too small to contain a road network. Zoom out a little.");
  }

  const key = cacheKey(b);
  onStatus("Checking the local road cache…");
  const cached = await cacheGet(key);
  if (cached) {
    onStatus(`Cached extract, ${cached.length.toLocaleString()} ways. Building the graph…`);
    const g = buildFromOverpass(cached);
    if (g.fwdTo.length === 0) throw new Error("Cached extract had no drivable roads. Try another area.");
    return g;
  }

  const query = overpassQuery(b.south, b.west, b.north, b.east);
  const mirrors = endpointsFor(b);
  const errors: string[] = [];
  for (let i = 0; i < mirrors.length; i++) {
    const mirror = mirrors[i];
    onStatus(`Loading roads from ${mirror.id} (${i + 1}/${mirrors.length})…`);
    try {
      const elements = await queryMirror(mirror.url, query);
      onStatus(`${mirror.id} returned ${elements.length.toLocaleString()} ways. Saving and building…`);
      await cachePut(key, elements);
      const g = buildFromOverpass(elements);
      if (g.fwdTo.length === 0) throw new Error("No drivable roads in this window");
      return g;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const short = reason.includes("abort") ? "timed out" : reason;
      errors.push(`${mirror.id}: ${short}`);
      onStatus(`${mirror.id} failed (${short}). Trying the next mirror…`);
    }
  }
  throw new Error(`Every Overpass mirror failed. ${errors.join(" · ")}`);
}

export interface GeocodeHit {
  label: string;
  lat: number;
  lng: number;
}

let lastGeocode = 0;
const geocodeCache = new Map<string, GeocodeHit[]>();

/**
 * Nominatim usage policy: at most one request per second, and identify the
 * application. The browser sends the page Referer; we also wait out the second.
 */
export async function searchCity(query: string): Promise<GeocodeHit[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const hit = geocodeCache.get(q.toLowerCase());
  if (hit) return hit;
  const wait = 1100 - (Date.now() - lastGeocode);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastGeocode = Date.now();
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`;
  const resp = await fetch(url, { headers: { Accept: "application/json" } });
  if (resp.status === 429) throw new Error("Nominatim asked us to slow down. Wait a moment and search again.");
  if (!resp.ok) throw new Error(`Nominatim HTTP ${resp.status}`);
  const data = (await resp.json()) as { display_name?: string; lat?: string; lon?: string }[];
  const hits = data
    .filter((d) => d.lat && d.lon && d.display_name)
    .map((d) => ({ label: d.display_name as string, lat: Number(d.lat), lng: Number(d.lon) }));
  geocodeCache.set(q.toLowerCase(), hits);
  return hits;
}
