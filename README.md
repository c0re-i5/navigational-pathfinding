# Navigational Pathfinding

> *"A wave carries amplitude and phase. When two waves meet, they interfere.
> The shortest path is where they agree."*
>
> ```
> ψ(x) = A · e^(iφ)
> ```

**Thirteen pathfinding algorithms — classical to quantum-inspired — implemented from scratch in Python, ported to JavaScript, and validated end-to-end on real OpenStreetMap road networks.**

A study in turning *physical* intuition (wave propagation, interference, electrical conductance, quantum entanglement) into *computational* tools — and proving the results hold up against Dijkstra on real maps, not toy grids.

This is the third entry in a trilogy:

| | Repo | Insight |
|---|---|---|
| 1 | [From FISR to Conway and Beyond](https://github.com/c0re-i5/exploring-from-fisr-to-conway-and-beyond) | *Representation has structure. Structure is a tool.* |
| 2 | [Bit Tricks and Wave Functions](https://github.com/c0re-i5/bit-tricks-and-wave-functions) | *Every signal is a sum of waves.* |
| 3 | **this** | **Propagate waves through space. Let interference find the path.** |

---

## At a glance

| | |
|---|---|
| **Algorithms** | 13 — 5 classical, 8 novel |
| **Optimal-by-distance** | 9 (proved via Dijkstra cross-check) |
| **Heuristic / approximate** | 4 (bounded suboptimality measured) |
| **Reference suite** | 100 random 80×80 grids · 100 % match against A\* reference |
| **Stack** | Python 3.10+ (stdlib only) · vanilla JS · Leaflet · OpenStreetMap |
| **Live app** | Click two points on a real map, watch any algorithm find the route |
| **Test harness** | Synthetic correctness + property tests + real-graph fuzzer + benchmark |

---

## The Algorithms

| Algorithm | Family | Optimality | One-liner |
|---|---|---|---|
| BFS | Classical | Hops | Expand in rings — shortest by edge count |
| Dijkstra | Classical | Distance | The ground truth — always expand cheapest |
| A\* | Classical | Distance | Dijkstra + admissible heuristic |
| Bidirectional A\* | Classical | Distance | A\* from both ends, meet in the middle |
| Greedy Best-First | Classical | None | Heuristic only — fast, suboptimal |
| Convergent Wave ⚡ | Novel | Distance | Treats roads as a resistor network; conductance guides A\* |
| Surge ⚡⚡ | Novel | Distance | Greedy sprint → cost ceiling → focused weighted A\* |
| Surge Precise 🎯 | Novel | Distance | Pure A\* with ceiling pruning — provably optimal |
| Surge Sprint 💨 | Novel | Heuristic | One-pass weighted A\* — fewest expansions of any algorithm |
| Wave Interference ✨ | Novel | Distance | Complex waves from start & goal; interference field boosts A\* |
| Phased Wave Interferometry 🌀 | Novel | Distance | Multi-phase interference — robust against single-phase artifacts |
| Quantum Corridor Collapse 🔬 | Novel | Heuristic | Wavefunction collapse via multi-resolution spatial corridors |
| Entangled Frontier ⚛️ | Novel | Heuristic | Bidirectional A\* with a shared entanglement register + Grover-style amplification |

The novel algorithms aren't analogies — they're *constructions*. Every quantum/physics term in this repo corresponds to a concrete data structure or scoring rule, and every "optimal" claim is verified by running Dijkstra side-by-side.

See [`docs/ALGORITHMS.md`](docs/ALGORITHMS.md) for full derivations, complexity tables, and parameter studies.

---

## The Three Layers

```
┌───────────────────────────────────────────────────────────────────┐
│  LAYER 1 — Theory (Python)                                        │
│  algorithms/01..06_*.py — read-and-run scripts, stdlib only       │
│  Each one builds on the previous; the last is a 100-trial suite   │
├───────────────────────────────────────────────────────────────────┤
│  LAYER 2 — Application (Browser)                                  │
│  extension/popup/popup.html — Leaflet + Overpass API + IndexedDB  │
│  Drop two pins on real roads, run any algorithm, compare results  │
├───────────────────────────────────────────────────────────────────┤
│  LAYER 3 — Verification (Browser)                                 │
│  extension/test.html — correctness · properties · fuzz · bench    │
│  Synthetic grids + the live OSM graph from the running app        │
└───────────────────────────────────────────────────────────────────┘
```

---

## Layer 1 · The Scripts

Self-contained Python, no dependencies. Each script teaches one new idea.

| # | File | Topic |
|---|---|---|
| 01 | [`01_classical_foundations.py`](algorithms/01_classical_foundations.py) | BFS, Dijkstra, A\*, bidirectional, greedy — and why A\* is optimal |
| 02 | [`02_spatial_indexing.py`](algorithms/02_spatial_indexing.py) | Morton codes, spatial hashing, cache-friendly grid layout |
| 03 | [`03_wave_propagation.py`](algorithms/03_wave_propagation.py) | BFS as a wavefront; Eikonal equation; fast marching |
| 04 | [`04_conway_heuristics.py`](algorithms/04_conway_heuristics.py) | Conway Base-13 → integer-packed priority keys → Dial's bucket queue |
| 05 | [`05_quantum_inspired.py`](algorithms/05_quantum_inspired.py) | The six novel algorithms — wave interference, convergent wave, Surge, QCC, EFA |
| 06 | [`06_the_full_route.py`](algorithms/06_the_full_route.py) | Composition + 100-trial validation suite (100 % match against A\*) |

```bash
python3 algorithms/06_the_full_route.py     # the full validation
```

Pre-generated runs sit in [`algorithms/output/`](algorithms/output/) if you'd rather just read them.

---

## Layer 2 · The Application

A single-page browser app that reimplements all 13 algorithms on **real OSM road geometry** — not a toy grid.

```
Scripts (theory)              →    Application (practice)
─────────────────────────          ─────────────────────────────
Grid with walls               →    OSM road network (Overpass API)
(x, y) coordinates            →    Latitude / longitude
Manhattan heuristic           →    Haversine great-circle distance
Grid neighbours (4-/8-dir)    →    Road segment adjacency
Unit / weighted costs         →    Real distances in meters
—                             →    One-way street handling
—                             →    Snap-to-nearest-road
—                             →    IndexedDB tile caching
```

### Features

- **Drop two pins** on the map; the renderer snaps each to the nearest road node.
- **Run All** — fires every algorithm in sequence, each gets a unique colour on the map and a row in the comparison table.
- **Sortable comparison table** — distance, Δ vs optimum, nodes explored, wall time, status glyph (✓ optimal · ≈ heuristic · ✗ failed validation).
- **Identical-path detection** — groups runs that produce byte-identical routes.
- **Verify** — silently runs Dijkstra in the background and tags each row as optimal or not.
- **Cancel / Abort** — kill an in-progress run or batch.
- **WYSIWYG animation** — playback time is proportional to actual compute time, so faster algorithms literally animate faster (slider controls the multiplier).
- **Toggle layers** — eye icon per run to hide/show that algorithm's exploration + path on the map.

### Quickstart

```bash
# Any static-file server works. From the repo root:
python3 -m http.server 8000 --directory extension
# then open http://localhost:8000/popup/popup.html
```

(Opening `extension/popup/popup.html` directly via `file://` works too, but the Overpass `fetch` is happier under `http://`.)

Keyboard shortcuts: **Space** = Run · **A** = Run All · **V** = Verify · **L** = Load Roads · **Esc** = Cancel / Clear.

See [`docs/APPLICATION.md`](docs/APPLICATION.md) for architecture details (graph interface, renderer, run lifecycle).

---

## Layer 3 · The Test Harness

[`extension/test.html`](extension/test.html) — opened from the **🧪 Tests** link in the app toolbar.

Four independent sections, each runnable on demand:

| Section | What it checks |
|---|---|
| **1. Synthetic grid suite** | Builds a configurable wall-grid; runs every algorithm; asserts distance-optimal algos match Dijkstra exactly, heuristic ones stay within 1.5×. |
| **2. Property tests** | For every algorithm: `validatePath().ok` · determinism (same input twice → byte-identical result) · `start == goal` returns the trivial path. |
| **3. Real-network fuzzer** | Pulls the live graph from the open app via `window.opener`, picks N random connected pairs, reports per-algorithm `threw / invalid / suboptimal / max overshoot`. |
| **4. Benchmark** | N random connected pairs, median + p95 wall time, ranked leaderboard. Works on either synthetic or real graphs. |

The shared validation utility — `validatePath(graph, result, start, goal)` — re-derives cost from edge weights, checks endpoints, checks edge connectivity, and is used by both the **Verify** button and the test page.

See [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md) for the full validation strategy.

---

## Repository Layout

```
algorithms/                 # Python — the theory
  01..06_*.py
  output/                   # Pre-generated transcripts
extension/                  # JavaScript — the application
  popup/popup.html          # Main UI
  test.html                 # Test harness
  src/algorithms/           # All 13 algorithms (JS port)
  src/data/road-graph.js    # Overpass + IndexedDB
  src/visualization/        # Leaflet renderer
  src/map/app.js            # App glue, comparison table, run lifecycle
  styles/app.css
docs/
  ALGORITHMS.md             # Per-algorithm derivations + complexity
  METHODOLOGY.md            # How we validate
  APPLICATION.md            # Browser app + test harness architecture
haversine.txt               # The great-circle formula
shared/grid.py              # Shared grid utilities for the Python scripts
```

---

## Why this exists

Most pathfinding writeups stop at A\*. This repo is interested in the question *behind* the question: **if BFS is a wavefront, what else are these algorithms?** The answer is: *resistor networks, interference patterns, quantum corridors, entangled frontiers* — and once those models are written down precisely, they produce algorithms that are not just intuitively appealing but provably correct, and competitive on real road networks.

The Python scripts make the construction legible. The browser app makes the result tangible. The test harness makes both honest.

---

## License

[MIT](LICENSE)
