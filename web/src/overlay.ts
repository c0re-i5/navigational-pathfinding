import type { GeoJSONSource, Map as MlMap } from "maplibre-gl";
import type { CsrGraph } from "./graph/types.ts";
import type { SearchResult } from "./search/algorithms.ts";

export interface LabLine {
  /** [lng, lat] pairs per line. */
  coords: number[][][];
  color: string;
  width: number;
  opacity: number;
}

export interface LabPoint {
  lat: number;
  lng: number;
  color: string;
}

/**
 * Roads are one MapLibre line layer (GPU). The canvas only draws the search,
 * and only the points that newly appeared, unless the camera moved.
 */
export class Overlay {
  graph: CsrGraph | null = null;
  blocked: Uint8Array | null = null;
  start: number | null = null;
  goal: number | null = null;
  results: SearchResult[] = [];
  shown = 0;
  colors = new Map<string, string>();
  /** Bump when roads, pins, or the result list change. Shown-only updates must not. */
  epoch = 0;
  /** 0 hides exploration and paths so basemap labels show through. Pins stay solid. */
  opacity = 1;

  private labLines: LabLine[] = [];
  private labPoints: LabPoint[] = [];
  private cam = "";
  private seenEpoch = -1;
  private seenOpacity = -1;
  private drawn = 0;
  private ready = false;

  constructor(
    private readonly map: MlMap,
    private readonly canvas: HTMLCanvasElement,
  ) {
    const boot = () => {
      if (this.map.getSource("roads")) {
        this.ready = true;
        return;
      }
      this.map.addSource("roads", { type: "geojson", data: emptyLines() });
      this.map.addSource("closed", { type: "geojson", data: emptyLines() });
      const before = this.map.getStyle().layers?.find((layer) => layer.type === "symbol")?.id;
      this.map.addLayer(
        {
          id: "roads",
          type: "line",
          source: "roads",
          paint: {
            "line-color": "#ffffff",
            "line-opacity": 0.45,
            "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.4, 13, 1.1, 16, 2.2],
          },
        },
        before,
      );
      this.map.addLayer(
        {
          id: "closed",
          type: "line",
          source: "closed",
          paint: { "line-color": "#ff5a5a", "line-width": 2.2, "line-opacity": 0.95 },
        },
        before,
      );
      this.map.addSource("lab-lines", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      this.map.addSource("lab-points", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      this.map.addLayer(
        {
          id: "lab-lines",
          type: "line",
          source: "lab-lines",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": ["get", "width"],
            "line-opacity": ["get", "opacity"],
          },
        },
        before,
      );
      this.map.addLayer({
        id: "lab-points",
        type: "circle",
        source: "lab-points",
        paint: {
          "circle-radius": 7,
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#000",
          "circle-stroke-width": 2,
        },
      });
      this.ready = true;
      this.pushRoads();
      this.pushLab();
    };
    if (this.map.isStyleLoaded()) boot();
    else this.map.once("load", boot);
    this.map.on("render", () => this.draw());
  }

  repaint(): void {
    this.map.triggerRepaint();
  }

  /** Call after the graph or the closure set changes. */
  pushRoads(): void {
    if (!this.ready) return;
    const roads = this.map.getSource("roads") as GeoJSONSource | undefined;
    const closed = this.map.getSource("closed") as GeoJSONSource | undefined;
    if (!roads || !closed) return;
    const g = this.graph;
    if (!g) {
      roads.setData(emptyLines());
      closed.setData(emptyLines());
      return;
    }
    const open: number[][][] = [];
    const shut: number[][][] = [];
    const seen = new Uint8Array(g.segCount);
    const blocked = this.blocked;
    for (let e = 0; e < g.fwdTo.length; e++) {
      const seg = g.fwdSeg[e];
      if (seen[seg]) continue;
      seen[seg] = 1;
      const line = [
        [g.lng[g.fwdTail[e]], g.lat[g.fwdTail[e]]],
        [g.lng[g.fwdTo[e]], g.lat[g.fwdTo[e]]],
      ];
      if (blocked && blocked[seg]) shut.push(line);
      else open.push(line);
    }
    roads.setData(multi(open));
    closed.setData(multi(shut));
  }

  /** Lab overlays: lines grouped into a few styled MultiLineStrings, and obstacle points. */
  setLab(lines: LabLine[], points: LabPoint[]): void {
    this.labLines = lines;
    this.labPoints = points;
    this.pushLab();
  }

  private pushLab(): void {
    if (!this.ready) return;
    const lines = this.map.getSource("lab-lines") as GeoJSONSource | undefined;
    const points = this.map.getSource("lab-points") as GeoJSONSource | undefined;
    if (!lines || !points) return;
    lines.setData({
      type: "FeatureCollection",
      features: this.labLines.map((l) => ({
        type: "Feature" as const,
        properties: { color: l.color, width: l.width, opacity: l.opacity },
        geometry: { type: "MultiLineString" as const, coordinates: l.coords },
      })),
    });
    points.setData({
      type: "FeatureCollection",
      features: this.labPoints.map((p) => ({
        type: "Feature" as const,
        properties: { color: p.color },
        geometry: { type: "Point" as const, coordinates: [p.lng, p.lat] },
      })),
    });
  }

  private draw(): void {
    const canvas = this.canvas;
    const map = this.map;
    const rect = map.getContainer().getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const g = this.graph;
    const cam = this.cameraKey();
    const reset = cam !== this.cam || this.epoch !== this.seenEpoch || this.opacity !== this.seenOpacity || this.shown < this.drawn;
    if (reset) {
      this.cam = cam;
      this.seenEpoch = this.epoch;
      this.seenOpacity = this.opacity;
      this.drawn = 0;
      ctx.clearRect(0, 0, w, h);
    }
    if (!g) return;

    const bounds = map.getBounds();
    const margin = 0.01;
    const south = bounds.getSouth() - margin;
    const north = bounds.getNorth() + margin;
    const west = bounds.getWest() - margin;
    const east = bounds.getEast() + margin;
    const zoom = map.getZoom();
    const step = zoom < 12 ? 4 : zoom < 14 ? 2 : 1;
    const xy = (node: number) => map.project([g.lng[node], g.lat[node]]);
    const visible = (node: number) => {
      const lat = g.lat[node];
      const lng = g.lng[node];
      return lat >= south && lat <= north && lng >= west && lng <= east;
    };

    const from = reset ? 0 : this.drawn;
    const to = this.shown;
    ctx.save();
    ctx.globalAlpha = this.opacity;
    if (this.opacity > 0.01) for (const result of this.results) {
      const color = this.colors.get(result.id) ?? "#fff";
      const n = Math.min(to, result.order.length);
      const startAt = Math.min(from, n);
      if (startAt >= n) continue;
      ctx.fillStyle = color;
      for (let i = startAt; i < n; i += step) {
        const node = result.order[i];
        if (!visible(node)) continue;
        const p = xy(node);
        ctx.fillRect(p.x - 1.4, p.y - 1.4, 2.8, 2.8);
      }
    }
    this.drawn = to;

    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const result of this.results) {
      if (!result.found || result.order.length > this.shown) continue;
      if (!reset && result.order.length <= from) continue;
      ctx.strokeStyle = this.colors.get(result.id) ?? "#fff";
      ctx.beginPath();
      const path = result.path;
      for (let i = 0; i < path.length; i++) {
        const p = xy(path[i]);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }
    ctx.restore();

    if (reset) {
      if (this.start !== null) this.pin(ctx, xy(this.start), "S");
      if (this.goal !== null) this.pin(ctx, xy(this.goal), "G");
    }
  }

  private cameraKey(): string {
    const c = this.map.getCenter();
    return `${c.lng.toFixed(5)},${c.lat.toFixed(5)},${this.map.getZoom().toFixed(3)},${this.map.getBearing().toFixed(1)}`;
  }

  private pin(ctx: CanvasRenderingContext2D, p: { x: number; y: number }, label: string): void {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 11, 0, Math.PI * 2);
    ctx.fillStyle = "#000";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.font = "600 11px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, p.x, p.y + 0.5);
  }
}

function emptyLines(): { type: "Feature"; properties: Record<string, never>; geometry: { type: "MultiLineString"; coordinates: number[][][] } } {
  return { type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: [] } };
}

function multi(lines: number[][][]) {
  return { type: "Feature" as const, properties: {}, geometry: { type: "MultiLineString" as const, coordinates: lines } };
}
