"""
=============================================================================
  WAVE PROPAGATION — Waves as Pathfinders
  When BFS becomes physics: wavefronts, Huygens' principle, and the Eikonal
=============================================================================

  In script 1, we observed that BFS is wave propagation:
  it expands in concentric rings from the start.

  This script makes that analogy LITERAL. Instead of a discrete
  algorithm with a queue, we model an actual wavefront spreading
  through the grid. The physics of wave propagation gives us:

    1. PARALLEL expansion — the whole wavefront advances at once
    2. WEIGHTED propagation — waves slow down in "dense" terrain
    3. BIDIRECTIONAL meeting — two wavefronts find each other
    4. The EIKONAL EQUATION — the continuous-math foundation

  This is the bridge to script 5's interference-based pathfinding.

  Connection to repo 2: wave propagation here is the spatial
  analog of signal propagation in signals_and_sampling.py.
  Huygens' principle (every point on a wavefront is a source)
  is the spatial version of the superposition principle.
"""

import sys
import os
import math
import time
import importlib
import importlib.util
from collections import deque

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from shared.grid import (
    Grid, PathResult, Timer,
    make_demonstration_grid, make_large_benchmark_grid,
    make_weighted_grid, make_bottleneck_grid,
    manhattan_distance, visualize_grid, format_comparison_table,
    validate_path, compute_path_cost,
    SEPARATOR, SUBSEP, DIRS_4, SQRT2
)

# Import A* and BFS from script 1 for comparison
# Module name starts with a digit, so we use importlib
_script1_path = os.path.join(os.path.dirname(__file__), '01_classical_foundations.py')
_spec = importlib.util.spec_from_file_location("classical_foundations", _script1_path)
_script1 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_script1)
astar = _script1.astar
bfs = _script1.bfs
dijkstra = _script1.dijkstra
bidirectional_astar = _script1.bidirectional_astar


# =============================================================================
# WAVEFRONT BFS — BFS reframed as wave propagation
# =============================================================================

def wavefront_bfs(grid, start, goal, track_exploration=False):
    """
    BFS reframed as wavefront propagation.

    Instead of a queue of individual nodes, we process the ENTIRE
    wavefront (all nodes at the current distance) at once.

    This is semantically identical to BFS but conceptually different:
    - BFS thinks: "process the next node in the queue"
    - Wavefront thinks: "advance the entire front by one step"

    The wavefront view makes the connection to physics obvious:
    each cell on the front is a Huygens source that generates
    the next ring.
    """
    sx, sy = start
    gx, gy = goal

    # Distance field: distance from start to each cell
    dist = {}
    dist[(sx, sy)] = 0
    came_from = {(sx, sy): None}
    exploration_order = [] if track_exploration else None

    # Current wavefront — all cells at the current distance
    current_front = [(sx, sy)]
    distance = 0
    nodes_explored = 0
    max_frontier = 1
    wavefront_sizes = [1]  # Track how the front grows and shrinks

    while current_front:
        max_frontier = max(max_frontier, len(current_front))
        next_front = []

        for x, y in current_front:
            nodes_explored += 1
            if track_exploration:
                exploration_order.append((x, y))

            if (x, y) == (gx, gy):
                # Reconstruct path
                path = []
                current = (gx, gy)
                while current is not None:
                    path.append(current)
                    current = came_from[current]
                path.reverse()

                return PathResult(
                    path=path,
                    cost=distance,
                    nodes_explored=nodes_explored,
                    frontier_max_size=max_frontier,
                    algorithm="Wavefront BFS",
                    optimal=True,
                    exploration_order=exploration_order or []
                ), wavefront_sizes

            for nx, ny, _ in grid.neighbors(x, y):
                if (nx, ny) not in dist:
                    dist[(nx, ny)] = distance + 1
                    came_from[(nx, ny)] = (x, y)
                    next_front.append((nx, ny))

        current_front = next_front
        distance += 1
        wavefront_sizes.append(len(current_front))

    return PathResult(
        path=[], cost=float('inf'),
        nodes_explored=nodes_explored,
        frontier_max_size=max_frontier,
        algorithm="Wavefront BFS",
        exploration_order=exploration_order or []
    ), wavefront_sizes


# =============================================================================
# WEIGHTED WAVE PROPAGATION (Eikonal-inspired)
# =============================================================================

def weighted_wave(grid, start, goal, track_exploration=False):
    """
    Weighted wavefront propagation — the grid equivalent of the
    Eikonal equation.

    The Eikonal equation from physics:
        |∇T(x)| = 1/v(x)

    where T(x) is the arrival time and v(x) is the wave speed.

    On a grid, this becomes: waves travel slower through high-cost
    cells. We use a bucketed priority queue (dial's algorithm)
    to process cells in order of arrival time.

    This is equivalent to Dijkstra, but FRAMED as a wave:
    - The wavefront is the set of cells being visited NOW
    - Cells with lower cost are reached first (faster wave speed)
    - The arrival time at each cell IS the shortest path distance
    """
    sx, sy = start
    gx, gy = goal

    # Arrival time at each cell
    arrival = {}
    arrival[(sx, sy)] = 0.0
    came_from = {(sx, sy): None}
    exploration_order = [] if track_exploration else None

    # Bucketed queue: index = discretized arrival time
    # This is Dial's algorithm: O(V + E + max_distance)
    max_cost = 10  # Maximum edge cost
    num_buckets = 1 + int(grid.width + grid.height) * max_cost
    buckets = [[] for _ in range(min(num_buckets, 10000))]
    buckets[0].append((sx, sy))

    nodes_explored = 0
    max_frontier = 1
    current_bucket = 0

    while current_bucket < len(buckets):
        while current_bucket < len(buckets) and not buckets[current_bucket]:
            current_bucket += 1

        if current_bucket >= len(buckets):
            break

        # Process all cells at this arrival time (the wavefront)
        while buckets[current_bucket]:
            x, y = buckets[current_bucket].pop()
            t = arrival.get((x, y), float('inf'))

            # Skip if we've already found a faster path
            if t > current_bucket + 0.5:
                continue

            nodes_explored += 1
            if track_exploration:
                exploration_order.append((x, y))

            if (x, y) == (gx, gy):
                path = []
                current = (gx, gy)
                while current is not None:
                    path.append(current)
                    current = came_from[current]
                path.reverse()

                return PathResult(
                    path=path,
                    cost=arrival[(gx, gy)],
                    nodes_explored=nodes_explored,
                    frontier_max_size=max_frontier,
                    algorithm="Weighted Wave",
                    optimal=True,
                    exploration_order=exploration_order or []
                )

            for nx, ny, move_cost in grid.neighbors(x, y):
                new_arrival = t + move_cost
                if new_arrival < arrival.get((nx, ny), float('inf')):
                    arrival[(nx, ny)] = new_arrival
                    came_from[(nx, ny)] = (x, y)
                    bucket_idx = int(new_arrival)
                    if bucket_idx < len(buckets):
                        buckets[bucket_idx].append((nx, ny))

    return PathResult(
        path=[], cost=float('inf'),
        nodes_explored=nodes_explored,
        frontier_max_size=max_frontier,
        algorithm="Weighted Wave",
        exploration_order=exploration_order or []
    )


# =============================================================================
# BIDIRECTIONAL WAVEFRONT — Two Waves Meeting
# =============================================================================

def bidirectional_wave(grid, start, goal, track_exploration=False):
    """
    Bidirectional wavefront — two waves launched simultaneously.

    Forward wave: expands from start
    Backward wave: expands from goal
    When they MEET: the path is found.

    This is the discrete analog of two physical waves propagating
    toward each other. The meeting point is where constructive
    interference occurs — the same principle that script 5 will
    exploit with complex amplitudes.

    For now, the "interference" is simple: when a cell is reached
    by BOTH waves, we've found a path through it.
    """
    sx, sy = start
    gx, gy = goal

    # Forward wave state
    dist_f = {(sx, sy): 0}
    came_from_f = {(sx, sy): None}
    front_f = [(sx, sy)]

    # Backward wave state
    dist_b = {(gx, gy): 0}
    came_from_b = {(gx, gy): None}
    front_b = [(gx, gy)]

    exploration_order = [] if track_exploration else None
    nodes_explored = 0
    max_frontier = 2

    best_cost = float('inf')
    best_meeting = None

    wave_step = 0

    while front_f or front_b:
        max_frontier = max(max_frontier, len(front_f) + len(front_b))

        # Advance forward wave
        if front_f:
            next_f = []
            for x, y in front_f:
                nodes_explored += 1
                if track_exploration:
                    exploration_order.append((x, y))

                for nx, ny, _ in grid.neighbors(x, y):
                    if (nx, ny) not in dist_f:
                        dist_f[(nx, ny)] = dist_f[(x, y)] + 1
                        came_from_f[(nx, ny)] = (x, y)
                        next_f.append((nx, ny))

                        # Check meeting with backward wave
                        if (nx, ny) in dist_b:
                            total = dist_f[(nx, ny)] + dist_b[(nx, ny)]
                            if total < best_cost:
                                best_cost = total
                                best_meeting = (nx, ny)

            front_f = next_f

        # Advance backward wave
        if front_b:
            next_b = []
            for x, y in front_b:
                nodes_explored += 1
                if track_exploration:
                    exploration_order.append((x, y))

                for nx, ny, _ in grid.neighbors(x, y):
                    if (nx, ny) not in dist_b:
                        dist_b[(nx, ny)] = dist_b[(x, y)] + 1
                        came_from_b[(nx, ny)] = (x, y)
                        next_b.append((nx, ny))

                        if (nx, ny) in dist_f:
                            total = dist_f[(nx, ny)] + dist_b[(nx, ny)]
                            if total < best_cost:
                                best_cost = total
                                best_meeting = (nx, ny)

            front_b = next_b

        wave_step += 1

        # Stop when we can't improve
        if best_meeting is not None:
            min_possible = wave_step * 2
            if min_possible >= best_cost:
                break

    if best_meeting is None:
        return PathResult(
            path=[], cost=float('inf'),
            nodes_explored=nodes_explored,
            frontier_max_size=max_frontier,
            algorithm="Bidirectional Wave",
            exploration_order=exploration_order or []
        )

    # Reconstruct path
    path_f = []
    current = best_meeting
    while current is not None:
        path_f.append(current)
        current = came_from_f.get(current)
    path_f.reverse()

    path_b = []
    current = came_from_b.get(best_meeting)
    while current is not None:
        path_b.append(current)
        current = came_from_b.get(current)

    full_path = path_f + path_b

    return PathResult(
        path=full_path,
        cost=best_cost,
        nodes_explored=nodes_explored,
        frontier_max_size=max_frontier,
        algorithm="Bidirectional Wave",
        optimal=True,
        exploration_order=exploration_order or []
    )


# =============================================================================
# DISTANCE FIELD — Precomputation for Multi-Query
# =============================================================================

def compute_distance_field(grid, source):
    """
    Compute the distance from SOURCE to every reachable cell.

    Returns a dict mapping (x, y) → distance.

    This is a complete wavefront propagation from the source.
    Once computed, the shortest path from source to ANY goal
    can be read off in O(path_length) by following the gradient.

    The distance field IS the wavefront at equilibrium.
    """
    sx, sy = source
    dist = {(sx, sy): 0}
    front = [(sx, sy)]
    distance = 0

    while front:
        next_front = []
        for x, y in front:
            for nx, ny, _ in grid.neighbors(x, y):
                if (nx, ny) not in dist:
                    dist[(nx, ny)] = distance + 1
                    next_front.append((nx, ny))
        front = next_front
        distance += 1

    return dist


# =============================================================================
# PART 1: BFS as Wave Propagation
# =============================================================================

def part1_wavefront_bfs():
    print(f"\n{SEPARATOR}")
    print("  PART 1: BFS IS A WAVE — Making It Explicit")
    print(SEPARATOR)

    print("""
    In script 1, we saw BFS expand in rings. Now let's make
    the wave analogy explicit by tracking the wavefront.

    ┌──────────────────────────────────────────────────────────┐
    │  HUYGENS' PRINCIPLE (1678):                              │
    │                                                          │
    │  "Every point on a wavefront is itself the source of     │
    │   spherical wavelets. The new wavefront is the envelope  │
    │   of all these wavelets."                                │
    │                                                          │
    │  On a grid, this becomes:                                │
    │  "Every cell on the current frontier generates the NEXT  │
    │   frontier by expanding to unvisited neighbors."         │
    │                                                          │
    │  BFS IS Huygens' principle, discretized.                 │
    └──────────────────────────────────────────────────────────┘
    """)

    grid, start, goal = make_demonstration_grid()

    result, wavefront_sizes = wavefront_bfs(grid, start, goal, track_exploration=True)

    print(f"  ── Wavefront evolution ──\n")
    print(f"    Step  Wavefront Size   Cumulative")
    print(f"    {'─'*4}  {'─'*14}  {'─'*10}")
    cumulative = 0
    for step, size in enumerate(wavefront_sizes[:25]):
        cumulative += size
        bar = "█" * min(size, 40)
        print(f"    {step:4d}  {size:14d}  {cumulative:10d}  {bar}")
    if len(wavefront_sizes) > 25:
        print(f"    ... ({len(wavefront_sizes)} total steps)")

    print(f"""
    ► The wavefront starts small (1 cell)
    ► It GROWS as it spreads into open space
    ► It SHRINKS when hitting walls or the grid boundary
    ► It reaches the goal at step {result.cost:.0f}

    The wavefront SIZE tells us about the grid's structure:
    • Wide open space → large wavefronts
    • Narrow corridors → small wavefronts
    • Bottlenecks → wavefront pinches to minimum size

    This is physics: the SHAPE of the wave encodes information
    about the medium (the grid layout).
    """)


# =============================================================================
# PART 2: Weighted Wave Propagation
# =============================================================================

def part2_weighted_wave():
    print(f"\n{SEPARATOR}")
    print("  PART 2: WEIGHTED WAVES — The Grid Eikonal")
    print(SEPARATOR)

    print("""
    In physics, waves travel at different speeds through different
    media: fast in air, slower in water, very slow in rock.

    The EIKONAL EQUATION describes this:

        |∇T(x)| = 1/v(x)

    where T(x) is arrival time and v(x) is the local wave speed.

    On our grid:
    • Cell cost = 1: fast terrain (like a road)
    • Cell cost = 3: slow terrain (like a forest)
    • Cell cost = 5: very slow terrain (like a swamp)

    The wave propagates FASTER through low-cost cells.
    The first arrival at the goal gives the OPTIMAL path —
    through the fastest terrain, not the straightest line.
    """)

    grid, names, costs = make_weighted_grid(30, 20, num_zones=8, seed=42)
    start = (2, 2)
    goal = (27, 17)

    # Make sure start and goal are passable
    grid.set_cost(start[0], start[1], 1.0)
    grid.set_cost(goal[0], goal[1], 1.0)

    print("  ── Weighted terrain grid ──\n")
    print(visualize_grid(grid, start=start, goal=goal))

    # Compare Dijkstra vs weighted wave
    with Timer() as t1:
        r_dij = dijkstra(grid, start, goal, track_exploration=True)
    r_dij.time_seconds = t1.elapsed

    with Timer() as t2:
        r_wave = weighted_wave(grid, start, goal, track_exploration=True)
    r_wave.time_seconds = t2.elapsed

    print(f"\n  ── Dijkstra vs Weighted Wave ──\n")
    print(format_comparison_table([r_dij, r_wave]))

    print("""
    ► The weighted wave finds the same optimal cost as Dijkstra
    ► Both avoid expensive terrain in favor of longer but cheaper routes
    ► The wave framing is important: it naturally leads to
      the INTERFERENCE approach in script 5

    In physical terms:
      Dijkstra = process one wavelet at a time (serial)
      Wavefront = advance the entire wave simultaneously (parallel)

    On a real GPU or multi-core CPU, the wavefront approach can
    process thousands of cells per step — a massive parallelism
    advantage that A*'s sequential priority queue cannot match.
    """)


# =============================================================================
# PART 3: Bidirectional Waves
# =============================================================================

def part3_bidirectional_wave():
    print(f"\n{SEPARATOR}")
    print("  PART 3: TWO WAVES COLLIDING — The Meeting Point")
    print(SEPARATOR)

    print("""
    Launch two wavefronts: one from start, one from goal.
    They propagate toward each other simultaneously.
    When they MEET, the path is found.

    ┌──────────────────────────────────────────────────────────┐
    │  PHYSICAL ANALOGY:                                       │
    │                                                          │
    │  Drop two stones in a pond, one at each end.            │
    │  The ripples spread outward from both.                   │
    │  Where they MEET is the midpoint of the pond —           │
    │  the path between the stones passes through there.       │
    │                                                          │
    │  This "meeting" is a form of INTERFERENCE:               │
    │  two waves occupying the same space.                     │
    │                                                          │
    │  In script 5, we'll add PHASE to the waves so that      │
    │  constructive interference amplifies the right path      │
    │  and destructive interference suppresses wrong paths.    │
    └──────────────────────────────────────────────────────────┘
    """)

    grid, start, goal = make_demonstration_grid()

    with Timer() as t1:
        r_bfs = bfs(grid, start, goal, track_exploration=True)
    r_bfs.time_seconds = t1.elapsed

    with Timer() as t2:
        r_bidir = bidirectional_wave(grid, start, goal, track_exploration=True)
    r_bidir.time_seconds = t2.elapsed

    with Timer() as t3:
        r_astar = astar(grid, start, goal, heuristic=manhattan_distance,
                        track_exploration=True, algorithm_name="A*")
    r_astar.time_seconds = t3.elapsed

    print("  ── Comparison: BFS vs Bidirectional Wave vs A* ──\n")
    print(format_comparison_table([r_bfs, r_bidir, r_astar]))

    print(f"\n  ── Bidirectional wave exploration ──\n")
    print(visualize_grid(grid, start=start, goal=goal,
                         visited=r_bidir.exploration_order,
                         path=r_bidir.path if r_bidir.found else None))

    print("""
    ► The bidirectional wave explores LESS than single-direction BFS
    ► Two half-radius searches cover less area than one full-radius search
    ► This is the "two stones in a pond" effect
    ► A* can still be more efficient due to its heuristic guidance

    But here's the key insight: A*'s advantage comes from the
    HEURISTIC (h function). The wave's advantage comes from
    PARALLELISM (advancing the whole front at once) and
    BIDIRECTIONALITY (searching from both ends).

    What if we could have BOTH? Script 5 combines:
      - Wave propagation (parallel)
      - Bidirectional search (from both ends)
      - Interference (waves guide each other)
      - Complex amplitudes (phase encodes direction)
    """)


# =============================================================================
# PART 4: Distance Fields
# =============================================================================

def part4_distance_fields():
    print(f"\n{SEPARATOR}")
    print("  PART 4: DISTANCE FIELDS — The Wave at Equilibrium")
    print(SEPARATOR)

    print("""
    A distance field is what you get when the wavefront propagates
    until it fills the ENTIRE grid. Every cell records the distance
    from the source.

    ┌──────────────────────────────────────────────────────────┐
    │  Once computed, ANY path from source can be found in     │
    │  O(path_length) by following the gradient downhill.      │
    │                                                          │
    │  This is PRECOMPUTATION: expensive once (O(V)),          │
    │  then cheap for every query (O(path_length)).            │
    │                                                          │
    │  Real-world use: game AI computes distance fields from   │
    │  each goal, then any NPC can find the path by just       │
    │  following the gradient — no A* needed at query time!    │
    └──────────────────────────────────────────────────────────┘
    """)

    grid, start, goal = make_demonstration_grid()

    with Timer() as t:
        dist_from_start = compute_distance_field(grid, start)
    time_field = t.elapsed

    # Display distance field as numbers
    print("  ── Distance field from start (2,2) ──\n")
    for y in range(grid.height):
        row = "    "
        for x in range(grid.width):
            d = dist_from_start.get((x, y), -1)
            if not grid.is_passable(x, y):
                row += " ██"
            elif (x, y) == start:
                row += "  S"
            elif d >= 0:
                row += f"{d:3d}" if d < 100 else " .."
            else:
                row += "  ·"
        print(row)

    print(f"\n    Computed in {time_field*1000:.2f}ms")
    print(f"    Cells reached: {len(dist_from_start)}")

    # Follow gradient from goal to start
    path = [goal]
    current = goal
    max_steps = 1000
    while current != start and max_steps > 0:
        x, y = current
        best_next = None
        best_dist = dist_from_start.get(current, float('inf'))

        for nx, ny, _ in grid.neighbors(x, y):
            d = dist_from_start.get((nx, ny), float('inf'))
            if d < best_dist:
                best_dist = d
                best_next = (nx, ny)

        if best_next is None:
            break
        path.append(best_next)
        current = best_next
        max_steps -= 1

    path.reverse()
    print(f"\n    Path from gradient descent: length = {len(path)}")
    print(f"    Matches BFS path length?  ", end="")
    r_bfs = bfs(grid, start, goal)
    print("✓" if len(path) == r_bfs.path_length else "✗")

    print("""
    ► The distance field is the BFS wavefront at equilibrium
    ► Every cell knows its exact distance from the source
    ► Following the gradient (decreasing distance) gives the path
    ► This is IDENTICAL to how a physical wave creates a potential field:
      - Drop a stone → waves spread → measure arrival time everywhere
      - To find the path back: follow the arrival-time gradient

    Connection to repo 2: the distance field is a SCALAR FIELD.
    In script 5, we'll work with a COMPLEX field — where each cell
    stores an amplitude AND phase. This is what enables interference.
    """)


# =============================================================================
# PART 5: The Physics Connection
# =============================================================================

def part5_physics():
    print(f"\n{SEPARATOR}")
    print("  PART 5: THE PHYSICS OF PATHFINDING")
    print(SEPARATOR)

    print("""
    Everything in this script has a direct physical analog:

    ┌────────────────────────┬─────────────────────────────────┐
    │ PATHFINDING            │ PHYSICS                         │
    ├────────────────────────┼─────────────────────────────────┤
    │ BFS wavefront          │ Light wave in uniform medium    │
    │ Weighted wave          │ Light in variable-density medium│
    │ Distance field         │ Arrival time field (Eikonal)    │
    │ Gradient descent path  │ Fermat's principle (least time) │
    │ Bidirectional waves    │ Two sources interfering         │
    │ Cell cost              │ Refractive index                │
    │ Walls                  │ Perfectly reflecting barriers   │
    │ Shortest path          │ Least-time path (Snell's law)   │
    └────────────────────────┴─────────────────────────────────┘

    Fermat's Principle (1662): Light travels the path of least TIME.

    Snell's Law falls out of this: light bends at boundaries
    between media because the "bent" path takes LESS time than
    the straight path through the slow medium.

    Our weighted wave does EXACTLY the same thing: the path bends
    around expensive terrain because going around is faster than
    going through.

    ┌──────────────────────────────────────────────────────────┐
    │  THE DEEP CONNECTION:                                    │
    │                                                          │
    │  Dijkstra/A* solve the shortest path problem by         │
    │  dynamic programming: build optimal substructure.        │
    │                                                          │
    │  Wave propagation solves the SAME problem by             │
    │  physics: let waves propagate and read off the path.     │
    │                                                          │
    │  Same answer, different worldview. The physics view      │
    │  leads to INTERFERENCE — which is what makes script 5    │
    │  possible.                                               │
    └──────────────────────────────────────────────────────────┘
    """)

    # Demonstrate Snell's-law-like bending
    print("  ── Wave bending through terrain (Snell's law analog) ──\n")

    grid = Grid(30, 15)
    # Create a "slow" region in the middle
    for y in range(4, 11):
        for x in range(8, 22):
            grid.set_cost(x, y, 4.0)  # 4× slower

    start = (2, 7)
    goal = (27, 7)

    # Shortest path on weighted grid
    r_weighted = dijkstra(grid, start, goal, track_exploration=True)

    # Shortest path on unweighted grid (straight line)
    grid_unweighted = Grid(30, 15)
    r_straight = bfs(grid_unweighted, start, goal)

    print("    Grid (shaded = expensive terrain, cost 4×):\n")
    for y in range(15):
        row = "    "
        for x in range(30):
            if (x, y) == start:
                row += "S"
            elif (x, y) == goal:
                row += "G"
            elif r_weighted.found and (x, y) in set(r_weighted.path):
                row += "●"
            elif 4 <= y <= 10 and 8 <= x <= 21:
                row += "░"
            else:
                row += "·"
        print(row)

    print(f"\n    Straight-through cost: {r_straight.cost:.0f} cells × avg cost = ",
          end="")
    straight_cost = compute_path_cost(grid, r_straight.path)
    print(f"{straight_cost:.1f}")
    print(f"    Optimal path cost (bends around): {r_weighted.cost:.1f}")
    print(f"    Path bends to avoid expensive terrain — just like light refracting!")

    print("""
    ► The optimal path BENDS around expensive terrain
    ► This is EXACTLY Snell's law: the wave refracts at boundaries
    ► A straight path through slow terrain takes longer than
      a curved path that stays in fast terrain

    This physics-based view is the foundation for script 5:
    if pathfinding IS wave propagation, then we can use
    INTERFERENCE to guide the waves — and that's the key
    to our novel algorithm.
    """)


# =============================================================================
# CONCLUSION
# =============================================================================

def conclusion():
    print(f"\n{SEPARATOR}")
    print("  CONCLUSION: FROM ALGORITHMS TO PHYSICS")
    print(SEPARATOR)

    print("""
    We've reframed pathfinding as wave propagation:

    ┌────────────────────────┬─────────────────────────────────┐
    │ ALGORITHM VIEW         │ WAVE VIEW                       │
    ├────────────────────────┼─────────────────────────────────┤
    │ BFS queue              │ Wavefront advancing             │
    │ Priority queue         │ Eikonal equation solver         │
    │ Distance dict          │ Arrival time field             │
    │ Gradient descent       │ Fermat's principle             │
    │ Bidirectional search   │ Two-source interference         │
    │ Heuristic              │ Lens focusing the wave         │
    └────────────────────────┴─────────────────────────────────┘

    This reframing is NOT just a metaphor. It gives us:

    1. PARALLELISM: waves advance everywhere at once
    2. BIDIRECTIONALITY: two waves naturally find each other
    3. PRECOMPUTATION: a distance field answers all path queries
    4. And most importantly...

    ┌──────────────────────────────────────────────────────────┐
    │  INTERFERENCE:                                           │
    │                                                          │
    │  Real waves have AMPLITUDE and PHASE.                    │
    │  When two waves meet:                                    │
    │    Same phase    → CONSTRUCTIVE (amplitudes add)         │
    │    Opposite phase → DESTRUCTIVE (amplitudes cancel)      │
    │                                                          │
    │  In repo 2, this was the key to quantum algorithms:      │
    │    Grover amplifies correct answers (constructive)       │
    │    Wrong answers are suppressed (destructive)            │
    │                                                          │
    │  In script 5, we apply the SAME idea to pathfinding:     │
    │    Forward and backward waves carry complex amplitudes.  │
    │    Constructive interference at a cell means both waves  │
    │    agree it's on the optimal path.                       │
    │    Destructive interference means it's NOT on the path.  │
    │                                                          │
    │  This is the WAVE INTERFERENCE PATHFINDER.               │
    └──────────────────────────────────────────────────────────┘

    NEXT: Script 4 encodes heuristic information using Conway's
    Base-13 function — integer keys that ARE their own heuristics.
    → 04_conway_heuristics.py
    """)


# =============================================================================
# RUN EVERYTHING
# =============================================================================

if __name__ == "__main__":
    print("\n" + "█" * 72)
    print("█  WAVE PROPAGATION                                                  █")
    print("█  When BFS becomes physics: wavefronts find the path               █")
    print("█" * 72)

    part1_wavefront_bfs()
    part2_weighted_wave()
    part3_bidirectional_wave()
    part4_distance_fields()
    part5_physics()
    conclusion()
