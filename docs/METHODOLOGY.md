# Methodology

> **Retired v1 notes.** They treat Wave Interference, Phased Wave, Convergent Wave, Quantum Corridor Collapse, and Entangled Frontier as validated optimal or bounded algorithms. That validation does not hold. v2’s checks are `web/test/harness.test.ts`: every optimal algorithm must match Dijkstra on directed graphs, including one-way streets.

> How the v1 scripts were checked.

## Core Principle

**Reproducibility comes before novelty.**

Every result in this repo can be reproduced by running a single script. No hidden
state, no external dependencies (for the Python scripts), no magic numbers without
explanation. If an algorithm claims to be optimal, we **prove** it by comparing
against a known-correct reference (Dijkstra/A*) across hundreds of random instances.

---

## Progressive Script Structure

Each script builds on the last:

```
01 → Classical foundations (BFS, Dijkstra, A*, bidirectional) — the ground truth
02 → Spatial indexing (Morton codes) — data structure innovation  
03 → Wave propagation — reframing search as wave physics
04 → Conway heuristics — integer encoding for priority queues
05 → Quantum-inspired search — wave interference, convergent wave, surge
06 → The full route — combination, benchmark, validation (100 random instances, 100% match)
```

This isn't just pedagogical. It's methodological. Each script **inherits verified
components** from the previous one and adds exactly one new idea. If script 05
breaks, we know the problem is in the wave interference logic, not in A* (which
was validated in script 01).

---

## Validation Strategy

### 1. Internal Consistency

Every script validates its results internally:

```
┌─────────────────────────────────────────────┐
│  For each algorithm in script:              │
│    1. Run on known grid                     │
│    2. Compare cost against reference (A*)   │
│    3. Assert path is valid (contiguous,     │
│       no walls, correct start/goal)         │
│    4. Print comparison table                │
└─────────────────────────────────────────────┘
```

### 2. Cross-Grid Validation

We test on multiple grid topologies:
- **Empty grid** — tests basic correctness
- **Random sparse** (25% walls) — typical obstacle density  
- **Maze** (recursive backtracking) — worst case for many heuristics
- **Bottleneck** (narrow corridor) — tests queue behavior under pressure
- **Weighted terrain** — tests cost sensitivity

### 3. Statistical Validation (Script 06)

The capstone script runs the full validation suite:

```
100 random grid instances
├── Each grid: 80×80, wall density 0.30, random seed i
├── Run all algorithms on each grid
├── Compare all costs against A* reference
├── If A* finds no path, verify all others agree
└── Report: passed / failed / no-path breakdown
```

**Result: 100 tests, 58 paths found, 0 failures, 100% match.**
Every single instance where A\* found a path, all novel algorithms —
Wave Interference, Convergent Wave, Surge — found the same optimal cost.
42 grids had no path; all algorithms agreed.

### 4. Performance Profiling

We measure:
- **Wall clock time** (averaged over multiple runs)
- **Nodes explored** (direct measure of search efficiency)
- **Frontier max size** (memory pressure)
- **95% confidence intervals** (not just means)

---

## Why These Specific Techniques?

### Wave Functions → Pathfinding

The connection is **not** a metaphor. BFS literally propagates a wavefront
through a grid. Dijkstra propagates a weighted wavefront (Eikonal equation).

We make this precise:
1. Each cell gets a complex amplitude: magnitude (signal strength) and phase
2. Forward wave from start, backward wave from goal
3. Interference pattern = product of amplitudes × cosine of phase difference  
4. High interference intensity ≈ cell lies on an efficient path
5. Use interference as a heuristic boost for A*

### Conway's Base-13 → Priority Queues

Conway's Base-13 function demonstrates that encoding multiple values into a
single integer preserves structure. We apply this to priority queues:

1. Encode (f-cost, h-cost, tiebreaker) into a single integer key
2. Different radix per component → no information loss
3. Integer comparison is faster than tuple comparison
4. Enables Dial's algorithm (bucket queue) with O(1) push/pop

---

## Experimental Controls

### What We Control
- Grid dimensions and wall density
- Random seeds (reproducible randomness)
- Start and goal positions (diagonal corners for maximum distance)
- Number of benchmark repetitions
- Heuristic functions (Manhattan, Euclidean, Chebyshev, Octile)

### What We Report
- Raw numbers, not just "faster" / "slower"
- Confidence intervals, not just means
- Node counts alongside times (algorithmic efficiency vs implementation speed)
- Multiple grid types to prevent cherry-picking

### What We Don't Claim
- We don't claim wave interference is faster than A* (it adds overhead)
- We don't claim Conway encoding always helps (it depends on grid size)
- We do claim the interference heuristic finds optimal paths while
  exploring fewer nodes on structured grids

---

## Reproducing Our Results

```bash
# Run any individual script
python3 algorithms/01_classical_foundations.py

# Run the full validation suite
python3 algorithms/06_the_full_route.py

# Run all scripts in order
for script in algorithms/0*.py; do
    echo "═══ Running $script ═══"
    python3 "$script"
    echo
done
```

Every script uses only the Python standard library. No pip install required.

---

## Browser Layer Validation

The extension is not just a demo — it is independently validated by a
standalone harness ([`extension/test.html`](../extension/test.html)) that runs
the JavaScript port of every algorithm and checks them against the same
ground-truth strategy used by the Python suite.

### Shared validation utility

`validatePath(graph, result, start, goal)` (exported from
`extension/src/algorithms/pathfinding.js`) returns `{ok, errors, cost, hops}`
for any algorithm result. It:

1. Asserts `path[0] === start` and `path[-1] === goal`.
2. Walks every consecutive pair `(path[i], path[i+1])` and checks the directed
   edge exists in the graph (this also catches one-way violations).
3. Re-derives `cost` from summed edge weights and compares to the reported
   value within a relative tolerance.

It is used by both the in-app **🧪 Verify** button and the test page.

### Test harness sections

| Section | What it asserts |
|---|---|
| **Synthetic grid suite** | Builds an `N×N` grid with random walls (seeded); runs every algorithm. Distance-optimal algorithms must match Dijkstra exactly (`abs(cost - truth) < 1e-6`); heuristic ones must stay within 1.5× of optimum. |
| **Property tests** | For each algorithm: (a) `validatePath().ok`; (b) determinism — same input twice returns byte-identical `path` and `cost`; (c) `start == goal` returns the trivial single-node path with zero cost. |
| **Real-network fuzzer** | Pulls the live OSM graph from the running app via `window.opener._pathfinder.state.graph`, picks N random connected pairs, runs every algorithm, and reports `threw / invalid / suboptimal / max overshoot` per algorithm. Has a synthetic-grid fallback. |
| **Benchmark** | N random connected pairs; reports median + p95 wall-time and median nodes explored per algorithm; ranks by speed. |

The `GridGraph` test fixture implements the same interface as `RoadGraph`
(`getNeighbors / heuristic / getNodeLatLng / snapToNearest`), so every
algorithm runs unmodified against both synthetic and real graphs.

### Algorithm-specific correctness fix

During the port from Python to JavaScript, all bidirectional searches
(`bidirectionalSearch`, `convergentWaveSearch`, `entangledFrontierAmplification`)
required a fix: the frontier-meeting condition must be checked at
**edge-relaxation time**, not only at expansion time. When the relaxation
`g[next] = g[node] + cost` is accepted and `next` is already known to the
opposite frontier, the meeting cost must be updated immediately — otherwise
an improved meeting can be missed between the moment a node is relaxed and
the moment it is finally popped from the heap, producing suboptimal paths
even with an admissible heuristic. The synthetic suite catches this
regression by comparing every algorithm's cost against Dijkstra on each
random grid.

---

## Browser Extension

The extension reimplements the same 13 algorithms in JavaScript for
interactive exploration on real OpenStreetMap road networks. It is not a
separate validation suite — the validation lives in the test harness above
and in the Python scripts.

To use:

1. Serve the `extension/` folder (`python3 -m http.server 8000 --directory extension`).
2. Open `http://localhost:8000/popup/popup.html`.
3. Pan / zoom to an area, click **📡 Load Roads**.
4. Click the map twice to set start and goal.
5. Pick an algorithm and press **▶ Run**, or **⏩ Run All** to fire every algorithm in turn.
6. Click **🧪 Verify** to silently run Dijkstra and tag each row optimal / not.

Keyboard: **Space** = Run · **A** = Run All · **V** = Verify · **L** = Load · **Esc** = Cancel / Clear.
