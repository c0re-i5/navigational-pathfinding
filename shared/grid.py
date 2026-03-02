"""
=============================================================================
  SHARED GRID UTILITIES
  Common grid representation, visualization, and pathfinding infrastructure
=============================================================================

  Every pathfinding algorithm in this repo operates on the same grid
  abstraction. This module provides:

    - Grid generation (empty, maze, random obstacles, weighted terrain)
    - ASCII visualization (grid state, paths, search frontiers)
    - Path validation and cost computation
    - Common data structures (priority queue, coordinate helpers)

  Think of this as the "standard library" for the educational scripts.
"""

import heapq
import math
import random
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Optional


# =============================================================================
# CONSTANTS
# =============================================================================

SEPARATOR = "=" * 72
SUBSEP = "─" * 72

# Cell types
EMPTY = 0
WALL = 1

# Visualization characters
VIZ_EMPTY = "·"
VIZ_WALL = "█"
VIZ_START = "S"
VIZ_GOAL = "G"
VIZ_PATH = "●"
VIZ_VISITED = "░"
VIZ_FRONTIER = "▓"
VIZ_CURRENT = "◆"

# Directions: 4-connected (cardinal) and 8-connected (with diagonals)
DIRS_4 = [(0, 1), (1, 0), (0, -1), (-1, 0)]
DIRS_8 = [(0, 1), (1, 0), (0, -1), (-1, 0),
          (1, 1), (1, -1), (-1, 1), (-1, -1)]

DIR_NAMES_4 = ["→", "↓", "←", "↑"]
DIR_NAMES_8 = ["→", "↓", "←", "↑", "↘", "↗", "↙", "↖"]

SQRT2 = math.sqrt(2)


# =============================================================================
# GRID CLASS
# =============================================================================

class Grid:
    """
    A 2D grid for pathfinding.

    Cells are either passable (cost >= 0) or walls (cost = -1).
    Weighted grids use cost > 1 to represent difficult terrain.
    """

    def __init__(self, width, height, default_cost=1.0):
        self.width = width
        self.height = height
        self.cells = [[default_cost] * width for _ in range(height)]

    def in_bounds(self, x, y):
        """Check if (x, y) is within grid boundaries."""
        return 0 <= x < self.width and 0 <= y < self.height

    def is_passable(self, x, y):
        """Check if (x, y) is not a wall."""
        return self.in_bounds(x, y) and self.cells[y][x] >= 0

    def cost(self, x, y):
        """Get the traversal cost of cell (x, y). Walls return infinity."""
        if not self.in_bounds(x, y) or self.cells[y][x] < 0:
            return float('inf')
        return self.cells[y][x]

    def set_wall(self, x, y):
        """Mark cell (x, y) as a wall."""
        if self.in_bounds(x, y):
            self.cells[y][x] = -1

    def set_cost(self, x, y, cost):
        """Set the traversal cost of cell (x, y)."""
        if self.in_bounds(x, y):
            self.cells[y][x] = cost

    def neighbors(self, x, y, allow_diagonal=False):
        """
        Yield passable neighbors of (x, y) with movement cost.

        Returns: (nx, ny, move_cost) tuples.
        Move cost = cell_cost for cardinal, cell_cost * √2 for diagonal.
        Diagonal movement is blocked if either adjacent cardinal is a wall
        (prevents corner-cutting).
        """
        dirs = DIRS_8 if allow_diagonal else DIRS_4

        for i, (dx, dy) in enumerate(dirs):
            nx, ny = x + dx, y + dy
            if not self.is_passable(nx, ny):
                continue

            # For diagonal moves, check corner-cutting
            if allow_diagonal and i >= 4:
                # Diagonal: check that both cardinal neighbors are passable
                if not self.is_passable(x + dx, y) or not self.is_passable(x, y + dy):
                    continue
                move_cost = self.cells[ny][nx] * SQRT2
            else:
                move_cost = self.cells[ny][nx]

            yield nx, ny, move_cost

    def copy(self):
        """Create a deep copy of this grid."""
        new_grid = Grid(self.width, self.height)
        for y in range(self.height):
            for x in range(self.width):
                new_grid.cells[y][x] = self.cells[y][x]
        return new_grid

    def count_walls(self):
        """Count the number of wall cells."""
        return sum(1 for y in range(self.height)
                   for x in range(self.width)
                   if self.cells[y][x] < 0)

    def count_passable(self):
        """Count the number of passable cells."""
        return self.width * self.height - self.count_walls()


# =============================================================================
# GRID GENERATORS
# =============================================================================

def make_empty_grid(width, height):
    """Create an empty grid with no obstacles."""
    return Grid(width, height, default_cost=1.0)


def make_random_grid(width, height, wall_fraction=0.3, seed=None):
    """Create a grid with random wall placement."""
    if seed is not None:
        random.seed(seed)

    grid = Grid(width, height)
    for y in range(height):
        for x in range(width):
            if random.random() < wall_fraction:
                grid.set_wall(x, y)
    return grid


def make_maze_grid(width, height, seed=None):
    """
    Generate a maze using recursive backtracking (DFS).

    The result is a grid where walls form a maze with exactly
    one path between any two passable cells.
    """
    if seed is not None:
        random.seed(seed)

    # Start with all walls
    grid = Grid(width, height)
    for y in range(height):
        for x in range(width):
            grid.set_wall(x, y)

    # Carve passages using DFS
    # Work on odd coordinates to leave walls between passages
    def carve(cx, cy):
        grid.cells[cy][cx] = 1.0
        directions = [(0, 2), (2, 0), (0, -2), (-2, 0)]
        random.shuffle(directions)

        for dx, dy in directions:
            nx, ny = cx + dx, cy + dy
            if grid.in_bounds(nx, ny) and grid.cells[ny][nx] < 0:
                # Carve the wall between current and next
                grid.cells[cy + dy // 2][cx + dx // 2] = 1.0
                carve(nx, ny)

    # Start from (1, 1)
    import sys
    old_limit = sys.getrecursionlimit()
    sys.setrecursionlimit(max(old_limit, width * height))
    carve(1, 1)
    sys.setrecursionlimit(old_limit)

    return grid


def make_weighted_grid(width, height, num_zones=5, seed=None):
    """
    Create a grid with weighted terrain zones.

    Different regions have different traversal costs (1-5),
    simulating terrain like roads, grass, hills, swamp, mountains.
    """
    if seed is not None:
        random.seed(seed)

    grid = Grid(width, height, default_cost=1.0)

    # Create circular zones of different weights
    terrain_names = ["road", "grass", "forest", "hills", "swamp"]
    terrain_costs = [1.0, 1.5, 2.0, 3.0, 5.0]

    zones = []
    for _ in range(num_zones):
        cx = random.randint(0, width - 1)
        cy = random.randint(0, height - 1)
        radius = random.randint(min(width, height) // 6, min(width, height) // 3)
        cost_idx = random.randint(1, len(terrain_costs) - 1)
        zones.append((cx, cy, radius, cost_idx))

    for y in range(height):
        for x in range(width):
            for cx, cy, radius, cost_idx in zones:
                dist = math.sqrt((x - cx) ** 2 + (y - cy) ** 2)
                if dist < radius:
                    grid.cells[y][x] = max(grid.cells[y][x], terrain_costs[cost_idx])

    return grid, terrain_names, terrain_costs


def make_bottleneck_grid(width, height, num_walls=3, gap_size=2, seed=None):
    """
    Create a grid with vertical walls that have small gaps.

    This creates bottleneck scenarios that test how well algorithms
    handle corridors and narrow passages.
    """
    if seed is not None:
        random.seed(seed)

    grid = Grid(width, height)

    spacing = width // (num_walls + 1)
    for i in range(1, num_walls + 1):
        wall_x = i * spacing
        gap_y = random.randint(gap_size, height - gap_size - 1)

        for y in range(height):
            if abs(y - gap_y) > gap_size // 2:
                grid.set_wall(wall_x, y)

    return grid


# =============================================================================
# PATH RESULT
# =============================================================================

@dataclass
class PathResult:
    """Result of a pathfinding algorithm."""
    path: list                          # List of (x, y) tuples
    cost: float                         # Total path cost
    nodes_explored: int                 # How many nodes were expanded
    frontier_max_size: int = 0          # Peak size of the open set
    time_seconds: float = 0.0           # Wall-clock time
    algorithm: str = ""                 # Algorithm name
    optimal: bool = True                # Whether the path is guaranteed optimal
    exploration_order: list = field(default_factory=list)  # For visualization

    @property
    def found(self):
        return len(self.path) > 0

    @property
    def path_length(self):
        return len(self.path)

    def summary_str(self):
        if not self.found:
            return f"    {self.algorithm}: No path found ({self.nodes_explored} nodes explored)"
        return (f"    {self.algorithm}: cost={self.cost:.2f}, "
                f"path_len={self.path_length}, "
                f"explored={self.nodes_explored}, "
                f"max_frontier={self.frontier_max_size}, "
                f"time={self.time_seconds*1000:.2f}ms")


# =============================================================================
# HEURISTICS
# =============================================================================

def manhattan_distance(x1, y1, x2, y2):
    """Manhattan distance heuristic (admissible for 4-connected grids)."""
    return abs(x1 - x2) + abs(y1 - y2)


def euclidean_distance(x1, y1, x2, y2):
    """Euclidean distance heuristic (admissible, tighter than Manhattan for 8-connected)."""
    return math.sqrt((x1 - x2) ** 2 + (y1 - y2) ** 2)


def chebyshev_distance(x1, y1, x2, y2):
    """Chebyshev distance (admissible for 8-connected grids with uniform cost)."""
    return max(abs(x1 - x2), abs(y1 - y2))


def octile_distance(x1, y1, x2, y2):
    """
    Octile distance — the optimal heuristic for 8-connected uniform grids.

    It's the exact cost of the shortest path on an empty grid:
    move diagonally min(dx,dy) times, then straight |dx-dy| times.
    """
    dx = abs(x1 - x2)
    dy = abs(y1 - y2)
    return max(dx, dy) + (SQRT2 - 1) * min(dx, dy)


def zero_heuristic(x1, y1, x2, y2):
    """Zero heuristic — turns A* into Dijkstra."""
    return 0


# =============================================================================
# VISUALIZATION
# =============================================================================

def visualize_grid(grid, start=None, goal=None, path=None,
                   visited=None, frontier=None, current=None,
                   max_display_width=72, max_display_height=40,
                   indent=4):
    """
    Render a grid as ASCII art.

    Priority: current > path > frontier > visited > start/goal > walls > empty
    """
    # Downsample if grid is too large
    x_step = max(1, grid.width // max_display_width)
    y_step = max(1, grid.height // max_display_height)
    display_w = min(grid.width, max_display_width)
    display_h = min(grid.height, max_display_height)

    # Convert sets for fast lookup
    path_set = set(path) if path else set()
    visited_set = set(visited) if visited else set()
    frontier_set = set(frontier) if frontier else set()
    current_set = set(current) if current else set()

    prefix = " " * indent
    lines = []

    for dy in range(display_h):
        y = dy * y_step
        row = []
        for dx in range(display_w):
            x = dx * x_step
            pos = (x, y)

            if current_set and pos in current_set:
                row.append(VIZ_CURRENT)
            elif start and pos == start:
                row.append(VIZ_START)
            elif goal and pos == goal:
                row.append(VIZ_GOAL)
            elif pos in path_set:
                row.append(VIZ_PATH)
            elif pos in frontier_set:
                row.append(VIZ_FRONTIER)
            elif pos in visited_set:
                row.append(VIZ_VISITED)
            elif not grid.is_passable(x, y):
                row.append(VIZ_WALL)
            else:
                row.append(VIZ_EMPTY)

        lines.append(prefix + "".join(row))

    return "\n".join(lines)


def visualize_path_on_grid(grid, result, start, goal, indent=4):
    """Render a pathfinding result on the grid."""
    return visualize_grid(
        grid, start=start, goal=goal,
        path=result.path if result.found else None,
        visited=result.exploration_order if result.exploration_order else None,
        indent=indent
    )


def format_comparison_table(results, include_header=True):
    """Format a list of PathResults as a comparison table."""
    lines = []

    if include_header:
        header = (f"    {'Algorithm':<30} {'Cost':>8} {'Path':>6} "
                  f"{'Explored':>10} {'Frontier':>10} {'Time':>10}")
        lines.append(header)
        lines.append(f"    {'─'*30} {'─'*8} {'─'*6} {'─'*10} {'─'*10} {'─'*10}")

    for r in results:
        if not r.found:
            lines.append(f"    {r.algorithm:<30} {'N/A':>8} {'N/A':>6} "
                         f"{r.nodes_explored:>10,} {'N/A':>10} "
                         f"{r.time_seconds*1000:>9.2f}ms")
        else:
            lines.append(f"    {r.algorithm:<30} {r.cost:>8.2f} {r.path_length:>6} "
                         f"{r.nodes_explored:>10,} {r.frontier_max_size:>10,} "
                         f"{r.time_seconds*1000:>9.2f}ms")

    return "\n".join(lines)


def print_path_trace(path, max_steps=20):
    """Print the first N steps of a path."""
    if not path:
        print("    (no path)")
        return

    shown = path[:max_steps]
    parts = [f"({x},{y})" for x, y in shown]
    result = " → ".join(parts)
    if len(path) > max_steps:
        result += f" → ... ({len(path)} total)"
    print(f"    {result}")


# =============================================================================
# VALIDATION
# =============================================================================

def validate_path(grid, path, start, goal, allow_diagonal=False):
    """
    Validate that a path is legal:
    - Starts at start, ends at goal
    - Every step is to an adjacent, passable cell
    - Returns (is_valid, error_message, computed_cost)
    """
    if not path:
        return False, "Empty path", 0.0

    if path[0] != start:
        return False, f"Path starts at {path[0]}, expected {start}", 0.0

    if path[-1] != goal:
        return False, f"Path ends at {path[-1]}, expected {goal}", 0.0

    total_cost = 0.0
    for i in range(len(path) - 1):
        x1, y1 = path[i]
        x2, y2 = path[i + 1]

        dx, dy = x2 - x1, y2 - y1

        # Check adjacency
        if allow_diagonal:
            if abs(dx) > 1 or abs(dy) > 1:
                return False, f"Step {i}: {path[i]} → {path[i+1]} is not adjacent", total_cost
        else:
            if abs(dx) + abs(dy) != 1:
                return False, f"Step {i}: {path[i]} → {path[i+1]} is not cardinal-adjacent", total_cost

        # Check passability
        if not grid.is_passable(x2, y2):
            return False, f"Step {i}: {path[i+1]} is a wall", total_cost

        # Add cost
        if dx != 0 and dy != 0:
            total_cost += grid.cost(x2, y2) * SQRT2
        else:
            total_cost += grid.cost(x2, y2)

    return True, "Valid", total_cost


def compute_path_cost(grid, path, allow_diagonal=False):
    """Compute the total cost of traversing a path."""
    if not path or len(path) < 2:
        return 0.0

    total = 0.0
    for i in range(len(path) - 1):
        x1, y1 = path[i]
        x2, y2 = path[i + 1]
        dx, dy = x2 - x1, y2 - y1
        if dx != 0 and dy != 0:
            total += grid.cost(x2, y2) * SQRT2
        else:
            total += grid.cost(x2, y2)
    return total


# =============================================================================
# TIMING HELPER
# =============================================================================

class Timer:
    """Context manager for timing code blocks."""
    def __init__(self):
        self.elapsed = 0.0

    def __enter__(self):
        self._start = time.perf_counter()
        return self

    def __exit__(self, *args):
        self.elapsed = time.perf_counter() - self._start


# =============================================================================
# DEMONSTRATION MAP
# =============================================================================

def make_demonstration_grid():
    """
    Create the standard demonstration grid used across all scripts.

    30×20 grid with a compelling mix of open space, walls, and corridors.
    The same grid appears in every script so results are directly comparable.
    """
    grid = Grid(30, 20)

    # Vertical wall with two gaps
    for y in range(20):
        if y not in (5, 15):
            grid.set_wall(10, y)

    # Horizontal wall with gap
    for x in range(30):
        if x not in (5, 20):
            grid.set_wall(x, 10)

    # Small obstacle cluster
    for y in range(3, 7):
        for x in range(22, 26):
            if not (x == 24 and y == 5):
                grid.set_wall(x, y)

    # Diagonal wall
    for i in range(8):
        wx, wy = 15 + i, 2 + i
        if grid.in_bounds(wx, wy):
            grid.set_wall(wx, wy)

    start = (2, 2)
    goal = (27, 17)

    return grid, start, goal


def make_large_benchmark_grid(size=100, seed=2026):
    """
    Create a larger grid for benchmarking.

    Uses a seed for reproducibility so all algorithms are tested
    on the exact same map.
    """
    random.seed(seed)
    grid = Grid(size, size)

    # Random walls (25% density)
    for y in range(size):
        for x in range(size):
            if random.random() < 0.25:
                grid.set_wall(x, y)

    # Ensure start and goal are clear (with some buffer)
    start = (1, 1)
    goal = (size - 2, size - 2)

    for dy in range(-2, 3):
        for dx in range(-2, 3):
            sx, sy = start[0] + dx, start[1] + dy
            gx, gy = goal[0] + dx, goal[1] + dy
            if grid.in_bounds(sx, sy):
                grid.cells[sy][sx] = 1.0
            if grid.in_bounds(gx, gy):
                grid.cells[gy][gx] = 1.0

    return grid, start, goal


# =============================================================================
# SELF-TEST
# =============================================================================

if __name__ == "__main__":
    print("\n" + "█" * 72)
    print("█  GRID UTILITIES — Self-Test                                        █")
    print("█" * 72)

    # Test grid creation
    grid, start, goal = make_demonstration_grid()
    print(f"\n  Demo grid: {grid.width}×{grid.height}")
    print(f"  Walls: {grid.count_walls()}, Passable: {grid.count_passable()}")
    print(f"  Start: {start}, Goal: {goal}")
    print()
    print(visualize_grid(grid, start=start, goal=goal))

    # Test maze
    print(f"\n  Maze grid (21×21):")
    maze = make_maze_grid(21, 21, seed=42)
    print(visualize_grid(maze, start=(1, 1), goal=(19, 19)))

    # Test weighted grid
    print(f"\n  Weighted grid (20×15):")
    wgrid, names, costs = make_weighted_grid(20, 15, seed=42)
    print(f"  Terrain types: {', '.join(f'{n}(×{c})' for n, c in zip(names, costs))}")
    print(visualize_grid(wgrid, start=(1, 1), goal=(18, 13)))

    # Test bottleneck
    print(f"\n  Bottleneck grid (30×15):")
    bgrid = make_bottleneck_grid(30, 15, num_walls=3, gap_size=3, seed=42)
    print(visualize_grid(bgrid, start=(1, 7), goal=(28, 7)))

    # Test heuristics
    print(f"\n  Heuristic comparison for (0,0) → (3,4):")
    fns = [("Manhattan", manhattan_distance),
           ("Euclidean", euclidean_distance),
           ("Chebyshev", chebyshev_distance),
           ("Octile", octile_distance)]
    for name, fn in fns:
        print(f"    {name:>12}: {fn(0, 0, 3, 4):.4f}")

    print(f"\n  ✓ All utilities working.")
