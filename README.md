# Navigational Pathfinding: From Dijkstra to Wave Interference

**How wave propagation, bit-level encoding tricks, and quantum-inspired interference create pathfinding algorithms that rival the classics — and what that teaches us about computation.**

```
ψ(x) = A·e^(iφ)    — "A wave carries amplitude AND phase.
                       When two waves meet, they interfere.
                       The shortest path is where they agree."
```

This repo picks up where [Bit Tricks and Wave Functions](https://github.com/c0re-i5/bit-tricks-and-wave-functions) and [Exploring: From FISR to Conway and Beyond](https://github.com/c0re-i5/exploring-from-fisr-to-conway-and-beyond) left off. Those repos showed:

> **Repo 1:** *The representation of data has structure. That structure is a tool.*
>
> **Repo 2:** *Every signal is a sum of waves. Decompose it right, and the impossible becomes trivial.*

This repo adds a third law and applies both previous insights to a real, interactive problem:

> **Repo 3:** *Propagate waves through space. Let interference find the path.*

The culmination is **The Application** — a live browser demo where you drop two pins on a real OpenStreetMap road network, pick an algorithm, and watch it find the route in real time using actual road data, real distances, and one-way streets.

The scripts teach the theory. The Application proves it works.

Each Python script is self-contained, uses only the standard library, and is meant to be read as much as run.

## The Scripts

Run them in order for the best experience, or jump to whatever catches your eye.

### 1. [`algorithms/01_classical_foundations.py`](algorithms/01_classical_foundations.py) — The Baselines

Every pathfinding algorithm you've heard of, built from scratch with clear explanations and visualizations.

**Topics:** BFS (unweighted shortest path) · Dijkstra's algorithm · A\* with heuristics · greedy best-first · bidirectional search · why A\* is optimal and how to prove it

### 2. [`algorithms/02_spatial_indexing.py`](algorithms/02_spatial_indexing.py) — Making Maps Cache-Friendly

The bit tricks from repo 1 make pathfinding faster *without changing the algorithm* — just by changing how we store the map.

**Topics:** Morton codes (Z-order curves) for 2D grids · spatial hashing · cache-line effects · bit-interleaved coordinates · neighbor lookup via bit manipulation

### 3. [`algorithms/03_wave_propagation.py`](algorithms/03_wave_propagation.py) — Waves as Pathfinders

Instead of expanding one node at a time, propagate a wavefront. The first arrival at the goal IS the shortest path.

**Topics:** breadth-first as a wave · weighted wave propagation (Eikonal equation) · fast marching method · Huygens' principle applied to grids · connections to repo 2's signal processing

### 4. [`algorithms/04_conway_heuristics.py`](algorithms/04_conway_heuristics.py) — Encoding Distance in Digits

Conway's Base-13 insight from repo 1 meets pathfinding: pack cost, heuristic, and direction into a single integer.

**Topics:** Conway Base-13 for spatial encoding · integer-key priority queues · representation-as-heuristic · mixed-radix coordinate encoding · comparison with float-based A\*

### 5. [`algorithms/05_quantum_inspired.py`](algorithms/05_quantum_inspired.py) — Interference Finds the Way

The central innovation: six novel algorithms built from wave physics and quantum-inspired concepts.

**Topics:** complex amplitude propagation · phase-encoded direction · constructive/destructive interference · the Wave Interference Pathfinder · Phased Wave Interferometry · Convergent Wave Search (electrical circuit model) · Surge (greedy-primed focused A\* with cost ceiling) · Quantum Corridor Collapse (wavefunction collapse via multi-resolution corridors) · Entangled Frontier Amplification (bidirectional A\* with spatial entanglement register + Grover amplification)

### 6. [`algorithms/06_the_full_route.py`](algorithms/06_the_full_route.py) — The Capstone

Chains every technique into one pipeline and races them head-to-head on the same maps.

**Topics:** algorithm composition · Morton-indexed wave propagation with Conway-encoded priorities · ablation study (contribution of each trick) · scaling analysis · full validation (100 random instances, 100% optimal)

### Reference

[`docs/ALGORITHMS.md`](docs/ALGORITHMS.md) — Visual algorithm descriptions with complexity tables.
[`docs/METHODOLOGY.md`](docs/METHODOLOGY.md) — How we benchmark, validate correctness, and measure statistical significance.
[`haversine.txt`](haversine.txt) — The great-circle distance formula that bridges grid theory to real roads.

Pre-generated output is in the [`algorithms/output/`](algorithms/output/) folder if you just want to read the results.

## The Application

The `extension/` folder is not just a demo — it is the **application layer** of this repo. The scripts teach how each algorithm works on grids. The Application adapts them to work on real road geometry:

```
Scripts (theory)           →    Application (practice)
─────────────────────────       ─────────────────────────────
Grid with walls            →    OSM road network (Overpass API)
(x, y) coordinates         →    lat/lng + haversine distances
Manhattan heuristic        →    Haversine (great-circle) heuristic
Grid neighbors (4-dir)     →    Road segment adjacency
Unit/weighted costs        →    Real distances in meters
─                          →    One-way street handling
─                          →    Snap-to-nearest-road
─                          →    IndexedDB caching
```

The algorithms are structurally identical — same BFS, same Dijkstra, same A\*, same Wave Interference Pathfinder, same Surge — but operating on real intersections and road segments instead of grid cells.

**Eleven algorithms**, from classical to novel:

| Algorithm | Type | Optimal | Strategy |
|-----------|------|---------|----------|
| BFS | Classical | By hops | Expand in rings |
| Dijkstra | Classical | Yes | Always expand cheapest |
| A\* | Classical | Yes | Dijkstra + heuristic |
| Bidirectional A\* | Classical | Yes | A\* from both ends |
| Greedy Best-First | Classical | No | Follow heuristic only |
| Convergent Wave ⚡ | Novel | Yes | Electrical circuit model — conductance guides A\* |
| Surge ⚡⚡ | Novel | Yes | Greedy sprint → cost ceiling → focused weighted A\* |
| Wave Interference ✨ | Novel | Yes | Complex wave interference guides A\* |
| Phased Wave Interferometry 🌀 | Novel | Yes | Multi-phase interference with adaptive decay |
| Quantum Corridor Collapse 🔬 | Novel | Heuristic | Wavefunction collapse — multi-resolution spatial corridors |
| Entangled Frontier ⚛️ | Novel | Heuristic | Bidirectional A\* with spatial entanglement + Grover amplification |

To use:

1. Open `extension/popup/popup.html` in any browser
2. Pan & zoom to an area of interest
3. Click **📡 Load Roads** to fetch road data from OpenStreetMap
4. Click the map to set start (green) and goal (red) — snapped to nearest road
5. Choose an algorithm and press **▶ Run**
6. Watch explored roads light up in real time, then the final path draws bold
7. Run more algorithms — each run gets a unique color and a toggle in the **📊 Runs** panel

Animation speed is proportional to actual compute time — faster algorithms literally animate faster. The **Scale** slider controls the time multiplier.

Keyboard: **Space** = run, **Escape** = clear, **L** = load roads.

## Running the Scripts

Python 3.10+ required. Standard library only — no pip install needed.

```bash
python3 algorithms/01_classical_foundations.py
python3 algorithms/02_spatial_indexing.py
python3 algorithms/03_wave_propagation.py
python3 algorithms/04_conway_heuristics.py
python3 algorithms/05_quantum_inspired.py
python3 algorithms/06_the_full_route.py
```

Run script 06 for the full validation suite (100 random instances, all algorithms compared against A\* reference — 58 paths found, 0 failures, 100% match).

Pre-generated output is in the [`algorithms/output/`](algorithms/output/) folder if you just want to read the results.

## The Connection Map

Every topic in this repo traces back to the same starting points:

```
Pathfinding Problem: "Find the shortest route from A to B"
    │
    ├── Classical algorithms
    │     ├── BFS (unweighted)
    │     ├── Dijkstra (weighted, optimal)
    │     ├── A* (heuristic-guided, optimal)
    │     ├── Bidirectional A* (meet in the middle)
    │     └── Greedy best-first (fast, suboptimal)
    │
    ├── Spatial tricks  [← repo 1: bit tricks]
    │     ├── Morton codes (cache-friendly grid layout)
    │     ├── Spatial hashing (O(1) neighbor lookup)
    │     └── Bit manipulation for coordinate encoding
    │
    ├── Wave propagation  [← repo 2: wave functions]
    │     ├── Wavefront expansion (parallel BFS)
    │     ├── Eikonal equation (weighted waves)
    │     ├── Fast marching (continuous shortest path)
    │     └── Huygens' principle on a grid
    │
    ├── Conway encoding  [← repo 1: Conway Base-13]
    │     ├── Integer-packed priorities (no float comparison)
    │     ├── Mixed-radix coordinate hashing
    │     └── Representation-as-heuristic
    │
    ├── Quantum-inspired interference  [← repo 2: quantum waves]
    │     ├── Complex amplitude propagation
    │     ├── Phase-encoded direction vectors
    │     ├── Constructive interference = path found
    │     └── Grover-inspired amplitude amplification
    │
    ├── Novel algorithms (all of the above, combined)
    │     ├── Wave Interference Pathfinder (interference-guided A*)
    │     ├── Phased Wave Interferometry (multi-phase interference)
    │     ├── Convergent Wave (conductance + potential field + A*)
    │     └── Surge (greedy sprint → ceiling → focused weighted A*)
    │
    └── The Application (real roads)
          ├── OpenStreetMap road network (Overpass API)
          ├── Haversine great-circle distances
          ├── One-way street handling
          ├── WYSIWYG time-proportional animation
          └── All 9 algorithms on real intersections
```

## The Trilogy

| Repo | Domain | Core Insight | Demo |
|------|--------|-------------|------|
| [From FISR to Conway](https://github.com/c0re-i5/exploring-from-fisr-to-conway-and-beyond) | Discrete bits | Representation has structure | Terminal output |
| [Bit Tricks & Wave Functions](https://github.com/c0re-i5/bit-tricks-and-wave-functions) | Continuous waves | Signals are sums of waves | Terminal + Jupyter |
| **This repo** | **Applied space** | **Waves find paths by interference** | **Terminal + live browser app** |

## License

[MIT](LICENSE)
