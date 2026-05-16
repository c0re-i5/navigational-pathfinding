/**
 * App — Main application logic
 * ═══════════════════════════════════════════════════════
 *
 * The flow:
 *   1. User pans to area of interest
 *   2. "Load Roads" fetches OSM road data (cached in IndexedDB)
 *   3. Click map to set start (snapped to nearest road node)
 *   4. Click map to set goal (snapped to nearest road node)
 *   5. "Run" executes the selected algorithm — or "Run All" runs every one
 *   6. Each completed run becomes a row in the comparison table
 *   7. "Verify" silently re-runs Dijkstra and marks each row optimal/not
 */

(function () {
  'use strict';

  // ─────────────────────────────────────────────────────
  // State
  // ─────────────────────────────────────────────────────

  const state = {
    graph: null,
    startNode: null,
    goalNode: null,
    phase: 'no-roads',     // no-roads | loaded | start | goal | ready | running
    lastResult: null,
    cancelRequested: false,
    sort: { key: 'time', dir: 'asc' },
    runs: [],              // [{ id, algorithmId, algorithm, color, result, elapsed, pathKey, hidden, valid, validationErrors }]
    optimalCost: null,     // ground-truth Dijkstra cost for current start/goal (set by Verify)
  };

  // ─────────────────────────────────────────────────────
  // DOM
  // ─────────────────────────────────────────────────────

  const $ = (id) => document.getElementById(id);
  const algorithmSelect = $('algorithm-select');
  const speedSlider     = $('speed-slider');
  const speedLabel      = $('speed-label');
  const btnLoad         = $('btn-load');
  const btnRun          = $('btn-run');
  const btnRunAll       = $('btn-run-all');
  const btnVerify       = $('btn-verify');
  const btnCancel       = $('btn-cancel');
  const btnClear        = $('btn-clear');
  const statusText      = $('status-text');
  const statNetwork     = $('stat-network');
  const statExplored    = $('stat-explored');
  const statDistance    = $('stat-distance');
  const statTime        = $('stat-time');
  const btnToggleInfo   = $('btn-toggle-info');
  const infoPanel       = $('info-panel');
  const historyPanel    = $('history-panel');
  const historyTbody    = $('history-tbody');
  const historyTable    = $('history-table');
  const pathGroupsEl    = $('path-groups');
  const btnCollapseHistory = $('btn-history-collapse');

  // ─────────────────────────────────────────────────────
  // Map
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

  const renderer = new RoadRenderer(map);
  let startMarker = null;
  let goalMarker = null;

  const startIcon = L.divIcon({
    className: 'marker-start',
    html: '<div class="marker-dot start-dot"></div>',
    iconSize: [20, 20], iconAnchor: [10, 10],
  });
  const goalIcon = L.divIcon({
    className: 'marker-goal',
    html: '<div class="marker-dot goal-dot"></div>',
    iconSize: [20, 20], iconAnchor: [10, 10],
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
  // Map click → set start / goal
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
      state.startNode = nodeId;
      if (startMarker) map.removeLayer(startMarker);
      startMarker = L.marker([pos.lat, pos.lng], { icon: startIcon }).addTo(map);
      state.phase = 'goal';
      renderer.clearAll();
      clearHistoryPanel();
      clearStats();
      statusText.innerHTML = 'Start set. <strong>Click again</strong> to set the goal.';

    } else if (state.phase === 'goal') {
      state.goalNode = nodeId;
      if (goalMarker) map.removeLayer(goalMarker);
      goalMarker = L.marker([pos.lat, pos.lng], { icon: goalIcon }).addTo(map);
      state.phase = 'ready';
      setReadyButtons(true);
      statusText.innerHTML = 'Press <strong>▶ Run</strong>, <strong>⏩ Run All</strong>, or click map to move the goal.';

    } else if (state.phase === 'ready') {
      state.goalNode = nodeId;
      if (goalMarker) map.removeLayer(goalMarker);
      goalMarker = L.marker([pos.lat, pos.lng], { icon: goalIcon }).addTo(map);
      renderer.clearAll();
      clearHistoryPanel();
      clearStats();
      statusText.innerHTML = 'Goal moved. Press <strong>▶ Run</strong> or <strong>⏩ Run All</strong>.';
    }
  });

  function setReadyButtons(ready) {
    btnRun.disabled = !ready;
    btnRunAll.disabled = !ready;
    btnVerify.disabled = state.runs.length === 0 || !ready;
  }

  // ─────────────────────────────────────────────────────
  // Run
  // ─────────────────────────────────────────────────────

  btnRun.addEventListener('click', () => {
    if (state.phase !== 'ready' || !state.startNode || !state.goalNode || !state.graph) return;
    runPathfinding(algorithmSelect.value).catch(err => {
      console.error(err);
      statusText.innerHTML = `<strong style="color: var(--accent-red);">Error:</strong> ${err.message}`;
      finalizeIdle();
    });
  });

  btnRunAll.addEventListener('click', async () => {
    if (state.phase !== 'ready' || !state.startNode || !state.goalNode || !state.graph) return;
    state.cancelRequested = false;
    btnCancel.disabled = false;
    btnRun.disabled = true;
    btnRunAll.disabled = true;
    btnVerify.disabled = true;

    const ids = ALGORITHMS.map(a => a.id);
    for (const id of ids) {
      if (state.cancelRequested) break;
      try {
        await runPathfinding(id, { quickAnimation: true });
      } catch (err) {
        console.error(`Run-all failed on ${id}:`, err);
      }
    }

    finalizeIdle();
    statusText.innerHTML = state.cancelRequested
      ? '<strong style="color: var(--accent-gold);">Run All cancelled.</strong>'
      : `<strong style="color: var(--accent-green);">Run All complete.</strong> ${state.runs.length} runs in the comparison table.`;
  });

  btnCancel.addEventListener('click', () => {
    state.cancelRequested = true;
    renderer.stopAnimation();
  });

  function finalizeIdle() {
    state.phase = 'ready';
    state.cancelRequested = false;
    btnCancel.disabled = true;
    setReadyButtons(true);
  }

  /** Run a single algorithm by id; returns a promise that resolves on completion. */
  function runPathfinding(algorithmId, opts = {}) {
    return new Promise((resolve, reject) => {
      state.phase = 'running';
      btnRun.disabled = true;
      btnRunAll.disabled = true;
      btnVerify.disabled = true;
      btnCancel.disabled = false;
      renderer.clearCurrent();

      const scaleFactor = parseInt(speedSlider.value, 10);
      const runColor = renderer.nextColor();
      const algoMeta = ALGORITHM_BY_ID[algorithmId] || { name: algorithmId, label: algorithmId, optimal: 'heuristic' };

      statusText.innerHTML = `<strong style="color: var(--accent-gold);">Running ${algoMeta.label}...</strong>`;

      // Yield to the UI first so the status text actually renders.
      requestAnimationFrame(() => {
        const t0 = performance.now();
        let result;
        try {
          result = runAlgorithm(algorithmId, state.graph, state.startNode, state.goalNode);
        } catch (err) {
          state.phase = 'ready';
          btnCancel.disabled = true;
          setReadyButtons(true);
          reject(err);
          return;
        }
        const elapsed = performance.now() - t0;
        state.lastResult = result;

        statExplored.textContent = `Explored: ${result.explored.toLocaleString()}`;
        statTime.textContent = `Calc: ${elapsed.toFixed(1)}ms`;

        if (result.path.length === 0) {
          statDistance.textContent = 'Dist: No path';
          statusText.innerHTML = `<strong style="color: var(--accent-red);">${algoMeta.label} found no path.</strong>`;
          renderer.showResult(state.graph, result.explorationOrder, [], runColor);
          const id = Date.now() + Math.random();
          renderer.saveToHistory(algoMeta.name, runColor, { dist: '—', explored: result.explored, time: elapsed.toFixed(1) }, id);
          recordRun(id, algorithmId, algoMeta, result, elapsed, runColor);
          state.phase = 'ready';
          btnCancel.disabled = true;
          setReadyButtons(true);
          resolve();
          return;
        }

        const distKm = (result.cost / 1000).toFixed(2);
        statDistance.textContent = `Dist: ${distKm} km`;

        const effScale = opts.quickAnimation
          ? Math.min(scaleFactor, 60)
          : scaleFactor;

        renderer.animate(
          state.graph,
          result.explorationOrder,
          result.path,
          elapsed,
          effScale,
          runColor,
          (explored, total) => {
            const pct = Math.round((explored / total) * 100);
            statusText.innerHTML = `Exploring roads... ${pct}%`;
          },
          () => {
            const id = Date.now() + Math.random();
            renderer.saveToHistory(result.algorithm, runColor, {
              dist: distKm, explored: result.explored, time: elapsed.toFixed(1)
            }, id);
            recordRun(id, algorithmId, algoMeta, result, elapsed, runColor);

            state.phase = 'ready';
            btnCancel.disabled = true;
            setReadyButtons(true);
            statusText.innerHTML = `<strong style="color: var(--accent-green);">Done!</strong> ${result.algorithm}: ${distKm} km, ${result.explored.toLocaleString()} nodes in ${elapsed.toFixed(1)}ms`;
            resolve();
          }
        );
      });
    });
  }

  // ─────────────────────────────────────────────────────
  // Comparison table
  // ─────────────────────────────────────────────────────

  function pathKey(path) {
    if (!path || path.length === 0) return '';
    return path.join('|');
  }

  function recordRun(id, algorithmId, algoMeta, result, elapsed, color) {
    const validation = validatePath(state.graph, result, state.startNode, state.goalNode);
    state.runs.push({
      id,
      algorithmId,
      algorithm: algoMeta.name,
      label: algoMeta.label,
      optimalKind: algoMeta.optimal,
      color,
      result,
      elapsed,
      pathKey: pathKey(result.path),
      hidden: false,
      valid: validation.ok,
      validationErrors: validation.errors,
    });
    renderHistory();
    btnVerify.disabled = state.runs.length === 0 || state.phase !== 'ready';
  }

  /**
   * Best known optimal cost for the current start/goal — used for Δ.
   * Verified Dijkstra wins; otherwise the smallest distance from any
   * guaranteed-optimal-by-distance run we already have.
   */
  function optimalCostForDelta() {
    if (state.optimalCost !== null) return state.optimalCost;
    let best = null;
    for (const r of state.runs) {
      if (r.optimalKind === 'distance' && r.valid && Number.isFinite(r.result.cost)) {
        if (best === null || r.result.cost < best) best = r.result.cost;
      }
    }
    return best;
  }

  function sortRuns(runs) {
    const { key, dir } = state.sort;
    const optimal = optimalCostForDelta();
    const get = (r) => {
      switch (key) {
        case 'algorithm': return r.algorithm.toLowerCase();
        case 'dist':      return r.result.cost ?? Infinity;
        case 'delta':     return (optimal && Number.isFinite(r.result.cost))
                                  ? (r.result.cost - optimal) / optimal
                                  : Infinity;
        case 'explored':  return r.result.explored;
        case 'time':      return r.elapsed;
        default:          return 0;
      }
    };
    const sign = dir === 'asc' ? 1 : -1;
    return [...runs].sort((a, b) => {
      const va = get(a), vb = get(b);
      if (va < vb) return -1 * sign;
      if (va > vb) return  1 * sign;
      return 0;
    });
  }

  function renderHistory() {
    historyTbody.innerHTML = '';
    if (state.runs.length === 0) {
      historyPanel.classList.add('hidden');
      pathGroupsEl.innerHTML = '';
      return;
    }
    historyPanel.classList.remove('hidden');

    const optimal = optimalCostForDelta();
    const fastestTime = Math.min(...state.runs.map(r => r.elapsed));
    const fewestExplored = Math.min(...state.runs.map(r => r.result.explored));
    const sorted = sortRuns(state.runs);

    for (const run of sorted) {
      const tr = document.createElement('tr');
      tr.dataset.runId = run.id;
      if (run.hidden) tr.classList.add('history-hidden');
      if (!run.valid) tr.classList.add('history-bad');

      const distCell = Number.isFinite(run.result.cost)
        ? (run.result.cost / 1000).toFixed(2)
        : '—';

      let deltaText = '—', deltaClass = 'delta-na';
      if (optimal && Number.isFinite(run.result.cost)) {
        const rel = (run.result.cost - optimal) / optimal;
        if (Math.abs(rel) < 1e-9) {
          deltaText = '0.00%'; deltaClass = 'delta-zero';
        } else if (rel > 0) {
          deltaText = '+' + (rel * 100).toFixed(2) + '%';
          deltaClass = 'delta-pos';
        } else {
          deltaText = (rel * 100).toFixed(2) + '%';
          deltaClass = 'delta-neg';
        }
      }

      let statusGlyph = '·', statusTitle = 'Unverified';
      if (!run.valid) {
        statusGlyph = '✗';
        statusTitle = 'Validation failed: ' + run.validationErrors.join('; ');
      } else if (run.optimalKind === 'distance' && optimal !== null) {
        if (Math.abs(run.result.cost - optimal) < 1e-6) {
          statusGlyph = '✓'; statusTitle = 'Optimal (matches Dijkstra)';
        } else {
          statusGlyph = '!'; statusTitle = `Claimed optimal but cost (${run.result.cost.toFixed(1)}m) > optimum (${optimal.toFixed(1)}m)`;
        }
      } else if (run.optimalKind === 'heuristic' && optimal !== null) {
        statusGlyph = '≈'; statusTitle = 'Heuristic algorithm — may be suboptimal';
      } else if (run.optimalKind === 'hops') {
        statusGlyph = '#'; statusTitle = 'Optimal by hop count (BFS), not distance';
      }

      const isFastest = run.elapsed === fastestTime;
      const isLeanest = run.result.explored === fewestExplored;

      tr.innerHTML = `
        <td class="col-color"><span class="dot" style="background:${run.color};"></span></td>
        <td class="col-algo" title="${escapeHtml(run.label)}">${escapeHtml(run.algorithm)}</td>
        <td class="col-num">${distCell}</td>
        <td class="col-num ${deltaClass}">${deltaText}</td>
        <td class="col-num"${isLeanest ? ' style="color:var(--accent-green);font-weight:600;"' : ''}>${run.result.explored.toLocaleString()}</td>
        <td class="col-num"${isFastest ? ' style="color:var(--accent-green);font-weight:600;"' : ''}>${run.elapsed.toFixed(1)}</td>
        <td class="col-status" title="${escapeHtml(statusTitle)}">${statusGlyph}</td>
        <td class="col-eye"><button class="history-eye" title="Toggle visibility">${run.hidden ? '◌' : '👁'}</button></td>
      `;

      tr.querySelector('.history-eye').addEventListener('click', () => {
        run.hidden = !renderer.toggleRun(run.id);
        renderHistory();
      });

      historyTbody.appendChild(tr);
    }

    historyTable.querySelectorAll('th.sortable').forEach(th => {
      th.classList.remove('sort-asc', 'sort-desc');
      if (th.dataset.sort === state.sort.key) {
        th.classList.add(state.sort.dir === 'asc' ? 'sort-asc' : 'sort-desc');
      }
    });

    renderPathGroups();
  }

  function renderPathGroups() {
    const groups = new Map();
    for (const run of state.runs) {
      if (!run.pathKey) continue;
      if (!groups.has(run.pathKey)) groups.set(run.pathKey, []);
      groups.get(run.pathKey).push(run);
    }
    const html = [];
    let idx = 0;
    for (const [, members] of groups) {
      if (members.length < 2) continue;
      idx++;
      const dots = members.map(m =>
        `<span class="dot" style="background:${m.color};" title="${escapeHtml(m.algorithm)}"></span>`
      ).join(' ');
      const names = members.map(m => escapeHtml(m.algorithm)).join(', ');
      html.push(`<div class="path-group"><span class="label">Path #${idx}:</span> ${dots} <span class="members">${names}</span></div>`);
    }
    pathGroupsEl.innerHTML = html.length > 0
      ? '<div style="margin-bottom:4px;color:var(--text-secondary);">Identical paths:</div>' + html.join('')
      : '';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
      '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
    }[c]));
  }

  historyTable.querySelectorAll('th.sortable').forEach(th => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sort.key === key) {
        state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sort.key = key;
        state.sort.dir = 'asc';
      }
      renderHistory();
    });
  });

  btnCollapseHistory.addEventListener('click', () => {
    historyPanel.classList.toggle('collapsed');
    btnCollapseHistory.textContent = historyPanel.classList.contains('collapsed') ? '▸' : '▾';
  });

  // ─────────────────────────────────────────────────────
  // Verify — silent Dijkstra
  // ─────────────────────────────────────────────────────

  btnVerify.addEventListener('click', () => {
    if (!state.graph || !state.startNode || !state.goalNode || state.runs.length === 0) return;
    btnVerify.disabled = true;
    statusText.innerHTML = '<em>Verifying with Dijkstra…</em>';

    requestAnimationFrame(() => {
      const t0 = performance.now();
      const truth = dijkstraSearch(state.graph, state.startNode, state.goalNode);
      const dt = performance.now() - t0;
      if (truth.path.length === 0) {
        state.optimalCost = Infinity;
        statusText.innerHTML = `<strong style="color: var(--accent-red);">Dijkstra found no path</strong> — start and goal disconnected.`;
      } else {
        state.optimalCost = truth.cost;
        statusText.innerHTML = `<strong style="color: var(--accent-green);">Verified.</strong> Optimum = ${(truth.cost/1000).toFixed(3)} km (Dijkstra ${dt.toFixed(1)}ms)`;
      }
      renderHistory();
      btnVerify.disabled = false;
    });
  });

  // ─────────────────────────────────────────────────────
  // Clear
  // ─────────────────────────────────────────────────────

  btnClear.addEventListener('click', () => {
    state.cancelRequested = true;
    renderer.stopAnimation();
    renderer.clearAll();
    clearHistoryPanel();
    clearMarkers();
    clearStats();
    state.startNode = null;
    state.goalNode = null;
    state.lastResult = null;
    state.optimalCost = null;

    if (state.graph) {
      state.phase = 'start';
      setReadyButtons(false);
      btnCancel.disabled = true;
      statusText.innerHTML = '<strong>Click the map</strong> to set the start point.';
    } else {
      state.phase = 'no-roads';
      setReadyButtons(false);
      btnCancel.disabled = true;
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
    statTime.textContent = 'Calc: —';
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
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;

    if (e.code === 'Space' && state.phase === 'ready') {
      e.preventDefault();
      btnRun.click();
    } else if (e.code === 'Escape') {
      if (state.phase === 'running') btnCancel.click();
      else btnClear.click();
    } else if (e.code === 'KeyL' && !e.ctrlKey && !e.metaKey && state.phase !== 'running') {
      btnLoad.click();
    } else if (e.code === 'KeyA' && !e.ctrlKey && !e.metaKey && state.phase === 'ready') {
      btnRunAll.click();
    } else if (e.code === 'KeyV' && !e.ctrlKey && !e.metaKey && state.phase === 'ready' && state.runs.length > 0) {
      btnVerify.click();
    }
  });

  // ─────────────────────────────────────────────────────
  // History panel — clear button
  // ─────────────────────────────────────────────────────

  function clearHistoryPanel() {
    state.runs = [];
    state.optimalCost = null;
    historyTbody.innerHTML = '';
    pathGroupsEl.innerHTML = '';
    historyPanel.classList.add('hidden');
    btnVerify.disabled = true;
  }

  $('btn-clear-history').addEventListener('click', () => {
    renderer.clearHistory();
    clearHistoryPanel();
  });

  // ─────────────────────────────────────────────────────
  // Debug handle (also used by test.html)
  // ─────────────────────────────────────────────────────

  window._pathfinder = {
    state, renderer, map,
    runAlgorithm, dijkstraSearch, ALGORITHMS, ALGORITHM_BY_ID, validatePath,
  };

})();
