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

export interface LabCanvasLine {
  /** Node ids along the line. */
  nodes: ArrayLike<number>;
  color: string;
  width: number;
  opacity: number;
  dash?: number[];
  /** Reveal progress 0..1 along the line's length. */
  reveal?: number;
}

export interface LabCanvasBox {
  box: [number, number, number, number];
  color: string;
  fillAlpha: number;
}

export interface LabCanvas {
  lines: LabCanvasLine[];
  /** Nodes drawn as small glowing dots (recently contracted). */
  dots: ArrayLike<number>;
  dotColor: string;
  /** Optional per-dot alpha, parallel to dots. */
  dotAlpha?: ArrayLike<number>;
  /** Highlighted meeting node, or -1. */
  peak: number;
  /** Optional spatial region boxes (e.g. Arc Flags build cells). */
  boxes?: LabCanvasBox[];
}

const REVEAL_MS = 450;
const DECAY_MS = 700;
/** Share of the shown search that glows as the leading wavefront. */
const HOT_SHARE = 0.08;

/**
 * Roads are one MapLibre line layer (GPU). The canvas draws the search as road-hugging filaments,
 * the winning routes with casing and halo, and the lab's canvas overlays.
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
  labCanvas: LabCanvas = { lines: [], dots: [], dotColor: "#fff", peak: -1 };

  private labLines: LabLine[] = [];
  private labPoints: LabPoint[] = [];
  private labDashes: LabLine[] = [];
  private seenShown = -1;
  private ready = false;
  /** Time each result's route reveal started, keyed by result object. */
  private revealAt = new WeakMap<SearchResult, number>();
  private lastAdvance = 0;
  private frame = 0;
  private routeLen = new WeakMap<SearchResult, Float64Array>();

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
      // The first symbol layer in this style (water_name) sits below the basemap roads, which would bury the
      // lab lines. Insert them above every road, building and rail layer, just under the first text label.
      const layers = this.map.getStyle().layers ?? [];
      let lastBase = -1;
      layers.forEach((layer, i) => {
        if (/^(highway|road|building|railway|bridge|tunnel|aeroway)/.test(layer.id)) lastBase = i;
      });
      const labBefore =
        lastBase >= 0
          ? layers.slice(lastBase + 1).find((layer) => layer.type === "symbol")?.id
          : layers.find((layer) => layer.type === "symbol")?.id;
      const before = layers.find((layer) => layer.type === "symbol")?.id;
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
      this.map.addSource("lab-rays", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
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
            "line-opacity-transition": { duration: 500, delay: 0 },
          },
        },
        labBefore,
      );
      this.map.addLayer(
        {
          id: "lab-rays",
          type: "line",
          source: "lab-rays",
          layout: { "line-join": "round", "line-cap": "butt" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": 1.2,
            "line-opacity": ["get", "opacity"],
            "line-dasharray": [2, 3],
          },
        },
        labBefore,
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

  /** Lab overlays: lines grouped into a few styled MultiLineStrings, dashed rays, and obstacle points. */
  setLab(lines: LabLine[], points: LabPoint[], dashes: LabLine[] = []): void {
    this.labLines = lines;
    this.labPoints = points;
    this.labDashes = dashes;
    this.pushLab();
  }

  setLabCanvas(c: LabCanvas): void {
    this.labCanvas = c;
    this.repaint();
  }

  private pushLab(): void {
    if (!this.ready) return;
    const lines = this.map.getSource("lab-lines") as GeoJSONSource | undefined;
    const points = this.map.getSource("lab-points") as GeoJSONSource | undefined;
    const rays = this.map.getSource("lab-rays") as GeoJSONSource | undefined;
    if (!lines || !points || !rays) return;
    const feats = (list: LabLine[]) =>
      list.map((l) => ({
        type: "Feature" as const,
        properties: { color: l.color, width: l.width, opacity: l.opacity },
        geometry: { type: "MultiLineString" as const, coordinates: l.coords },
      }));
    lines.setData({ type: "FeatureCollection", features: feats(this.labLines) });
    rays.setData({ type: "FeatureCollection", features: feats(this.labDashes) });
    points.setData({
      type: "FeatureCollection",
      features: this.labPoints.map((p) => ({
        type: "Feature" as const,
        properties: { color: p.color },
        geometry: { type: "Point" as const, coordinates: [p.lng, p.lat] },
      })),
    });
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.map.triggerRepaint();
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
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const g = this.graph;
    const now = performance.now();
    if (this.shown !== this.seenShown) {
      if (this.shown > this.seenShown) this.lastAdvance = now;
      this.seenShown = this.shown;
    }
    const lc = this.labCanvas;
    ctx.clearRect(0, 0, w, h);
    if (!g) return;

    const xy = (node: number) => map.project([g.lng[node], g.lat[node]]);
    const zoom = map.getZoom();
    const scale = zoom < 11 ? 0.7 : zoom < 13 ? 0.85 : 1;
    let animating = false;

    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Draw Arc Flags build cells (from labCanvas.boxes) or active query target region box.
    if (lc.boxes && lc.boxes.length) {
      for (const b of lc.boxes) {
        const [south, west, north, east] = b.box;
        if (!Number.isFinite(south)) continue;
        const p1 = map.project([west, north]);
        const p2 = map.project([east, south]);
        const x = Math.min(p1.x, p2.x);
        const y = Math.min(p1.y, p2.y);
        const bw = Math.abs(p2.x - p1.x);
        const bh = Math.abs(p2.y - p1.y);
        ctx.save();
        ctx.fillStyle = b.color;
        ctx.globalAlpha = b.fillAlpha;
        ctx.fillRect(x, y, bw, bh);
        ctx.strokeStyle = b.color;
        ctx.globalAlpha = Math.min(0.6, b.fillAlpha * 3 + 0.12);
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(x, y, bw, bh);
        ctx.restore();
      }
    }
    if (this.opacity > 0.01) {
      for (const r of this.results) {
        if (!r.regionBox || !Number.isFinite(r.regionBox[0])) continue;
        const [south, west, north, east] = r.regionBox;
        const p1 = map.project([west, north]);
        const p2 = map.project([east, south]);
        const x = Math.min(p1.x, p2.x);
        const y = Math.min(p1.y, p2.y);
        const bw = Math.abs(p2.x - p1.x);
        const bh = Math.abs(p2.y - p1.y);
        ctx.save();
        ctx.fillStyle = "#22d3ee";
        ctx.globalAlpha = 0.06 * this.opacity;
        ctx.fillRect(x, y, bw, bh);
        ctx.strokeStyle = "#22d3ee";
        ctx.globalAlpha = 0.5 * this.opacity;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(x, y, bw, bh);
        ctx.restore();
      }
    }

    // Lab canvas lines (CH contraction, streamed routes) go under the search filaments.
    if (this.opacity > 0.01) {
      ctx.globalAlpha = this.opacity;
      for (const line of lc.lines) this.strokeNodes(ctx, g, line);
      if (lc.dots.length) {
        ctx.fillStyle = lc.dotColor;
        ctx.globalAlpha = this.opacity * 0.9;
        for (let i = 0; i < lc.dots.length; i++) {
          const a = lc.dotAlpha ? lc.dotAlpha[i] : 1;
          if (a <= 0.01) continue;
          ctx.globalAlpha = this.opacity * 0.9 * a;
          const p = xy(lc.dots[i]);
          ctx.beginPath();
          ctx.arc(p.x, p.y, (1.6 + 1.4 * a) * scale, 0, Math.PI * 2);
          ctx.fill();
        }
        if (lc.dotAlpha) animating = true;
      }
    }

    // Search filaments, recency-coded.
    if (this.opacity > 0.01) {
      const decay = Math.max(0, 1 - (now - this.lastAdvance) / DECAY_MS);
      if (decay > 0 && this.results.length) animating = true;
      for (const result of this.results) {
        const n = Math.min(this.shown, result.order.length);
        if (n <= 0) continue;
        this.filaments(ctx, g, result, n, decay, scale);
      }
    }

    // Winning routes: casing, halo, bright core, swept from start to goal.
    if (this.opacity > 0.01) {
      for (const result of this.results) {
        if (!result.found || result.order.length > this.shown) continue;
        let t0 = this.revealAt.get(result);
        if (t0 === undefined) {
          t0 = now;
          this.revealAt.set(result, now);
        }
        const p = Math.min(1, (now - t0) / REVEAL_MS);
        if (p < 1) animating = true;
        const eased = 1 - (1 - p) * (1 - p);
        this.route(ctx, g, result, eased, scale);
      }
    }
    if (lc.peak >= 0) this.peak(ctx, xy(lc.peak), now);
    for (const result of this.results) {
      if (result.meet >= 0 && result.found && result.order.length <= this.shown) this.peak(ctx, xy(result.meet), now);
    }
    if (lc.peak >= 0 || this.results.some((r) => r.meet >= 0 && r.order.length <= this.shown)) animating = true;
    ctx.restore();

    if (this.start !== null) this.pin(ctx, xy(this.start), "S");
    if (this.goal !== null) this.pin(ctx, xy(this.goal), "G");
    if (animating) this.schedule();
  }

  private filaments(
    ctx: CanvasRenderingContext2D,
    g: CsrGraph,
    result: SearchResult,
    n: number,
    decay: number,
    scale: number,
  ): void {
    const color = this.colors.get(result.id) ?? "#fff";
    const links = result.links;
    const ln = result.linkNodes;
    const kind = result.linkKind;
    const hotFrom = Math.max(0, n - Math.max(12, Math.round(result.order.length * HOT_SHARE)));
    const warmFrom = Math.max(0, n - Math.max(40, Math.round(result.order.length * HOT_SHARE * 3)));
    const map = this.map;
    const pt = (node: number) => map.project([g.lng[node], g.lat[node]]);

    // CH shortcut hops that jump far are drawn as a glowing node at the settled end, never as a
    // long straight/curved chord across the city.
    const hops: { node: number; hot: boolean }[] = [];
    const trace = (from: number, to: number, curvedOnly: boolean) => {
      ctx.beginPath();
      for (let i = from; i < to; i++) {
        if (!links || links.length <= i + 1) break;
        const a = links[i];
        const b = links[i + 1];
        if (b - a < 2) {
          const node = result.order[i];
          if (i === 0 || result.order[i - 1] === node) continue;
          const p = pt(node);
          ctx.moveTo(p.x - 0.01, p.y);
          ctx.lineTo(p.x + 0.01, p.y);
          continue;
        }
        const curved = kind[i] === 2;
        if (curved !== curvedOnly) continue;
        if (curved && farApart(g, ln[a], ln[b - 1])) {
          if (!curvedOnly) hops.push({ node: result.order[i], hot: i >= hotFrom });
          continue;
        }
        const p0 = pt(ln[a]);
        const p1 = pt(ln[b - 1]);
        ctx.moveTo(p0.x, p0.y);
        if (curved) {
          const mx = (p0.x + p1.x) / 2;
          const my = (p0.y + p1.y) / 2;
          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          ctx.quadraticCurveTo(mx - dy * 0.18, my + dx * 0.18, p1.x, p1.y);
        } else {
          for (let k = a + 1; k < b; k++) {
            const p = pt(ln[k]);
            ctx.lineTo(p.x, p.y);
          }
        }
      }
    };

    ctx.save();
    // Cooled trail.
    ctx.globalAlpha = this.opacity * 0.55;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.3 * scale;
    trace(0, n, false);
    ctx.stroke();
    ctx.setLineDash([4, 3]);
    trace(0, n, true);
    ctx.stroke();
    ctx.setLineDash([]);
    if (decay > 0 && hotFrom < n) {
      // Warm band behind the front.
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = this.opacity * 0.45 * decay;
      ctx.lineWidth = 2 * scale;
      trace(warmFrom, hotFrom, false);
      ctx.stroke();
      trace(warmFrom, hotFrom, true);
      ctx.stroke();
      // Leading wavefront: bright, thicker, additive.
      const hot = tint(color, 0.55);
      ctx.globalAlpha = this.opacity * 0.35 * decay;
      ctx.strokeStyle = hot;
      ctx.lineWidth = 6 * scale;
      trace(hotFrom, n, false);
      ctx.stroke();
      trace(hotFrom, n, true);
      ctx.stroke();
      ctx.globalAlpha = this.opacity * 0.95 * decay;
      ctx.strokeStyle = tint(color, 0.8);
      ctx.lineWidth = 2.4 * scale;
      trace(hotFrom, n, false);
      ctx.stroke();
      trace(hotFrom, n, true);
      ctx.stroke();
    }
    if (hops.length) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = tint(color, 0.35);
      for (const h of hops) {
        const p = pt(h.node);
        ctx.globalAlpha = this.opacity * (h.hot ? 0.35 + 0.55 * decay : 0.5);
        ctx.beginPath();
        ctx.arc(p.x, p.y, (h.hot ? 3.4 : 2.4) * scale, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  private route(ctx: CanvasRenderingContext2D, g: CsrGraph, result: SearchResult, progress: number, scale: number): void {
    const path = result.path;
    if (path.length < 2) return;
    let cum = this.routeLen.get(result);
    if (!cum) {
      cum = new Float64Array(path.length);
      for (let i = 1; i < path.length; i++) {
        cum[i] = cum[i - 1] + Math.hypot(g.lat[path[i]] - g.lat[path[i - 1]], (g.lng[path[i]] - g.lng[path[i - 1]]) * Math.cos((g.lat[path[i]] * Math.PI) / 180));
      }
      this.routeLen.set(result, cum);
    }
    const target = cum[path.length - 1] * progress;
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i < path.length; i++) {
      if (cum[i] <= target) {
        pts.push(this.map.project([g.lng[path[i]], g.lat[path[i]]]));
        continue;
      }
      const a = path[i - 1];
      const b = path[i];
      const f = (target - cum[i - 1]) / Math.max(1e-12, cum[i] - cum[i - 1]);
      pts.push(this.map.project([g.lng[a] + (g.lng[b] - g.lng[a]) * f, g.lat[a] + (g.lat[b] - g.lat[a]) * f]));
      break;
    }
    const color = this.colors.get(result.id) ?? "#fff";
    const line = () => {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
    };
    ctx.save();
    ctx.globalAlpha = this.opacity * 0.75;
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 8 * scale;
    line();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = this.opacity * 0.28;
    ctx.strokeStyle = color;
    ctx.lineWidth = 12 * scale;
    line();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = Math.min(1, this.opacity + 0.1);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.6 * scale;
    line();
    if (progress < 1 && pts.length) {
      const head = pts[pts.length - 1];
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = "#fff";
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(head.x, head.y, 4.5 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private strokeNodes(ctx: CanvasRenderingContext2D, g: CsrGraph, line: LabCanvasLine): void {
    const nodes = line.nodes;
    if (nodes.length < 2) return;
    const reveal = line.reveal ?? 1;
    const last = Math.max(1, Math.floor((nodes.length - 1) * reveal));
    ctx.save();
    ctx.globalAlpha = this.opacity * line.opacity;
    ctx.strokeStyle = line.color;
    ctx.lineWidth = line.width;
    if (line.dash) ctx.setLineDash(line.dash);
    ctx.beginPath();
    // Defensive guard: lab lines are routes or short local shortcuts, so a jump longer than
    // LAB_MAX_JUMP_M between consecutive nodes is never drawn as a straight chord.
    let pen = false;
    for (let i = 0; i <= last; i++) {
      const p = this.map.project([g.lng[nodes[i]], g.lat[nodes[i]]]);
      const jump = i > 0 && metresApart(g, nodes[i - 1], nodes[i]) > LAB_MAX_JUMP_M;
      if (i === 0 || jump || !pen) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
      pen = true;
    }
    ctx.stroke();
    ctx.restore();
  }

  private peak(ctx: CanvasRenderingContext2D, p: { x: number; y: number }, now: number): void {
    const pulse = 0.5 + 0.5 * Math.sin(now / 260);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = "#fde68a";
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 8 + pulse * 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#fffbeb";
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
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

/** Longest CH shortcut hop drawn as a curve; longer hops become a glowing node. */
const SHORTCUT_MAX_M = 700;
/** Longest jump between consecutive nodes of a lab canvas line. */
const LAB_MAX_JUMP_M = 2500;

function metresApart(g: CsrGraph, a: number, b: number): number {
  const kx = Math.cos((g.lat[a] * Math.PI) / 180);
  return Math.hypot(g.lat[a] - g.lat[b], (g.lng[a] - g.lng[b]) * kx) * 111_195;
}

function farApart(g: CsrGraph, a: number, b: number): boolean {
  return metresApart(g, a, b) > SHORTCUT_MAX_M;
}

/** Mix a hex colour toward white by f. */
function tint(hex: string, f: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#ffffff";
  const v = parseInt(m[1], 16);
  const mix = (c: number) => Math.round(c + (255 - c) * f);
  const r = mix((v >> 16) & 255);
  const gg = mix((v >> 8) & 255);
  const b = mix(v & 255);
  return "rgb(" + r + "," + gg + "," + b + ")";
}

function emptyLines(): { type: "Feature"; properties: Record<string, never>; geometry: { type: "MultiLineString"; coordinates: number[][][] } } {
  return { type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: [] } };
}

function multi(lines: number[][][]) {
  return { type: "Feature" as const, properties: {}, geometry: { type: "MultiLineString" as const, coordinates: lines } };
}
