# Algorithms Reference

> **Withdrawn as a description of this repository.** The v1 notes below claim that Wave Interference, Phased Wave Interferometry, Convergent Wave, Quantum Corridor Collapse, and Entangled Frontier were implemented and optimal. They were not. Convergent Wave never built a resistor network. The wave, corridor, and “Grover” searches were heuristics wrapped in physics language, and several bidirectional searches walked one-way streets backward. v2 does not include them. The current algorithms, and which of them are optimal, are in the root [README](../README.md).

> Technical details for the retired v1 writeup.

---

## Table of Contents

1. [Classical Algorithms](#classical-algorithms)
2. [Spatial Indexing](#spatial-indexing)
3. [Wave Propagation](#wave-propagation)
4. [Conway Heuristics](#conway-heuristics)
5. [Wave Interference Pathfinder](#wave-interference-pathfinder)
6. [Phased Wave Interferometry](#phased-wave-interferometry)
7. [Convergent Wave Search](#convergent-wave-search)
8. [Surge](#surge)
9. [Complexity Summary](#complexity-summary)

---

## Classical Algorithms

### BFS (Breadth-First Search)

```
Queue: FIFO
Optimal: Yes (unweighted graphs)
Complete: Yes
Time:  O(V + E)
Space: O(V)
```

BFS explores nodes in expanding rings from the start. Every node at distance `d`
is explored before any node at distance `d+1`. This guarantees the shortest path
on unweighted graphs.

**Implementation note:** We use a deque (Python) or array with index pointer (JS)
rather than repeatedly shifting, giving O(1) dequeue.

### Dijkstra's Algorithm

```
Queue: Min-heap (priority = g-cost)
Optimal: Yes (non-negative weights)
Complete: Yes
Time:  O((V + E) log V)
Space: O(V)
```

Dijkstra extends BFS to weighted graphs. Instead of a FIFO queue, it uses a
priority queue ordered by cumulative cost. When a node is popped from the queue,
its optimal cost is finalized.

### A* Search

```
Queue: Min-heap (priority = f = g + h)
Optimal: Yes (if h is admissible)
Complete: Yes
Time:  O((V + E) log V) worst case; much better with good heuristic
Space: O(V)
```

A* adds a heuristic `h(n)` estimating cost-to-goal. If `h` never overestimates
(admissible) and satisfies the triangle inequality (consistent), A* is optimal
and explores minimal nodes.

**Heuristics implemented:**
| Heuristic  | Formula | Admissible? | Best for |
|-----------|---------|-------------|----------|
| Manhattan | \|Δx\| + \|Δy\| | 4-directional | Grid, no diagonals |
| Euclidean | √(Δx² + Δy²) | Always | Any movement |
| Chebyshev | max(\|Δx\|, \|Δy\|) | 8-directional (cost=1) | King moves |
| Octile | max(\|Δx\|,\|Δy\|) + (√2-1)·min(\|Δx\|,\|Δy\|) | 8-dir weighted | Balanced diags |

### Bidirectional A*

```
Queues: Two min-heaps (forward + backward)
Optimal: Yes (with proper termination)
Time:  O(b^(d/2)) where b=branching, d=depth — roughly √ of A*
Space: O(b^(d/2))
```

Run A* from both start and goal simultaneously. When the searches meet, check
if the meeting gives a shorter total path than continuing. Terminate when the
minimum priority in both queues exceeds the best known path cost.

### Greedy Best-First Search

```
Queue: Min-heap (priority = h only)
Optimal: No
Complete: Yes (finite graphs)
Time:  O(V + E) typical; can be bad
Space: O(V)
```

Uses only the heuristic — no cumulative cost. Extremely fast when the heuristic
is accurate, but can find suboptimal paths. Useful as a baseline for comparison.

---

## Spatial Indexing

### Morton Codes (Z-order curves)

Bit-interleaving maps 2D coordinates to 1D integers while preserving locality:

```
(x, y) = (5, 3) = (101₂, 011₂)
Morton  = 1_0_0_1_1_1₂ = 100111₂ = 39
          ↑ ↑ ↑ ↑ ↑ ↑
          x y x y x y  (interleaved bits)
```

**Properties:**
- Nearby 2D points map to nearby 1D integers (approximately)
- Cache-friendly memory access patterns
- O(1) encode/decode with bit manipulation
- Used in our MortonGrid for array-backed pathfinding

### Spatial Hashing

For non-power-of-2 grids, spatial hashing provides O(1) neighbor lookups:

```
hash(x, y) = (x * PRIME_X) ^ (y * PRIME_Y)
bucket = hash % num_buckets
```

---

## Wave Propagation

### Wavefront BFS

BFS reframed as physics: each step propagates a wavefront one unit outward.

```
Step 0: ● (start)
Step 1: ○●○        wavefront = ring around start  
Step 2: ○○●○○      wavefront = next ring
```

Track wavefront width at each step → characteristic expansion signature.

### Eikonal Equation / Weighted Waves

The Eikonal equation describes how a wavefront propagates through media with
varying speed:

```
|∇T(x)| = 1/v(x)
```

Where `T(x)` is arrival time and `v(x)` is local wave speed. Dijkstra's
algorithm solves a discretized Eikonal equation on a grid.

### Bidirectional Waves

Propagate waves from both start and goal. The point where they meet first
defines the shortest path. This is the physical basis for bidirectional search.

### Distance Fields

Full BFS from a source computes the shortest distance to every reachable cell.
This is equivalent to solving the Eikonal equation with uniform speed.

Used for: precomputed heuristics, coverage analysis, influence maps.

---

## Conway Heuristics

### The Encoding Principle

Conway's Base-13 function encodes digits 'd', '.', '+', '-', and 0-9 into
a single integer using base-13 representation. The key insight: **multiple
semantic values can be packed into a single integer while preserving order.**

We apply this to priority queue keys:

```
┌──────────────┬──────────────┬──────────────┐
│   f-cost     │   h-cost     │  tiebreaker  │
│ (high bits)  │ (mid bits)   │ (low bits)   │
└──────────────┴──────────────┴──────────────┘
        ↓ encode into single integer ↓
┌────────────────────────────────────────────┐
│              composite_key                  │
└────────────────────────────────────────────┘
```

### Mixed Radix Encoding

```python
key = f * (max_h * max_tie) + h * max_tie + tiebreaker
```

Each component uses a different radix (range), like mixed-radix number systems.
Decoding recovers each component exactly:

```python
tiebreaker = key % max_tie
h = (key // max_tie) % max_h
f = key // (max_tie * max_h)
```

### Conway Spatial Keys

Incorporate spatial locality (Morton code of position) as a middle component:

```
key = f * (max_spatial * max_tie) + morton(x,y) * max_tie + tiebreaker
```

This makes tie-breaking spatially coherent — among nodes with equal f-cost,
prefer those spatially close to the goal.

### Bucket Queue (Dial's Algorithm)

When keys are integers in a bounded range, use an array of buckets:

```
buckets[0]: [node_a, node_b]    ← lowest priority
buckets[1]: []
buckets[2]: [node_c]
buckets[3]: [node_d, node_e]
...
```

- **Push:** O(1) — append to `buckets[key]`
- **Pop:** O(1) amortized — pop from `buckets[current_min]`, advance if empty
- **No heap overhead** — integer keys enable direct indexing

**Benchmark (100×100 grid):**

| Method | Time | Nodes Explored |
|--------|------|----------------|
| Standard A* (tuples) | 5.18ms | 3028 |
| Conway Basic | 0.96ms | 563 |
| Conway Spatial | 1.37ms | 563 |
| Bucket Queue | 1.10ms | 563 |

---

## Wave Interference Pathfinder

### The Novel Algorithm

**Core idea:** Propagate complex-valued waves from start and goal. Their
interference pattern reveals the optimal path structure.

### Phase 1: Forward Wave

From the start, propagate a complex wave:

```
ψ_forward(x) = A_f · e^(iφ_f)

where:
  A_f = amplitude (decays with distance: A₀ · decay^d)
  φ_f = phase (advances proportional to traversal cost)
```

### Phase 2: Backward Wave

Same propagation from the goal:

```
ψ_backward(x) = A_b · e^(iφ_b)
```

### Phase 3: Interference

Compute interference at each cell:

```
I(x) = |ψ_f(x) · ψ_b*(x)|²
     = (A_f · A_b)² · cos²(φ_f - φ_b)
```

High intensity means: **both waves reach this cell efficiently** and **their
phases align**. This naturally highlights cells on optimal paths.

### Phase 4: Guided A*

Use the normalized interference field as a heuristic boost:

```
h_wave(n) = h_manhattan(n) · (1 - α · I_norm(n))

where α = 0.3 (boost strength)
```

This reduces the heuristic estimate for cells on high-interference paths,
causing A* to explore them first. Critically, since `(1 - α · I) ≤ 1`, and
Manhattan is already admissible, the modified heuristic remains admissible.
**A* with this heuristic is still optimal.**

### Properties

```
Optimal:     Yes (admissible heuristic)
Complete:    Yes
Overhead:    Two BFS passes for wave propagation
Benefit:     Fewer nodes explored on structured grids
Best for:    Grids with clear corridor structure
Worst case:  Random grids (waves don't form useful patterns)
```

### Parameter Sensitivity

| Parameter | Sweet Spot | Effect |
|-----------|-----------|--------|
| Decay (λ) | 0.90–0.95 | Too low: waves die fast, no pattern. Too high: everything interferes. |
| Boost (α) | 0.2–0.4 | Higher = more aggressive guidance, risk of suboptimality if > 1 |
| Phase rate | π/5 per unit cost | Controls interference fringe spacing |

---

## Phased Wave Interferometry

### The Multi-Phase Extension

Wave Interference uses a single phase rate. Phased Wave Interferometry runs
**multiple interference passes** with different decay/phase parameters and
combines the results.

```
Phase 1: decay=0.92, phase_rate=π/5  → I₁(x)
Phase 2: decay=0.88, phase_rate=π/3  → I₂(x)
Phase 3: decay=0.95, phase_rate=π/7  → I₃(x)

Combined: I(x) = max(I₁, I₂, I₃) with adaptive weighting
```

The combined field is more robust — where one parameter set produces
destructive interference artifacts, another set fills in the gaps.

### Properties

```
Optimal:     Yes (admissible heuristic, same proof as Wave Interference)
Complete:    Yes
Overhead:    Multiple BFS passes (one pair per phase configuration)
Benefit:     More robust interference patterns than single-phase
Best for:    Complex mazes where a single phase rate misses corridors
```

---

## Convergent Wave Search

### The Electrical Circuit Model

Instead of complex wave amplitudes, model the grid as a **resistor network**.
Start = voltage source, goal = ground. Solve for the potential field, then
use it to guide A*.

```
┌─────────────────────────────────────────────┐
│  Step 1: Build conductance matrix            │
│    - Each passable edge = conductance 1/cost │
│    - Walls = zero conductance                │
│                                              │
│  Step 2: Solve V(x) via relaxation           │
│    V(start) = 1.0,  V(goal) = 0.0           │
│    Iterate: V(x) = Σ(g·V(neighbor)) / Σ(g)  │
│                                              │
│  Step 3: Guided A*                           │
│    h_circuit(n) = h_manhattan(n) · (1 - α·V) │
│    Nodes with high potential → near start     │
│    Nodes with low potential → near goal       │
│    Current flows along steepest gradient      │
└─────────────────────────────────────────────┘
```

### Why Circuits?

Current in a resistor network naturally finds the path of least resistance.
The potential field encodes global structure — it "knows" about obstacles
even far away, because the relaxation propagates information across the
entire grid before A* begins.

### Properties

```
Optimal:     Yes (admissible heuristic — potential ∈ [0,1], so (1-α·V) ≤ 1)
Complete:    Yes
Overhead:    O(V·k) for k relaxation iterations
Benefit:     Global obstacle awareness — guides A* around dead ends
Best for:    Grids with bottlenecks and dead-end corridors
```

---

## Surge

### Greedy-Primed Focused A* with Cost Ceiling

Surge is a two-phase algorithm designed to find optimal paths while exploring
significantly fewer nodes than standard A*.

```
┌─────────────────────────────────────────────────────────────┐
│  Phase 1: Bidirectional Greedy Sprint                        │
│    - Forward:  priority = h(n, goal)      (h only, no g)    │
│    - Backward: priority = h(n, start)     (h only, no g)    │
│    - Stop when frontiers meet → ceiling = sprint cost       │
│    Path is fast but suboptimal. ceiling ≥ optimal cost.     │
│                                                             │
│  Phase 2: Focused Weighted A*                                │
│    - Weight:  w = min(ceiling / h(start,goal), 2.0)         │
│    - Priority: f(n) = g(n) + w · h(n)                      │
│    - Ceiling pruning: skip node if g + h > ceiling          │
│    - Re-open closed nodes when better g found               │
│    - Don't stop at first goal touch — tighten bestGoalCost  │
│    - Stop when min-f in queue ≥ bestGoalCost                │
│    Result: optimal path, explored ≈ 50% fewer nodes.        │
└─────────────────────────────────────────────────────────────┘
```

### Why It Works

Phase 1 gives an **upper bound** on optimal cost in O(V) time using greedy
search. Phase 2 uses this ceiling in two ways:

1. **Prune:** Any node where `g + h > ceiling` cannot be on an optimal path
   shorter than the ceiling. Skip it.
2. **Focus:** The adaptive weight `w > 1` biases search toward the goal,
   exploring the most promising region first. Combined with ceiling pruning,
   the search is confined to a narrow beam.

Re-opening closed nodes when a better g-value is found ensures that the
weighted ordering doesn't lock in suboptimal costs. The search continues
past the first goal touch to guarantee optimality.

### Properties

```
Optimal:     Yes (continues until no node can beat bestGoalCost)
Complete:    Yes
Time:        O((V + E) log V) worst case; typically explores ~50% fewer nodes
Space:       O(V)
Best for:    Large open grids, real road networks
```

### Benchmark (50×50 grid)

| Algorithm | Nodes Explored | Time |
|-----------|---------------|------|
| A* | 1,069 | 1.93ms |
| **Surge** | **521** | **0.90ms** |
| Speedup | **2.1× fewer nodes** | **2.1× faster** |

---

## Quantum Corridor Collapse

### Multi-Resolution Wavefunction Collapse

Inspired by quantum wavefunction collapse. The full search space starts in
**superposition** — all road segments are candidates. Through successive
observations (search phases at decreasing resolution), the wavefunction
collapses onto the optimal path corridor.

```
┌─────────────────────────────────────────────────────────────┐
│  Phase 1: SUPERPOSITION (Coarse Observation)                 │
│    - Greedy sprint: priority = 0.1·g + h                    │
│    - Cheap heuristic-driven search across the full graph    │
│    - Finds approximate path quickly (first "measurement")   │
│    Result: rough corridor defined.                          │
│                                                             │
│  Phase 2: PARTIAL COLLAPSE (Wide Corridor)                   │
│    - Build spatial corridor: nodes within 15% of straight-  │
│      line distance from the Phase 1 path                    │
│    - Run A* restricted to this corridor                     │
│    Result: better path, narrower corridor.                  │
│                                                             │
│  Phase 3: FULL COLLAPSE (Tight Corridor)                     │
│    - Tighten corridor to 5% of straight-line distance       │
│      around the Phase 2 path                                │
│    - Run A* in this narrow band                             │
│    Result: near-optimal or optimal path.                    │
│                                                             │
│  Fallback: If any corridor is too tight, widen or fall       │
│  back to unrestricted A*. Always finds a path if one exists.│
└─────────────────────────────────────────────────────────────┘
```

### The Quantum Analogy

- **Superposition:** All nodes are potential path candidates (full graph)
- **Observation:** Each phase "measures" the system, collapsing possibilities
- **Wavefunction collapse:** Wide corridor → narrow corridor → final path
- **Spatial bucketing:** Lat/lng hash grid enables fast corridor membership tests

### Properties

```
Optimal:     Heuristic (corridor may exclude optimal path on small grids;
             designed for large road networks where corridors are wide)
Complete:    Yes (fallback to unrestricted A*)
Overhead:    O(V) spatial index build + O(V) greedy sprint
Benefit:     Drastically reduces A* search space by confining to corridor
Best for:    Large road networks with clear geographic corridors
```

---

## Entangled Frontier Amplification

### Bidirectional A* with Quantum Entanglement + Grover Amplification

Two search frontiers (forward from start, backward from goal) are **quantum
entangled** through a shared spatial register. When one frontier explores a
region, that information is instantly available to the other — like entangled
particles sharing state across distance.

```
┌─────────────────────────────────────────────────────────────┐
│  SPATIAL ENTANGLEMENT REGISTER                               │
│    - Road network divided into lat/lng buckets (~333m)      │
│    - Each bucket: { fwd: min_g_cost, bwd: min_g_cost }     │
│    - Acts as "quantum channel" between frontiers            │
│                                                             │
│  ENTANGLED PRIORITY                                         │
│    f(n) = g(n) + h(n) · (1 - α · entanglement(n))          │
│    where entanglement = how well opposite frontier knows    │
│    this region. Higher → lower effective heuristic.         │
│                                                             │
│  GROVER AMPLIFICATION (every 50 expansions)                  │
│    - Drain current heap                                     │
│    - Recompute priorities with squared entanglement:        │
│      amplitude = entanglement²                              │
│      f(n) = g(n) + h(n) · (1 - 2α · amplitude)            │
│    - High-entanglement nodes get quadratic boost            │
│    - Low-entanglement nodes are suppressed                  │
│    - Analogous to Grover's oracle iteration                 │
│                                                             │
│  RESULT                                                     │
│    Frontiers naturally focus on the overlapping corridor    │
│    where both agree the path lies. Meeting node found with  │
│    fewer total expansions than standard bidirectional A*.   │
└─────────────────────────────────────────────────────────────┘
```

### The Quantum Analogies

- **Entanglement:** Forward and backward frontiers share state through the
  spatial register. Observing a region in one frontier instantly affects
  priority computation in the other.
- **Superposition:** Each frontier explores multiple possible paths
  simultaneously. The spatial register tracks which regions have high
  "probability amplitude" (both frontiers agree they're promising).
- **Grover amplification:** Periodic heap rebuilds square the entanglement
  amplitude — boosting promising nodes quadratically while suppressing
  unpromising ones. Same principle as Grover's search algorithm.

### Properties

```
Optimal:     Heuristic (entanglement boost may reorder expansion;
             re-opening closed nodes with better g preserves correctness)
Complete:    Yes
Overhead:    O(1) per-node entanglement lookup via spatial hash
Benefit:     Frontiers converge faster by sharing spatial intelligence
Best for:    Large road networks; wide-area searches where bidirectional
             search benefits from inter-frontier communication
```

---

## Complexity Summary

| Algorithm | Time | Space | Optimal | Novel |
|-----------|------|-------|---------|-------|
| BFS | O(V+E) | O(V) | Hops only | No |
| Dijkstra | O((V+E)logV) | O(V) | Distance | No |
| A* | O((V+E)logV) | O(V) | Distance | No |
| Bidirectional A* | O(b^(d/2)) | O(b^(d/2)) | Distance | No |
| Greedy Best-First | O(V+E) | O(V) | No | No |
| Conway Bucket A* | O(V+E) | O(V+K) | Distance | Partial |
| **Wave Interference** | **O(V+E + (V+E)logV)** | **O(V)** | **Distance** | **Yes** |
| **Phased Wave Interferometry** | **O(k(V+E) + (V+E)logV)** | **O(V)** | **Distance** | **Yes** |
| **Convergent Wave** | **O(V·k + (V+E)logV)** | **O(V)** | **Distance** | **Yes** |
| **Surge** | **O((V+E)logV)** | **O(V)** | **Distance** | **Yes** |
| **Surge Precise** | **O((V+E)logV)** | **O(V)** | **Distance** | **Yes** |
| **Surge Sprint** | **O((V+E)logV)** | **O(V)** | **Heuristic** | **Yes** |
| **Quantum Corridor Collapse** | **O(V + (V+E)logV)** | **O(V)** | **Heuristic** | **Yes** |
| **Entangled Frontier** | **O((V+E)logV)** | **O(V)** | **Heuristic** | **Yes** |

- Wave Interference adds O(V+E) preprocessing (two BFS passes) on top of A*.
- Phased Wave Interferometry adds O(k(V+E)) for k phase configurations.
- Convergent Wave adds O(V·k) for k relaxation iterations of the potential field.
- Surge adds O(V) for the greedy sprint, then runs A* with ceiling pruning that
  typically explores ~50% fewer nodes than standard A*.
- **Surge Precise** is the optimality-first variant — pure A* (w=1) with ceiling
  pruning. Slower than Surge but always returns the shortest path.
- **Surge Sprint** is the speed-first variant — aggressive weight (w=3), stops
  at first goal touch, no verification pass. Explores the fewest nodes of any
  algorithm in the suite but is not guaranteed optimal.
- Quantum Corridor Collapse adds O(V) for spatial index + greedy sprint, then
  runs A* in progressively tighter spatial corridors.

---

## Correctness Notes (JS port)

The browser implementations of every bidirectional algorithm
(`bidirectionalSearch`, `convergentWaveSearch`, `entangledFrontierAmplification`)
check the frontier-meeting condition at *edge-relaxation time*, not only at
expansion time. When the relaxation `g[next] = g[node] + cost` is accepted and
`next` is already known to the opposite frontier, the meeting cost is updated
immediately. Without this check the search can miss an improved meeting
between the moment a node is first relaxed and the moment it is finally popped
from the heap, producing suboptimal paths even with an admissible heuristic.

Validation lives in `validatePath(graph, result, start, goal)` (exported from
`extension/src/algorithms/pathfinding.js`). It re-derives the cost from edge
weights, checks endpoints and connectivity, and is used by both the in-app
**🧪 Verify** button and the standalone test harness.

- Entangled Frontier adds O(1) per-node entanglement lookup; Grover amplification
  rebuilds heaps every 50 expansions at O(heap_size) cost per round.
