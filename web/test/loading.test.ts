import assert from "node:assert/strict";
import { test } from "node:test";
import { endpointsFor, fetchTileVia, type Mirror } from "../src/graph/load.ts";
import { TILE_DEG, coverage, tileKey, tilesCovering } from "../src/graph/tiles.ts";
import type { OverpassElement } from "../src/graph/build.ts";

const CITIES: Record<string, [number, number]> = {
  "Mexico City": [19.43, -99.13],
  "São Paulo": [-23.55, -46.63],
  "Buenos Aires": [-34.6, -58.4],
  Caracas: [10.49, -66.88],
  Tokyo: [35.68, 139.76],
  Sydney: [-33.87, 151.21],
  Reykjavik: [64.14, -21.94],
  Suva: [-18.14, 178.44],
};

test("tiles contain their city in all four hemispheres", () => {
  for (const [name, [lat, lng]] of Object.entries(CITIES)) {
    const tiles = tilesCovering({ south: lat - 0.001, west: lng - 0.001, north: lat + 0.001, east: lng + 0.001 });
    assert.ok(tiles.length >= 1 && tiles.length <= 4, name);
    for (const t of tiles) {
      assert.ok(t.south < t.north && t.west < t.east, name + " box order");
      assert.ok(Math.abs(t.north - t.south - TILE_DEG) < 1e-9 && Math.abs(t.east - t.west - TILE_DEG) < 1e-9, name + " size");
      assert.ok(!tileKey(t).includes("NaN"), name + " key");
    }
    assert.ok(
      tiles.some((t) => t.south <= lat && lat <= t.north && t.west <= lng && lng <= t.east),
      name + " is inside a tile",
    );
  }
});

test("a southern-hemisphere city boundary tiles without gaps", () => {
  // São Paulo municipality, Nominatim order converted to south/west/north/east.
  const plan = coverage({ south: -24.0079, west: -46.8262, north: -23.3566, east: -46.365 });
  const keys = new Set(plan.tiles.map(tileKey));
  assert.equal(keys.size, plan.tiles.length);
  assert.ok(plan.tiles.length > 50 && plan.tiles.length < 180, String(plan.tiles.length));
  assert.ok(plan.widthKm > 40 && plan.widthKm < 60 && plan.heightKm > 70 && plan.heightKm < 85);
});

test("antimeridian and wrapped MapLibre longitudes map onto real tiles", () => {
  const across = tilesCovering({ south: -18.2, west: 179.9, north: -18.1, east: -179.9 });
  for (const t of across) assert.ok(t.west >= -180 && t.east <= 180, JSON.stringify(t));
  assert.ok(across.some((t) => t.west < 180 && t.east >= 179.99), "east side of the line");
  assert.ok(across.some((t) => t.west === -180), "west side of the line");
  assert.equal(new Set(across.map((t) => t.west)).size, 4);
  // A view panned one turn west reports west < -180. It must reuse the same keys as the real tile.
  const wrapped = tilesCovering({ south: 41.88, west: -87.64 - 360, north: 41.89, east: -87.63 - 360 });
  const plain = tilesCovering({ south: 41.88, west: -87.64, north: 41.89, east: -87.63 });
  assert.deepEqual(wrapped.map(tileKey), plain.map(tileKey));
  const width = coverage({ south: -18.2, west: 179.9, north: -18.1, east: -179.9 }).widthKm;
  assert.ok(width < 30, "width " + width);
  // Latitude is clamped to the globe.
  for (const t of tilesCovering({ south: -91, west: 0, north: -89.9, east: 0.05 })) assert.ok(t.south >= -90.0001);
});

test("Mexico City asks Central America first but still has the North America extract and global mirrors", () => {
  const tile = tilesCovering({ south: 19.429, west: -99.131, north: 19.431, east: -99.129 })[0];
  const ids = endpointsFor(tile).map((m) => m.id);
  assert.equal(ids[0], "Dresel Central America");
  assert.ok(ids.includes("Dresel North America"));
  assert.ok(endpointsFor(tile).some((m) => !m.regional));
});

const way = { type: "way", id: 1, geometry: [], nodes: [], tags: { highway: "primary" } } as unknown as OverpassElement;
const tile = { south: 19.38, west: -99.18, north: 19.44, east: -99.12 };
const mirrors: Mirror[] = [
  { id: "Dresel Central America", url: "ca", regional: true },
  { id: "Dresel North America", url: "na", regional: true },
  { id: "VK", url: "vk", regional: false },
];

test("an empty answer from the wrong regional extract is not accepted as an empty tile (the Mexico/Caracas bug)", async () => {
  const asked: string[] = [];
  const got = await fetchTileVia(tile, mirrors, async (url) => {
    asked.push(url);
    return url === "ca" ? [] : [way];
  }, () => {});
  assert.equal(got.ok, true);
  assert.deepEqual(asked, ["ca", "na"]);
  if (got.ok) {
    assert.equal(got.elements.length, 1);
    assert.equal(got.via, "Dresel North America");
  }
});

test("regional-empty plus failed globals is a failure to retry, not an empty map", async () => {
  const got = await fetchTileVia(tile, mirrors, async (url) => {
    if (url === "vk") throw new Error("HTTP 504 Gateway Time-out");
    return [];
  }, () => {});
  assert.equal(got.ok, false);
  if (!got.ok) assert.match(got.error, /504/);
});

test("a global mirror may confirm a genuinely empty tile (open water)", async () => {
  const got = await fetchTileVia(tile, mirrors, async () => [], () => {});
  assert.equal(got.ok, true);
  if (got.ok) assert.equal(got.via, "VK");
});

test("a remembered regional miss skips that extract for nearby tiles", async () => {
  const misses = new Set<string>();
  const asked: string[] = [];
  const q = async (url: string) => {
    asked.push(url);
    return url === "ca" ? [] : [way];
  };
  await fetchTileVia(tile, mirrors, q, () => {}, misses);
  await fetchTileVia({ ...tile, west: tile.west + TILE_DEG, east: tile.east + TILE_DEG }, mirrors, q, () => {}, misses);
  assert.deepEqual(asked, ["ca", "na", "na"]);
});
