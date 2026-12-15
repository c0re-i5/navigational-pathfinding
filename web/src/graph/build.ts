import { haversine } from "./haversine.ts";
import { compileGraph, type CsrGraph, type TmpEdge } from "./types.ts";

export interface OverpassElement {
  type?: string;
  id?: number;
  nodes?: number[];
  geometry?: { lat: number; lon: number }[];
  tags?: Record<string, string>;
}

export type DriveDir = "forward" | "reverse" | "both";

/** OSM oneway rules used by the loader. `oneway=no` wins over the motorway default. */
export function driveDirection(tags: Record<string, string> | undefined): DriveDir {
  const ow = tags?.oneway;
  if (ow === "-1" || ow === "reverse") return "reverse";
  if (ow === "no" || ow === "0" || ow === "false") return "both";
  if (ow === "yes" || ow === "1" || ow === "true") return "forward";
  if (tags?.junction === "roundabout") return "forward";
  if (tags?.highway === "motorway" || tags?.highway === "motorway_link") return "forward";
  return "both";
}

/**
 * Drivable highways. Service roads, footways, and tracks are left out so a
 * neighborhood window stays small enough for a public Overpass query.
 */
export const HIGHWAY_REGEX =
  "^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$";

export function overpassQuery(south: number, west: number, north: number, east: number): string {
  const s = south.toFixed(6);
  const w = west.toFixed(6);
  const n = north.toFixed(6);
  const e = east.toFixed(6);
  // `out geom` is the way plus coordinates, without a second node dump. `qt` is the server's faster order.
  return `[out:json][timeout:30][maxsize:32000000];way["highway"~"${HIGHWAY_REGEX}"](${s},${w},${n},${e});out geom qt;`;
}

/**
 * Accumulates tiles. Node ids stay stable as tiles are added, so a later
 * compile does not move pins that were snapped on the previous graph.
 */
export class GraphBuilder {
  private readonly osmTo = new Map<number, number>();
  private readonly lats: number[] = [];
  private readonly lngs: number[] = [];
  private readonly best = new Map<string, TmpEdge>();
  private readonly seenWays = new Set<number>();
  private seg = 0;
  ways = 0;

  add(elements: OverpassElement[]): void {
    for (const el of elements) {
      if (el.type !== "way" || !el.tags?.highway) continue;
      if (el.id !== undefined) {
        if (this.seenWays.has(el.id)) continue;
        this.seenWays.add(el.id);
      }
      const geom = el.geometry;
      const nodes = el.nodes;
      if (!geom || !nodes || geom.length !== nodes.length || nodes.length < 2) continue;
      this.ways++;
      const dir = driveDirection(el.tags);
      for (let i = 0; i < nodes.length - 1; i++) {
        if (nodes[i] === nodes[i + 1]) continue;
        const a = this.idOf(nodes[i], geom[i].lat, geom[i].lon);
        const b = this.idOf(nodes[i + 1], geom[i + 1].lat, geom[i + 1].lon);
        if (a === b) continue;
        const w = haversine(this.lats[a], this.lngs[a], this.lats[b], this.lngs[b]);
        if (w < 0.01) continue;
        if (dir !== "reverse") this.put(a, b, w);
        if (dir !== "forward") this.put(b, a, w);
      }
    }
  }

  finish(): CsrGraph {
    return compileGraph(Float64Array.from(this.lats), Float64Array.from(this.lngs), [...this.best.values()], this.seg);
  }

  private idOf(osm: number, lat: number, lng: number): number {
    const existing = this.osmTo.get(osm);
    if (existing !== undefined) return existing;
    const id = this.lats.length;
    this.osmTo.set(osm, id);
    this.lats.push(lat);
    this.lngs.push(lng);
    return id;
  }

  private put(tail: number, head: number, w: number): void {
    const key = `${tail}:${head}`;
    const prev = this.best.get(key);
    if (!prev || w < prev.w) this.best.set(key, { tail, head, w, seg: prev ? prev.seg : this.seg++ });
  }
}

export function buildFromOverpass(elements: OverpassElement[]): CsrGraph {
  const builder = new GraphBuilder();
  builder.add(elements);
  return builder.finish();
}

function putMin(best: Map<string, TmpEdge>, tail: number, head: number, w: number, seg: number): void {
  const key = `${tail}:${head}`;
  const prev = best.get(key);
  if (!prev || w < prev.w) best.set(key, { tail, head, w, seg });
}

export interface EdgeListFixture {
  name?: string;
  nodes: [number, number][];
  edges: [number, number][] | [number, number, number][];
}

/** Fixture and test graphs. A missing weight becomes the haversine length. */
export function graphFromEdges(spec: EdgeListFixture): CsrGraph {
  const lat = Float64Array.from(spec.nodes.map((n) => n[0]));
  const lng = Float64Array.from(spec.nodes.map((n) => n[1]));
  const best = new Map<string, TmpEdge>();
  let seg = 0;
  for (const e of spec.edges) {
    const tail = e[0];
    const head = e[1];
    const w = e.length === 3 ? e[2] : haversine(lat[tail], lng[tail], lat[head], lng[head]);
    putMin(best, tail, head, w, seg++);
  }
  return compileGraph(lat, lng, [...best.values()], seg);
}

export function snapToNode(g: CsrGraph, lat: number, lng: number): { node: number; meters: number } | null {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < g.n; i++) {
    if (g.fwdOff[i + 1] === g.fwdOff[i] && g.revOff[i + 1] === g.revOff[i]) continue;
    const d = haversine(lat, lng, g.lat[i], g.lng[i]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best < 0 ? null : { node: best, meters: bestD };
}

export function nearestSegment(
  g: CsrGraph,
  lat: number,
  lng: number,
  project: (lat: number, lng: number) => { x: number; y: number },
  maxPx: number,
): number | null {
  const click = project(lat, lng);
  let bestSeg = -1;
  let best = maxPx * maxPx;
  const seen = new Uint8Array(g.segCount);
  for (let e = 0; e < g.fwdTo.length; e++) {
    const seg = g.fwdSeg[e];
    if (seen[seg]) continue;
    seen[seg] = 1;
    const a = project(g.lat[g.fwdTail[e]], g.lng[g.fwdTail[e]]);
    const b = project(g.lat[g.fwdTo[e]], g.lng[g.fwdTo[e]]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((click.x - a.x) * dx + (click.y - a.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = a.x + t * dx - click.x;
    const py = a.y + t * dy - click.y;
    const d2 = px * px + py * py;
    if (d2 < best) {
      best = d2;
      bestSeg = seg;
    }
  }
  return bestSeg < 0 ? null : bestSeg;
}
