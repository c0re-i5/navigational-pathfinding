/**
 * Download a square of Overpass tiles for the lab benchmark (Node only; not part of the app).
 *   node --experimental-strip-types test/fetch-extract.ts <name> <lat> <lng> <tilesPerSide> <outDir>
 * Writes <outDir>/<name>.json with the raw Overpass ways. OSM data © OpenStreetMap contributors, ODbL.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import type { OverpassElement } from "../src/graph/build.ts";
import { endpointsFor, fetchTileVia } from "../src/graph/load.ts";
import { TILE_DEG, tilesCovering } from "../src/graph/tiles.ts";

const [name, latS, lngS, sideS, outDir] = process.argv.slice(2);
const lat = Number(latS);
const lng = Number(lngS);
const side = Number(sideS ?? 2);
const half = (side * TILE_DEG) / 2 - 1e-6;
const tiles = tilesCovering({ south: lat - half, west: lng - half, north: lat + half, east: lng + half });

async function query(url: string, q: string): Promise<OverpassElement[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "User-Agent": "pathfinder-v2-lab/0.1 (benchmark)" },
      body: "data=" + encodeURIComponent(q),
      signal: ctrl.signal,
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const data = JSON.parse(text) as { elements?: OverpassElement[] };
    if (!data.elements) throw new Error("no elements");
    return data.elements;
  } finally {
    clearTimeout(timer);
  }
}

const elements: OverpassElement[] = [];
for (const tile of tiles) {
  let got = await fetchTileVia(tile, endpointsFor(tile), query, () => {});
  if (!got.ok) got = await fetchTileVia(tile, endpointsFor(tile), query, () => {});
  if (!got.ok) throw new Error(name + ": tile failed: " + got.error);
  elements.push(...got.elements);
  console.log(name, "tile", JSON.stringify(tile), got.elements.length, "ways via", got.via);
}
mkdirSync(outDir, { recursive: true });
writeFileSync(outDir + "/" + name + ".json", JSON.stringify({ name, center: [lat, lng], tiles: tiles.length, elements }));
