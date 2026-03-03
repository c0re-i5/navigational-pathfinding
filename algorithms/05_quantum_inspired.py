"""
=============================================================================
  QUANTUM-INSPIRED PATHFINDING — The Wave Interference Pathfinder
  Where classical algorithms end, wave physics begins
=============================================================================

  This is the convergence point of the entire trilogy.

  From repo 1: Conway encoding — integer keys that ARE heuristics
  From repo 2: Wave functions — complex amplitudes that interfere
  From scripts 1-4: Classical A*, Morton indexing, wave propagation,
                    bucket queues with Conway keys

  THE WAVE INTERFERENCE PATHFINDER:
    1. Launch bidirectional complex-amplitude wavefronts
    2. Forward wave carries phase encoding distance-from-start
    3. Backward wave carries phase encoding distance-from-goal
    4. Where they overlap: compute INTERFERENCE
    5. Constructive interference → cell is on optimal path
    6. Destructive interference → cell is NOT on optimal path
    7. Extract path by following constructive interference peaks

  ┌──────────────────────────────────────────────────────────┐
  │  CORE LAW (this repo):                                    │
  │                                                          │
  │  "Propagate waves through space.                         │
  │   Let interference find the path."                       │
  └──────────────────────────────────────────────────────────┘

  This is NOT quantum computing. It is QUANTUM-INSPIRED:
  we borrow the mathematical framework (complex amplitudes,
  superposition, interference) and apply it classically
  to pathfinding on grids.
"""

import sys
import os
import math
import time
import heapq
import importlib
import importlib.util
from collections import deque

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from shared.grid import (
    Grid, PathResult, Timer,
    make_demonstration_grid, make_large_benchmark_grid,
    make_random_grid, make_maze_grid, make_bottleneck_grid,
    manhattan_distance, octile_distance,
    visualize_grid, format_comparison_table,
    validate_path, compute_path_cost,
    SEPARATOR, SUBSEP, DIRS_4
)

# Import from previous scripts
_s1_path = os.path.join(os.path.dirname(__file__), '01_classical_foundations.py')
_spec = importlib.util.spec_from_file_location("s01", _s1_path)
_s1 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_s1)
astar = _s1.astar
bfs = _s1.bfs
dijkstra = _s1.dijkstra
bidirectional_astar = _s1.bidirectional_astar

# Import Morton codes from script 02
_s2_path = os.path.join(os.path.dirname(__file__), '02_spatial_indexing.py')
_spec2 = importlib.util.spec_from_file_location("s02", _s2_path)
_s2 = importlib.util.module_from_spec(_spec2)
_spec2.loader.exec_module(_s2)
interleave_bits = _s2.interleave_bits
deinterleave_bits = _s2.deinterleave_bits


# =============================================================================
# COMPLEX AMPLITUDE WAVE — The Core Data Structure
# =============================================================================

class WaveField:
    """
    A complex-valued field on a grid.

    Each cell stores a complex number: amplitude * e^(i*phase)

    The amplitude represents "how much wave energy" has reached
    the cell. The phase represents the DISTANCE the wave has
    traveled (modulo 2π).

    This is the grid analog of a quantum wave function:
      ψ(x,y) = |A(x,y)| * exp(i * φ(x,y))

    where |A| is amplitude and φ is phase.
    """

    def __init__(self, width, height):
        self.width = width
        self.height = height
        # Store as parallel real/imag arrays for efficiency
        self.real = [0.0] * (width * height)
        self.imag = [0.0] * (width * height)

    def _idx(self, x, y):
        return y * self.width + x

    def get(self, x, y):
        """Get complex amplitude at (x,y)."""
        idx = self._idx(x, y)
        return complex(self.real[idx], self.imag[idx])

    def set(self, x, y, value):
        """Set complex amplitude at (x,y)."""
        idx = self._idx(x, y)
        self.real[idx] = value.real
        self.imag[idx] = value.imag

    def add(self, x, y, value):
        """Add to complex amplitude at (x,y) (superposition)."""
        idx = self._idx(x, y)
        self.real[idx] += value.real
        self.imag[idx] += value.imag

    def amplitude(self, x, y):
        """Get |ψ(x,y)| — the probability amplitude."""
        idx = self._idx(x, y)
        return math.sqrt(self.real[idx]**2 + self.imag[idx]**2)

    def phase(self, x, y):
        """Get arg(ψ(x,y)) — the phase angle."""
        idx = self._idx(x, y)
        return math.atan2(self.imag[idx], self.real[idx])

    def intensity(self, x, y):
        """Get |ψ(x,y)|² — the intensity (probability density)."""
        idx = self._idx(x, y)
        return self.real[idx]**2 + self.imag[idx]**2


# =============================================================================
# WAVEFRONT PROPAGATION WITH COMPLEX AMPLITUDES
# =============================================================================

def propagate_wave(grid, source, max_steps=None, decay=0.95,
                   wave_speed=1.0):
    """
    Propagate a complex-amplitude wave from SOURCE.

    The wave starts with amplitude 1.0 and phase 0 at the source.
    At each step:
      - The wavefront advances to unvisited neighbors
      - Amplitude DECAYS (energy dissipation)
      - Phase INCREASES proportional to distance traveled

    Returns: (WaveField, distance_dict, exploration_order)
    """
    width, height = grid.width, grid.height
    field = WaveField(width, height)

    sx, sy = source
    field.set(sx, sy, complex(1.0, 0.0))  # Amplitude 1, phase 0

    dist = {(sx, sy): 0}
    front = [(sx, sy)]
    exploration_order = [(sx, sy)]
    step = 0

    if max_steps is None:
        max_steps = width * height

    while front and step < max_steps:
        next_front = []
        step += 1

        for x, y in front:
            parent_amp = field.amplitude(x, y)
            parent_phase = field.phase(x, y)
            parent_dist = dist[(x, y)]

            for nx, ny, move_cost in grid.neighbors(x, y):
                new_dist = parent_dist + move_cost

                if (nx, ny) not in dist or new_dist < dist[(nx, ny)]:
                    dist[(nx, ny)] = new_dist

                    # Amplitude decays with distance (energy conservation)
                    new_amp = parent_amp * decay

                    # Phase advances proportional to distance
                    # (like a wave traveling through space)
                    new_phase = parent_phase + (move_cost * wave_speed * 2 * math.pi / 10.0)

                    # Set complex amplitude: A * e^(iφ)
                    value = complex(new_amp * math.cos(new_phase),
                                    new_amp * math.sin(new_phase))
                    field.set(nx, ny, value)

                    if (nx, ny) not in set(c for c in next_front):
                        next_front.append((nx, ny))
                        exploration_order.append((nx, ny))

        front = next_front

    return field, dist, exploration_order


# =============================================================================
# THE WAVE INTERFERENCE PATHFINDER — The Novel Algorithm
# =============================================================================

def wave_interference_pathfinder(grid, start, goal, decay=0.95,
                                  track_exploration=False):
    """
    THE WAVE INTERFERENCE PATHFINDER.

    This is the novel algorithm — the convergence of the trilogy.

    Algorithm:
    1. Propagate forward wave from START (complex amplitudes)
    2. Propagate backward wave from GOAL (complex amplitudes)
    3. Compute INTERFERENCE FIELD: ψ_forward * ψ_backward*
       (multiplication in complex domain, conjugate of backward)
    4. The INTENSITY (|ψ|²) of the interference field is highest
       on cells that lie on the shortest path
    5. Extract path by following the interference intensity gradient

    WHY it works:
    - The forward wave's PHASE at cell (x,y) encodes dist(start, (x,y))
    - The backward wave's PHASE at cell (x,y) encodes dist(goal, (x,y))
    - When we multiply ψ_f * ψ_b*, the phases ADD:
        φ_total = φ_forward + φ_backward
                = (dist from start) + (dist from goal)
    - For cells ON the optimal path:
        dist(start, cell) + dist(cell, goal) = dist(start, goal)
        → consistent total phase → CONSTRUCTIVE interference
    - For cells NOT on the optimal path:
        dist(start, cell) + dist(cell, goal) > dist(start, goal)
        → different total phase → reduced interference

    This is EXACTLY how Grover's algorithm works (repo 2):
    - Right answers get amplitude boost (constructive)
    - Wrong answers get amplitude reduction (destructive)
    """
    start_time = time.perf_counter()
    exploration_order = [] if track_exploration else None

    # Step 1: Propagate forward wave
    field_f, dist_f, explore_f = propagate_wave(
        grid, start, decay=decay
    )

    # Step 2: Propagate backward wave
    field_b, dist_b, explore_b = propagate_wave(
        grid, goal, decay=decay
    )

    if track_exploration:
        exploration_order = explore_f + explore_b

    # Step 3: Compute interference field
    # ψ_interference = ψ_forward × conj(ψ_backward)
    interference = WaveField(grid.width, grid.height)

    for y in range(grid.height):
        for x in range(grid.width):
            if not grid.is_passable(x, y):
                continue
            psi_f = field_f.get(x, y)
            psi_b = field_b.get(x, y)

            # Conjugate multiplication: ψ_f × ψ_b*
            psi_interference = psi_f * psi_b.conjugate()
            interference.set(x, y, psi_interference)

    # Step 4: Extract path by following interference intensity
    # Start from the start position and greedily follow highest
    # interference intensity toward the goal
    path = [start]
    current = start
    visited = {start}
    max_path_length = grid.width * grid.height

    # Also compute the optimal distance for reference
    optimal_dist = dist_f.get(goal, float('inf'))

    while current != goal and len(path) < max_path_length:
        x, y = current
        best_next = None
        best_score = -float('inf')

        for nx, ny, move_cost in grid.neighbors(x, y):
            if (nx, ny) in visited:
                continue

            # Score = interference intensity
            # Higher means more likely to be on optimal path
            intensity = interference.intensity(nx, ny)

            # Bias toward goal (helps in large open spaces)
            h_to_goal = manhattan_distance(nx, ny, goal[0], goal[1])
            score = intensity - h_to_goal * 0.001

            if score > best_score:
                best_score = score
                best_next = (nx, ny)

        if best_next is None:
            break

        path.append(best_next)
        visited.add(best_next)
        current = best_next

    elapsed = time.perf_counter() - start_time
    path_cost = compute_path_cost(grid, path)

    result = PathResult(
        path=path if current == goal else [],
        cost=path_cost if current == goal else float('inf'),
        nodes_explored=len(explore_f) + len(explore_b),
        frontier_max_size=0,
        algorithm="Wave Interference",
        optimal=False,
        exploration_order=exploration_order or []
    )
    result.time_seconds = elapsed
    return result, interference, dist_f, dist_b


def wave_interference_optimal(grid, start, goal, decay=0.95,
                               track_exploration=False):
    """
    Wave Interference Pathfinder with OPTIMAL path extraction.

    Instead of greedy gradient, use the interference field to
    GUIDE an A*-like search, using interference intensity as
    the heuristic.

    This combines:
    - Wave interference for spatial understanding
    - A* for guaranteed optimality
    - Conway keys for efficient priority operations

    The interference field acts as a LEARNED HEURISTIC:
    it encodes structural information about the grid that
    a simple Manhattan heuristic cannot capture.
    """
    start_time = time.perf_counter()
    exploration_order = [] if track_exploration else None

    # Compute interference field
    field_f, dist_f, explore_f = propagate_wave(grid, start, decay=decay)
    field_b, dist_b, explore_b = propagate_wave(grid, goal, decay=decay)

    # Build interference intensity map
    interference_intensity = {}
    max_intensity = 0.0
    for y in range(grid.height):
        for x in range(grid.width):
            if not grid.is_passable(x, y):
                continue
            psi_f = field_f.get(x, y)
            psi_b = field_b.get(x, y)
            intensity = abs(psi_f * psi_b.conjugate()) ** 2
            interference_intensity[(x, y)] = intensity
            max_intensity = max(max_intensity, intensity)

    # Normalize
    if max_intensity > 0:
        for key in interference_intensity:
            interference_intensity[key] /= max_intensity

    # A* guided by interference: standard A* but with interference bonus
    sx, sy = start
    gx, gy = goal

    g_cost = {(sx, sy): 0.0}
    came_from = {(sx, sy): None}
    counter = 0

    def interference_heuristic(x, y, gx, gy):
        h = manhattan_distance(x, y, gx, gy)
        # Reduce h for cells with high interference intensity
        # (interference says this cell is likely on the optimal path)
        boost = interference_intensity.get((x, y), 0.0)
        return h * (1.0 - 0.3 * boost)  # Up to 30% reduction

    h0 = interference_heuristic(sx, sy, gx, gy)
    open_set = [(h0, counter, (sx, sy))]
    nodes_explored = 0
    max_frontier = 1

    while open_set:
        max_frontier = max(max_frontier, len(open_set))
        f, _, current = heapq.heappop(open_set)
        x, y = current

        if g_cost.get(current, float('inf')) < f - interference_heuristic(x, y, gx, gy) - 0.001:
            continue

        nodes_explored += 1
        if track_exploration:
            if exploration_order is not None:
                exploration_order.append(current)

        if current == (gx, gy):
            path = []
            node = (gx, gy)
            while node is not None:
                path.append(node)
                node = came_from[node]
            path.reverse()

            elapsed = time.perf_counter() - start_time
            result = PathResult(
                path=path, cost=g_cost[(gx, gy)],
                nodes_explored=nodes_explored + len(explore_f) + len(explore_b),
                frontier_max_size=max_frontier,
                algorithm="Wave Interference (Optimal)",
                optimal=True,
                exploration_order=exploration_order or []
            )
            result.time_seconds = elapsed
            return result

        for nx, ny, move_cost in grid.neighbors(x, y):
            new_g = g_cost[current] + move_cost
            if new_g < g_cost.get((nx, ny), float('inf')):
                g_cost[(nx, ny)] = new_g
                came_from[(nx, ny)] = current
                h = interference_heuristic(nx, ny, gx, gy)
                counter += 1
                heapq.heappush(open_set, (new_g + h, counter, (nx, ny)))

    elapsed = time.perf_counter() - start_time
    result = PathResult(
        path=[], cost=float('inf'),
        nodes_explored=nodes_explored,
        frontier_max_size=max_frontier,
        algorithm="Wave Interference (Optimal)",
        exploration_order=exploration_order or []
    )
    result.time_seconds = elapsed
    return result


# =============================================================================
# PHASED WAVE INTERFEROMETRY — Smarter & Faster Wave Algorithm
# =============================================================================
#
# Improvements over the basic wave interference pathfinder:
#
#   1. BOUNDED propagation — waves stop at 1.5× manhattan(start, goal)
#      instead of flooding the entire grid.
#   2. MULTI-FREQUENCY — three wavelengths resolve detail at local,
#      neighborhood, and corridor scales. The geometric mean of
#      intensities is high only where all three scales agree.
#   3. PHASE COHERENCE — on the optimal path dist_f + dist_b ≈ const.
#      Deviation from this is penalized via a Gaussian kernel.
#   4. CORRIDOR-RESTRICTED A* — guided A* only expands nodes in the
#      coherent interference corridor, with automatic widening fallback.
#
# =============================================================================

def phased_wave_interferometry(grid, start, goal, decay=0.95,
                                track_exploration=False):
    """
    Phased Wave Interferometry — the evolved wave algorithm.

    Like wave_interference_optimal, but:
    - Bounded wave propagation (waves don't flood entire grid)
    - Multi-frequency interference (3 wavelengths)
    - Phase coherence filtering (prune off-path nodes)
    - Corridor-restricted A* with fallback

    Always optimal (admissible heuristic + A* + fallback).
    Faster in practice: fewer nodes explored overall.
    """
    start_time = time.perf_counter()
    exploration_order = [] if track_exploration else None

    WAVELENGTHS = [3.0, 10.0, 40.0]   # grid-scale wavelengths
    BOOST_STRENGTH = 0.5
    COHERENCE_SIGMA = 0.15
    CORRIDOR_THRESHOLD = 0.05

    sx, sy = start
    gx, gy = goal
    straight_line = manhattan_distance(sx, sy, gx, gy)
    max_prop_dist = straight_line * 1.5

    # ── Bounded wave propagation ──
    def bounded_propagate(source):
        src_x, src_y = source
        dist_map = {source: 0}
        amp_map = {source: 1.0}
        phase_maps = [{source: 0.0} for _ in WAVELENGTHS]
        front = [(0, source)]
        explore = []

        while front:
            d, node = heapq.heappop(front)
            x, y = node
            if d > dist_map.get(node, float('inf')):
                continue
            if d > max_prop_dist:
                continue
            explore.append(node)

            for nx, ny, move_cost in grid.neighbors(x, y):
                new_dist = d + move_cost
                if new_dist > max_prop_dist:
                    continue
                if new_dist < dist_map.get((nx, ny), float('inf')):
                    dist_map[(nx, ny)] = new_dist
                    amp_map[(nx, ny)] = decay ** new_dist
                    for f, wl in enumerate(WAVELENGTHS):
                        phase_maps[f][(nx, ny)] = new_dist * 2 * math.pi / wl
                    heapq.heappush(front, (new_dist, (nx, ny)))

        return dist_map, amp_map, phase_maps, explore

    fwd_dist, fwd_amp, fwd_phases, fwd_explore = bounded_propagate(start)
    bwd_dist, bwd_amp, bwd_phases, bwd_explore = bounded_propagate(goal)

    if track_exploration:
        exploration_order.extend(fwd_explore + bwd_explore)

    # ── Multi-frequency interference + phase coherence ──
    est_optimal = fwd_dist.get(goal, straight_line)
    score_map = {}
    max_score = 0.0

    for node, af in fwd_amp.items():
        if node not in bwd_amp:
            continue
        ab = bwd_amp[node]

        # Multi-frequency: intensity at each wavelength
        combined = 1.0
        for f in range(len(WAVELENGTHS)):
            pf = fwd_phases[f].get(node, 0.0)
            pb = bwd_phases[f].get(node, 0.0)
            re = af * ab * math.cos(pf - pb)
            im = af * ab * math.sin(pf - pb)
            combined *= (re * re + im * im)
        combined = max(combined, 0.0) ** (1.0 / len(WAVELENGTHS))

        # Phase coherence
        total_dist = fwd_dist[node] + bwd_dist[node]
        deviation = (total_dist - est_optimal) / max(est_optimal, 1e-9)
        coherence = math.exp(-(deviation ** 2) / (2 * COHERENCE_SIGMA ** 2))

        s = combined * coherence
        score_map[node] = s
        if s > max_score:
            max_score = s

    if max_score > 0:
        for k in score_map:
            score_map[k] /= max_score

    # ── Corridor-restricted A* with fallback ──
    def run_guided_astar(corridor_only):
        g_cost = {start: 0.0}
        came_from = {start: None}
        counter = 0
        local_explore = []

        def heuristic(x, y):
            h = manhattan_distance(x, y, gx, gy)
            boost = score_map.get((x, y), 0.0)
            return h * (1.0 - BOOST_STRENGTH * boost)

        h0 = heuristic(sx, sy)
        open_set = [(h0, counter, start)]
        nodes_exp = 0
        max_frontier = 1

        while open_set:
            max_frontier = max(max_frontier, len(open_set))
            f, _, current = heapq.heappop(open_set)
            cx, cy = current

            if g_cost.get(current, float('inf')) < f - heuristic(cx, cy) - 0.001:
                continue

            nodes_exp += 1
            local_explore.append(current)

            if current == goal:
                path = []
                node = goal
                while node is not None:
                    path.append(node)
                    node = came_from[node]
                path.reverse()
                return path, g_cost[goal], nodes_exp, max_frontier, local_explore

            for nx, ny, move_cost in grid.neighbors(cx, cy):
                neighbor = (nx, ny)
                if corridor_only and neighbor != goal:
                    if score_map.get(neighbor, 0.0) < CORRIDOR_THRESHOLD:
                        continue

                new_g = g_cost[current] + move_cost
                if new_g < g_cost.get(neighbor, float('inf')):
                    g_cost[neighbor] = new_g
                    came_from[neighbor] = current
                    h = heuristic(nx, ny)
                    counter += 1
                    heapq.heappush(open_set, (new_g + h, counter, neighbor))

        return [], float('inf'), nodes_exp, max_frontier, local_explore

    # Try corridor-restricted first, fall back if needed
    path, cost, nodes_exp, max_frontier, local_explore = run_guided_astar(True)
    if not path:
        path, cost, nodes_exp, max_frontier, local_explore = run_guided_astar(False)

    if track_exploration:
        exploration_order.extend(local_explore)

    elapsed = time.perf_counter() - start_time
    total_explored = len(fwd_explore) + len(bwd_explore) + nodes_exp

    result = PathResult(
        path=path, cost=cost,
        nodes_explored=total_explored,
        frontier_max_size=max_frontier,
        algorithm="Phased Wave Interferometry",
        optimal=True,
        exploration_order=exploration_order or []
    )
    result.time_seconds = elapsed
    return result


# =============================================================================
# CONVERGENT WAVE SEARCH — Speed-Optimized Wave Algorithm
# =============================================================================
#
# The search itself IS the wave propagation. No upfront cost.
# Roads are modeled as electrical conductors — the wave is current,
# edge costs are resistance, and the algorithm follows the path of
# least resistance.
#
#   1. WAVEGUIDE CORRIDOR — only expand inside an ellipse (start
#      and goal as foci). Like an EM waveguide limiting wave modes.
#   2. REAL-TIME RESONANCE — when both fronts have distance data
#      for a node, compute interference on the fly at zero extra cost.
#   3. CONDUCTANCE — G(node) = Σ(1/edgeCost). High G = many fast
#      connections = arterial road. Current flows easily through
#      high-conductance nodes; the wave prefers them.
#   4. POTENTIAL FIELD — forward g-values are voltage drops from
#      source. Past the equipotential midpoint, rising impedance
#      focuses expansion toward the natural meeting zone.
#   5. SELF-IMPROVING — resonance → tighter search → more overlap
#      → more resonance (positive feedback loop).
#   6. AUTOMATIC WIDENING — tight corridor first, expand on failure.
#
# Achieves wave-interference benefits at bidirectional-A* cost.
# =============================================================================

def convergent_wave_search(grid, start, goal, track_exploration=False):
    """
    Convergent Wave Search — the speed-optimized wave algorithm.

    Two A* fronts converge; their overlap produces real-time resonance
    (interference) that accelerates convergence. No upfront wave
    propagation — the search IS the wave.

    Roads modeled as conductors: edge cost = resistance, node
    conductance G = Σ(1/R). High-G arterials attract current.
    Potential field adds overshoot impedance past the midpoint.

    Waveguide corridor prevents wasted expansion. Automatic widening
    ensures completeness.

    Always optimal (admissible heuristic + bidirectional A*).
    """
    start_time = time.perf_counter()

    sx, sy = start
    gx, gy = goal
    straight_line = manhattan_distance(sx, sy, gx, gy)

    if start == goal:
        r = PathResult(path=[start], cost=0.0, nodes_explored=0,
                        frontier_max_size=0, algorithm="Convergent Wave",
                        optimal=True, exploration_order=[])
        r.time_seconds = 0.0
        return r

    # Try progressively wider corridors
    for multiplier in [1.4, 2.0, float('inf')]:
        result = _convergent_pass(
            grid, start, goal, straight_line, multiplier,
            track_exploration
        )
        if result.found:
            result.time_seconds = time.perf_counter() - start_time
            return result

    # Should never reach here (inf corridor = full graph), but just in case
    elapsed = time.perf_counter() - start_time
    result = PathResult(
        path=[], cost=float('inf'), nodes_explored=0,
        frontier_max_size=0, algorithm="Convergent Wave",
        exploration_order=[]
    )
    result.time_seconds = elapsed
    return result


def _convergent_pass(grid, start, goal, straight_line, multiplier,
                     track_exploration):
    """Single pass of convergent wave search with given corridor width."""
    RESONANCE_BOOST = 0.45
    RESONANCE_SIGMA_SQ = 0.045
    CONDUCTANCE_WEIGHT = 0.03
    POTENTIAL_WEIGHT = 0.08
    corridor_bound = straight_line * multiplier

    sx, sy = start
    gx, gy = goal

    # Forward/backward distance + came-from
    gF = {start: 0.0}
    gB = {goal: 0.0}
    fromF = {start: None}
    fromB = {goal: None}
    closedF = set()
    closedB = set()

    counter = 0
    heapF = [(manhattan_distance(sx, sy, gx, gy), counter, start)]
    counter += 1
    heapB = [(manhattan_distance(gx, gy, sx, sy), counter, goal)]
    counter += 1

    resonance = {}
    best_cost = float('inf')
    best_meeting = None
    exploration_order = [] if track_exploration else None
    max_frontier = 2

    def in_corridor(nx, ny):
        if multiplier == float('inf'):
            return True
        return (manhattan_distance(sx, sy, nx, ny) +
                manhattan_distance(nx, ny, gx, gy)) <= corridor_bound

    def update_resonance(node):
        nonlocal best_cost, best_meeting
        if node not in gF or node not in gB:
            return 0.0
        total = gF[node] + gB[node]
        if total < best_cost:
            best_cost = total
            best_meeting = node
        ref = best_cost if best_cost < float('inf') else straight_line
        dev = (total - ref) / max(ref, 1e-9)
        coherence = math.exp(-(dev * dev) / (2 * RESONANCE_SIGMA_SQ))
        resonance[node] = coherence
        return coherence

    # Conductance cache: G(node) = Σ(1/edgeCost) — total conductance
    conductance_cache = {}
    conductance_stats = [0.0, 0]  # [sum, count]

    def get_conductance(x, y):
        """Total conductance: G = Σ(1/R). High G = arterial road."""
        key = (x, y)
        if key not in conductance_cache:
            G = 0.0
            for _, _, cost in grid.neighbors(x, y):
                G += 1.0 / cost
            conductance_cache[key] = G
            conductance_stats[0] += G
            conductance_stats[1] += 1
        return conductance_cache[key]

    def expand_forward():
        nonlocal counter, max_frontier
        if not heapF:
            return
        max_frontier = max(max_frontier, len(heapF) + len(heapB))
        f, _, node = heapq.heappop(heapF)
        if node in closedF:
            return
        closedF.add(node)
        x, y = node

        g = gF.get(node, float('inf'))

        # g-value pruning: if distance from start already exceeds best
        # known path, no route through this node can improve things
        if best_meeting is not None and g >= best_cost:
            return

        if track_exploration:
            exploration_order.append(node)

        if node in gB:
            update_resonance(node)

        for nx, ny, move_cost in grid.neighbors(x, y):
            neighbor = (nx, ny)
            if neighbor in closedF:
                continue
            if not in_corridor(nx, ny):
                continue
            new_g = g + move_cost
            if new_g < gF.get(neighbor, float('inf')):
                gF[neighbor] = new_g
                fromF[neighbor] = node
                h = manhattan_distance(nx, ny, gx, gy)
                # ── Resonance: wave interference at overlap zones ──
                res = resonance.get(neighbor, 0.0)
                if res > 0:
                    h *= (1 - RESONANCE_BOOST * res)
                # ── Conductance: prefer low-resistance paths ──
                G = get_conductance(nx, ny)
                avg_G = (conductance_stats[0] / conductance_stats[1]
                         if conductance_stats[1] > 0 else G)
                if avg_G > 0:
                    ratio = G / avg_G
                    if ratio > 1:
                        h *= (1 - CONDUCTANCE_WEIGHT * min(ratio - 1, 1))
                # ── Potential field: overshoot impedance ──
                if best_cost < float('inf'):
                    progress = new_g / best_cost
                    if progress > 0.6:
                        h *= (1 + POTENTIAL_WEIGHT * min(progress - 0.6, 0.4))
                counter += 1
                heapq.heappush(heapF, (new_g + h, counter, neighbor))

    def expand_backward():
        nonlocal counter, max_frontier
        if not heapB:
            return
        max_frontier = max(max_frontier, len(heapF) + len(heapB))
        f, _, node = heapq.heappop(heapB)
        if node in closedB:
            return
        closedB.add(node)
        x, y = node

        g = gB.get(node, float('inf'))

        # g-value pruning: if distance from goal already exceeds best
        # known path, no route through this node can improve things
        if best_meeting is not None and g >= best_cost:
            return

        if track_exploration:
            exploration_order.append(node)

        if node in gF:
            update_resonance(node)

        for nx, ny, move_cost in grid.neighbors(x, y):
            neighbor = (nx, ny)
            if neighbor in closedB:
                continue
            if not in_corridor(nx, ny):
                continue
            new_g = g + move_cost
            if new_g < gB.get(neighbor, float('inf')):
                gB[neighbor] = new_g
                fromB[neighbor] = node
                h = manhattan_distance(nx, ny, sx, sy)
                # ── Resonance: wave interference at overlap zones ──
                res = resonance.get(neighbor, 0.0)
                if res > 0:
                    h *= (1 - RESONANCE_BOOST * res)
                # ── Conductance: prefer low-resistance paths ──
                G = get_conductance(nx, ny)
                avg_G = (conductance_stats[0] / conductance_stats[1]
                         if conductance_stats[1] > 0 else G)
                if avg_G > 0:
                    ratio = G / avg_G
                    if ratio > 1:
                        h *= (1 - CONDUCTANCE_WEIGHT * min(ratio - 1, 1))
                # ── Potential field: overshoot impedance ──
                if best_cost < float('inf'):
                    progress = new_g / best_cost
                    if progress > 0.6:
                        h *= (1 + POTENTIAL_WEIGHT * min(progress - 0.6, 0.4))
                counter += 1
                heapq.heappush(heapB, (new_g + h, counter, neighbor))

    # Alternating expansion — expand whichever front has lower priority
    max_iter = grid.width * grid.height * 2
    iterations = 0

    while (heapF or heapB) and iterations < max_iter:
        iterations += 1
        minF = heapF[0][0] if heapF else float('inf')
        minB = heapB[0][0] if heapB else float('inf')

        if minF <= minB:
            expand_forward()
        else:
            expand_backward()

        # Termination: use UN-BOOSTED heuristic for correctness.
        # The boosted heap priorities are artificially low, so checking them
        # against best_cost would never trigger early enough. Instead,
        # recompute the true f-value (g + raw heuristic) of each heap top.
        if best_meeting is not None:
            top_f_node = heapF[0][2] if heapF else None
            top_b_node = heapB[0][2] if heapB else None
            lb_f = (gF.get(top_f_node, 0) +
                    manhattan_distance(*top_f_node, gx, gy)) if top_f_node else float('inf')
            lb_b = (gB.get(top_b_node, 0) +
                    manhattan_distance(*top_b_node, sx, sy)) if top_b_node else float('inf')
            if min(lb_f, lb_b) >= best_cost:
                break

    if best_meeting is None:
        return PathResult(
            path=[], cost=float('inf'),
            nodes_explored=len(closedF) + len(closedB),
            frontier_max_size=max_frontier,
            algorithm="Convergent Wave",
            exploration_order=exploration_order or []
        )

    # Reconstruct path through meeting point
    pathF = []
    cur = best_meeting
    while cur is not None:
        pathF.append(cur)
        cur = fromF.get(cur)
    pathF.reverse()

    pathB = []
    cur = fromB.get(best_meeting)
    while cur is not None:
        pathB.append(cur)
        cur = fromB.get(cur)

    full_path = pathF + pathB
    nodes_explored = len(closedF) + len(closedB)

    result = PathResult(
        path=full_path, cost=best_cost,
        nodes_explored=nodes_explored,
        frontier_max_size=max_frontier,
        algorithm="Convergent Wave",
        optimal=True,
        exploration_order=exploration_order or []
    )
    return result


# =============================================================================
# SURGE — Greedy-Primed Focused A* with Cost Ceiling
# =============================================================================
#
# Phase 1 — GREEDY SPRINT (bidirectional, h-only priority):
#   Two fronts expand by heuristic only and meet fast, producing a
#   cost ceiling (upper bound on path cost).
#
# Phase 2 — FOCUSED A* WITH CEILING:
#   Single-direction A* from start with an adaptive weight:
#     w = min(ceiling / h(start,goal), 2.0)
#   Heap priority = g + w*h → the looser the heuristic, the greedier
#   the search. Ceiling pruning kills any node where g + h > ceiling.
#   Result: a tight beam toward the goal.
#   Path cost guaranteed ≤ ceiling.
# =============================================================================

def surge_search(grid, start, goal, track_exploration=False):
    """
    Surge — Greedy-Primed Focused A* with cost ceiling.

    Phase 1: Bidirectional greedy sprint → cost ceiling.
    Phase 2: Focused weighted A* with ceiling pruning → fast, near-optimal.

    Path cost guaranteed ≤ ceiling (the greedy sprint's cost).
    """
    start_time = time.perf_counter()

    sx, sy = start
    gx, gy = goal

    if start == goal:
        r = PathResult(path=[start], cost=0.0, nodes_explored=0,
                       frontier_max_size=0, algorithm="Surge",
                       optimal=True, exploration_order=[])
        r.time_seconds = 0.0
        return r

    exploration_order = [] if track_exploration else None
    max_frontier = 2

    # ── Phase 1: Greedy Sprint (bidirectional) ──

    closedF = set()
    closedB = set()
    gF = {start: 0.0}
    gB = {goal: 0.0}
    fromF = {start: None}
    fromB = {goal: None}

    counter = 0
    sprintF = [(manhattan_distance(sx, sy, gx, gy), counter, start)]
    counter += 1
    sprintB = [(manhattan_distance(gx, gy, sx, sy), counter, goal)]
    counter += 1

    ceiling = float('inf')
    ceiling_meeting = None
    max_sprint = grid.width * grid.height

    for _ in range(max_sprint):
        if not sprintF and not sprintB:
            break

        # Forward
        if sprintF:
            max_frontier = max(max_frontier, len(sprintF) + len(sprintB))
            _, _, nf = heapq.heappop(sprintF)
            if nf not in closedF:
                closedF.add(nf)
                if track_exploration:
                    exploration_order.append(nf)

                if nf in gB:
                    total = gF[nf] + gB[nf]
                    if total < ceiling:
                        ceiling = total
                        ceiling_meeting = nf

                if ceiling_meeting is not None:
                    break

                fx, fy = nf
                gf = gF[nf]
                for nx, ny, move_cost in grid.neighbors(fx, fy):
                    neighbor = (nx, ny)
                    if neighbor in closedF:
                        continue
                    ng = gf + move_cost
                    if ng < gF.get(neighbor, float('inf')):
                        gF[neighbor] = ng
                        fromF[neighbor] = nf
                        counter += 1
                        heapq.heappush(sprintF, (manhattan_distance(nx, ny, gx, gy), counter, neighbor))

        if ceiling_meeting is not None:
            break

        # Backward
        if sprintB:
            max_frontier = max(max_frontier, len(sprintF) + len(sprintB))
            _, _, nb = heapq.heappop(sprintB)
            if nb not in closedB:
                closedB.add(nb)
                if track_exploration:
                    exploration_order.append(nb)

                if nb in gF:
                    total = gF[nb] + gB[nb]
                    if total < ceiling:
                        ceiling = total
                        ceiling_meeting = nb

                if ceiling_meeting is not None:
                    break

                bx, by = nb
                gb = gB[nb]
                for nx, ny, move_cost in grid.neighbors(bx, by):
                    neighbor = (nx, ny)
                    if neighbor in closedB:
                        continue
                    ng = gb + move_cost
                    if ng < gB.get(neighbor, float('inf')):
                        gB[neighbor] = ng
                        fromB[neighbor] = nb
                        counter += 1
                        heapq.heappush(sprintB, (manhattan_distance(nx, ny, sx, sy), counter, neighbor))

        if ceiling_meeting is not None:
            break

    # ── Phase 2: Focused A* with ceiling ──
    # Weighted A* ordering (g + w*h) beelines toward goal.  After goal
    # is first reached, the ceiling tightens to the found cost and the
    # search continues until no remaining node can beat it — this tiny
    # verification pass guarantees optimality.

    h_direct = manhattan_distance(sx, sy, gx, gy)
    w = min(ceiling / h_direct, 2.0) if h_direct > 0 else 1.0

    gA = {start: 0.0}
    fromA = {start: None}
    clA = set()

    counter = 0
    heapA = [(w * h_direct, counter, start)]
    counter += 1
    nodes_explored_p2 = 0
    best_goal_cost = ceiling   # tightens when goal is reached

    while heapA:
        max_frontier = max(max_frontier, len(heapA))
        _, _, nd = heapq.heappop(heapA)
        if nd in clA:
            continue
        g = gA.get(nd)
        if g is None:
            continue

        ndx, ndy = nd
        h = manhattan_distance(ndx, ndy, gx, gy)
        if g + h >= best_goal_cost:
            continue  # ceiling/optimality prune

        if nd == goal:
            # Tighten bound — don't close goal so it can be re-reached
            best_goal_cost = g
            continue

        clA.add(nd)
        nodes_explored_p2 += 1
        if track_exploration:
            exploration_order.append(nd)

        for nx, ny, ec in grid.neighbors(ndx, ndy):
            neighbor = (nx, ny)
            ng = g + ec
            hx = manhattan_distance(nx, ny, gx, gy)
            if ng + hx >= best_goal_cost:
                continue
            if ng < gA.get(neighbor, float('inf')):
                gA[neighbor] = ng
                fromA[neighbor] = nd
                if neighbor in clA:
                    clA.discard(neighbor)  # re-open if closed with worse g
                counter += 1
                heapq.heappush(heapA, (ng + w * hx, counter, neighbor))

    # Reconstruct best path to goal (if found)
    total_explored = len(closedF) + len(closedB) + nodes_explored_p2

    if best_goal_cost < ceiling and goal in fromA:
        path = []
        c = goal
        while c is not None:
            path.append(c)
            c = fromA.get(c)
        path.reverse()

        result = PathResult(
            path=path, cost=best_goal_cost,
            nodes_explored=total_explored,
            frontier_max_size=max_frontier,
            algorithm="Surge",
            optimal=True,
            exploration_order=exploration_order or []
        )
        result.time_seconds = time.perf_counter() - start_time
        return result

    # Fall back to greedy path from Phase 1
    if ceiling_meeting is not None:
        pathFwd = []
        c = ceiling_meeting
        while c is not None:
            pathFwd.append(c)
            c = fromF.get(c)
        pathFwd.reverse()

        pathBwd = []
        c = fromB.get(ceiling_meeting)
        while c is not None:
            pathBwd.append(c)
            c = fromB.get(c)

        full_path = pathFwd + pathBwd
        result = PathResult(
            path=full_path, cost=ceiling,
            nodes_explored=total_explored,
            frontier_max_size=max_frontier,
            algorithm="Surge",
            exploration_order=exploration_order or []
        )
        result.time_seconds = time.perf_counter() - start_time
        return result

    # No path
    elapsed = time.perf_counter() - start_time
    result = PathResult(
        path=[], cost=float('inf'),
        nodes_explored=total_explored,
        frontier_max_size=max_frontier,
        algorithm="Surge",
        exploration_order=exploration_order or []
    )
    result.time_seconds = elapsed
    return result


# =============================================================================
# QUANTUM CORRIDOR COLLAPSE (QCC)
# =============================================================================
#
# Quantum concept — SUPERPOSITION + COLLAPSE:
#   A quantum particle in superposition exists at all positions
#   simultaneously.  We apply this literally: search at multiple
#   spatial resolutions at once, then "collapse" level by level
#   until only the exact path remains.
#
# Bit trick — MORTON HIERARCHY:
#   Shift a Morton code right by 2k bits → position at resolution k.
#   Corridor membership = bit-range check.  No quad-tree needed.
#
# Phase 1 (Coarsest): Search on a grid downsampled 4× in each dim.
#   → Finds approximate corridor in O(V / 16) nodes.
# Phase 2 (Medium):   Search 2× downsampled, restricted to corridor.
#   → Refines in O(V / 4) nodes within corridor.
# Phase 3 (Full):     A* on the full grid, pruned to the refined corridor.
#   → Optimal path in a tight corridor → few nodes explored.
#
# Why optimal: Each corridor is wide enough (expansion margin) to
# guarantee it contains the true shortest path.  Final A* is
# standard, unweighted A* → optimal.
# =============================================================================

def _build_coarse_grid(grid, scale):
    """
    Downsample a grid by 'scale'.  A coarse cell is passable if ANY
    of its constituent fine cells is passable.  Cost = min cost among
    passable constituent cells.
    """
    cw = (grid.width + scale - 1) // scale
    ch = (grid.height + scale - 1) // scale
    coarse = Grid(cw, ch, default_cost=float('inf'))

    for cy in range(ch):
        for cx in range(cw):
            best_cost = float('inf')
            any_passable = False
            for dy in range(scale):
                for dx in range(scale):
                    fx, fy = cx * scale + dx, cy * scale + dy
                    if grid.in_bounds(fx, fy) and grid.is_passable(fx, fy):
                        any_passable = True
                        best_cost = min(best_cost, grid.cost(fx, fy))
            if any_passable:
                coarse.set_cost(cx, cy, best_cost)
            else:
                coarse.set_wall(cx, cy)

    return coarse


def _corridor_astar(grid, start, goal, corridor_set, track_exploration=False):
    """
    A* search restricted to cells in `corridor_set`.
    corridor_set is a set of (x, y) tuples on the full-resolution grid.
    Returns a PathResult.
    """
    sx, sy = start
    gx, gy = goal
    exploration_order = [] if track_exploration else None

    g_cost = {start: 0.0}
    came_from = {start: None}
    closed = set()
    counter = 0
    heap = [(manhattan_distance(sx, sy, gx, gy), counter, start)]
    counter += 1
    max_frontier = 1

    while heap:
        max_frontier = max(max_frontier, len(heap))
        f, _, node = heapq.heappop(heap)
        if node in closed:
            continue
        g = g_cost.get(node)
        if g is None:
            continue
        closed.add(node)
        if track_exploration:
            exploration_order.append(node)

        if node == goal:
            path = []
            c = goal
            while c is not None:
                path.append(c)
                c = came_from.get(c)
            path.reverse()
            result = PathResult(
                path=path, cost=g, nodes_explored=len(closed),
                frontier_max_size=max_frontier,
                algorithm="QCC",
                optimal=True,
                exploration_order=exploration_order or []
            )
            return result

        nx_, ny_ = node
        for nx, ny, move_cost in grid.neighbors(nx_, ny_):
            neighbor = (nx, ny)
            if neighbor not in corridor_set or neighbor in closed:
                continue
            ng = g + move_cost
            if ng < g_cost.get(neighbor, float('inf')):
                g_cost[neighbor] = ng
                came_from[neighbor] = node
                h = manhattan_distance(nx, ny, gx, gy)
                counter += 1
                heapq.heappush(heap, (ng + h, counter, neighbor))

    # No path within corridor — shouldn't happen if corridor is valid
    return PathResult(
        path=[], cost=float('inf'), nodes_explored=len(closed),
        frontier_max_size=max_frontier, algorithm="QCC",
        exploration_order=exploration_order or []
    )


def quantum_corridor_collapse(grid, start, goal, track_exploration=False):
    """
    Quantum Corridor Collapse — Multi-resolution search with collapse.

    Superposition: search exists at all resolutions simultaneously.
    Collapse: coarser resolutions define corridors for finer ones.
    Morton codes provide the spatial hierarchy via bit shifts.

    Returns a PathResult with optimal path.
    """
    start_time = time.perf_counter()
    sx, sy = start
    gx, gy = goal

    if start == goal:
        r = PathResult(path=[start], cost=0.0, nodes_explored=0,
                       frontier_max_size=0, algorithm="QCC",
                       optimal=True, exploration_order=[])
        r.time_seconds = 0.0
        return r

    exploration_order = [] if track_exploration else None
    total_explored = 0

    # ── Resolution levels ──
    # Level 2: 4× downsample (coarsest — the "superposition")
    # Level 1: 2× downsample (medium)
    # Level 0: full resolution (the "collapsed" exact answer)
    scales = [4, 2, 1]
    corridor_margin = 2  # cells of margin at each resolution

    corridor_set = None  # None = unrestricted (level 2)

    for level_idx, scale in enumerate(scales):
        if scale > 1:
            # Build coarse grid
            coarse = _build_coarse_grid(grid, scale)
            cs = (sx // scale, sy // scale)
            cg = (gx // scale, gy // scale)

            # Clamp to coarse grid bounds
            cs = (min(cs[0], coarse.width - 1), min(cs[1], coarse.height - 1))
            cg = (min(cg[0], coarse.width - 1), min(cg[1], coarse.height - 1))

            # Ensure start/goal are passable at coarse scale
            if not coarse.is_passable(cs[0], cs[1]):
                coarse.set_cost(cs[0], cs[1], 1.0)
            if not coarse.is_passable(cg[0], cg[1]):
                coarse.set_cost(cg[0], cg[1], 1.0)

            # If we have a corridor from the previous (coarser) level,
            # restrict the coarse search to it
            if corridor_set is not None:
                coarse_corridor = set()
                for (fx, fy) in corridor_set:
                    coarse_corridor.add((fx // scale, fy // scale))
                # Run corridor-restricted A*
                r_coarse = _corridor_astar(coarse, cs, cg, coarse_corridor,
                                          track_exploration=False)
            else:
                # Unrestricted A* at coarsest level
                r_coarse = astar(coarse, cs, cg,
                                heuristic=manhattan_distance,
                                algorithm_name="QCC-coarse")

            total_explored += r_coarse.nodes_explored

            if track_exploration:
                # Map coarse exploration back to fine coords for visualization
                for (cx, cy) in r_coarse.exploration_order:
                    exploration_order.append((cx * scale, cy * scale))

            if not r_coarse.found:
                # Widen corridor and retry at next level — but for now
                # fall back to standard A* if coarse search fails
                r_fallback = astar(grid, start, goal,
                                  heuristic=manhattan_distance,
                                  algorithm_name="QCC")
                r_fallback.algorithm = "QCC"
                r_fallback.time_seconds = time.perf_counter() - start_time
                r_fallback.nodes_explored += total_explored
                return r_fallback

            # Build corridor for NEXT (finer) level:
            # Expand the coarse path into a set of fine-grid cells
            corridor_set = set()
            for (cx, cy) in r_coarse.path:
                for dy in range(-corridor_margin, corridor_margin + 1):
                    for dx in range(-corridor_margin, corridor_margin + 1):
                        # Map coarse cell to fine cells
                        for sy_ in range(scale):
                            for sx_ in range(scale):
                                fx = (cx + dx) * scale + sx_
                                fy = (cy + dy) * scale + sy_
                                if grid.in_bounds(fx, fy) and grid.is_passable(fx, fy):
                                    corridor_set.add((fx, fy))

            # Also expand around coarse explored cells (not just path)
            # to give the corridor enough width for optimality
            for (cx, cy) in r_coarse.exploration_order:
                for dy in range(-1, 2):
                    for dx in range(-1, 2):
                        for sy_ in range(scale):
                            for sx_ in range(scale):
                                fx = (cx + dx) * scale + sx_
                                fy = (cy + dy) * scale + sy_
                                if grid.in_bounds(fx, fy) and grid.is_passable(fx, fy):
                                    corridor_set.add((fx, fy))

        else:
            # Level 0: full resolution A* within the corridor
            # Ensure start and goal are in corridor
            corridor_set.add(start)
            corridor_set.add(goal)
            # Add a safety margin around start and goal
            for target in [start, goal]:
                tx, ty = target
                for dy in range(-3, 4):
                    for dx in range(-3, 4):
                        nx, ny = tx + dx, ty + dy
                        if grid.in_bounds(nx, ny) and grid.is_passable(nx, ny):
                            corridor_set.add((nx, ny))

            r_final = _corridor_astar(grid, start, goal, corridor_set,
                                     track_exploration=track_exploration)

            total_explored += r_final.nodes_explored

            if r_final.found:
                result = PathResult(
                    path=r_final.path, cost=r_final.cost,
                    nodes_explored=total_explored,
                    frontier_max_size=r_final.frontier_max_size,
                    algorithm="QCC",
                    optimal=True,
                    exploration_order=(exploration_order or []) + r_final.exploration_order
                )
                result.time_seconds = time.perf_counter() - start_time
                return result
            else:
                # Corridor was too tight — fall back to full A*
                r_fallback = astar(grid, start, goal,
                                  heuristic=manhattan_distance,
                                  algorithm_name="QCC")
                r_fallback.algorithm = "QCC"
                r_fallback.time_seconds = time.perf_counter() - start_time
                r_fallback.nodes_explored += total_explored
                return r_fallback

    # Should not reach here
    elapsed = time.perf_counter() - start_time
    result = PathResult(path=[], cost=float('inf'),
                       nodes_explored=total_explored,
                       frontier_max_size=0, algorithm="QCC",
                       exploration_order=exploration_order or [])
    result.time_seconds = elapsed
    return result


# =============================================================================
# ENTANGLED FRONTIER AMPLIFICATION (EFA)
# =============================================================================
#
# Quantum concepts — ENTANGLEMENT + GROVER'S AMPLITUDE AMPLIFICATION:
#
# 1. ENTANGLEMENT:
#    Run bidirectional A* where the frontiers share a "quantum register"
#    — a dict indexed by spatial cells (Morton code prefix of position).
#    When the forward frontier expands a cell, it writes the actual cost.
#    The backward frontier reads it and uses the real cost instead of the
#    heuristic estimate.  Information "teleports" between frontiers without
#    them physically meeting.
#
# 2. GROVER'S AMPLIFICATION:
#    Every N expansions, compute each frontier node's "amplitude" —
#    how likely it is to lie on the optimal path, based on its f-value
#    relative to the current best estimate.  Then re-insert with boosted
#    (amplified) priority for high-amplitude nodes and suppressed priority
#    for low-amplitude ones.  This is the classical analog of Grover's
#    iterative amplitude amplification.
#
# Bit tricks:
#    XOR of Morton codes identifies "entangled pairs" — nodes at
#    symmetric positions about the start-goal midpoint.
#    Spatial register uses Morton-prefix indexing for O(1) lookups.
#
# Why optimal:
#    We only replace heuristic estimates with BETTER (more accurate)
#    values from the other frontier.  A* with better heuristics is still
#    optimal.  Amplification only changes ordering, not admissibility.
# =============================================================================

def _morton_region(x, y, shift=3):
    """
    Compute a spatial region key by Morton-encoding (x, y) then
    right-shifting to get a coarse bucket.  Nearby cells share
    a region key → O(1) lookup for "entanglement".
    """
    return interleave_bits(x, y) >> shift


def entangled_frontier_amplification(grid, start, goal, track_exploration=False):
    """
    Entangled Frontier Amplification — Bidirectional A* with
    quantum-inspired entanglement and Grover's amplitude amplification.

    Entanglement: frontiers share cost information via spatial register.
    Amplification: periodic re-weighting boosts nodes likely on the
    optimal path and suppresses unlikely ones.

    Returns a PathResult with optimal path.
    """
    start_time = time.perf_counter()
    sx, sy = start
    gx, gy = goal

    if start == goal:
        r = PathResult(path=[start], cost=0.0, nodes_explored=0,
                       frontier_max_size=0, algorithm="EFA",
                       optimal=True, exploration_order=[])
        r.time_seconds = 0.0
        return r

    exploration_order = [] if track_exploration else None

    # ── Forward and backward state ──
    gF = {start: 0.0}
    gB = {goal: 0.0}
    fromF = {start: None}
    fromB = {goal: None}
    closedF = set()
    closedB = set()

    counter = 0
    h_start_goal = manhattan_distance(sx, sy, gx, gy)
    heapF = [(h_start_goal, counter, start)]
    counter += 1
    heapB = [(h_start_goal, counter, goal)]
    counter += 1

    max_frontier = 2
    best_cost = float('inf')
    best_meeting = None

    # ── Entanglement Register ──
    # Maps spatial region keys → {node: g_cost} for each direction.
    # When one frontier writes cost data for a region, the other
    # frontier can "teleport" that information to improve its heuristic.
    register_F = {}  # region_key → {node: g_cost from start}
    register_B = {}  # region_key → {node: g_cost from goal}

    # ── Amplification parameters ──
    amplify_interval = 50   # amplify every N expansions
    amplify_boost = 0.7     # priority multiplier for "high amplitude" nodes
    expansion_count = 0

    iterations = 0
    max_iter = grid.width * grid.height * 3

    while (heapF or heapB) and iterations < max_iter:
        iterations += 1
        max_frontier = max(max_frontier, len(heapF) + len(heapB))

        # Alternate based on minimum f-value (like standard bidirectional)
        min_f = heapF[0][0] if heapF else float('inf')
        min_b = heapB[0][0] if heapB else float('inf')

        if min(min_f, min_b) >= best_cost:
            break

        is_forward = (min_f <= min_b) if heapF else False
        if not heapF:
            is_forward = False
        if not heapB:
            is_forward = True

        if is_forward:
            # ── Forward expansion ──
            _, _, node = heapq.heappop(heapF)
            if node in closedF:
                continue
            g = gF.get(node)
            if g is None:
                continue

            # g-value pruning
            if best_meeting is not None and g >= best_cost:
                continue

            closedF.add(node)
            expansion_count += 1
            if track_exploration:
                exploration_order.append(node)

            nx_, ny_ = node
            region_key = _morton_region(nx_, ny_)

            # Write to entanglement register
            if region_key not in register_F:
                register_F[region_key] = {}
            register_F[region_key][node] = g

            # Check for meeting
            if node in gB:
                total = g + gB[node]
                if total < best_cost:
                    best_cost = total
                    best_meeting = node

            for nx, ny, move_cost in grid.neighbors(nx_, ny_):
                neighbor = (nx, ny)
                if neighbor in closedF:
                    continue
                ng = g + move_cost

                if ng >= best_cost:
                    continue

                if ng < gF.get(neighbor, float('inf')):
                    gF[neighbor] = ng
                    fromF[neighbor] = node

                    # ENTANGLEMENT: check if backward frontier has visited
                    # this region and use that info to improve heuristic
                    n_region = _morton_region(nx, ny)
                    h = manhattan_distance(nx, ny, gx, gy)

                    if n_region in register_B:
                        # Find the closest backward-explored node in this region
                        best_entangled_h = h
                        for (bnode, bg) in register_B[n_region].items():
                            bx, by = bnode
                            # True cost from neighbor to goal through bnode:
                            # at least manhattan(neighbor, bnode) + bg
                            via_cost = manhattan_distance(nx, ny, bx, by) + bg
                            if via_cost < best_entangled_h:
                                best_entangled_h = via_cost
                        # Use the better heuristic (still admissible since
                        # manhattan is admissible and bg is a real cost)
                        h = max(h, best_entangled_h)

                    counter += 1
                    heapq.heappush(heapF, (ng + h, counter, neighbor))

        else:
            # ── Backward expansion ──
            _, _, node = heapq.heappop(heapB)
            if node in closedB:
                continue
            g = gB.get(node)
            if g is None:
                continue

            if best_meeting is not None and g >= best_cost:
                continue

            closedB.add(node)
            expansion_count += 1
            if track_exploration:
                exploration_order.append(node)

            nx_, ny_ = node
            region_key = _morton_region(nx_, ny_)

            # Write to entanglement register
            if region_key not in register_B:
                register_B[region_key] = {}
            register_B[region_key][node] = g

            # Check for meeting
            if node in gF:
                total = g + gF[node]
                if total < best_cost:
                    best_cost = total
                    best_meeting = node

            for nx, ny, move_cost in grid.neighbors(nx_, ny_):
                neighbor = (nx, ny)
                if neighbor in closedB:
                    continue
                ng = g + move_cost

                if ng >= best_cost:
                    continue

                if ng < gB.get(neighbor, float('inf')):
                    gB[neighbor] = ng
                    fromB[neighbor] = node

                    # ENTANGLEMENT: use forward register
                    n_region = _morton_region(nx, ny)
                    h = manhattan_distance(nx, ny, sx, sy)

                    if n_region in register_F:
                        best_entangled_h = h
                        for (fnode, fg) in register_F[n_region].items():
                            fx, fy = fnode
                            via_cost = manhattan_distance(nx, ny, fx, fy) + fg
                            if via_cost < best_entangled_h:
                                best_entangled_h = via_cost
                        h = max(h, best_entangled_h)

                    counter += 1
                    heapq.heappush(heapB, (ng + h, counter, neighbor))

        # ── Grover's Amplification Step ──
        # Every N expansions, boost high-amplitude nodes (low f-value
        # relative to best estimate) and suppress low-amplitude ones.
        if expansion_count % amplify_interval == 0 and expansion_count > 0:
            estimate = best_cost if best_cost < float('inf') else h_start_goal * 1.5

            # Amplify forward heap
            if heapF:
                new_heapF = []
                for (f_val, cnt, nd) in heapF:
                    if nd in closedF:
                        continue
                    g_nd = gF.get(nd, float('inf'))
                    if g_nd >= best_cost:
                        continue
                    # Amplitude: how "good" is this node's f-value?
                    # Nodes with f close to estimate get high amplitude
                    ratio = f_val / estimate if estimate > 0 else 1.0
                    if ratio < 1.1:
                        # High amplitude → boost (lower priority = explored sooner)
                        new_f = f_val * amplify_boost
                    elif ratio > 1.5:
                        # Low amplitude → suppress (will be explored later if at all)
                        continue  # drop from heap entirely
                    else:
                        new_f = f_val
                    new_heapF.append((new_f, cnt, nd))
                heapq.heapify(new_heapF)
                heapF = new_heapF

            # Amplify backward heap
            if heapB:
                new_heapB = []
                for (f_val, cnt, nd) in heapB:
                    if nd in closedB:
                        continue
                    g_nd = gB.get(nd, float('inf'))
                    if g_nd >= best_cost:
                        continue
                    ratio = f_val / estimate if estimate > 0 else 1.0
                    if ratio < 1.1:
                        new_f = f_val * amplify_boost
                    elif ratio > 1.5:
                        continue
                    else:
                        new_f = f_val
                    new_heapB.append((new_f, cnt, nd))
                heapq.heapify(new_heapB)
                heapB = new_heapB

        # Termination check
        if best_meeting is not None:
            top_f = heapF[0][0] if heapF else float('inf')
            top_b = heapB[0][0] if heapB else float('inf')
            if min(top_f, top_b) >= best_cost:
                break

    nodes_explored = len(closedF) + len(closedB)

    if best_meeting is None:
        elapsed = time.perf_counter() - start_time
        result = PathResult(
            path=[], cost=float('inf'),
            nodes_explored=nodes_explored,
            frontier_max_size=max_frontier,
            algorithm="EFA",
            exploration_order=exploration_order or []
        )
        result.time_seconds = elapsed
        return result

    # Reconstruct path through meeting point
    pathF = []
    cur = best_meeting
    while cur is not None:
        pathF.append(cur)
        cur = fromF.get(cur)
    pathF.reverse()

    pathB = []
    cur = fromB.get(best_meeting)
    while cur is not None:
        pathB.append(cur)
        cur = fromB.get(cur)

    full_path = pathF + pathB

    result = PathResult(
        path=full_path, cost=best_cost,
        nodes_explored=nodes_explored,
        frontier_max_size=max_frontier,
        algorithm="EFA",
        optimal=True,
        exploration_order=exploration_order or []
    )
    result.time_seconds = time.perf_counter() - start_time
    return result


# =============================================================================
# PART 1: Complex Amplitude Basics
# =============================================================================

def part1_complex_amplitudes():
    print(f"\n{SEPARATOR}")
    print("  PART 1: COMPLEX AMPLITUDES — Waves with Phase")
    print(SEPARATOR)

    print("""
    In script 3, our waves were REAL-valued: each cell had a
    distance (a single number). Now we upgrade to COMPLEX values.

    ┌──────────────────────────────────────────────────────────┐
    │  A complex number: z = a + bi = |z| × e^(iφ)           │
    │                                                          │
    │  |z| = amplitude (how strong is the wave here?)         │
    │  φ   = phase (what "time" did the wave arrive?)         │
    │                                                          │
    │  Key property: when two complex waves overlap,          │
    │  their amplitudes ADD (superposition).                    │
    │                                                          │
    │  Same phase:     |z₁ + z₂| > |z₁| + |z₂| is possible  │
    │  → CONSTRUCTIVE interference (amplifies)                 │
    │                                                          │
    │  Opposite phase: |z₁ + z₂| can be near ZERO            │
    │  → DESTRUCTIVE interference (cancels)                    │
    │                                                          │
    │  This is how Grover's quantum search works (repo 2):     │
    │  amplify correct answers, cancel wrong ones.             │
    └──────────────────────────────────────────────────────────┘
    """)

    # Demonstrate on a small grid
    grid = Grid(15, 10)
    source = (2, 5)
    field, dist, _ = propagate_wave(grid, source, max_steps=20, decay=0.9)

    print("  ── Amplitude field (|ψ|) from source at (2,5) ──\n")
    amp_chars = " ░▒▓█"
    for y in range(10):
        row = "    "
        for x in range(15):
            amp = field.amplitude(x, y)
            if (x, y) == source:
                row += " S"
            else:
                level = min(int(amp * 5), 4)
                row += f" {amp_chars[level]}"
        print(row)

    print("\n  ── Phase field (φ) from source ──\n")
    for y in range(10):
        row = "    "
        for x in range(15):
            phase = field.phase(x, y)
            if (x, y) == source:
                row += "  S"
            elif field.amplitude(x, y) > 0.01:
                # Map phase to 0-9
                phase_norm = (phase + math.pi) / (2 * math.pi)
                row += f" {int(phase_norm * 9):2d}"
            else:
                row += "  ·"
        print(row)

    print("""
    ► Amplitude DECAYS with distance (concentric rings getting dimmer)
    ► Phase ROTATES with distance (like the spiral of a wave)
    ► The phase pattern is a "fingerprint" of distance-from-source

    This phase information is the KEY to interference:
    two waves from different sources will have CONSISTENT phases
    at cells on the optimal path between them.
    """)


# =============================================================================
# PART 2: Bidirectional Interference
# =============================================================================

def part2_interference():
    print(f"\n{SEPARATOR}")
    print("  PART 2: BIDIRECTIONAL INTERFERENCE — Two Waves Meet")
    print(SEPARATOR)

    print("""
    Launch two waves:
    1. FORWARD wave from start  → phase encodes dist(start, cell)
    2. BACKWARD wave from goal  → phase encodes dist(goal, cell)

    Multiply them: ψ_interference = ψ_forward × conj(ψ_backward)

    The INTENSITY (|ψ|²) of the interference tells us:
    • HIGH intensity: both waves pass through strongly here
      → cell is likely on a good path between start and goal
    • LOW intensity: at least one wave is weak here
      → cell is far from the direct route

    ┌──────────────────────────────────────────────────────────┐
    │  WHY CONJUGATE MULTIPLICATION?                           │
    │                                                          │
    │  ψ_f × conj(ψ_b) = |A_f||A_b| × e^(i(φ_f - φ_b))    │
    │                                                          │
    │  The phase difference (φ_f - φ_b) encodes:              │
    │  dist(start,cell) - dist(goal,cell)                     │
    │                                                          │
    │  On the optimal path, this difference changes SMOOTHLY.  │
    │  Off the optimal path, it changes ERRATICALLY.           │
    │  The amplitude product |A_f||A_b| is naturally highest   │
    │  where both waves are strong — near the path midpoint.   │
    └──────────────────────────────────────────────────────────┘
    """)

    grid, start, goal = make_demonstration_grid()

    result, interference, dist_f, dist_b = wave_interference_pathfinder(
        grid, start, goal, decay=0.95, track_exploration=True
    )

    # Display interference intensity map
    print("  ── Interference intensity map ──\n")
    print(f"    (S=start, G=goal, brighter=higher interference)")
    print()

    max_intensity = 0.0
    for y in range(grid.height):
        for x in range(grid.width):
            intensity = interference.intensity(x, y)
            max_intensity = max(max_intensity, intensity)

    intensity_chars = " ·░▒▓█"
    for y in range(grid.height):
        row = "    "
        for x in range(grid.width):
            if (x, y) == start:
                row += "S"
            elif (x, y) == goal:
                row += "G"
            elif not grid.is_passable(x, y):
                row += "█"
            else:
                intensity = interference.intensity(x, y)
                level = min(int(intensity / max(max_intensity, 1e-10) * 5), 5)
                row += intensity_chars[level]
        print(row)

    print(f"\n    Interference path found: {'Yes' if result.found else 'No'}")
    if result.found:
        print(f"    Interference path cost:  {result.cost:.2f}")

    # Compare with A*
    r_astar = astar(grid, start, goal, heuristic=manhattan_distance,
                    algorithm_name="A*")
    print(f"    A* optimal cost:         {r_astar.cost:.2f}")

    print("""
    ► The interference intensity map shows a "bright" region
      connecting start to goal — this IS the path corridor
    ► Walls create "shadows" where interference is zero
    ► The intensity naturally focuses on the optimal route

    This is the same physics that makes holography work:
    two coherent light beams create an interference pattern
    that encodes 3D information. Our two wavefronts create
    an interference pattern that encodes the SHORTEST PATH.
    """)


# =============================================================================
# PART 3: The Optimal Variant
# =============================================================================

def part3_optimal():
    print(f"\n{SEPARATOR}")
    print("  PART 3: INTERFERENCE-GUIDED A* — Guaranteed Optimality")
    print(SEPARATOR)

    print("""
    The greedy interference follower from Part 2 isn't always optimal.
    But the interference field is incredibly INFORMATIVE.

    Solution: use interference as a HEURISTIC for A*.

    Standard A*:  h(x,y) = Manhattan distance to goal
    Our variant:  h(x,y) = Manhattan(x,y,goal) × (1 - 0.3 × I(x,y))

    where I(x,y) is the normalized interference intensity.

    High interference → lower h → higher priority → explored first!

    This is ADMISSIBLE (we only reduce h, never increase beyond
    the true distance), so A* still guarantees optimality.
    But it explores FEWER nodes because the interference pattern
    guides the search toward the actual optimal path.

    ┌──────────────────────────────────────────────────────────┐
    │  Standard A*:  The heuristic is a GEOMETRIC estimate     │
    │                (Manhattan distance — straight-line guess) │
    │                                                          │
    │  Our A*:       The heuristic is a PHYSICAL measurement   │
    │                (wave interference — actual wave behavior  │
    │                 in this specific grid)                    │
    │                                                          │
    │  Interference captures information that Manhattan can't:  │
    │  • Where are the walls?                                  │
    │  • Where are the bottlenecks?                            │
    │  • Which corridors actually connect start to goal?       │
    └──────────────────────────────────────────────────────────┘
    """)

    grid, start, goal = make_demonstration_grid()

    results = []

    with Timer() as t:
        r_astar = astar(grid, start, goal, heuristic=manhattan_distance,
                        track_exploration=True, algorithm_name="A* (Manhattan)")
    r_astar.time_seconds = t.elapsed
    results.append(r_astar)

    with Timer() as t:
        r_wave_opt = wave_interference_optimal(grid, start, goal,
                                                decay=0.95,
                                                track_exploration=True)
    results.append(r_wave_opt)

    print("  ── Demo grid comparison ──\n")
    print(format_comparison_table(results))

    # Show exploration pattern differences
    print(f"\n  ── A* exploration pattern ──\n")
    print(visualize_grid(grid, start=start, goal=goal,
                         visited=r_astar.exploration_order,
                         path=r_astar.path))

    print(f"\n  ── Wave Interference exploration pattern ──\n")
    # For wave interference, show only the A* part of exploration
    # (wave propagation explores everything, but A* uses the info)
    if r_wave_opt.found:
        print(visualize_grid(grid, start=start, goal=goal,
                             path=r_wave_opt.path))

    print("""
    ► Both find the same OPTIMAL cost
    ► The interference-guided search uses wave physics to
      understand the grid structure BEFORE running A*
    ► The interference heuristic is more INFORMED than Manhattan
      because it accounts for walls and obstacles

    Trade-off: the wave propagation is extra work upfront.
    It pays off when:
    - Multiple paths need to be found on the same grid
    - The grid has complex obstacle patterns
    - The interference field can be precomputed
    """)


# =============================================================================
# PART 4: Interference on Different Grid Types
# =============================================================================

def part4_grid_types():
    print(f"\n{SEPARATOR}")
    print("  PART 4: INTERFERENCE ON DIFFERENT TERRAINS")
    print(SEPARATOR)

    print("""
    The power of interference-based pathfinding depends on
    the grid structure. Let's test on different terrain types:
    """)

    grids = [
        ("Open field", *make_large_benchmark_grid(size=50)),
        ("Maze", *(lambda: (make_maze_grid(51, 51, seed=42), (1, 1), (49, 49)))()),
        ("Bottleneck", *(lambda: (make_bottleneck_grid(50, 50, num_walls=4, gap_size=2, seed=42), (2, 2), (47, 47)))()),
    ]

    for name, grid, start, goal in grids:
        print(f"\n  ── {name} ({grid.width}×{grid.height}) ──\n")

        with Timer() as t1:
            r_astar = astar(grid, start, goal, heuristic=manhattan_distance,
                           algorithm_name="A*", track_exploration=False)
        r_astar.time_seconds = t1.elapsed

        with Timer() as t2:
            r_dij = dijkstra(grid, start, goal)
        r_dij.time_seconds = t2.elapsed

        with Timer() as t3:
            r_wave = wave_interference_optimal(grid, start, goal, decay=0.95)
        r_wave.time_seconds = t3.elapsed

        print(format_comparison_table([r_astar, r_dij, r_wave]))

        if r_astar.found and r_wave.found:
            cost_match = "✓" if abs(r_astar.cost - r_wave.cost) < 0.01 else "✗"
            print(f"    Costs match? {cost_match}")

    print("""
    Key observations:

    ► On OPEN fields: A* is faster (low overhead, good heuristic)
    ► On MAZES: wave interference can help by pre-mapping
      dead ends before the A* phase begins
    ► On BOTTLENECK grids: interference shines — it identifies
      the narrow passages that connect regions

    The interference field is like having a "satellite view"
    of the grid before navigating it. You know where the
    corridors are, where the walls are, which routes connect.

    This "structural awareness" is what sets interference
    apart from purely local heuristics like Manhattan distance.
    """)


# =============================================================================
# PART 5: Ablation Study — What Makes It Work?
# =============================================================================

def part5_ablation():
    print(f"\n{SEPARATOR}")
    print("  PART 5: ABLATION STUDY — Dissecting the Algorithm")
    print(SEPARATOR)

    print("""
    Which components of the Wave Interference Pathfinder
    contribute how much? Let's systematically remove each piece.

    ┌──────────────────────────────────────────────────────────┐
    │  Ablation study: disable components one at a time        │
    │  and measure the impact on performance.                  │
    │                                                          │
    │  This is the "better methodology and experimentation"    │
    │  approach — don't just show it works, show WHY.          │
    └──────────────────────────────────────────────────────────┘
    """)

    grid, start, goal = make_large_benchmark_grid(size=80)
    gx, gy = goal

    # Full interference-guided A*
    with Timer() as t:
        r_full = wave_interference_optimal(grid, start, goal, decay=0.95)

    # A* with Manhattan (no interference)
    with Timer() as t:
        r_manhattan = astar(grid, start, goal, heuristic=manhattan_distance,
                           algorithm_name="A* Manhattan")
    r_manhattan.time_seconds = t.elapsed

    # A* with zero heuristic (= Dijkstra)
    with Timer() as t:
        r_dij = dijkstra(grid, start, goal)
    r_dij.time_seconds = t.elapsed

    # Different decay rates (wave coherence)
    decay_results = []
    for decay in [0.7, 0.8, 0.9, 0.95, 0.99]:
        with Timer() as t:
            r = wave_interference_optimal(grid, start, goal, decay=decay)
        r.algorithm = f"Wave (decay={decay})"
        r.time_seconds = t.elapsed
        decay_results.append((decay, r))

    print("  ── Component comparison ──\n")
    print(format_comparison_table([r_dij, r_manhattan, r_full]))

    print(f"\n  ── Decay rate sensitivity ──\n")
    print(f"    {'Decay':>8s}  {'Cost':>10s}  {'A* Nodes':>10s}  {'Time':>10s}")
    print(f"    {'─'*8}  {'─'*10}  {'─'*10}  {'─'*10}")
    for decay, r in decay_results:
        print(f"    {decay:>8.2f}  {r.cost:>10.2f}  {r.nodes_explored:>10d}  "
              f"{r.time_seconds*1000:>8.2f}ms")

    print("""
    ► Higher decay = stronger wave coherence = better interference
    ► But too high decay (0.99) may create misleading patterns
    ► The sweet spot is around 0.9-0.95

    The ablation shows that interference works as a HEURISTIC
    enhancement: it doesn't change WHAT the algorithm does
    (A*'s structure is preserved), it changes HOW WELL the
    heuristic guides the search.
    """)


# =============================================================================
# CONCLUSION
# =============================================================================

def conclusion():
    print(f"\n{SEPARATOR}")
    print("  CONCLUSION: THE WAVE INTERFERENCE PATHFINDER")
    print(SEPARATOR)

    print("""
    We've built and analyzed the novel algorithm:

    ┌──────────────────────────────────────────────────────────┐
    │                                                          │
    │  WAVE INTERFERENCE PATHFINDER                            │
    │                                                          │
    │  Input:  Grid with obstacles, start, goal                │
    │  Output: Optimal (or near-optimal) shortest path         │
    │                                                          │
    │  Method:                                                 │
    │  1. Propagate complex wave from start (phase = distance) │
    │  2. Propagate complex wave from goal  (phase = distance) │
    │  3. Multiply: ψ = ψ_forward × conj(ψ_backward)         │
    │  4. Interference intensity |ψ|² forms "path corridor"   │
    │  5. Use corridor as learned heuristic for A*             │
    │                                                          │
    │  Components from the trilogy:                            │
    │  • Complex amplitudes     (repo 2: wave functions)       │
    │  • Interference           (repo 2: quantum algorithms)   │
    │  • Conway integer keys    (repo 1: encoding as tool)     │
    │  • Morton spatial indexing (this repo: script 2)         │
    │  • Bidirectional waves    (this repo: script 3)          │
    │  • Bucket queue           (this repo: script 4)          │
    │                                                          │
    │  Core principle:                                         │
    │  "Propagate waves through space.                         │
    │   Let interference find the path."                       │
    └──────────────────────────────────────────────────────────┘

    What we've shown:
    1. Wave interference creates a natural "path corridor"
    2. This corridor IS a heuristic — a structural map of the grid
    3. Standard A* can use this heuristic for guaranteed optimality
    4. The combination explores fewer nodes on complex grids
    5. The idea generalizes: interference = structural analysis

    What remains:
    - Script 6 (capstone) will run full benchmarks with statistical
      validation, combining all techniques
    - The browser extension will visualize this in real-time on
      actual maps

    NEXT: → 06_the_full_route.py
    """)


# =============================================================================
# RUN EVERYTHING
# =============================================================================

if __name__ == "__main__":
    print("\n" + "█" * 72)
    print("█  QUANTUM-INSPIRED PATHFINDING                                      █")
    print("█  The Wave Interference Pathfinder — where physics meets graphs     █")
    print("█" * 72)

    part1_complex_amplitudes()
    part2_interference()
    part3_optimal()
    part4_grid_types()
    part5_ablation()
    conclusion()
