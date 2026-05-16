/**
 * Road Renderer — WYSIWYG Leaflet visualization for pathfinding
 * ═══════════════════════════════════════════════════════════════
 *
 * WYSIWYG real-time rendering: animation duration is proportional to the
 * algorithm's actual computation time. Faster algorithms literally draw
 * faster. The Scale slider controls the viewing timescale.
 *
 * Run history: each completed run is preserved as a toggleable map layer.
 * Run different algorithms on the same start/goal and compare their
 * exploration patterns side by side — each gets a unique color.
 *
 * Color scheme:
 *   Each algorithm run picks the next color from RUN_COLORS.
 *   Explored roads:  run color, semi-transparent (weight 3, opacity 0.35)
 *   Final path:      run color, bold (weight 6, opacity 0.95)
 */

class RoadRenderer {

  /** Distinct, high-contrast colors for algorithm comparison on dark map */
  static RUN_COLORS = [
    '#58a6ff', // blue
    '#3fb950', // green
    '#f0883e', // orange
    '#bc8cff', // purple
    '#d29922', // gold
    '#f85149', // red
    '#79c0ff', // light blue
    '#56d364', // mint
  ];

  constructor(map) {
    this.map = map;

    // Current run layers (in-progress or most recent before save)
    this.exploredLayer = L.layerGroup().addTo(map);
    this.pathLayer = L.layerGroup().addTo(map);

    // Animation state
    this.animationFrameId = null;
    this.isAnimating = false;

    // Run history
    this.runHistory = [];
    this.colorIndex = 0;
  }

  /** Pick the next distinct color for a new run */
  nextColor() {
    const c = RoadRenderer.RUN_COLORS[this.colorIndex % RoadRenderer.RUN_COLORS.length];
    this.colorIndex++;
    return c;
  }

  // ─────────────────────────────────────────────────────
  // Instant rendering (for no-path results)
  // ─────────────────────────────────────────────────────

  showResult(graph, explorationOrder, path, color) {
    this.clearCurrent();
    const style = { color, weight: 3, opacity: 0.18 };
    const drawnEdges = new Set();
    const batch = [];
    for (const entry of explorationOrder) {
      if (!entry.from) continue;
      const a = entry.from, b = entry.node;
      const edgeKey = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (drawnEdges.has(edgeKey)) continue;
      drawnEdges.add(edgeKey);
      const fromPos = graph.getNodeLatLng(entry.from);
      const toPos = graph.getNodeLatLng(entry.node);
      if (!fromPos || !toPos) continue;
      batch.push([[fromPos.lat, fromPos.lng], [toPos.lat, toPos.lng]]);
    }
    if (batch.length > 0) {
      L.polyline(batch, style).addTo(this.exploredLayer);
    }
    this._drawPath(graph, path, color);
  }

  _drawPath(graph, path, color) {
    if (path.length < 2) return;
    const coords = [];
    for (const nodeId of path) {
      const pos = graph.getNodeLatLng(nodeId);
      if (pos) coords.push([pos.lat, pos.lng]);
    }
    L.polyline(coords, { color, weight: 6, opacity: 0.95 }).addTo(this.pathLayer);
  }

  // ─────────────────────────────────────────────────────
  // WYSIWYG time-proportional animation
  // ─────────────────────────────────────────────────────

  /**
   * Animate exploration at a pace proportional to actual computation time.
   * Duration = computeTimeMs × scaleFactor. Faster algorithms animate faster.
   *
   * @param {RoadGraph} graph
   * @param {Array} explorationOrder - [{node, from, phase}, ...]
   * @param {Array} path - [nodeId, ...]
   * @param {number} computeTimeMs - actual algorithm runtime in ms
   * @param {number} scaleFactor - time multiplier (e.g. 500 = 1ms compute → 500ms animation)
   * @param {string} color - hex color for this run
   * @param {Function} onProgress - (explored, total) callback
   * @param {Function} onComplete - called when animation finishes
   */
  animate(graph, explorationOrder, path, computeTimeMs, scaleFactor, color, onProgress, onComplete) {
    this.stopAnimation();
    this.clearCurrent();
    this.isAnimating = true;

    const edges = explorationOrder.filter(e => e.from != null);
    const total = edges.length;

    if (total === 0) {
      this._drawPath(graph, path, color);
      this.isAnimating = false;
      if (onComplete) onComplete();
      return;
    }

    // Deduplicate edges — both fronts of bidirectional search may
    // explore the same road segment. Track drawn edges to avoid re-draw.
    const drawnEdges = new Set();

    // 85% of time for exploration, 15% for path drawing
    const safeCt = Math.max(computeTimeMs, 0.1);
    const totalDuration = safeCt * scaleFactor;
    const exploreDuration = totalDuration * 0.85;
    const pathDuration = totalDuration * 0.15;

    const RESTING_OPACITY = 0.18;
    const LEADING_OPACITY = 0.45;
    const edgeStyle = { color, weight: 3, opacity: LEADING_OPACITY };
    const startTime = performance.now();
    let currentStep = 0;
    let prevBatch = null;  // previous frame's polyline (to dim)

    const animateFrame = () => {
      if (!this.isAnimating) return;

      // Dim previous frame's leading edge to resting opacity
      if (prevBatch) {
        prevBatch.setStyle({ opacity: RESTING_OPACITY });
        prevBatch = null;
      }

      const elapsed = performance.now() - startTime;
      const progress = Math.min(elapsed / exploreDuration, 1.0);
      const targetStep = Math.floor(progress * total);

      // Batch all edges for this frame into a single multi-polyline
      const batch = [];
      while (currentStep < targetStep && currentStep < total) {
        const entry = edges[currentStep];
        // Canonical edge key: smaller id first so A→B and B→A match
        const a = entry.from, b = entry.node;
        const edgeKey = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (!drawnEdges.has(edgeKey)) {
          drawnEdges.add(edgeKey);
          const fromPos = graph.getNodeLatLng(entry.from);
          const toPos = graph.getNodeLatLng(entry.node);
          if (fromPos && toPos) {
            batch.push([[fromPos.lat, fromPos.lng], [toPos.lat, toPos.lng]]);
          }
        }
        currentStep++;
      }

      if (batch.length > 0) {
        prevBatch = L.polyline(batch, edgeStyle).addTo(this.exploredLayer);
      }

      if (onProgress) onProgress(currentStep, total);

      if (currentStep >= total) {
        // Dim the last leading edge before transitioning to path
        if (prevBatch) prevBatch.setStyle({ opacity: RESTING_OPACITY });
        this._animatePathTimed(graph, path, pathDuration, color, onComplete);
        return;
      }

      this.animationFrameId = requestAnimationFrame(animateFrame);
    };

    this.animationFrameId = requestAnimationFrame(animateFrame);
  }

  _animatePathTimed(graph, path, duration, color, onComplete) {
    if (path.length < 2) {
      this.isAnimating = false;
      if (onComplete) onComplete();
      return;
    }

    const segments = path.length - 1;
    const safeDuration = Math.max(duration, 100); // at least a few frames for the path
    const startTime = performance.now();
    const style = { color, weight: 6, opacity: 0.95 };
    let currentSeg = 0;

    const animateFrame = () => {
      if (!this.isAnimating) return;

      const elapsed = performance.now() - startTime;
      const progress = Math.min(elapsed / safeDuration, 1.0);
      const targetSeg = Math.floor(progress * segments);

      const batch = [];
      while (currentSeg < targetSeg && currentSeg < segments) {
        const fromPos = graph.getNodeLatLng(path[currentSeg]);
        const toPos = graph.getNodeLatLng(path[currentSeg + 1]);
        if (fromPos && toPos) {
          batch.push([[fromPos.lat, fromPos.lng], [toPos.lat, toPos.lng]]);
        }
        currentSeg++;
      }

      if (batch.length > 0) {
        L.polyline(batch, style).addTo(this.pathLayer);
      }

      if (currentSeg >= segments) {
        this.isAnimating = false;
        if (onComplete) onComplete();
        return;
      }

      this.animationFrameId = requestAnimationFrame(animateFrame);
    };

    this.animationFrameId = requestAnimationFrame(animateFrame);
  }

  // ─────────────────────────────────────────────────────
  // Run history — save, toggle, clear
  // ─────────────────────────────────────────────────────

  /**
   * Freeze the current explored+path layers as a history entry.
   * Creates fresh empty layers for the next run.
   *
   * @param {string} algorithmName
   * @param {string} color
   * @param {object} stats
   * @param {*} [id] optional external id so callers can correlate this
   *                 entry with their own run record. Defaults to a fresh
   *                 timestamp-based id.
   * @returns {object} The history entry (id, algorithm, color, stats, visible)
   */
  saveToHistory(algorithmName, color, stats, id) {
    const entry = {
      id: id !== undefined ? id : (Date.now() + Math.random()),
      algorithm: algorithmName,
      color,
      stats,
      exploredLayer: this.exploredLayer,
      pathLayer: this.pathLayer,
      visible: true,
    };
    this.runHistory.push(entry);

    // Mint fresh layers for the next run
    this.exploredLayer = L.layerGroup().addTo(this.map);
    this.pathLayer = L.layerGroup().addTo(this.map);
    return entry;
  }

  /** Toggle a history run's visibility. Returns new visible state. */
  toggleRun(id) {
    const entry = this.runHistory.find(r => r.id === id);
    if (!entry) return false;
    entry.visible = !entry.visible;
    if (entry.visible) {
      entry.exploredLayer.addTo(this.map);
      entry.pathLayer.addTo(this.map);
    } else {
      this.map.removeLayer(entry.exploredLayer);
      this.map.removeLayer(entry.pathLayer);
    }
    return entry.visible;
  }

  /** Remove all history layers from the map */
  clearHistory() {
    for (const entry of this.runHistory) {
      if (entry.exploredLayer) this.map.removeLayer(entry.exploredLayer);
      if (entry.pathLayer) this.map.removeLayer(entry.pathLayer);
    }
    this.runHistory = [];
    this.colorIndex = 0;
  }

  // ─────────────────────────────────────────────────────
  // Cleanup
  // ─────────────────────────────────────────────────────

  stopAnimation() {
    this.isAnimating = false;
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  /** Clear only the current (in-progress) layers. History survives. */
  clearCurrent() {
    this.stopAnimation();
    this.exploredLayer.clearLayers();
    this.pathLayer.clearLayers();
  }

  /** Clear everything: current layers + all history. */
  clearAll() {
    this.clearCurrent();
    this.clearHistory();
  }

  destroy() {
    this.clearAll();
    this.map.removeLayer(this.exploredLayer);
    this.map.removeLayer(this.pathLayer);
  }
}
