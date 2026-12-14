import type { Map as MlMap } from "maplibre-gl";
import type { CsrGraph } from "./graph/types.ts";
import type { SearchResult } from "./search/algorithms.ts";

export interface Pin {
  node: number;
}

/**
 * One canvas, redrawn from the map camera. Exploration is points, not DOM markers,
 * so a race over a large extract stays on a single layer.
 */
export class Overlay {
  graph: CsrGraph | null = null;
  blocked: Uint8Array | null = null;
  start: number | null = null;
  goal: number | null = null;
  results: SearchResult[] = [];
  shown = 0;
  colors = new Map<string, string>();

  constructor(
    private readonly map: MlMap,
    private readonly canvas: HTMLCanvasElement,
  ) {
    this.map.on("render", () => this.draw());
    this.map.on("resize", () => this.draw());
  }

  repaint(): void {
    this.map.triggerRepaint();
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
    ctx.clearRect(0, 0, w, h);
    const g = this.graph;
    if (!g) return;

    const xy = (node: number) => map.project([g.lng[node], g.lat[node]]);

    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255,255,255,0.34)";
    ctx.beginPath();
    const blocked = this.blocked;
    for (let e = 0; e < g.fwdTo.length; e++) {
      if (blocked && blocked[g.fwdSeg[e]]) continue;
      const a = xy(g.fwdTail[e]);
      const b = xy(g.fwdTo[e]);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    if (blocked) {
      ctx.strokeStyle = "#ff5a5a";
      ctx.lineWidth = 2;
      ctx.beginPath();
      const seen = new Uint8Array(g.segCount);
      for (let e = 0; e < g.fwdTo.length; e++) {
        const seg = g.fwdSeg[e];
        if (!blocked[seg] || seen[seg]) continue;
        seen[seg] = 1;
        const a = xy(g.fwdTail[e]);
        const b = xy(g.fwdTo[e]);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    }

    for (const result of this.results) {
      const color = this.colors.get(result.id) ?? "#fff";
      const n = Math.min(this.shown, result.order.length);
      ctx.fillStyle = color;
      for (let i = 0; i < n; i++) {
        const p = xy(result.order[i]);
        ctx.fillRect(p.x - 1.4, p.y - 1.4, 2.8, 2.8);
      }
    }

    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const result of this.results) {
      if (!result.found || result.order.length > this.shown) continue;
      const color = this.colors.get(result.id) ?? "#fff";
      ctx.strokeStyle = color;
      ctx.beginPath();
      const path = result.path;
      for (let i = 0; i < path.length; i++) {
        const p = xy(path[i]);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }

    if (this.start !== null) this.pin(ctx, xy(this.start), "S");
    if (this.goal !== null) this.pin(ctx, xy(this.goal), "G");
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
