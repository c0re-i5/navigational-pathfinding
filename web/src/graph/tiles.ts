export interface Bbox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** Grid step in degrees. About 6.7 km north–south, a size one Overpass call returns in a few seconds. */
export const TILE_DEG = 0.06;

/**
 * Safety stop so a zoomed-out continent does not fire hundreds of Overpass calls.
 * Chicago's city boundary is about 60 tiles and Rome's about 110, both under this.
 */
export const MAX_TILES = 180;

/** Above this, the status line warns that the load will take a while. It still runs. */
export const WARN_TILES = 8;

export interface Coverage {
  tiles: Bbox[];
  widthKm: number;
  heightKm: number;
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function tileAt(ix: number, iy: number): Bbox {
  const south = round6(iy * TILE_DEG);
  const west = round6(ix * TILE_DEG);
  return {
    south,
    west,
    north: round6(south + TILE_DEG),
    east: round6(west + TILE_DEG),
  };
}

/** Grid squares that intersect the requested box. Keys are stable across pans. */
export function tilesCovering(box: Bbox): Bbox[] {
  const y0 = Math.floor(box.south / TILE_DEG + 1e-9);
  const y1 = Math.ceil(box.north / TILE_DEG - 1e-9);
  const x0 = Math.floor(box.west / TILE_DEG + 1e-9);
  const x1 = Math.ceil(box.east / TILE_DEG - 1e-9);
  const tiles: Bbox[] = [];
  for (let iy = y0; iy < y1; iy++) {
    for (let ix = x0; ix < x1; ix++) tiles.push(tileAt(ix, iy));
  }
  return tiles;
}

export function tileKey(box: Bbox): string {
  return `${box.south.toFixed(5)},${box.west.toFixed(5)},${box.north.toFixed(5)},${box.east.toFixed(5)}`;
}

export function boxSizeKm(box: Bbox): { widthKm: number; heightKm: number } {
  const mid = ((box.south + box.north) / 2) * (Math.PI / 180);
  const heightKm = Math.abs(box.north - box.south) * 111.32;
  const widthKm = Math.abs(box.east - box.west) * 111.32 * Math.cos(mid);
  return { widthKm, heightKm };
}

export function coverage(box: Bbox): Coverage {
  const tiles = tilesCovering(box);
  let south = Infinity;
  let west = Infinity;
  let north = -Infinity;
  let east = -Infinity;
  for (const t of tiles) {
    south = Math.min(south, t.south);
    west = Math.min(west, t.west);
    north = Math.max(north, t.north);
    east = Math.max(east, t.east);
  }
  const size = tiles.length ? boxSizeKm({ south, west, north, east }) : { widthKm: 0, heightKm: 0 };
  return { tiles, ...size };
}

export function unionBox(a: Bbox, b: Bbox): Bbox {
  return {
    south: Math.min(a.south, b.south),
    west: Math.min(a.west, b.west),
    north: Math.max(a.north, b.north),
    east: Math.max(a.east, b.east),
  };
}

export function expandBox(box: Bbox, deg: number): Bbox {
  return {
    south: box.south - deg,
    west: box.west - deg,
    north: box.north + deg,
    east: box.east + deg,
  };
}
