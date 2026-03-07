/**
 * App — Main application logic
 * ═══════════════════════════════════════════════════════
 *
 * The flow:
 *   1. User pans to area of interest
 *   2. "Load Roads" fetches OSM road data (cached in IndexedDB)
 *   3. Click map to set start (snapped to nearest road node)
 *   4. Click map to set goal (snapped to nearest road node)
 *   5. "Run" executes the selected algorithm
 *   6. Explored roads animate as colored polylines
 *   7. Final path draws bold on top
 */

(function () {
  'use strict';

  // ─────────────────────────────────────────────────────
  // State
  // ─────────────────────────────────────────────────────

  const state = {
    graph: null,          // RoadGraph instance
    startNode: null,      // OSM node ID (string)
    goalNode: null,       // OSM node ID (string)
    phase: 'no-roads',    // no-roads | loaded | start | goal | ready | running
    lastResult: null,
  };

  // ─────────────────────────────────────────────────────
  // DOM elements
  // ─────────────────────────────────────────────────────

  const $ = (id) => document.getElementById(id);
  const algorithmSelect = $('algorithm-select');
  const speedSlider     = $('speed-slider');
  const speedLabel      = $('speed-label');
  const btnLoad         = $('btn-load');
  const btnRun          = $('btn-run');
  const btnClear        = $('btn-clear');
  const statusText      = $('status-text');
  const statNetwork     = $('stat-network');
  const statExplored    = $('stat-explored');
  const statDistance     = $('stat-distance');
  const statTime        = $('stat-time');
  const btnToggleInfo   = $('btn-toggle-info');
  const infoPanel       = $('info-panel');
  const historyPanel    = $('history-panel');
  const historyList     = $('history-list');

  // ─────────────────────────────────────────────────────
  // Map initialization
  // ─────────────────────────────────────────────────────

  const map = L.map('map', {
    center: [51.505, -0.09],
    zoom: 15,
    zoomControl: true,
    preferCanvas: true,
  });

  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
    maxZoom: 20,
    subdomains: 'abcd',
  }).addTo(map);

  // ─────────────────────────────────────────────────────
  // Road renderer + markers
  // ─────────────────────────────────────────────────────

  const renderer = new RoadRenderer(map);
  let startMarker = null;
  let goalMarker = null;

  const startIcon = L.divIcon({
    className: 'marker-start',
    html: '<div class="marker-dot start-dot"></div>',
    iconSize: [20, 20],
    iconAnchor: [10, 10],
  });

  const goalIcon = L.divIcon({
    className: 'marker-goal',
    html: '<div class="marker-dot goal-dot"></div>',
    iconSize: [20, 20],
    iconAnchor: [10, 10],
  });

  // ─────────────────────────────────────────────────────
  // Load Roads
  // ─────────────────────────────────────────────────────

  btnLoad.addEventListener('click', async () => {
    if (state.phase === 'running') return;

    const zoom = map.getZoom();
    if (zoom < 13) {
      statusText.innerHTML = '<strong style="color: var(--accent-red);">Zoom in more</strong> — need zoom ≥ 13 to load roads';
      return;
    }

    btnLoad.disabled = true;
    btnLoad.textContent = '⏳ Loading...';
    renderer.clearAll();
    clearHistoryPanel();
    clearMarkers();
    clearStats();

    try {
      const b = map.getBounds();
      const bounds = {
        south: b.getSouth(), west: b.getWest(),
        north: b.getNorth(), east: b.getEast(),
      };

      state.graph = await RoadGraph.load(bounds, (msg) => {
        statusText.innerHTML = `<em>${msg}</em>`;
      });

      state.phase = 'loaded';
      statNetwork.textContent = `Network: ${state.graph.nodeCount.toLocaleString()} nodes, ${state.graph.edgeCount.toLocaleString()} edges`;
      statusText.innerHTML = 'Roads loaded! <strong>Click the map</strong> to set the start point.';
      state.phase = 'start';
    } catch (err) {
      statusText.innerHTML = `<strong style="color: var(--accent-red);">Error:</strong> ${err.message}`;
      state.phase = 'no-roads';
    } finally {
      btnLoad.disabled = false;
      btnLoad.textContent = '📡 Load Roads';
    }
  });

  // ─────────────────────────────────────────────────────
  // Map click — set start / goal
  // ─────────────────────────────────────────────────────

  map.on('click', (e) => {
    if (!state.graph || state.phase === 'running' || state.phase === 'no-roads') return;

    const { nodeId, distance } = state.graph.snapToNearest(e.latlng.lat, e.latlng.lng);
    if (!nodeId || distance > 500) {
      statusText.innerHTML = '<strong style="color: var(--accent-red);">Too far from any road.</strong> Click closer to a street.';
      return;
    }

    const pos = state.graph.getNodeLatLng(nodeId);

    if (state.phase === 'start' || state.phase === 'loaded') {
      // Set start
      state.startNode = nodeId;
      if (startMarker) map.removeLayer(startMarker);
      startMarker = L.marker([pos.lat, pos.lng], { icon: startIcon }).addTo(map);
      state.phase = 'goal';
      renderer.clearAll();
      clearHistoryPanel();
      clearStats();
      statusText.innerHTML = 'Start set. <strong>Click again</strong> to set the goal.';

    } else if (state.phase === 'goal') {
      // Set goal
      state.goalNode = nodeId;
      if (goalMarker) map.removeLayer(goalMarker);
      goalMarker = L.marker([pos.lat, pos.lng], { icon: goalIcon }).addTo(map);
      state.phase = 'ready';
      btnRun.disabled = false;
      statusText.innerHTML = 'Press <strong>▶ Run</strong> or click map to move the goal.';

    } else if (state.phase === 'ready') {
      // Move the goal
      state.goalNode = nodeId;
      if (goalMarker) map.removeLayer(goalMarker);
      goalMarker = L.marker([pos.lat, pos.lng], { icon: goalIcon }).addTo(map);
      renderer.clearAll();
      clearHistoryPanel();
      clearStats();
      statusText.innerHTML = 'Goal moved. Press <strong>▶ Run</strong>.';
    }
  });

  // ─────────────────────────────────────────────────────
  // Run
  // ─────────────────────────────────────────────────────

  btnRun.addEventListener('click', () => {
    if (state.phase !== 'ready' || !state.startNode || !state.goalNode || !state.graph) return;
    runPathfinding();
  });

  function runPathfinding() {
    state.phase = 'running';
    btnRun.disabled = true;
    renderer.clearCurrent();           // Keep history layers

    const algorithmId = algorithmSelect.value;
    const scaleFactor = parseInt(speedSlider.value, 10);
    const runColor = renderer.nextColor();

    statusText.innerHTML = `<strong style="color: var(--accent-gold);">Running ${algorithmSelect.selectedOptions[0].text}...</strong>`;

    // Run algorithm (synchronous — fast enough for urban networks)
    const t0 = performance.now();
    const result = runAlgorithm(algorithmId, state.graph, state.startNode, state.goalNode);
    const elapsed = performance.now() - t0;
    state.lastResult = result;

    // Stats
    statExplored.textContent = `Explored: ${result.explored.toLocaleString()}`;
    statTime.textContent = `Calc: ${elapsed.toFixed(1)}ms`;

    if (result.path.length === 0) {
      statDistance.textContent = 'Dist: No path';
      statusText.innerHTML = '<strong style="color: var(--accent-red);">No path found!</strong> The start and goal may be on disconnected road segments.';
      state.phase = 'ready';
      btnRun.disabled = false;
      renderer.showResult(state.graph, result.explorationOrder, [], runColor);
      return;
    }

    const distKm = (result.cost / 1000).toFixed(2);
    statDistance.textContent = `Dist: ${distKm} km`;

    // WYSIWYG animation — duration ∝ actual compute time
    renderer.animate(
      state.graph,
      result.explorationOrder,
      result.path,
      elapsed,         // actual computation time in ms
      scaleFactor,     // user-controlled time multiplier
      runColor,
      (explored, total) => {
        const pct = Math.round((explored / total) * 100);
        statusText.innerHTML = `Exploring roads... ${pct}%`;
      },
      () => {
        // Save completed run to history
        const stats = { dist: distKm, explored: result.explored, time: elapsed.toFixed(1) };
        const entry = renderer.saveToHistory(result.algorithm, runColor, stats);
        addHistoryEntry(entry);

        state.phase = 'ready';
        btnRun.disabled = false;
        statusText.innerHTML = `<strong style="color: var(--accent-green);">Done!</strong> ${result.algorithm}: ${distKm} km, ${result.explored.toLocaleString()} nodes explored in ${elapsed.toFixed(1)}ms`;
      }
    );
  }

  // ─────────────────────────────────────────────────────
  // Clear
  // ─────────────────────────────────────────────────────

  btnClear.addEventListener('click', () => {
    renderer.clearAll();
    clearHistoryPanel();
    clearMarkers();
    clearStats();
    state.startNode = null;
    state.goalNode = null;
    state.lastResult = null;

    if (state.graph) {
      state.phase = 'start';
      btnRun.disabled = true;
      statusText.innerHTML = '<strong>Click the map</strong> to set the start point.';
    } else {
      state.phase = 'no-roads';
      btnRun.disabled = true;
      statusText.innerHTML = 'Pan to an area, then click <strong>📡 Load Roads</strong>';
    }
  });

  function clearMarkers() {
    if (startMarker) { map.removeLayer(startMarker); startMarker = null; }
    if (goalMarker)  { map.removeLayer(goalMarker); goalMarker = null; }
  }

  function clearStats() {
    statExplored.textContent = 'Explored: —';
    statDistance.textContent = 'Dist: —';
    statTime.textContent = 'Time: —';
  }

  // ─────────────────────────────────────────────────────
  // Speed slider
  // ─────────────────────────────────────────────────────

  speedSlider.addEventListener('input', () => {
    speedLabel.textContent = speedSlider.value + '×';
  });

  // ─────────────────────────────────────────────────────
  // Info panel
  // ─────────────────────────────────────────────────────

  btnToggleInfo.addEventListener('click', () => {
    infoPanel.classList.toggle('collapsed');
  });

  // ─────────────────────────────────────────────────────
  // Keyboard shortcuts
  // ─────────────────────────────────────────────────────

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && state.phase === 'ready') {
      e.preventDefault();
      runPathfinding();
    }
    if (e.code === 'Escape') {
      btnClear.click();
    }
    if (e.code === 'KeyL' && !e.ctrlKey && !e.metaKey && state.phase !== 'running') {
      btnLoad.click();
    }
  });

  // ─────────────────────────────────────────────────────
  // History panel
  // ─────────────────────────────────────────────────────

  function addHistoryEntry(entry) {
    historyPanel.classList.remove('hidden');

    const div = document.createElement('div');
    div.className = 'history-entry';
    div.dataset.runId = entry.id;
    div.innerHTML = `
      <div class="history-color" style="background: ${entry.color};"></div>
      <div class="history-info">
        <div class="history-algo">${entry.algorithm}</div>
        <div class="history-stats">${entry.stats.dist}km · ${entry.stats.explored.toLocaleString()} nodes · ${entry.stats.time}ms</div>
      </div>
      <button class="history-eye" title="Toggle visibility">👁</button>
    `;

    div.querySelector('.history-eye').addEventListener('click', () => {
      const visible = renderer.toggleRun(entry.id);
      div.classList.toggle('history-hidden', !visible);
    });

    historyList.appendChild(div);
  }

  function clearHistoryPanel() {
    historyList.innerHTML = '';
    historyPanel.classList.add('hidden');
  }

  $('btn-clear-history').addEventListener('click', () => {
    renderer.clearHistory();
    clearHistoryPanel();
  });

  // ─────────────────────────────────────────────────────
  // Debug
  // ─────────────────────────────────────────────────────

  window._pathfinder = { state, renderer, map };

})();
