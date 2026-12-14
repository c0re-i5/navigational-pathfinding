# The Application — Architecture

> **Retired v1 app.** The live interface is `web/`. This document describes the old extension, including algorithm names that v2 dropped because the claims did not hold. See the root [README](../README.md).

> The browser layer of the old repo: a single-page app that ran the v1 algorithm list on OpenStreetMap roads, plus a test page.

This document covers *how* the application is wired together. For the
algorithms themselves see [`ALGORITHMS.md`](ALGORITHMS.md); for the
validation strategy see [`METHODOLOGY.md`](METHODOLOGY.md).

---

## File Map

```
extension/
├── popup/popup.html              # Main UI (toolbar, map, comparison table, info panel)
├── test.html                     # Standalone test harness
├── styles/app.css                # All styling
└── src/
    ├── algorithms/pathfinding.js # All 13 algorithms + ALGORITHMS metadata + validatePath
    ├── data/road-graph.js        # Overpass API fetch + IndexedDB cache + RoadGraph class
    ├── visualization/road-renderer.js  # Leaflet rendering, animation, history layers
    └── map/app.js                # App glue — state, button wiring, run lifecycle, comparison table
```

Dependencies are minimal and local: Leaflet 1.9.4 via CDN, the four files
above. No build step, no bundler, no framework.

---

## The Graph Interface

Every algorithm consumes a graph object that exposes exactly four methods:

```js
getNeighbors(nodeId)   // → [{ node, cost }]
heuristic(a, b)        // → meters (great-circle for RoadGraph)
getNodeLatLng(nodeId)  // → { lat, lng }
snapToNearest(lat,lng) // → { nodeId, distance }
```

Two implementations live in the repo, and they are interchangeable from
the algorithms' point of view:

| Class | Where | Backed by |
|---|---|---|
| `RoadGraph` | `src/data/road-graph.js` | OpenStreetMap via Overpass, cached in IndexedDB |
| `GridGraph` | inline in `test.html` | A seeded grid with random walls; octile heuristic |

Because the interface is identical, the test harness can run every
algorithm against either a synthetic grid (for ground-truth correctness)
or the live OSM graph from the running app (for fuzzing).

---

## Algorithm Result Shape

Every algorithm returns the same object so the renderer and the
comparison table don't need per-algorithm branches:

```js
{
  path: [nodeId, ...],        // start → goal, empty array on failure
  cost: 1234.5,               // meters (or Infinity if no path)
  explored: 4321,             // total nodes touched
  explorationOrder: [{        // for animation
    node, from, phase
  }, ...],
  algorithm: 'A*',            // display name
}
```

`phase` is a short string the renderer uses to colour the exploration
("explore", "forward", "backward", "amplify", …) — it has no semantic
meaning for the algorithm itself.

The `ALGORITHMS` array exports metadata for every algorithm:

```js
{ id: 'astar', label: 'A* (Haversine)', name: 'A*', optimal: 'distance' }
```

`optimal` is one of `'distance' | 'hops' | 'heuristic'` and drives the
status glyph in the comparison table.

---

## Run Lifecycle

```
┌──────────────────────────────────────────────────────────────┐
│  User presses ▶ Run                                          │
│      │                                                       │
│      ▼                                                       │
│  app.js · runPathfinding(algorithmId)                        │
│      │                                                       │
│      ├── disable Run / RunAll / Verify, enable Cancel        │
│      ├── renderer.clearCurrent() — leaves previous runs alone│
│      ├── renderer.nextColor() — unique per run               │
│      │                                                       │
│      ▼                                                       │
│  requestAnimationFrame → algorithm runs synchronously         │
│      │                                                       │
│      ▼                                                       │
│  renderer.animate(graph, explorationOrder, path, …)          │
│      │                                                       │
│      ▼  (on animation complete)                              │
│  renderer.saveToHistory(name, color, stats, id)              │
│      └── freezes the live layers as a history entry          │
│          and mints fresh empty layers for the next run       │
│      │                                                       │
│      ▼                                                       │
│  recordRun(id, …)                                            │
│      ├── validatePath(graph, result, start, goal)            │
│      └── pushes a row into state.runs                        │
│      │                                                       │
│      ▼                                                       │
│  renderHistory() — sortable table + path-equality groups     │
│  setReadyButtons(true) — Run / RunAll / Verify re-enabled    │
└──────────────────────────────────────────────────────────────┘
```

**Run All** is `for (id of ALGORITHMS.map(a=>a.id)) await runPathfinding(id, {quickAnimation: true})`,
with a `state.cancelRequested` flag checked between iterations.

**Cancel** sets `state.cancelRequested = true` and calls
`renderer.stopAnimation()`, which truncates the current animation and
fires its `onComplete` immediately so the run still records.

**Verify** runs Dijkstra synchronously inside a `requestAnimationFrame`,
stores `state.optimalCost`, and re-renders the table — every existing row
gets re-tagged (✓ / ! / ≈ / # / ✗) based on the now-known optimum.

---

## The Comparison Table

The table is the heart of the polished UI. Each completed run becomes a row:

| Col | Source | Notes |
|---|---|---|
| Colour dot | `renderer.nextColor()` | Matches the map layer |
| Algorithm | `ALGORITHM_BY_ID[id].name` | Title attribute shows full label |
| Dist (km) | `result.cost / 1000` | `—` if no path |
| Δ | `(cost - optimum) / optimum` | Green if 0 %, gold if positive |
| Explored | `result.explored` | Fewest highlighted green |
| Time (ms) | `performance.now()` delta | Fastest highlighted green |
| Status | per-row glyph | ✓ optimal · ! claimed optimal but worse · ≈ heuristic · # hop-optimal · ✗ failed validation · · unverified |
| 👁 | `renderer.toggleRun(id)` | Hides / shows that run's map layers |

**Sort**: any of `algorithm / dist / delta / explored / time` — click the
header to toggle direction.

**Path-equality detection**: runs are grouped by `path.join('|')`; groups
with ≥ 2 members display under the table as `Path #N: 🟢🟡 A*, Dijkstra…`.

---

## Renderer Internals

`RoadRenderer` keeps two "live" Leaflet `LayerGroup`s (`exploredLayer`,
`pathLayer`) plus an array of frozen history entries:

```js
saveToHistory(algorithmName, color, stats, id) {
  this.runHistory.push({
    id, algorithm, color, stats,
    exploredLayer: this.exploredLayer,   // freeze
    pathLayer: this.pathLayer,           // freeze
    visible: true,
  });
  // Mint fresh empty layers for the next run
  this.exploredLayer = L.layerGroup().addTo(this.map);
  this.pathLayer = L.layerGroup().addTo(this.map);
}
```

The `id` passed in matches the `id` in `state.runs`, which is what makes
the visibility toggle work across the app/renderer boundary.

Animation duration is `elapsed_compute_time × scaleFactor` (WYSIWYG —
faster algorithms literally animate faster). Run All passes
`quickAnimation: true`, which caps the multiplier at 60× so the batch
finishes in reasonable wall time.

---

## OSM Data Pipeline

`RoadGraph.load(bounds, onProgress)`:

1. Check IndexedDB (`road-graph-cache` / `tiles` store, keyed by rounded
   bounds). If hit → deserialise and return.
2. Otherwise build an Overpass QL query for highway tags
   (`motorway|primary|secondary|…|residential|service`) inside `bounds`.
3. POST to `overpass-api.de`, fall back to `overpass.kumi.systems` on
   failure.
4. Build the graph: nodes are OSM intersections; edges are road
   segments with haversine distance as cost. One-way handling respects
   `oneway=yes|-1|reverse`, `junction=roundabout`, and motorways.
5. Persist to IndexedDB.

This means repeated loads of the same area are instant and offline-safe.

---

## Test Harness — Layout

`extension/test.html` is a single static page that loads only
`src/algorithms/pathfinding.js` (it implements its own `GridGraph` and
reaches into the running app via `window.opener` for the real graph
fuzzer).

Four independent buttons, four independent result panels. Each panel
renders a small `<table>` with `pass` / `fail` / `warn` / `skip` rows so
the verdict is scannable at a glance.

The harness deliberately runs everything synchronously on the main
thread — the goal is correctness verification, not raw throughput. For a
realistic perf comparison use the **Benchmark** section, which runs each
algorithm N times on the same set of pre-picked connected pairs and
reports median / p95.
