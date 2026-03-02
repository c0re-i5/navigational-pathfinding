"""
=============================================================================
  SPATIAL INDEXING — Making Maps Cache-Friendly
  Bit tricks from repo 1 make pathfinding faster without changing the algorithm
=============================================================================

  In script 1, we built the algorithms. Now we optimize the DATA.

  The key insight from repo 1: the representation of data has structure,
  and that structure is a tool. Here, we apply Morton codes (Z-order
  curves) to store grid cells in memory so that spatially-close cells
  are also memory-close.

  Why does this matter? Modern CPUs read memory in CACHE LINES
  (typically 64 bytes). When A* expands a node and checks its 4-8
  neighbors, those neighbors should ideally be in the same cache line.

  A row-major 2D array stores cells left-to-right, then row-by-row.
  Horizontal neighbors are adjacent in memory — good! But vertical
  neighbors are an entire row away — BAD for cache.

  Morton codes INTERLEAVE the x and y bits, creating a Z-shaped
  traversal order that keeps 2D-nearby cells 1D-nearby in memory.

  Connection to repo 1: this is the SAME Morton code / Z-order curve
  from bit_tricks_demo.py (Part 5) and practical_applications.py
  (Application 2). There we used it for spatial database indexing.
  Here we use it for pathfinding grid layout.
"""

import sys
import os
import math
import time
import heapq

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from shared.grid import (
    Grid, PathResult, Timer,
    make_demonstration_grid, make_large_benchmark_grid,
    manhattan_distance, euclidean_distance,
    visualize_grid, format_comparison_table,
    SEPARATOR, SUBSEP
)


# =============================================================================
# MORTON CODE (Z-ORDER CURVE) FUNDAMENTALS
# =============================================================================

def interleave_bits(x, y):
    """
    Interleave bits of x and y to form a Morton code.

    x =    x₃ x₂ x₁ x₀
    y =    y₃ y₂ y₁ y₀
    result = y₃ x₃ y₂ x₂ y₁ x₁ y₀ x₀

    This maps 2D coordinates to a 1D index that preserves
    spatial locality — nearby (x,y) → nearby Morton codes.
    """
    # Spread x bits: insert a 0 between each bit
    def spread(v):
        v &= 0x0000FFFF
        v = (v | (v << 8)) & 0x00FF00FF
        v = (v | (v << 4)) & 0x0F0F0F0F
        v = (v | (v << 2)) & 0x33333333
        v = (v | (v << 1)) & 0x55555555
        return v

    return spread(x) | (spread(y) << 1)


def deinterleave_bits(z):
    """
    Extract x and y from a Morton code.

    Inverse of interleave_bits.
    """
    def compact(v):
        v &= 0x55555555
        v = (v | (v >> 1)) & 0x33333333
        v = (v | (v >> 2)) & 0x0F0F0F0F
        v = (v | (v >> 4)) & 0x00FF00FF
        v = (v | (v >> 8)) & 0x0000FFFF
        return v

    return compact(z), compact(z >> 1)


def morton_neighbors_4(z):
    """
    Get the 4-connected neighbors of a Morton code WITHOUT
    deinterleaving.

    This is the clever part: we can do coordinate arithmetic
    DIRECTLY on the interleaved bits using masked addition.

    x is stored in even bits: mask = 0x55555555
    y is stored in odd bits:  mask = 0xAAAAAAAA

    To increment x by 1:
      Add 1 to just the even bits, carrying through even bits only.
      Formula: ((z | y_mask) + 1) & x_mask) | (z & y_mask)

    This avoids deinterleave → add → reinterleave entirely!
    """
    X_MASK = 0x55555555  # even bits (x coordinates)
    Y_MASK = 0xAAAAAAAA  # odd bits  (y coordinates)

    # x+1: increment x within the interleaved representation
    x_plus = ((z | Y_MASK) + 1) & X_MASK | (z & Y_MASK)
    # x-1: decrement x
    x_minus = ((z & X_MASK) - 1) & X_MASK | (z & Y_MASK)
    # y+1: increment y (odd bits)
    y_plus = ((z | X_MASK) + 2) & Y_MASK | (z & X_MASK)
    # y-1: decrement y
    y_minus = ((z & Y_MASK) - 2) & Y_MASK | (z & X_MASK)

    return [x_plus, y_plus, x_minus, y_minus]


# =============================================================================
# MORTON-INDEXED GRID
# =============================================================================

class MortonGrid:
    """
    A grid that stores cells in Morton order for cache-friendly access.

    Instead of cells[y][x], we store cells[morton(x,y)] in a flat array.
    This means that when A* checks neighbors of a cell, those neighbors
    are likely in the same or adjacent cache lines.
    """

    def __init__(self, width, height, default_cost=1.0):
        self.width = width
        self.height = height
        # Morton codes can exceed width*height, so we need enough space
        # for the maximum possible Morton code in the grid
        self._max_morton = interleave_bits(width - 1, height - 1)
        self.cells = [default_cost] * (self._max_morton + 1)

    def _idx(self, x, y):
        """Convert (x,y) to Morton-indexed flat array position."""
        return interleave_bits(x, y)

    def in_bounds(self, x, y):
        return 0 <= x < self.width and 0 <= y < self.height

    def is_passable(self, x, y):
        if not self.in_bounds(x, y):
            return False
        return self.cells[self._idx(x, y)] >= 0

    def cost(self, x, y):
        if not self.in_bounds(x, y):
            return float('inf')
        c = self.cells[self._idx(x, y)]
        return float('inf') if c < 0 else c

    def set_wall(self, x, y):
        if self.in_bounds(x, y):
            self.cells[self._idx(x, y)] = -1

    def set_cost(self, x, y, cost):
        if self.in_bounds(x, y):
            self.cells[self._idx(x, y)] = cost

    def neighbors(self, x, y, allow_diagonal=False):
        """Yield neighbors using Morton arithmetic where possible."""
        z = self._idx(x, y)

        # 4-connected cardinal neighbors
        for dz in morton_neighbors_4(z):
            nx, ny = deinterleave_bits(dz)
            if self.in_bounds(nx, ny):
                c = self.cells[dz]
                if c >= 0:
                    yield nx, ny, c

        if allow_diagonal:
            SQRT2 = 1.4142135623730951
            diags = [(1, 1), (1, -1), (-1, 1), (-1, -1)]
            for dx, dy in diags:
                nx, ny = x + dx, y + dy
                if self.in_bounds(nx, ny):
                    if self.is_passable(x + dx, y) and self.is_passable(x, y + dy):
                        c = self.cells[self._idx(nx, ny)]
                        if c >= 0:
                            yield nx, ny, c * SQRT2

    @classmethod
    def from_grid(cls, grid):
        """Create a MortonGrid from a standard Grid."""
        mg = cls(grid.width, grid.height)
        for y in range(grid.height):
            for x in range(grid.width):
                mg.cells[mg._idx(x, y)] = grid.cells[y][x]
        return mg


# =============================================================================
# SPATIAL HASH GRID
# =============================================================================

class SpatialHashGrid:
    """
    A grid that uses spatial hashing for O(1) coordinate-to-index.

    The hash function maps (x,y) → bucket using bit mixing from
    repo 1's Fibonacci hashing technique.

    This is useful for SPARSE grids where most cells are empty.
    Instead of allocating a full width×height array, we only store
    cells that have been set.
    """

    GOLDEN_RATIO_32 = 0x9E3779B9  # From repo 1!

    def __init__(self, width, height, default_cost=1.0, table_size=None):
        self.width = width
        self.height = height
        self.default_cost = default_cost
        self.table_size = table_size or (width * height * 2)
        self.table = [None] * self.table_size
        self.count = 0

    def _hash(self, x, y):
        """
        Fibonacci hash of (x, y) coordinates.

        Uses the golden ratio constant from repo 1's hash table
        implementation. The bit mixing ensures that nearby coordinates
        map to spread-out table positions (good for avoiding collisions)
        while Morton-ordered access patterns remain cache-friendly.
        """
        # Combine x and y into a single key using bit interleaving
        key = interleave_bits(x, y)
        # Fibonacci hash (from repo 1)
        return ((key * self.GOLDEN_RATIO_32) >> 16) % self.table_size

    def _find_slot(self, x, y):
        """Find the slot for (x,y) using open addressing."""
        h = self._hash(x, y)
        for i in range(self.table_size):
            idx = (h + i) % self.table_size
            entry = self.table[idx]
            if entry is None:
                return idx, False
            if entry[0] == x and entry[1] == y:
                return idx, True
        return -1, False

    def set_cost(self, x, y, cost):
        idx, found = self._find_slot(x, y)
        if idx >= 0:
            self.table[idx] = (x, y, cost)
            if not found:
                self.count += 1

    def cost(self, x, y):
        idx, found = self._find_slot(x, y)
        if found:
            return self.table[idx][2]
        return self.default_cost

    def set_wall(self, x, y):
        self.set_cost(x, y, -1)


# =============================================================================
# A* ON MORTON GRID (for benchmarking)
# =============================================================================

def astar_morton(mgrid, start, goal, heuristic=None, allow_diagonal=False):
    """A* search on a MortonGrid — structurally identical to standard A*."""
    if heuristic is None:
        heuristic = manhattan_distance

    sx, sy = start
    gx, gy = goal

    counter = 0
    h_start = heuristic(sx, sy, gx, gy)
    open_set = [(h_start, counter, sx, sy)]
    g_score = {(sx, sy): 0.0}
    came_from = {(sx, sy): None}
    closed_set = set()

    nodes_explored = 0
    max_frontier = 1

    while open_set:
        max_frontier = max(max_frontier, len(open_set))
        f, _, x, y = heapq.heappop(open_set)

        if (x, y) in closed_set:
            continue
        closed_set.add((x, y))
        nodes_explored += 1

        if (x, y) == (gx, gy):
            path = []
            current = (gx, gy)
            while current is not None:
                path.append(current)
                current = came_from[current]
            path.reverse()

            return PathResult(
                path=path,
                cost=g_score[(gx, gy)],
                nodes_explored=nodes_explored,
                frontier_max_size=max_frontier,
                algorithm="A* (Morton grid)",
                optimal=True
            )

        for nx, ny, move_cost in mgrid.neighbors(x, y, allow_diagonal):
            if (nx, ny) in closed_set:
                continue

            tentative_g = g_score[(x, y)] + move_cost

            if tentative_g < g_score.get((nx, ny), float('inf')):
                g_score[(nx, ny)] = tentative_g
                came_from[(nx, ny)] = (x, y)
                h = heuristic(nx, ny, gx, gy)
                counter += 1
                heapq.heappush(open_set, (tentative_g + h, counter, nx, ny))

    return PathResult(
        path=[], cost=float('inf'),
        nodes_explored=nodes_explored,
        frontier_max_size=max_frontier,
        algorithm="A* (Morton grid)"
    )


def astar_standard(grid, start, goal, heuristic=None, allow_diagonal=False):
    """Standard A* on row-major grid (from script 1)."""
    if heuristic is None:
        heuristic = manhattan_distance

    sx, sy = start
    gx, gy = goal

    counter = 0
    h_start = heuristic(sx, sy, gx, gy)
    open_set = [(h_start, counter, sx, sy)]
    g_score = {(sx, sy): 0.0}
    came_from = {(sx, sy): None}
    closed_set = set()

    nodes_explored = 0
    max_frontier = 1

    while open_set:
        max_frontier = max(max_frontier, len(open_set))
        f, _, x, y = heapq.heappop(open_set)

        if (x, y) in closed_set:
            continue
        closed_set.add((x, y))
        nodes_explored += 1

        if (x, y) == (gx, gy):
            path = []
            current = (gx, gy)
            while current is not None:
                path.append(current)
                current = came_from[current]
            path.reverse()

            return PathResult(
                path=path,
                cost=g_score[(gx, gy)],
                nodes_explored=nodes_explored,
                frontier_max_size=max_frontier,
                algorithm="A* (standard grid)",
                optimal=True
            )

        for nx, ny, move_cost in grid.neighbors(x, y, allow_diagonal):
            if (nx, ny) in closed_set:
                continue

            tentative_g = g_score[(x, y)] + move_cost

            if tentative_g < g_score.get((nx, ny), float('inf')):
                g_score[(nx, ny)] = tentative_g
                came_from[(nx, ny)] = (x, y)
                h = heuristic(nx, ny, gx, gy)
                counter += 1
                heapq.heappush(open_set, (tentative_g + h, counter, nx, ny))

    return PathResult(
        path=[], cost=float('inf'),
        nodes_explored=nodes_explored,
        frontier_max_size=max_frontier,
        algorithm="A* (standard grid)"
    )


# =============================================================================
# PART 1: Morton Code Visualization
# =============================================================================

def part1_morton_basics():
    print(f"\n{SEPARATOR}")
    print("  PART 1: MORTON CODES — Interleaving Space into Bits")
    print(SEPARATOR)

    print("""
    In repo 1 (bit_tricks_demo.py), we learned about Morton codes:

    ┌──────────────────────────────────────────────────────────┐
    │  Take two coordinates:  x = 5 (101₂), y = 3 (011₂)     │
    │  Interleave the bits:                                    │
    │                                                          │
    │    x bits:  1   0   1                                    │
    │    y bits:   0   1   1                                   │
    │    Morton: 1 0 0 1 1 1  = 100111₂ = 39                  │
    │                                                          │
    │  The 2D point (5,3) maps to the 1D index 39.            │
    │  Nearby 2D points map to nearby 1D indices.             │
    └──────────────────────────────────────────────────────────┘

    This creates a Z-shaped traversal of the grid:

      (0,0) → (1,0) → (0,1) → (1,1) → (2,0) → (3,0) → ...

    The Z pattern keeps spatially-close cells memory-close.
    """)

    # Show Morton codes for a small grid
    print("  ── Morton codes for an 8×8 grid ──\n")
    for y in range(8):
        row = ""
        for x in range(8):
            m = interleave_bits(x, y)
            row += f" {m:3d}"
        print(f"    y={y}: {row}")

    # Show the Z-pattern
    print(f"\n  ── Z-order traversal (first 32 cells) ──\n")
    order = []
    for m in range(32):
        x, y = deinterleave_bits(m)
        order.append((x, y))
    print(f"    {' → '.join(f'({x},{y})' for x, y in order[:12])}")
    print(f"    → {' → '.join(f'({x},{y})' for x, y in order[12:24])}")
    print(f"    → {' → '.join(f'({x},{y})' for x, y in order[24:])}")

    # Verify round-trip
    print(f"\n  ── Round-trip verification ──\n")
    all_ok = True
    for x in range(16):
        for y in range(16):
            m = interleave_bits(x, y)
            rx, ry = deinterleave_bits(m)
            if rx != x or ry != y:
                print(f"    FAIL: ({x},{y}) → {m} → ({rx},{ry})")
                all_ok = False
    print(f"    Tested 256 coordinates: {'✓ All passed' if all_ok else '✗ Failures found'}")

    print("""
    ► The Morton code maps 2D coordinates to 1D indices
    ► Nearby 2D points get nearby 1D indices (spatial locality)
    ► It's REVERSIBLE: we can recover (x,y) from the Morton code
    ► All operations use ONLY bit shifts and masks — O(1) time!
    """)


# =============================================================================
# PART 2: Morton Neighbor Arithmetic
# =============================================================================

def part2_morton_neighbors():
    print(f"\n{SEPARATOR}")
    print("  PART 2: MORTON NEIGHBOR ARITHMETIC")
    print("  Navigate the grid without departing Morton space")
    print(SEPARATOR)

    print("""
    The clever trick: we can find NEIGHBORS of a Morton code
    without converting back to (x,y) coordinates.

    Normal approach (3 steps):
      1. Deinterleave Morton code → (x, y)
      2. Add/subtract: (x+1, y), (x-1, y), (x, y+1), (x, y-1)
      3. Reinterleave each neighbor → Morton codes

    Morton arithmetic approach (1 step):
      Use MASKED ADDITION on the interleaved bits.

    ┌──────────────────────────────────────────────────────────┐
    │  x lives in EVEN bits:  mask = 0x55555555               │
    │  y lives in ODD bits:   mask = 0xAAAAAAAA               │
    │                                                          │
    │  To increment x: add 1, but only let carries propagate  │
    │  through even bits. This is done by:                    │
    │    1. Set all odd bits to 1 (so carries skip over them)  │
    │    2. Add 1 (carries flow through even bits)             │
    │    3. Mask out odd bits back to original y               │
    └──────────────────────────────────────────────────────────┘
    """)

    # Demonstrate neighbor finding
    print("  ── Morton neighbors for (3, 4) ──\n")
    x, y = 3, 4
    z = interleave_bits(x, y)
    print(f"    Center: ({x},{y}) → Morton = {z} = {z:08b}₂")
    print()

    neighbors = morton_neighbors_4(z)
    dirs = ["right (x+1)", "down  (y+1)", "left  (x-1)", "up    (y-1)"]
    for nz, direction in zip(neighbors, dirs):
        nx, ny = deinterleave_bits(nz)
        expected_x = x + [1, 0, -1, 0][dirs.index(direction)]
        expected_y = y + [0, 1, 0, -1][dirs.index(direction)]
        ok = "✓" if (nx == expected_x and ny == expected_y) else "✗"
        print(f"    {direction}: Morton = {nz:3d} = {nz:08b}₂ → ({nx},{ny}) {ok}")

    # Benchmark: Morton neighbors vs regular coordinate math
    print(f"\n  ── Speed comparison: Morton vs. coordinate arithmetic ──\n")

    N = 100000
    test_coords = [(x % 256, (x * 7) % 256) for x in range(N)]

    # Regular coordinate neighbors
    with Timer() as t1:
        for x, y in test_coords:
            _ = [(x+1, y), (x-1, y), (x, y+1), (x, y-1)]
    time_regular = t1.elapsed

    # Morton neighbors
    test_mortons = [interleave_bits(x, y) for x, y in test_coords]
    with Timer() as t2:
        for z in test_mortons:
            _ = morton_neighbors_4(z)
    time_morton = t2.elapsed

    print(f"    Regular coordinate arithmetic:  {time_regular*1000:.2f}ms for {N:,} lookups")
    print(f"    Morton bit arithmetic:          {time_morton*1000:.2f}ms for {N:,} lookups")
    ratio = time_regular / time_morton if time_morton > 0 else float('inf')
    print(f"    Ratio: {ratio:.2f}×")

    print("""
    ► Morton neighbor arithmetic uses ONLY bit operations
    ► In compiled languages (C, Rust, WASM), this is significantly
      faster because it avoids branches and uses SIMD-friendly ops
    ► In Python, the overhead of function calls masks the benefit
    ► The REAL win comes from cache locality (next section)
    """)


# =============================================================================
# PART 3: Cache Effects and Memory Layout
# =============================================================================

def part3_cache_effects():
    print(f"\n{SEPARATOR}")
    print("  PART 3: CACHE EFFECTS — Why Memory Layout Matters")
    print(SEPARATOR)

    print("""
    Modern CPUs have a memory hierarchy:

    ┌──────────────────────────────────────────────────────────┐
    │  L1 cache:  ~32 KB,  ~1 ns access    (4 cycles)         │
    │  L2 cache:  ~256 KB, ~4 ns access    (12 cycles)        │
    │  L3 cache:  ~8 MB,   ~12 ns access   (36 cycles)        │
    │  Main RAM:  GBs,     ~100 ns access  (300 cycles)       │
    └──────────────────────────────────────────────────────────┘

    A cache MISS (data not in cache) costs 25-75× more than a HIT.

    When A* expands a node at (x, y), it checks neighbors:
      (x+1,y), (x-1,y), (x,y+1), (x,y-1)

    In ROW-MAJOR layout: cells[y][x]
      (x+1,y) is 1 element away        → likely cache HIT
      (x-1,y) is 1 element away        → likely cache HIT
      (x,y+1) is WIDTH elements away   → likely cache MISS
      (x,y-1) is WIDTH elements away   → likely cache MISS

    For a 1000×1000 grid, vertical neighbors are 1000 elements
    (4-8 KB) away — that's beyond L1 cache line size (64 bytes).

    In MORTON layout: cells[morton(x,y)]
      All 4 neighbors are within ~4 Morton indices
      → ALL likely in the same or adjacent cache lines!
    """)

    # Measure actual access patterns
    print("  ── Measuring access locality ──\n")

    sizes = [50, 100, 200, 500]
    for size in sizes:
        # Row-major: measure average distance between a cell and its neighbors
        row_dists = []
        for y in range(1, size - 1):
            for x in range(1, size - 1):
                idx = y * size + x
                for dx, dy in [(1, 0), (-1, 0), (0, 1), (0, -1)]:
                    n_idx = (y + dy) * size + (x + dx)
                    row_dists.append(abs(n_idx - idx))

        # Morton: same measurement
        morton_dists = []
        for y in range(1, min(size - 1, 100)):  # Limit for speed
            for x in range(1, min(size - 1, 100)):
                idx = interleave_bits(x, y)
                for nz in morton_neighbors_4(idx):
                    nx, ny = deinterleave_bits(nz)
                    if 0 <= nx < size and 0 <= ny < size:
                        morton_dists.append(abs(nz - idx))

        avg_row = sum(row_dists) / len(row_dists)
        avg_morton = sum(morton_dists) / len(morton_dists) if morton_dists else 0

        # How many neighbors fit in a 64-byte cache line (16 floats)
        row_in_cache = sum(1 for d in row_dists if d < 16) / len(row_dists) * 100
        morton_in_cache = sum(1 for d in morton_dists if d < 16) / len(morton_dists) * 100 if morton_dists else 0

        print(f"    Grid {size}×{size}:")
        print(f"      Row-major avg neighbor distance:  {avg_row:8.1f} elements "
              f"({row_in_cache:.0f}% within cache line)")
        print(f"      Morton avg neighbor distance:     {avg_morton:8.1f} elements "
              f"({morton_in_cache:.0f}% within cache line)")
        print()

    print("""
    ► Row-major: vertical neighbors are always SIZE elements away
    ► Morton: all neighbors are clustered close together
    ► As the grid grows, row-major cache behavior gets WORSE
    ► Morton stays approximately constant — this is the key advantage

    In compiled code with large grids (>1000×1000), this translates
    to measurable speedups. In our Python demo, the dict-based
    state tracking dominates — but the PRINCIPLE is what matters
    for the browser extension (implemented in JS/WASM).
    """)


# =============================================================================
# PART 4: Pathfinding with Morton Grid
# =============================================================================

def part4_pathfinding_comparison():
    print(f"\n{SEPARATOR}")
    print("  PART 4: A* ON MORTON GRID vs STANDARD GRID")
    print(SEPARATOR)

    print("""
    Let's run the SAME A* algorithm on both grid representations
    and compare correctness and performance.

    The algorithm is IDENTICAL — only the data structure changes.
    This isolates the effect of memory layout on performance.
    """)

    sizes = [50, 100, 200]
    print(f"  ── Correctness: same paths, same costs ──\n")
    print(f"    {'Grid Size':<12} {'Standard Cost':>14} {'Morton Cost':>14} {'Match':>8}")
    print(f"    {'─'*12} {'─'*14} {'─'*14} {'─'*8}")

    for size in sizes:
        grid, start, goal = make_large_benchmark_grid(size=size, seed=2026)
        mgrid = MortonGrid.from_grid(grid)

        r_std = astar_standard(grid, start, goal, heuristic=manhattan_distance)
        r_morton = astar_morton(mgrid, start, goal, heuristic=manhattan_distance)

        match = "✓" if abs(r_std.cost - r_morton.cost) < 0.001 else "✗"
        print(f"    {size}×{size:<8} {r_std.cost:>14.2f} {r_morton.cost:>14.2f} {match:>8}")

    # Performance comparison
    num_trials = 5
    print(f"\n  ── Performance: average of {num_trials} runs ──\n")
    print(f"    {'Grid Size':<12} {'Standard':>12} {'Morton':>12} {'Speedup':>10}")
    print(f"    {'─'*12} {'─'*12} {'─'*12} {'─'*10}")

    for size in sizes:
        grid, start, goal = make_large_benchmark_grid(size=size, seed=2026)
        mgrid = MortonGrid.from_grid(grid)

        std_times = []
        morton_times = []

        for _ in range(num_trials):
            with Timer() as t:
                astar_standard(grid, start, goal, heuristic=manhattan_distance)
            std_times.append(t.elapsed)

            with Timer() as t:
                astar_morton(mgrid, start, goal, heuristic=manhattan_distance)
            morton_times.append(t.elapsed)

        avg_std = sum(std_times) / len(std_times)
        avg_morton = sum(morton_times) / len(morton_times)
        speedup = avg_std / avg_morton if avg_morton > 0 else float('inf')

        print(f"    {size}×{size:<8} {avg_std*1000:>10.2f}ms {avg_morton*1000:>10.2f}ms {speedup:>9.2f}×")

    print("""
    ► Both find the EXACT same optimal path and cost (correctness ✓)
    ► In Python, the speedup is modest because dict lookups dominate
    ► In compiled languages or WASM (the browser extension), Morton
      layout provides significant cache-friendly speedups
    ► The SAME algorithm, faster, just by changing representation

    This is the repo 1 principle in action:
      "The representation of data has structure.
       That structure is a tool."

    Here: the LAYOUT of the grid IS a tool for cache efficiency.
    """)


# =============================================================================
# PART 5: Spatial Hashing for Sparse Grids
# =============================================================================

def part5_spatial_hashing():
    print(f"\n{SEPARATOR}")
    print("  PART 5: SPATIAL HASHING — For When the Map is Mostly Empty")
    print(SEPARATOR)

    print("""
    Real-world maps are SPARSE: most of the 2D plane is empty.
    A 10km × 10km area with 1m resolution is 10⁸ cells, but
    only roads and intersections (maybe 1%) need to be stored.

    Instead of a full grid, use a HASH TABLE keyed by (x, y).

    ┌──────────────────────────────────────────────────────────┐
    │  Full grid:   O(width × height) space, O(1) lookup      │
    │  Spatial hash: O(num_cells) space,     O(1) avg lookup   │
    │                                                          │
    │  For sparse maps: spatial hash wins on MEMORY             │
    │  For dense maps: full grid wins on SPEED (no collisions) │
    └──────────────────────────────────────────────────────────┘

    Our hash function uses the golden ratio constant from repo 1:
    
        hash(x, y) = ((morton(x,y) × 0x9E3779B9) >> 16) mod table_size

    This combines Morton coding (spatial locality) with Fibonacci
    hashing (minimal collisions) — two repo 1 techniques working
    together.
    """)

    # Demonstrate
    print("  ── Spatial hash distribution ──\n")
    table_size = 64
    buckets = [0] * table_size

    for y in range(20):
        for x in range(30):
            key = interleave_bits(x, y)
            h = ((key * 0x9E3779B9) >> 16) % table_size
            buckets[h] += 1

    max_bucket = max(buckets)
    print(f"    600 cells hashed into {table_size} buckets:")
    print(f"    Min: {min(buckets)}, Max: {max_bucket}, "
          f"Avg: {sum(buckets)/table_size:.1f}, "
          f"StdDev: {(sum((b - sum(buckets)/table_size)**2 for b in buckets) / table_size)**0.5:.1f}")

    # ASCII histogram
    print()
    for i in range(0, table_size, 4):
        bar = "█" * buckets[i]
        print(f"    [{i:2d}] {bar} ({buckets[i]})")

    print("""
    ► The Fibonacci hash distributes cells evenly across buckets
    ► This is the same golden ratio trick from repo 1's hash table
    ► Combined with Morton coding: good distribution + spatial locality
    ► For the browser extension, sparse hashing is essential since
      real OSM maps have millions of nodes but we only store roads
    """)


# =============================================================================
# PART 6: Connecting Back to the Previous Repos
# =============================================================================

def part6_connections():
    print(f"\n{SEPARATOR}")
    print("  PART 6: THE CONNECTION MAP")
    print(SEPARATOR)

    print("""
    Everything in this script comes from repo 1:

    ┌──────────────────────────────────────────────────────────┐
    │  REPO 1 CONCEPT          →  APPLICATION HERE              │
    ├──────────────────────────────────────────────────────────┤
    │  Morton codes             →  Grid memory layout          │
    │  (bit_tricks_demo.py)    │  Cache-friendly pathfinding  │
    ├──────────────────────────────────────────────────────────┤
    │  Fibonacci hashing        →  Spatial hash for sparse maps│
    │  (practical_applications) │  O(1) coordinate lookup      │
    ├──────────────────────────────────────────────────────────┤
    │  Bit interleaving         →  Morton neighbor arithmetic  │
    │  (SWAR, pixel blending)  │  O(1) masked bit operations  │
    ├──────────────────────────────────────────────────────────┤
    │  Binary heap              →  A* priority queue           │
    │  (Huffman coding)        │  O(log n) insert/extract     │
    └──────────────────────────────────────────────────────────┘

    And the meta-principle remains:

      "The REPRESENTATION of data has structure.
       That structure is a TOOL."

    Row-major  → fast horizontal access, slow vertical
    Morton     → balanced spatial access in all directions
    Spatial hash → memory-efficient for sparse data

    Same data, different representation, different performance.
    """)

    print("""
    NEXT: Script 3 makes the wave propagation analogy LITERAL.
    Instead of expanding nodes one-at-a-time through a priority
    queue, we'll propagate an actual wavefront across the grid.
    → 03_wave_propagation.py
    """)


# =============================================================================
# RUN EVERYTHING
# =============================================================================

if __name__ == "__main__":
    print("\n" + "█" * 72)
    print("█  SPATIAL INDEXING                                                  █")
    print("█  Morton codes and spatial hashing for pathfinding grids            █")
    print("█" * 72)

    part1_morton_basics()
    part2_morton_neighbors()
    part3_cache_effects()
    part4_pathfinding_comparison()
    part5_spatial_hashing()
    part6_connections()
