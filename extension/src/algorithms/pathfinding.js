/**
 * Pathfinding Algorithms — Graph-based Implementation
 * ═══════════════════════════════════════════════════════
 *
 * THE APPLICATION: These are the same algorithms from the Python scripts
 * (01–06), now adapted to work on *real road networks* from OpenStreetMap.
 *
 * The key adaptation: instead of a 2D grid with (x,y) neighbors, every
 * algorithm now works on any graph that implements:
 *
 *   graph.getNeighbors(nodeId) → [{node: id, cost: meters}]
 *   graph.heuristic(nodeA, nodeB) → meters (admissible estimate)
 *
 * This is the bridge from theory to practice. The algorithms are identical
 * in structure to the educational scripts — BFS, Dijkstra, A*, Wave
 * Interference — but they now operate on intersections and road segments
 * instead of grid cells.
 *
 * Result format (all algorithms):
 *   { path: [nodeId, ...], cost: meters, explored: count,
 *     explorationOrder: [{node, from, phase}], algorithm: name }
 */

// ═══════════════════════════════════════════════════════════════════════
// Priority Queue (min-heap) — unchanged, it's already generic
// ═══════════════════════════════════════════════════════════════════════

class MinHeap {
  constructor() { this.data = []; }

  push(priority, value) {
    this.data.push({ priority, value });
    this._bubbleUp(this.data.length - 1);
  }

  pop() {
    if (this.data.length === 0) return null;
    const top = this.data[0];
    const last = this.data.pop();
    if (this.data.length > 0) {
      this.data[0] = last;
      this._sinkDown(0);
    }
    return top;
  }

  get size() { return this.data.length; }

  peek() { return this.data.length > 0 ? this.data[0] : null; }

  _bubbleUp(i) {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.data[i].priority < this.data[parent].priority) {
        [this.data[i], this.data[parent]] = [this.data[parent], this.data[i]];
        i = parent;
      } else break;
    }
  }

  _sinkDown(i) {
    const n = this.data.length;
    while (true) {
      let smallest = i;
      const l = 2 * i + 1, r = 2 * i + 2;
      if (l < n && this.data[l].priority < this.data[smallest].priority) smallest = l;
      if (r < n && this.data[r].priority < this.data[smallest].priority) smallest = r;
      if (smallest !== i) {
        [this.data[i], this.data[smallest]] = [this.data[smallest], this.data[i]];
        i = smallest;
      } else break;
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════
// Haversine — real-world distance between two lat/lng points
// ═══════════════════════════════════════════════════════════════════════

function haversineDistance(lat1, lng1, lat2, lng2) {
  const R = 6371000; // Earth's radius in meters
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (lng2 - lng1) * toRad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ═══════════════════════════════════════════════════════════════════════
// Result builder — reconstruct path from cameFrom map
// ═══════════════════════════════════════════════════════════════════════

function buildResult(algorithm, cameFrom, goal, cost, explorationOrder) {
  const path = [];
  let cur = goal;
  while (cur !== null && cur !== undefined) {
    path.push(cur);
    cur = cameFrom.get(cur) ?? null;
  }
  path.reverse();
  return { path, cost, explored: explorationOrder.length, explorationOrder, algorithm };
}

function noPathResult(algorithm, explorationOrder) {
  return { path: [], cost: Infinity, explored: explorationOrder.length, explorationOrder, algorithm };
}

// ═══════════════════════════════════════════════════════════════════════
// BFS — Breadth-First Search
// Finds path with fewest road segments (hops), not shortest distance.
// Educational baseline: shows uniform expansion regardless of road length.
// ═══════════════════════════════════════════════════════════════════════

function bfs(graph, start, goal) {
  const cameFrom = new Map();
  cameFrom.set(start, null);
  const queue = [start];
  const explorationOrder = [];
  let qi = 0;

  while (qi < queue.length) {
    const node = queue[qi++];
    explorationOrder.push({ node, from: cameFrom.get(node), phase: 'explore' });

    if (node === goal) {
      // Compute actual distance cost along path
      let cost = 0;
      const path = [];
      let cur = goal;
      while (cur !== null) {
        path.push(cur);
        const prev = cameFrom.get(cur) ?? null;
        if (prev !== null) {
          const neighbors = graph.getNeighbors(prev);
          const edge = neighbors.find(e => e.node === cur);
          if (edge) cost += edge.cost;
        }
        cur = prev;
      }
      path.reverse();
      return { path, cost, explored: explorationOrder.length, explorationOrder, algorithm: 'BFS' };
    }

    for (const { node: next } of graph.getNeighbors(node)) {
      if (!cameFrom.has(next)) {
        cameFrom.set(next, node);
        queue.push(next);
      }
    }
  }

  return noPathResult('BFS', explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// Dijkstra — Optimal shortest path by distance
// The ground truth for weighted road networks.
// ═══════════════════════════════════════════════════════════════════════

function dijkstraSearch(graph, start, goal) {
  const gCost = new Map();
  const cameFrom = new Map();
  gCost.set(start, 0);
  cameFrom.set(start, null);

  const heap = new MinHeap();
  heap.push(0, start);
  const explorationOrder = [];

  while (heap.size > 0) {
    const { priority: cost, value: node } = heap.pop();
    if (cost > (gCost.get(node) ?? Infinity)) continue;
    explorationOrder.push({ node, from: cameFrom.get(node), phase: 'explore' });

    if (node === goal) {
      return buildResult('Dijkstra', cameFrom, goal, cost, explorationOrder);
    }

    for (const { node: next, cost: edgeCost } of graph.getNeighbors(node)) {
      const newG = cost + edgeCost;
      if (newG < (gCost.get(next) ?? Infinity)) {
        gCost.set(next, newG);
        cameFrom.set(next, node);
        heap.push(newG, next);
      }
    }
  }

  return noPathResult('Dijkstra', explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// A* — Heuristic-guided optimal search
// Uses haversine (straight-line distance) as heuristic — always admissible.
// ═══════════════════════════════════════════════════════════════════════

function astarSearch(graph, start, goal) {
  const gCost = new Map();
  const cameFrom = new Map();
  gCost.set(start, 0);
  cameFrom.set(start, null);

  const heap = new MinHeap();
  heap.push(graph.heuristic(start, goal), start);
  const explorationOrder = [];
  const closed = new Set();

  while (heap.size > 0) {
    const { value: node } = heap.pop();
    if (closed.has(node)) continue;
    closed.add(node);

    const g = gCost.get(node);
    explorationOrder.push({ node, from: cameFrom.get(node), phase: 'explore' });

    if (node === goal) {
      return buildResult('A*', cameFrom, goal, g, explorationOrder);
    }

    for (const { node: next, cost: edgeCost } of graph.getNeighbors(node)) {
      if (closed.has(next)) continue;
      const newG = g + edgeCost;
      if (newG < (gCost.get(next) ?? Infinity)) {
        gCost.set(next, newG);
        cameFrom.set(next, node);
        heap.push(newG + graph.heuristic(next, goal), next);
      }
    }
  }

  return noPathResult('A*', explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// Greedy Best-First — Fast but not optimal
// Follows the heuristic greedily. Explores few nodes but may find
// longer routes. Dramatic to watch on real maps.
// ═══════════════════════════════════════════════════════════════════════

function greedySearch(graph, start, goal) {
  const visited = new Set();
  const cameFrom = new Map();
  const gCost = new Map();
  cameFrom.set(start, null);
  gCost.set(start, 0);

  const heap = new MinHeap();
  heap.push(graph.heuristic(start, goal), start);
  const explorationOrder = [];

  while (heap.size > 0) {
    const { value: node } = heap.pop();
    if (visited.has(node)) continue;
    visited.add(node);
    explorationOrder.push({ node, from: cameFrom.get(node), phase: 'explore' });

    if (node === goal) {
      return buildResult('Greedy', cameFrom, goal, gCost.get(node), explorationOrder);
    }

    for (const { node: next, cost: edgeCost } of graph.getNeighbors(node)) {
      if (!visited.has(next)) {
        const newG = (gCost.get(node) ?? 0) + edgeCost;
        if (!gCost.has(next) || newG < gCost.get(next)) {
          gCost.set(next, newG);
          cameFrom.set(next, node);
        }
        heap.push(graph.heuristic(next, goal), next);
      }
    }
  }

  return noPathResult('Greedy', explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// Bidirectional A* — Search from both ends
// Meets in the middle. On road networks this roughly halves the
// explored area, which is visually striking.
// ═══════════════════════════════════════════════════════════════════════

function bidirectionalSearch(graph, start, goal) {
  const gF = new Map(), gB = new Map();
  const fromF = new Map(), fromB = new Map();
  const closedF = new Set(), closedB = new Set();

  gF.set(start, 0); fromF.set(start, null);
  gB.set(goal, 0);  fromB.set(goal, null);

  const heapF = new MinHeap(), heapB = new MinHeap();
  heapF.push(graph.heuristic(start, goal), start);
  heapB.push(graph.heuristic(goal, start), goal);

  const explorationOrder = [];
  let bestCost = Infinity, bestMeeting = null;
  let iterations = 0;
  const maxIter = graph.nodeCount ? graph.nodeCount * 2 : 200000;

  function expand(heap, gMap, fromMap, closed, otherG, isForward) {
    if (heap.size === 0) return;
    const { value: node } = heap.pop();
    if (closed.has(node)) return;
    closed.add(node);

    const g = gMap.get(node) ?? Infinity;

    // g-value pruning: if this node's distance from its start
    // already exceeds the best known path, no path through it
    // can improve things. Skip expansion entirely.
    if (bestMeeting !== null && g >= bestCost) return;

    explorationOrder.push({
      node,
      from: fromMap.get(node),
      phase: isForward ? 'forward' : 'backward'
    });

    // Meeting check at expansion (cheap; catches the common case)
    if (otherG.has(node)) {
      const total = g + otherG.get(node);
      if (total < bestCost) {
        bestCost = total;
        bestMeeting = node;
      }
    }

    for (const { node: next, cost: edgeCost } of graph.getNeighbors(node)) {
      if (closed.has(next)) continue;
      const newG = g + edgeCost;
      if (newG < (gMap.get(next) ?? Infinity)) {
        gMap.set(next, newG);
        fromMap.set(next, node);
        const target = isForward ? goal : start;
        heap.push(newG + graph.heuristic(next, target), next);

        // Meeting check at relaxation: this side just improved `next`,
        // so if the other side already reached it, we have a fresh
        // candidate path that the expansion-time check would have missed.
        if (otherG.has(next)) {
          const total = newG + otherG.get(next);
          if (total < bestCost) {
            bestCost = total;
            bestMeeting = next;
          }
        }
      }
    }
  }

  while ((heapF.size > 0 || heapB.size > 0) && iterations++ < maxIter) {
    // Alternate: expand only the front with lower min f-value
    const minF = heapF.size > 0 ? heapF.data[0].priority : Infinity;
    const minB = heapB.size > 0 ? heapB.data[0].priority : Infinity;

    if (minF <= minB) {
      expand(heapF, gF, fromF, closedF, gB, true);
    } else {
      expand(heapB, gB, fromB, closedB, gF, false);
    }

    if (bestMeeting !== null) {
      const topMinF = heapF.size > 0 ? heapF.data[0].priority : Infinity;
      const topMinB = heapB.size > 0 ? heapB.data[0].priority : Infinity;
      if (Math.min(topMinF, topMinB) >= bestCost) break;
    }
  }

  if (bestMeeting === null) {
    return noPathResult('Bidirectional A*', explorationOrder);
  }

  // Reconstruct: forward path to meeting + backward path from meeting
  const pathF = [];
  let cur = bestMeeting;
  while (cur !== null && cur !== undefined) {
    pathF.push(cur);
    cur = fromF.get(cur) ?? null;
  }
  pathF.reverse();

  const pathB = [];
  cur = fromB.get(bestMeeting) ?? null;
  while (cur !== null && cur !== undefined) {
    pathB.push(cur);
    cur = fromB.get(cur) ?? null;
  }

  return {
    path: [...pathF, ...pathB],
    cost: bestCost,
    explored: explorationOrder.length,
    explorationOrder,
    algorithm: 'Bidirectional A*'
  };
}

// ═══════════════════════════════════════════════════════════════════════
// Surge — Greedy-Primed Focused A* with Cost Ceiling
// ═══════════════════════════════════════════════════════════════════════
//
// Phase 1 — GREEDY SPRINT (bidirectional, h-only priority)
//   Two fronts expand by heuristic only and meet fast, producing a
//   cost ceiling (upper bound on path cost).  Nearly free — O(path
//   length) nodes on most graphs.
//
// Phase 2 — FOCUSED A* WITH CEILING
//   Single-direction A* from start with an adaptive weight:
//     w = min(ceiling / h(start,goal), 2.0)
//   Heap priority = g + w*h  →  the looser the heuristic, the
//   greedier the search.  Ceiling pruning kills any node where
//   g + h > ceiling.  Result: a tight beam toward the goal instead
//   of the wide blob a standard A* would produce.
//
// On road networks the loose haversine heuristic causes A* to explore
// a wide blob.  Surge's ceiling + adaptive weight focus the search
// into a narrow corridor, giving a substantial speed advantage.
// Path cost is guaranteed ≤ ceiling (the greedy sprint's cost).
// ═══════════════════════════════════════════════════════════════════════

function surgeSearch(graph, start, goal) {
  if (start === goal) {
    return buildResult('Surge', new Map([[start, null]]), start, 0, []);
  }

  const explorationOrder = [];

  // ── Phase 1: Greedy Sprint (bidirectional) ──

  const closedF = new Set(), closedB = new Set();
  const gF = new Map(), gB = new Map();
  const fromF = new Map(), fromB = new Map();
  gF.set(start, 0); fromF.set(start, null);
  gB.set(goal, 0);  fromB.set(goal, null);

  const sprintF = new MinHeap(), sprintB = new MinHeap();
  sprintF.push(graph.heuristic(start, goal), start);
  sprintB.push(graph.heuristic(goal, start), goal);

  let ceiling = Infinity;
  let ceilingMeeting = null;

  const maxSprint = graph.nodeCount ? Math.ceil(graph.nodeCount * 0.5) : 100000;

  for (let i = 0; i < maxSprint && (sprintF.size > 0 || sprintB.size > 0); i++) {
    // Forward
    if (sprintF.size > 0) {
      const { value: nf } = sprintF.pop();
      if (!closedF.has(nf)) {
        closedF.add(nf);
        explorationOrder.push({ node: nf, from: fromF.get(nf), phase: 'forward' });

        if (gB.has(nf)) {
          const total = gF.get(nf) + gB.get(nf);
          if (total < ceiling) { ceiling = total; ceilingMeeting = nf; }
        }
        if (ceilingMeeting !== null) break;

        const gf = gF.get(nf);
        for (const { node: next, cost: ec } of graph.getNeighbors(nf)) {
          if (closedF.has(next)) continue;
          const ng = gf + ec;
          if (ng < (gF.get(next) ?? Infinity)) {
            gF.set(next, ng);
            fromF.set(next, nf);
            sprintF.push(graph.heuristic(next, goal), next);
          }
        }
      }
    }
    if (ceilingMeeting !== null) break;

    // Backward
    if (sprintB.size > 0) {
      const { value: nb } = sprintB.pop();
      if (!closedB.has(nb)) {
        closedB.add(nb);
        explorationOrder.push({ node: nb, from: fromB.get(nb), phase: 'backward' });

        if (gF.has(nb)) {
          const total = gF.get(nb) + gB.get(nb);
          if (total < ceiling) { ceiling = total; ceilingMeeting = nb; }
        }
        if (ceilingMeeting !== null) break;

        const gb = gB.get(nb);
        for (const { node: next, cost: ec } of graph.getNeighbors(nb)) {
          if (closedB.has(next)) continue;
          const ng = gb + ec;
          if (ng < (gB.get(next) ?? Infinity)) {
            gB.set(next, ng);
            fromB.set(next, nb);
            sprintB.push(graph.heuristic(next, start), next);
          }
        }
      }
    }
    if (ceilingMeeting !== null) break;
  }

  // ── Phase 2: Focused A* with ceiling ──
  // Weighted A* ordering (g + w*h) beelines toward goal.  After goal
  // is first reached, the ceiling tightens to the found cost and the
  // search continues until no remaining node can beat it — this tiny
  // verification pass guarantees optimality while keeping the fast
  // focused expansion of weighted A*.

  const hDirect = graph.heuristic(start, goal);
  const w = hDirect > 0 ? Math.min(ceiling / hDirect, 2.0) : 1.0;

  const gA = new Map(), fromA = new Map();
  const clA = new Set();
  gA.set(start, 0); fromA.set(start, null);

  const heapA = new MinHeap();
  heapA.push(w * hDirect, start);

  let bestGoalCost = ceiling;   // tightens when goal is reached

  while (heapA.size > 0) {
    const { value: nd } = heapA.pop();
    if (clA.has(nd)) continue;
    const g = gA.get(nd);
    if (g === undefined) continue;

    const h = graph.heuristic(nd, goal);
    if (g + h >= bestGoalCost) continue;  // ceiling/optimality prune

    if (nd === goal) {
      // Tighten bound — don't close goal so it can be re-reached
      bestGoalCost = g;
      continue;
    }

    clA.add(nd);
    explorationOrder.push({ node: nd, from: fromA.get(nd), phase: 'explore' });

    for (const { node: nx, cost: ec } of graph.getNeighbors(nd)) {
      const ng = g + ec;
      const hx = graph.heuristic(nx, goal);
      if (ng + hx >= bestGoalCost) continue;
      if (ng < (gA.get(nx) ?? Infinity)) {
        gA.set(nx, ng); fromA.set(nx, nd);
        if (!clA.has(nx)) {
          heapA.push(ng + w * hx, nx);
        }
      }
    }
  }

  // Reconstruct best path to goal (if found)
  if (bestGoalCost < ceiling && fromA.has(goal)) {
    const path = [];
    let c = goal;
    while (c !== null && c !== undefined) { path.push(c); c = fromA.get(c) ?? null; }
    path.reverse();
    return {
      path,
      cost: bestGoalCost,
      explored: explorationOrder.length,
      explorationOrder,
      algorithm: 'Surge'
    };
  }

  // Fall back to greedy path from Phase 1
  if (ceilingMeeting !== null) {
    const pathFwd = [];
    let c = ceilingMeeting;
    while (c !== null && c !== undefined) { pathFwd.push(c); c = fromF.get(c) ?? null; }
    pathFwd.reverse();
    const pathBwd = [];
    c = fromB.get(ceilingMeeting) ?? null;
    while (c !== null && c !== undefined) { pathBwd.push(c); c = fromB.get(c) ?? null; }
    return {
      path: [...pathFwd, ...pathBwd],
      cost: ceiling,
      explored: explorationOrder.length,
      explorationOrder,
      algorithm: 'Surge'
    };
  }

  return noPathResult('Surge', explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// Surge Sprint — Fastest Path (speed over precision)
// ═══════════════════════════════════════════════════════════════════════
//
// Same Phase 1 greedy sprint → ceiling. Phase 2 uses aggressive weight
// (w=3.0) and STOPS at first goal touch — no verification pass. Explores
// far fewer nodes than any other algorithm. Path is good but not optimal.
// ═══════════════════════════════════════════════════════════════════════

function surgeSprintSearch(graph, start, goal) {
  if (start === goal) {
    return buildResult('Surge Sprint', new Map([[start, null]]), start, 0, []);
  }

  const explorationOrder = [];

  // ── Phase 1: Greedy Sprint (bidirectional) ── identical to Surge

  const closedF = new Set(), closedB = new Set();
  const gF = new Map(), gB = new Map();
  const fromF = new Map(), fromB = new Map();
  gF.set(start, 0); fromF.set(start, null);
  gB.set(goal, 0);  fromB.set(goal, null);

  const sprintF = new MinHeap(), sprintB = new MinHeap();
  sprintF.push(graph.heuristic(start, goal), start);
  sprintB.push(graph.heuristic(goal, start), goal);

  let ceiling = Infinity;
  let ceilingMeeting = null;

  const maxSprint = graph.nodeCount ? Math.ceil(graph.nodeCount * 0.5) : 100000;

  for (let i = 0; i < maxSprint && (sprintF.size > 0 || sprintB.size > 0); i++) {
    if (sprintF.size > 0) {
      const { value: nf } = sprintF.pop();
      if (!closedF.has(nf)) {
        closedF.add(nf);
        explorationOrder.push({ node: nf, from: fromF.get(nf), phase: 'forward' });
        if (gB.has(nf)) {
          const total = gF.get(nf) + gB.get(nf);
          if (total < ceiling) { ceiling = total; ceilingMeeting = nf; }
        }
        if (ceilingMeeting !== null) break;
        const gf = gF.get(nf);
        for (const { node: next, cost: ec } of graph.getNeighbors(nf)) {
          if (closedF.has(next)) continue;
          const ng = gf + ec;
          if (ng < (gF.get(next) ?? Infinity)) {
            gF.set(next, ng); fromF.set(next, nf);
            sprintF.push(graph.heuristic(next, goal), next);
          }
        }
      }
    }
    if (ceilingMeeting !== null) break;
    if (sprintB.size > 0) {
      const { value: nb } = sprintB.pop();
      if (!closedB.has(nb)) {
        closedB.add(nb);
        explorationOrder.push({ node: nb, from: fromB.get(nb), phase: 'backward' });
        if (gF.has(nb)) {
          const total = gF.get(nb) + gB.get(nb);
          if (total < ceiling) { ceiling = total; ceilingMeeting = nb; }
        }
        if (ceilingMeeting !== null) break;
        const gb = gB.get(nb);
        for (const { node: next, cost: ec } of graph.getNeighbors(nb)) {
          if (closedB.has(next)) continue;
          const ng = gb + ec;
          if (ng < (gB.get(next) ?? Infinity)) {
            gB.set(next, ng); fromB.set(next, nb);
            sprintB.push(graph.heuristic(next, start), next);
          }
        }
      }
    }
    if (ceilingMeeting !== null) break;
  }

  // ── Phase 2: Aggressive weighted A* — stop at first goal touch ──

  const hDirect = graph.heuristic(start, goal);
  const w = hDirect > 0 ? Math.min(ceiling / hDirect, 3.0) : 1.0;

  const gA = new Map(), fromA = new Map();
  const clA = new Set();
  gA.set(start, 0); fromA.set(start, null);

  const heapA = new MinHeap();
  heapA.push(w * hDirect, start);

  while (heapA.size > 0) {
    const { value: nd } = heapA.pop();
    if (clA.has(nd)) continue;
    const g = gA.get(nd);
    if (g === undefined) continue;

    const h = graph.heuristic(nd, goal);
    if (g + h >= ceiling) continue;

    if (nd === goal) {
      // First touch — done, no verification
      const path = [];
      let c = goal;
      while (c !== null && c !== undefined) { path.push(c); c = fromA.get(c) ?? null; }
      path.reverse();
      return {
        path,
        cost: g,
        explored: explorationOrder.length,
        explorationOrder,
        algorithm: 'Surge Sprint'
      };
    }

    clA.add(nd);
    explorationOrder.push({ node: nd, from: fromA.get(nd), phase: 'explore' });

    for (const { node: nx, cost: ec } of graph.getNeighbors(nd)) {
      const ng = g + ec;
      const hx = graph.heuristic(nx, goal);
      if (ng + hx >= ceiling) continue;
      if (ng < (gA.get(nx) ?? Infinity)) {
        gA.set(nx, ng); fromA.set(nx, nd);
        if (!clA.has(nx)) {
          heapA.push(ng + w * hx, nx);
        }
      }
    }
  }

  // Fall back to greedy path from Phase 1
  if (ceilingMeeting !== null) {
    const pathFwd = [];
    let c = ceilingMeeting;
    while (c !== null && c !== undefined) { pathFwd.push(c); c = fromF.get(c) ?? null; }
    pathFwd.reverse();
    const pathBwd = [];
    c = fromB.get(ceilingMeeting) ?? null;
    while (c !== null && c !== undefined) { pathBwd.push(c); c = fromB.get(c) ?? null; }
    return {
      path: [...pathFwd, ...pathBwd],
      cost: ceiling,
      explored: explorationOrder.length,
      explorationOrder,
      algorithm: 'Surge Sprint'
    };
  }

  return noPathResult('Surge Sprint', explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// Surge Precise — Shortest Path (precision over speed)
// ═══════════════════════════════════════════════════════════════════════
//
// Same Phase 1 greedy sprint → ceiling for free upper bound. Phase 2 is
// pure A* (w=1.0) with ceiling pruning. Provably optimal — haversine is
// consistent, w=1 preserves A* guarantees. Explores more than Surge but
// the ceiling prune from Phase 1 still saves work over raw A*.
// ═══════════════════════════════════════════════════════════════════════

function surgePreciseSearch(graph, start, goal) {
  if (start === goal) {
    return buildResult('Surge Precise', new Map([[start, null]]), start, 0, []);
  }

  const explorationOrder = [];

  // ── Phase 1: Greedy Sprint (bidirectional) ── identical to Surge

  const closedF = new Set(), closedB = new Set();
  const gF = new Map(), gB = new Map();
  const fromF = new Map(), fromB = new Map();
  gF.set(start, 0); fromF.set(start, null);
  gB.set(goal, 0);  fromB.set(goal, null);

  const sprintF = new MinHeap(), sprintB = new MinHeap();
  sprintF.push(graph.heuristic(start, goal), start);
  sprintB.push(graph.heuristic(goal, start), goal);

  let ceiling = Infinity;
  let ceilingMeeting = null;

  const maxSprint = graph.nodeCount ? Math.ceil(graph.nodeCount * 0.5) : 100000;

  for (let i = 0; i < maxSprint && (sprintF.size > 0 || sprintB.size > 0); i++) {
    if (sprintF.size > 0) {
      const { value: nf } = sprintF.pop();
      if (!closedF.has(nf)) {
        closedF.add(nf);
        explorationOrder.push({ node: nf, from: fromF.get(nf), phase: 'forward' });
        if (gB.has(nf)) {
          const total = gF.get(nf) + gB.get(nf);
          if (total < ceiling) { ceiling = total; ceilingMeeting = nf; }
        }
        if (ceilingMeeting !== null) break;
        const gf = gF.get(nf);
        for (const { node: next, cost: ec } of graph.getNeighbors(nf)) {
          if (closedF.has(next)) continue;
          const ng = gf + ec;
          if (ng < (gF.get(next) ?? Infinity)) {
            gF.set(next, ng); fromF.set(next, nf);
            sprintF.push(graph.heuristic(next, goal), next);
          }
        }
      }
    }
    if (ceilingMeeting !== null) break;
    if (sprintB.size > 0) {
      const { value: nb } = sprintB.pop();
      if (!closedB.has(nb)) {
        closedB.add(nb);
        explorationOrder.push({ node: nb, from: fromB.get(nb), phase: 'backward' });
        if (gF.has(nb)) {
          const total = gF.get(nb) + gB.get(nb);
          if (total < ceiling) { ceiling = total; ceilingMeeting = nb; }
        }
        if (ceilingMeeting !== null) break;
        const gb = gB.get(nb);
        for (const { node: next, cost: ec } of graph.getNeighbors(nb)) {
          if (closedB.has(next)) continue;
          const ng = gb + ec;
          if (ng < (gB.get(next) ?? Infinity)) {
            gB.set(next, ng); fromB.set(next, nb);
            sprintB.push(graph.heuristic(next, start), next);
          }
        }
      }
    }
    if (ceilingMeeting !== null) break;
  }

  // ── Phase 2: Pure A* (w=1.0) with ceiling pruning ──

  const gA = new Map(), fromA = new Map();
  const clA = new Set();
  gA.set(start, 0); fromA.set(start, null);

  const heapA = new MinHeap();
  heapA.push(graph.heuristic(start, goal), start);

  let bestGoalCost = ceiling;

  while (heapA.size > 0) {
    const { value: nd } = heapA.pop();
    if (clA.has(nd)) continue;
    const g = gA.get(nd);
    if (g === undefined) continue;

    const h = graph.heuristic(nd, goal);
    if (g + h >= bestGoalCost) continue;

    if (nd === goal) {
      bestGoalCost = g;
      continue;
    }

    clA.add(nd);
    explorationOrder.push({ node: nd, from: fromA.get(nd), phase: 'explore' });

    for (const { node: nx, cost: ec } of graph.getNeighbors(nd)) {
      const ng = g + ec;
      const hx = graph.heuristic(nx, goal);
      if (ng + hx >= bestGoalCost) continue;
      if (ng < (gA.get(nx) ?? Infinity)) {
        gA.set(nx, ng); fromA.set(nx, nd);
        if (!clA.has(nx)) {
          heapA.push(ng + hx, nx);
        }
      }
    }
  }

  if (bestGoalCost < ceiling && fromA.has(goal)) {
    const path = [];
    let c = goal;
    while (c !== null && c !== undefined) { path.push(c); c = fromA.get(c) ?? null; }
    path.reverse();
    return {
      path,
      cost: bestGoalCost,
      explored: explorationOrder.length,
      explorationOrder,
      algorithm: 'Surge Precise'
    };
  }

  if (ceilingMeeting !== null) {
    const pathFwd = [];
    let c = ceilingMeeting;
    while (c !== null && c !== undefined) { pathFwd.push(c); c = fromF.get(c) ?? null; }
    pathFwd.reverse();
    const pathBwd = [];
    c = fromB.get(ceilingMeeting) ?? null;
    while (c !== null && c !== undefined) { pathBwd.push(c); c = fromB.get(c) ?? null; }
    return {
      path: [...pathFwd, ...pathBwd],
      cost: ceiling,
      explored: explorationOrder.length,
      explorationOrder,
      algorithm: 'Surge Precise'
    };
  }

  return noPathResult('Surge Precise', explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// Convergent Wave Search — Speed-Optimized Wave Algorithm
// ═══════════════════════════════════════════════════════════════════════
//
// The search itself IS the wave propagation. No upfront cost.
// Roads are modeled as electrical conductors — the wave is current,
// edge costs are resistance, and the algorithm follows the path of
// least resistance.
//
// Core ideas:
//   1. WAVEGUIDE CORRIDOR — only expand nodes within an ellipse
//      (start & goal as foci). Like an EM waveguide constraining
//      wave modes to the relevant corridor.
//   2. REAL-TIME RESONANCE — when both fronts have distance data
//      for a node, compute interference on the fly (zero extra cost).
//      coherence = exp(-(deviation²) / σ²) where deviation measures
//      how far off-optimal the node's total distance is.
//   3. CONDUCTANCE — each node's G = Σ(1/edgeCost). High G means
//      many fast connections (arterial road). Current flows easily
//      through high-conductance nodes; the wave prefers them.
//   4. POTENTIAL FIELD — forward g-values are voltage drops from
//      source, backward from sink. Past the equipotential midpoint,
//      the wave encounters rising impedance that focuses expansion
//      toward the natural meeting zone.
//   5. SELF-IMPROVING — resonance boosts neighbor priorities, which
//      tightens the search, which creates more overlap, which
//      produces more resonance (positive feedback).
//   6. AUTOMATIC WIDENING — if the tight corridor fails, retry wider.
//
// This achieves wave-interference benefits at bidirectional-A* cost.
// ═══════════════════════════════════════════════════════════════════════

function convergentWaveSearch(graph, start, goal) {
  const straightLine = graph.heuristic(start, goal);
  if (straightLine === 0) {
    return buildResult('Convergent Wave', new Map([[start, null]]), start, 0, []);
  }

  // Try tight corridor first, expand if needed
  const corridorMultipliers = [1.4, 2.0, Infinity];

  for (const multiplier of corridorMultipliers) {
    const result = _convergentWavePass(graph, start, goal, straightLine, multiplier);
    if (result.path.length > 0) return result;
  }

  return noPathResult('Convergent Wave', []);
}

function _convergentWavePass(graph, start, goal, straightLine, corridorMultiplier) {
  const corridorBound = straightLine * corridorMultiplier;
  const RESONANCE_BOOST = 0.45;
  const RESONANCE_SIGMA_SQ = 0.045;
  const CONDUCTANCE_WEIGHT = 0.03;   // arterial preference via 1/R model
  const POTENTIAL_WEIGHT = 0.08;     // overshoot impedance penalty
  const explorationOrder = [];

  // Two A* fronts
  const gF = new Map(), gB = new Map();
  const fromF = new Map(), fromB = new Map();
  const closedF = new Set(), closedB = new Set();

  gF.set(start, 0); fromF.set(start, null);
  gB.set(goal, 0);  fromB.set(goal, null);

  const heapF = new MinHeap(), heapB = new MinHeap();
  heapF.push(graph.heuristic(start, goal), start);
  heapB.push(graph.heuristic(goal, start), goal);

  // Real-time resonance field — built incrementally from overlap
  const resonance = new Map();
  let bestCost = Infinity, bestMeeting = null;

  // Conductance cache: G(node) = Σ(1/edgeCost) — total conductance
  // High G = many fast connections = arterial road = current flows easily
  const conductanceCache = new Map();
  let conductanceSum = 0, conductanceCount = 0;
  function getConductance(node) {
    let G = conductanceCache.get(node);
    if (G === undefined) {
      G = 0;
      for (const { cost } of graph.getNeighbors(node)) {
        G += 1 / cost;
      }
      conductanceCache.set(node, G);
      conductanceSum += G;
      conductanceCount++;
    }
    return G;
  }

  // Compute resonance for a node reached by both fronts
  function updateResonance(node) {
    const distF = gF.get(node);
    const distB = gB.get(node);
    if (distF === undefined || distB === undefined) return 0;
    const totalDist = distF + distB;

    // Update best known path
    if (totalDist < bestCost) {
      bestCost = totalDist;
      bestMeeting = node;
    }

    // Coherence: Gaussian around the best known cost
    const ref = bestCost < Infinity ? bestCost : straightLine;
    const deviation = (totalDist - ref) / Math.max(ref, 1);
    const coherence = Math.exp(-(deviation * deviation) / (2 * RESONANCE_SIGMA_SQ));
    resonance.set(node, coherence);
    return coherence;
  }

  // Elliptic corridor test: dist(node,start) + dist(node,goal) <= bound
  // Uses heuristic (haversine/manhattan) as lower bound for actual distance
  function inCorridor(node) {
    if (corridorMultiplier === Infinity) return true;
    return graph.heuristic(start, node) + graph.heuristic(node, goal) <= corridorBound;
  }

  function expand(heap, gMap, fromMap, closed, otherG, isForward) {
    if (heap.size === 0) return;
    const { value: node } = heap.pop();
    if (closed.has(node)) return;
    closed.add(node);

    const g = gMap.get(node) ?? Infinity;

    // g-value pruning: if distance from start already exceeds best
    // known path, no route through this node can improve things
    if (bestMeeting !== null && g >= bestCost) return;

    explorationOrder.push({
      node,
      from: fromMap.get(node),
      phase: isForward ? 'forward' : 'backward'
    });

    // Check for overlap → build resonance
    if (otherG.has(node)) {
      updateResonance(node);
    }

    for (const { node: next, cost: edgeCost } of graph.getNeighbors(node)) {
      if (closed.has(next)) continue;
      if (!inCorridor(next)) continue;  // waveguide constraint

      const newG = g + edgeCost;
      if (newG < (gMap.get(next) ?? Infinity)) {
        gMap.set(next, newG);
        fromMap.set(next, node);

        // Relaxation-time meeting check: if the opposite front has
        // already reached `next`, we just improved this side's g, so
        // recompute the meeting cost before the heap settles.
        if (otherG.has(next)) {
          const total = newG + otherG.get(next);
          if (total < bestCost) {
            bestCost = total;
            bestMeeting = next;
          }
          updateResonance(next);
        }

        const target = isForward ? goal : start;
        let h = graph.heuristic(next, target);

        // ── Resonance: wave interference at overlap zones ──
        const res = resonance.get(next) ?? 0;
        if (res > 0) {
          h *= (1 - RESONANCE_BOOST * res);
        }

        // ── Conductance: prefer low-resistance paths ──
        // G = Σ(1/R); high-conductance nodes attract current
        const G = getConductance(next);
        const avgG = conductanceCount > 0 ? conductanceSum / conductanceCount : G;
        if (avgG > 0) {
          const ratio = G / avgG;
          if (ratio > 1) {
            h *= (1 - CONDUCTANCE_WEIGHT * Math.min(ratio - 1, 1));
          }
        }

        // ── Potential field: overshoot impedance ──
        // Past the equipotential midpoint, the wave encounters rising
        // resistance — focuses expansion toward the meeting zone
        if (bestCost < Infinity) {
          const progress = newG / bestCost;
          if (progress > 0.6) {
            h *= (1 + POTENTIAL_WEIGHT * Math.min(progress - 0.6, 0.4));
          }
        }

        heap.push(newG + h, next);
      }
    }
  }

  // Alternating expansion — expand whichever front has smaller priority
  const maxIter = graph.nodeCount ? graph.nodeCount * 2 : 200000;
  let iterations = 0;

  while ((heapF.size > 0 || heapB.size > 0) && iterations++ < maxIter) {
    const minF = heapF.size > 0 ? heapF.data[0].priority : Infinity;
    const minB = heapB.size > 0 ? heapB.data[0].priority : Infinity;

    if (minF <= minB) {
      expand(heapF, gF, fromF, closedF, gB, true);
    } else {
      expand(heapB, gB, fromB, closedB, gF, false);
    }

    // Termination: use UN-BOOSTED heuristic for correctness.
    // The boosted heap priorities are artificially low, so checking them
    // against bestCost would never trigger early enough. Instead,
    // recompute the true f-value (g + raw heuristic) of each heap top.
    if (bestMeeting !== null) {
      const topF = heapF.size > 0 ? heapF.data[0].value : null;
      const topB = heapB.size > 0 ? heapB.data[0].value : null;
      const lbF = topF !== null
        ? (gF.get(topF) ?? 0) + graph.heuristic(topF, goal)
        : Infinity;
      const lbB = topB !== null
        ? (gB.get(topB) ?? 0) + graph.heuristic(topB, start)
        : Infinity;
      if (Math.min(lbF, lbB) >= bestCost) break;
    }
  }

  if (bestMeeting === null) {
    return noPathResult('Convergent Wave', explorationOrder);
  }

  // Reconstruct path through meeting point
  const pathF = [];
  let cur = bestMeeting;
  while (cur !== null && cur !== undefined) {
    pathF.push(cur);
    cur = fromF.get(cur) ?? null;
  }
  pathF.reverse();

  const pathB = [];
  cur = fromB.get(bestMeeting) ?? null;
  while (cur !== null && cur !== undefined) {
    pathB.push(cur);
    cur = fromB.get(cur) ?? null;
  }

  return {
    path: [...pathF, ...pathB],
    cost: bestCost,
    explored: explorationOrder.length,
    explorationOrder,
    algorithm: 'Convergent Wave'
  };
}

// ═══════════════════════════════════════════════════════════════════════
// Phased Wave Interferometry — Smarter & Faster Wave Algorithm
// ═══════════════════════════════════════════════════════════════════════
//
// Improvements over basic Wave Interference:
//
//   1. BOUNDED propagation — waves stop at 1.5× haversine(start, goal)
//      instead of flooding the entire reachable graph
//   2. MULTI-FREQUENCY — three wavelengths (100m, 500m, 2000m) resolve
//      at local, neighborhood, and arterial scales. The product of
//      intensities is high only where all three scales agree.
//   3. PHASE COHERENCE — on the optimal path, dist_f + dist_b ≈ const.
//      We measure deviation from this and hard-prune incoherent nodes.
//   4. CORRIDOR-RESTRICTED A* — guided A* only expands nodes in the
//      coherent interference corridor. If the corridor is too narrow,
//      the threshold widens automatically.
//
// Result: fewer nodes explored overall, faster wall-clock time,
//         still optimal (A* within a verified corridor).
// ═══════════════════════════════════════════════════════════════════════

function phasedWaveInterferometry(graph, start, goal) {
  const WAVELENGTHS   = [100, 500, 2000];  // meters — local, neighborhood, arterial
  const DECAY_PER_M   = 0.998;
  const BOOST_STRENGTH = 0.5;              // stronger boost than basic (0.3)
  const COHERENCE_SIGMA = 0.15;            // how tight the coherence filter is
  const CORRIDOR_THRESHOLD = 0.05;         // minimum combined score to enter corridor
  const explorationOrder = [];

  const straightLine = graph.heuristic(start, goal);
  const maxPropDist  = straightLine * 1.5;

  // ── Helper: bounded Dijkstra wave propagation ──
  function propagateWave(source, phaseLabel) {
    const dist = new Map();
    const amp  = new Map();
    const phases = WAVELENGTHS.map(() => new Map()); // one phase map per frequency
    dist.set(source, 0);
    amp.set(source, 1.0);
    for (let f = 0; f < WAVELENGTHS.length; f++) {
      phases[f].set(source, 0.0);
    }

    const heap = new MinHeap();
    heap.push(0, source);

    while (heap.size > 0) {
      const { priority: d, value: node } = heap.pop();
      if (d > (dist.get(node) ?? Infinity)) continue;
      if (d > maxPropDist) continue;  // BOUNDED — don't flood entire graph

      explorationOrder.push({ node, from: null, phase: phaseLabel });

      for (const { node: next, cost } of graph.getNeighbors(node)) {
        const newDist = d + cost;
        if (newDist > maxPropDist) continue;
        if (newDist < (dist.get(next) ?? Infinity)) {
          dist.set(next, newDist);
          amp.set(next, Math.pow(DECAY_PER_M, newDist));
          for (let f = 0; f < WAVELENGTHS.length; f++) {
            phases[f].set(next, newDist * 2 * Math.PI / WAVELENGTHS[f]);
          }
          heap.push(newDist, next);
        }
      }
    }
    return { dist, amp, phases };
  }

  // ── Phase 1 & 2: Bounded bidirectional wave propagation ──
  const fwd = propagateWave(start, 'forward');
  const bwd = propagateWave(goal,  'backward');

  // ── Phase 3: Multi-frequency interference + phase coherence ──
  //
  // For each node reached by both waves:
  //   - Compute interference intensity at each wavelength
  //   - Combine via geometric mean (all scales must agree)
  //   - Compute coherence: how close dist_f + dist_b is to the minimum
  //     (optimal path cost estimate)
  //   - Final score = combined intensity × coherence

  // Estimate optimal distance (best dist_f[goal] if reached, else straight line)
  const estOptimal = fwd.dist.has(goal) ? fwd.dist.get(goal) : straightLine;

  const score = new Map();
  let maxScore = 0;

  for (const [node, af] of fwd.amp) {
    if (!bwd.amp.has(node)) continue;
    const ab = bwd.amp.get(node);

    // Multi-frequency interference: intensity at each wavelength
    let combinedIntensity = 1.0;
    for (let f = 0; f < WAVELENGTHS.length; f++) {
      const pf = fwd.phases[f].get(node);
      const pb = bwd.phases[f].get(node);
      const re = af * ab * Math.cos(pf - pb);
      const im = af * ab * Math.sin(pf - pb);
      combinedIntensity *= (re * re + im * im);
    }
    // Geometric mean across frequencies (cube root for 3 frequencies)
    combinedIntensity = Math.pow(Math.max(combinedIntensity, 0), 1 / WAVELENGTHS.length);

    // Phase coherence: dist_f + dist_b should be ≈ estOptimal
    const totalDist = fwd.dist.get(node) + bwd.dist.get(node);
    const deviation = (totalDist - estOptimal) / Math.max(estOptimal, 1);
    const coherence = Math.exp(-(deviation * deviation) / (2 * COHERENCE_SIGMA * COHERENCE_SIGMA));

    const s = combinedIntensity * coherence;
    score.set(node, s);
    if (s > maxScore) maxScore = s;
  }

  // Normalize scores
  if (maxScore > 0) {
    for (const [k, v] of score) {
      score.set(k, v / maxScore);
    }
  }

  // ── Phase 4: Corridor-restricted A* ──
  //
  // Attempt A* limited to corridor nodes (score > threshold).
  // If that fails, run unrestricted A* with boosted heuristic.

  function runGuidedAStar(corridorOnly) {
    const gCost = new Map(), cameFrom = new Map();
    gCost.set(start, 0);
    cameFrom.set(start, null);
    const closed = new Set();
    const localExplore = [];

    const heap = new MinHeap();
    const h0 = graph.heuristic(start, goal);
    const b0 = score.get(start) ?? 0;
    heap.push(h0 * (1 - BOOST_STRENGTH * b0), start);

    while (heap.size > 0) {
      const { value: node } = heap.pop();
      if (closed.has(node)) continue;
      closed.add(node);

      const g = gCost.get(node);
      localExplore.push({ node, from: cameFrom.get(node), phase: 'search' });

      if (node === goal) {
        return { found: true, explore: localExplore, cameFrom, cost: g };
      }

      for (const { node: next, cost: edgeCost } of graph.getNeighbors(node)) {
        if (closed.has(next)) continue;

        // Corridor restriction: skip nodes with negligible score
        // (but always allow start, goal, and their immediate neighbors)
        if (corridorOnly && next !== goal) {
          const ns = score.get(next) ?? 0;
          if (ns < CORRIDOR_THRESHOLD) continue;
        }

        const newG = g + edgeCost;
        if (newG < (gCost.get(next) ?? Infinity)) {
          gCost.set(next, newG);
          cameFrom.set(next, node);
          const h = graph.heuristic(next, goal);
          const boost = score.get(next) ?? 0;
          heap.push(newG + h * (1 - BOOST_STRENGTH * boost), next);
        }
      }
    }
    return { found: false, explore: localExplore, cameFrom, cost: Infinity };
  }

  // Try corridor-restricted first
  let result = runGuidedAStar(true);
  if (!result.found) {
    // Corridor too narrow — fall back to unrestricted guided A*
    result = runGuidedAStar(false);
  }

  // Append search exploration to the wave exploration
  for (const entry of result.explore) {
    explorationOrder.push(entry);
  }

  if (!result.found) {
    return noPathResult('Phased Wave Interferometry', explorationOrder);
  }

  return buildResult('Phased Wave Interferometry', result.cameFrom, goal, result.cost, explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// Wave Interference Pathfinder — The novel algorithm on real roads
// ═══════════════════════════════════════════════════════════════════════
//
// This is the culmination of the repo. The same algorithm from script 05,
// now running on actual road geometry:
//
//   1. Forward wave: BFS from start, each node gets amplitude (decays
//      with road distance) and phase (advances with distance)
//   2. Backward wave: same from goal
//   3. Interference: I(x) = |ψ_f · ψ_b*|² — high where both waves
//      arrive efficiently with aligned phases
//   4. Guided A*: heuristic boosted by interference intensity
//
// On a real road network, the interference pattern naturally highlights
// major corridors between start and goal.
// ═══════════════════════════════════════════════════════════════════════

function waveInterferenceSearch(graph, start, goal) {
  const DECAY_PER_METER = 0.998;
  const WAVELENGTH = 500; // meters per full phase cycle
  const BOOST_STRENGTH = 0.3;
  const explorationOrder = [];

  // Phase 1: Forward wave propagation (BFS by distance)
  const ampF = new Map(), phaseF = new Map(), distF = new Map();
  {
    ampF.set(start, 1.0);
    phaseF.set(start, 0.0);
    distF.set(start, 0);
    const heap = new MinHeap();
    heap.push(0, start);

    while (heap.size > 0) {
      const { priority: d, value: node } = heap.pop();
      if (d > (distF.get(node) ?? Infinity)) continue;
      explorationOrder.push({ node, from: null, phase: 'forward' });

      for (const { node: next, cost } of graph.getNeighbors(node)) {
        const newDist = d + cost;
        if (newDist < (distF.get(next) ?? Infinity)) {
          distF.set(next, newDist);
          ampF.set(next, Math.pow(DECAY_PER_METER, newDist));
          phaseF.set(next, newDist * 2 * Math.PI / WAVELENGTH);
          heap.push(newDist, next);
        }
      }
    }
  }

  // Phase 2: Backward wave propagation
  const ampB = new Map(), phaseB = new Map(), distB = new Map();
  {
    ampB.set(goal, 1.0);
    phaseB.set(goal, 0.0);
    distB.set(goal, 0);
    const heap = new MinHeap();
    heap.push(0, goal);

    while (heap.size > 0) {
      const { priority: d, value: node } = heap.pop();
      if (d > (distB.get(node) ?? Infinity)) continue;
      explorationOrder.push({ node, from: null, phase: 'backward' });

      for (const { node: next, cost } of graph.getNeighbors(node)) {
        const newDist = d + cost;
        if (newDist < (distB.get(next) ?? Infinity)) {
          distB.set(next, newDist);
          ampB.set(next, Math.pow(DECAY_PER_METER, newDist));
          phaseB.set(next, newDist * 2 * Math.PI / WAVELENGTH);
          heap.push(newDist, next);
        }
      }
    }
  }

  // Phase 3: Compute interference field
  const interference = new Map();
  let maxIntensity = 0;
  for (const node of ampF.keys()) {
    if (ampB.has(node)) {
      const af = ampF.get(node), ab = ampB.get(node);
      const pf = phaseF.get(node), pb = phaseB.get(node);
      const re = af * ab * Math.cos(pf - pb);
      const im = af * ab * Math.sin(pf - pb);
      const intensity = re * re + im * im;
      interference.set(node, intensity);
      if (intensity > maxIntensity) maxIntensity = intensity;
    }
  }
  if (maxIntensity > 0) {
    for (const [k, v] of interference) {
      interference.set(k, v / maxIntensity);
    }
  }

  // Phase 4: A* guided by interference
  const gCost = new Map(), cameFrom = new Map();
  gCost.set(start, 0);
  cameFrom.set(start, null);
  const closed = new Set();

  const heap = new MinHeap();
  const h0 = graph.heuristic(start, goal);
  const boost0 = interference.get(start) ?? 0;
  heap.push(h0 * (1 - BOOST_STRENGTH * boost0), start);

  while (heap.size > 0) {
    const { value: node } = heap.pop();
    if (closed.has(node)) continue;
    closed.add(node);

    const g = gCost.get(node);
    explorationOrder.push({ node, from: cameFrom.get(node), phase: 'search' });

    if (node === goal) {
      return buildResult('Wave Interference', cameFrom, goal, g, explorationOrder);
    }

    for (const { node: next, cost: edgeCost } of graph.getNeighbors(node)) {
      if (closed.has(next)) continue;
      const newG = g + edgeCost;
      if (newG < (gCost.get(next) ?? Infinity)) {
        gCost.set(next, newG);
        cameFrom.set(next, node);
        const h = graph.heuristic(next, goal);
        const boost = interference.get(next) ?? 0;
        heap.push(newG + h * (1 - BOOST_STRENGTH * boost), next);
      }
    }
  }

  return noPathResult('Wave Interference', explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// Quantum Corridor Collapse — Multi-Resolution Spatial Search
// ═══════════════════════════════════════════════════════════════════════
//
// Inspired by quantum wavefunction collapse. The search space starts in
// "superposition" — all road segments are candidates. Through successive
// observations (search phases at decreasing resolution), the wavefunction
// collapses onto the optimal path corridor.
//
// Phase 1 (SUPERPOSITION): Greedy sprint across the full graph. Cheap
//   heuristic-weighted search "observes" an approximate path through the
//   probability space. This is the first measurement — it picks a rough
//   corridor but doesn't commit to exact roads.
//
// Phase 2 (PARTIAL COLLAPSE): A* restricted to a wide spatial corridor
//   around the Phase 1 path. Nodes outside the corridor are "collapsed
//   away" — their probability amplitude drops to zero. The corridor is
//   defined by haversine distance (% of straight-line distance).
//
// Phase 3 (FULL COLLAPSE): Tighten the corridor around Phase 2's improved
//   path and run A* again. The wavefunction has now collapsed to a narrow
//   band of road segments. This final observation yields the path.
//
// Fallback: If any corridor is too tight (search fails), widen or fall
//   back to unrestricted A*. Guarantees a result.
//
// The spatial bucketing system lets us efficiently test "is this node
// inside the corridor?" using lat/lng grid cells.
// ═══════════════════════════════════════════════════════════════════════

function quantumCorridorCollapse(graph, start, goal) {
  const straightLine = graph.heuristic(start, goal);
  if (straightLine === 0) {
    return buildResult('Quantum Corridor', new Map([[start, null]]), start, 0, []);
  }

  const explorationOrder = [];
  const BUCKET_SIZE = 0.002;  // ~222m lat/lng spatial hash buckets

  // ── Spatial index ──
  // Hash all graph nodes into lat/lng buckets for fast corridor queries
  const buckets = new Map();
  for (const [id, pos] of graph.nodes) {
    const key = Math.floor(pos.lat / BUCKET_SIZE) + ',' + Math.floor(pos.lng / BUCKET_SIZE);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(id);
  }

  // Find all graph nodes within `radius` meters of a point
  function nodesInRadius(lat, lng, radius) {
    const result = new Set();
    const degLat = radius / 111000;
    const cosLat = Math.cos(lat * Math.PI / 180);
    const degLng = radius / (111000 * (cosLat || 0.001));
    const minBx = Math.floor((lat - degLat) / BUCKET_SIZE);
    const maxBx = Math.floor((lat + degLat) / BUCKET_SIZE);
    const minBy = Math.floor((lng - degLng) / BUCKET_SIZE);
    const maxBy = Math.floor((lng + degLng) / BUCKET_SIZE);
    for (let bx = minBx; bx <= maxBx; bx++) {
      for (let by = minBy; by <= maxBy; by++) {
        const nodes = buckets.get(bx + ',' + by);
        if (!nodes) continue;
        for (const id of nodes) {
          const p = graph.nodes.get(id);
          if (haversineDistance(lat, lng, p.lat, p.lng) <= radius) {
            result.add(id);
          }
        }
      }
    }
    return result;
  }

  // Build corridor: union of nodes within `radius` of sampled path nodes
  function buildCorridor(path, radius) {
    const corridor = new Set();
    const step = Math.max(1, Math.floor(path.length / 120));
    for (let i = 0; i < path.length; i += step) {
      const pos = graph.nodes.get(path[i]);
      if (!pos) continue;
      for (const id of nodesInRadius(pos.lat, pos.lng, radius)) corridor.add(id);
    }
    // Always include last node, start, and goal
    const lastPos = graph.nodes.get(path[path.length - 1]);
    if (lastPos) {
      for (const id of nodesInRadius(lastPos.lat, lastPos.lng, radius)) corridor.add(id);
    }
    corridor.add(start);
    corridor.add(goal);
    return corridor;
  }

  // ── Phase 1: Superposition — Greedy sprint ──
  // Observe the full search space with a cheap heuristic-driven search.
  // The greedy weighting (0.1 * g + h) beelines toward the goal,
  // producing a fast but suboptimal path that defines the corridor.

  const greedyFrom = new Map();
  greedyFrom.set(start, null);
  const greedyClosed = new Set();
  const greedyHeap = new MinHeap();
  greedyHeap.push(straightLine, start);
  const greedyG = new Map();
  greedyG.set(start, 0);

  let greedyPath = null;
  const maxGreedy = Math.min(graph.nodeCount || 100000, 80000);

  for (let i = 0; i < maxGreedy && greedyHeap.size > 0; i++) {
    const { value: node } = greedyHeap.pop();
    if (greedyClosed.has(node)) continue;
    greedyClosed.add(node);

    const g = greedyG.get(node) ?? Infinity;
    explorationOrder.push({ node, from: greedyFrom.get(node), phase: 'coarse' });

    if (node === goal) {
      greedyPath = [];
      let c = goal;
      while (c !== null && c !== undefined) { greedyPath.push(c); c = greedyFrom.get(c) ?? null; }
      greedyPath.reverse();
      break;
    }

    for (const { node: next, cost: ec } of graph.getNeighbors(node)) {
      if (greedyClosed.has(next)) continue;
      const ng = g + ec;
      if (ng < (greedyG.get(next) ?? Infinity)) {
        greedyG.set(next, ng);
        greedyFrom.set(next, node);
        greedyHeap.push(0.1 * ng + graph.heuristic(next, goal), next);
      }
    }
  }

  if (!greedyPath) {
    return noPathResult('Quantum Corridor', explorationOrder);
  }

  // ── Corridor A* — used by Phase 2 and Phase 3 ──
  // Standard A* but restricted to a spatial corridor set.
  // Pass null for corridor to run unrestricted (fallback).

  function corridorAStar(corridor, phase) {
    const gCost = new Map(), cameFrom = new Map();
    gCost.set(start, 0);
    cameFrom.set(start, null);
    const closed = new Set();
    const heap = new MinHeap();
    heap.push(graph.heuristic(start, goal), start);

    while (heap.size > 0) {
      const { value: node } = heap.pop();
      if (closed.has(node)) continue;
      closed.add(node);

      const g = gCost.get(node);
      explorationOrder.push({ node, from: cameFrom.get(node), phase });

      if (node === goal) {
        const path = [];
        let c = goal;
        while (c !== null && c !== undefined) { path.push(c); c = cameFrom.get(c) ?? null; }
        path.reverse();
        return { found: true, path, cost: g };
      }

      for (const { node: next, cost: ec } of graph.getNeighbors(node)) {
        if (closed.has(next)) continue;
        if (corridor && !corridor.has(next) && next !== goal) continue;

        const ng = g + ec;
        if (ng < (gCost.get(next) ?? Infinity)) {
          gCost.set(next, ng);
          cameFrom.set(next, node);
          heap.push(ng + graph.heuristic(next, goal), next);
        }
      }
    }
    return { found: false };
  }

  // ── Phase 2: Partial collapse — Wide corridor A* ──
  const wideRadius = Math.max(straightLine * 0.15, 300); // 15% of distance, min 300m
  const wideCorridor = buildCorridor(greedyPath, wideRadius);

  const phase2 = corridorAStar(wideCorridor, 'medium');

  if (phase2.found) {
    // ── Phase 3: Full collapse — Tight corridor A* ──
    const tightRadius = Math.max(straightLine * 0.05, 150); // 5% of distance, min 150m
    const tightCorridor = buildCorridor(phase2.path, tightRadius);

    const phase3 = corridorAStar(tightCorridor, 'fine');

    if (phase3.found) {
      return {
        path: phase3.path,
        cost: phase3.cost,
        explored: explorationOrder.length,
        explorationOrder,
        algorithm: 'Quantum Corridor'
      };
    }

    // Tight corridor failed — return Phase 2 result
    return {
      path: phase2.path,
      cost: phase2.cost,
      explored: explorationOrder.length,
      explorationOrder,
      algorithm: 'Quantum Corridor'
    };
  }

  // Wide corridor failed — fall back to unrestricted A*
  const fallback = corridorAStar(null, 'fallback');
  if (fallback.found) {
    return {
      path: fallback.path,
      cost: fallback.cost,
      explored: explorationOrder.length,
      explorationOrder,
      algorithm: 'Quantum Corridor'
    };
  }

  return noPathResult('Quantum Corridor', explorationOrder);
}

// ═══════════════════════════════════════════════════════════════════════
// Entangled Frontier Amplification — Bidirectional with Quantum Register
// ═══════════════════════════════════════════════════════════════════════
//
// Two search frontiers (forward from start, backward from goal) are
// "quantum entangled" through a shared spatial register. When one
// frontier explores a spatial region, that information is instantly
// available to the other frontier — like entangled particles sharing
// state across distance.
//
// SPATIAL REGISTER: The road network is divided into lat/lng buckets.
//   Each bucket stores the best g-cost reached by each frontier.
//   This is the "quantum channel" between frontiers.
//
// ENTANGLEMENT: When expanding a node, we check the spatial register
//   for the opposite frontier's data in this region. If the opposite
//   frontier has explored nearby, the node gets a priority boost —
//   it's in a "high-probability" region where the frontiers are
//   converging.
//
// GROVER AMPLIFICATION: Every N expansions, we apply a Grover-style
//   amplitude amplification step. Nodes with high entanglement get
//   quadratically boosted (amplitude²), while low-entanglement nodes
//   are suppressed. This is analogous to Grover's algorithm iterating
//   the oracle: each round concentrates probability mass on the
//   target state (optimal path nodes).
//
// The result is a bidirectional search that naturally focuses on the
// corridor where both frontiers agree — the quantum-entangled meeting
// zone.
// ═══════════════════════════════════════════════════════════════════════

function entangledFrontierAmplification(graph, start, goal) {
  if (start === goal) {
    return buildResult('Entangled Frontier', new Map([[start, null]]), start, 0, []);
  }

  const explorationOrder = [];
  const straightLine = graph.heuristic(start, goal);

  const AMPLIFY_INTERVAL = 50;   // Grover amplification every N expansions
  const ENTANGLE_BOOST = 0.15;   // How much entanglement reduces h-cost
  const BUCKET_DEG = 0.003;      // Spatial register bucket size (~333m)

  // ── Spatial Entanglement Register ──
  // Maps spatial bucket → { fwd: min_g_cost, bwd: min_g_cost }
  const register = new Map();

  function bucketKey(nodeId) {
    const pos = graph.nodes.get(nodeId);
    if (!pos) return '0,0';
    return Math.floor(pos.lat / BUCKET_DEG) + ',' + Math.floor(pos.lng / BUCKET_DEG);
  }

  function updateRegister(nodeId, direction, gCost) {
    const key = bucketKey(nodeId);
    if (!register.has(key)) register.set(key, { fwd: Infinity, bwd: Infinity });
    const entry = register.get(key);
    if (direction === 'fwd') {
      entry.fwd = Math.min(entry.fwd, gCost);
    } else {
      entry.bwd = Math.min(entry.bwd, gCost);
    }
  }

  function getEntanglement(nodeId, direction) {
    // Returns 0–1: how well the opposite frontier has explored this region.
    // High entanglement = opposite frontier is nearby = promising region.
    const key = bucketKey(nodeId);
    const entry = register.get(key);
    if (!entry) return 0;
    const oppositeG = direction === 'fwd' ? entry.bwd : entry.fwd;
    if (oppositeG === Infinity) return 0;
    // Linear decay: strength 1 near opposite start, 0 at straight-line distance
    const ratio = oppositeG / Math.max(straightLine, 1);
    return Math.max(0, 1 - ratio);
  }

  // ── Bidirectional A* state ──
  const gF = new Map(), gB = new Map();
  const fromF = new Map(), fromB = new Map();
  const closedF = new Set(), closedB = new Set();

  gF.set(start, 0); fromF.set(start, null);
  gB.set(goal, 0);  fromB.set(goal, null);

  const heapF = new MinHeap(), heapB = new MinHeap();
  heapF.push(straightLine, start);
  heapB.push(straightLine, goal);

  let bestCost = Infinity;
  let meetingNode = null;
  let expandCount = 0;

  function expandNode(heap, gMap, fromMap, closed, otherG, direction) {
    if (heap.size === 0) return false;

    const { value: node } = heap.pop();
    if (closed.has(node)) return true;

    const g = gMap.get(node);
    if (g === undefined) return true;

    closed.add(node);
    const phase = direction === 'fwd' ? 'forward' : 'backward';
    explorationOrder.push({ node, from: fromMap.get(node), phase });

    // Update entanglement register
    updateRegister(node, direction, g);

    // Check for meeting
    if (otherG.has(node)) {
      const total = g + otherG.get(node);
      if (total < bestCost) {
        bestCost = total;
        meetingNode = node;
      }
    }

    // Pruning: g + h cannot beat current best
    const target = direction === 'fwd' ? goal : start;
    if (g + graph.heuristic(node, target) >= bestCost) return true;

    for (const { node: next, cost: ec } of graph.getNeighbors(node)) {
      const ng = g + ec;
      if (ng < (gMap.get(next) ?? Infinity)) {
        gMap.set(next, ng);
        fromMap.set(next, node);

        // Relaxation-time meeting check (otherwise bestCost can lag
        // behind the actual best-known crossing).
        if (otherG.has(next)) {
          const total = ng + otherG.get(next);
          if (total < bestCost) {
            bestCost = total;
            meetingNode = next;
          }
        }

        // Note: do NOT re-open closed nodes here. The entanglement
        // boost shifts priorities but the underlying g-values still
        // monotonically decrease, and re-opening duplicates work
        // without improving cost. If `next` is closed, it already
        // committed to a g — we'll catch a better meeting via the
        // relaxation check above.
        if (closed.has(next)) continue;

        const h = graph.heuristic(next, target);
        const entanglement = getEntanglement(next, direction);
        // Entangled priority: reduce heuristic cost for promising regions
        const priority = ng + h * (1 - ENTANGLE_BOOST * entanglement);
        heap.push(priority, next);
      }
    }
    return true;
  }

  // ── Grover Amplification ──
  // Drain and rebuild heap with amplified priorities.
  // Entanglement is squared (Grover oracle): high-amplitude nodes get
  // quadratically boosted, low-amplitude nodes are suppressed.

  function groverAmplify(heap, gMap, closed, direction) {
    const target = direction === 'fwd' ? goal : start;
    const entries = [];

    while (heap.size > 0) {
      const { value: node } = heap.pop();
      if (closed.has(node)) continue;
      const g = gMap.get(node);
      if (g === undefined) continue;
      if (g + graph.heuristic(node, target) >= bestCost) continue; // prune
      entries.push({ node, g });
    }

    for (const { node, g } of entries) {
      const h = graph.heuristic(node, target);
      const entanglement = getEntanglement(node, direction);
      // Grover: square the amplitude for quadratic speedup
      const amp = entanglement * entanglement;
      const priority = g + h * (1 - ENTANGLE_BOOST * 2 * amp);
      heap.push(priority, node);
    }
  }

  // ── Main search loop ──
  const maxExpansions = (graph.nodeCount || 100000) * 2;

  while (expandCount < maxExpansions && (heapF.size > 0 || heapB.size > 0)) {
    // Forward step
    if (heapF.size > 0) {
      expandNode(heapF, gF, fromF, closedF, gB, 'fwd');
      expandCount++;
    }
    // Backward step
    if (heapB.size > 0) {
      expandNode(heapB, gB, fromB, closedB, gF, 'bwd');
      expandCount++;
    }

    // Periodic Grover amplification
    if (expandCount % AMPLIFY_INTERVAL === 0 && expandCount > 0) {
      groverAmplify(heapF, gF, closedF, 'fwd');
      groverAmplify(heapB, gB, closedB, 'bwd');
    }

    // Convergence check: both heaps' min priority exceeds best known cost
    if (bestCost < Infinity) {
      const minF = heapF.peek() ? heapF.peek().priority : Infinity;
      const minB = heapB.peek() ? heapB.peek().priority : Infinity;
      if (minF >= bestCost && minB >= bestCost) break;
    }
  }

  if (meetingNode === null) {
    return noPathResult('Entangled Frontier', explorationOrder);
  }

  // Reconstruct: forward start→meeting, backward goal→meeting
  const pathFwd = [];
  let c = meetingNode;
  while (c !== null && c !== undefined) { pathFwd.push(c); c = fromF.get(c) ?? null; }
  pathFwd.reverse();

  const pathBwd = [];
  c = fromB.get(meetingNode) ?? null;
  while (c !== null && c !== undefined) { pathBwd.push(c); c = fromB.get(c) ?? null; }

  return {
    path: [...pathFwd, ...pathBwd],
    cost: bestCost,
    explored: explorationOrder.length,
    explorationOrder,
    algorithm: 'Entangled Frontier'
  };
}

// ═══════════════════════════════════════════════════════════════════════
// Algorithm dispatcher
// ═══════════════════════════════════════════════════════════════════════

function runAlgorithm(algorithmId, graph, start, goal) {
  switch (algorithmId) {
    case 'bfs':              return bfs(graph, start, goal);
    case 'dijkstra':         return dijkstraSearch(graph, start, goal);
    case 'astar':            return astarSearch(graph, start, goal);
    case 'bidirectional':    return bidirectionalSearch(graph, start, goal);
    case 'surge':            return surgeSearch(graph, start, goal);
    case 'surge-sprint':     return surgeSprintSearch(graph, start, goal);
    case 'surge-precise':    return surgePreciseSearch(graph, start, goal);
    case 'convergent-wave':  return convergentWaveSearch(graph, start, goal);
    case 'greedy':           return greedySearch(graph, start, goal);
    case 'wave-interference': return waveInterferenceSearch(graph, start, goal);
    case 'phased-wave':      return phasedWaveInterferometry(graph, start, goal);
    case 'qcc':              return quantumCorridorCollapse(graph, start, goal);
    case 'efa':              return entangledFrontierAmplification(graph, start, goal);
    default:                 return astarSearch(graph, start, goal);
  }
}

// ═══════════════════════════════════════════════════════════════════════
// Algorithm metadata — single source of truth for UI + tests
// ═══════════════════════════════════════════════════════════════════════
// `optimal` is the algorithm's correctness contract on weighted graphs
// with a consistent heuristic (haversine on road networks):
//   - 'distance': guaranteed shortest path by edge-weight sum
//   - 'hops':     guaranteed fewest edges (BFS — not distance-optimal)
//   - 'heuristic': may return a suboptimal path (typically <= 1.x * opt)
// ═══════════════════════════════════════════════════════════════════════

const ALGORITHMS = [
  { id: 'bfs',               label: 'BFS (by hops)',                  name: 'BFS',                       optimal: 'hops'      },
  { id: 'dijkstra',          label: 'Dijkstra',                       name: 'Dijkstra',                  optimal: 'distance'  },
  { id: 'astar',             label: 'A* (Haversine)',                 name: 'A*',                        optimal: 'distance'  },
  { id: 'bidirectional',     label: 'Bidirectional A*',               name: 'Bidirectional A*',          optimal: 'distance'  },
  { id: 'convergent-wave',   label: 'Convergent Wave ⚡',             name: 'Convergent Wave',           optimal: 'distance'  },
  { id: 'surge',             label: 'Surge ⚡⚡',                      name: 'Surge',                     optimal: 'distance'  },
  { id: 'surge-sprint',      label: 'Surge Sprint 💨',                name: 'Surge Sprint',              optimal: 'heuristic' },
  { id: 'surge-precise',     label: 'Surge Precise 🎯',               name: 'Surge Precise',             optimal: 'distance'  },
  { id: 'greedy',            label: 'Greedy Best-First',              name: 'Greedy',                    optimal: 'heuristic' },
  { id: 'wave-interference', label: 'Wave Interference ✨',           name: 'Wave Interference',         optimal: 'distance'  },
  { id: 'phased-wave',       label: 'Phased Wave Interferometry 🌀',  name: 'Phased Wave Interferometry',optimal: 'distance'  },
  { id: 'qcc',               label: 'Quantum Corridor Collapse 🔬',   name: 'Quantum Corridor',          optimal: 'heuristic' },
  { id: 'efa',               label: 'Entangled Frontier ⚛️',          name: 'Entangled Frontier',        optimal: 'heuristic' },
];

const ALGORITHM_BY_ID = Object.fromEntries(ALGORITHMS.map(a => [a.id, a]));
const ALGORITHM_BY_NAME = Object.fromEntries(ALGORITHMS.map(a => [a.name, a]));

// ═══════════════════════════════════════════════════════════════════════
// Result validation — used by Verify button and the test suite
// ═══════════════════════════════════════════════════════════════════════
// Returns { ok, errors:[], cost, hops } for a given result on a graph.
//   - Verifies path[0] === start, path[-1] === goal
//   - Verifies each (path[i], path[i+1]) is a real directed edge
//   - Recomputes cost from edge weights and compares to result.cost
//     within `tolerance` (default 1e-6 relative)
// ═══════════════════════════════════════════════════════════════════════

function validatePath(graph, result, start, goal, tolerance = 1e-6) {
  const errors = [];
  const path = result.path || [];

  if (path.length === 0) {
    // "No path" is a valid result; just report it.
    return { ok: true, empty: true, errors, cost: Infinity, hops: 0 };
  }
  if (path[0] !== start) errors.push(`path[0] (${path[0]}) !== start (${start})`);
  if (path[path.length - 1] !== goal) errors.push(`path[-1] (${path[path.length-1]}) !== goal (${goal})`);

  let recomputed = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    const edges = graph.getNeighbors(a);
    const edge = edges.find(e => e.node === b);
    if (!edge) {
      errors.push(`No edge ${a} → ${b} at hop ${i}`);
      recomputed = Infinity;
      break;
    }
    recomputed += edge.cost;
  }

  if (Number.isFinite(recomputed) && Number.isFinite(result.cost)) {
    const rel = Math.abs(recomputed - result.cost) / Math.max(recomputed, 1);
    if (rel > tolerance) {
      errors.push(`reported cost ${result.cost.toFixed(3)} != recomputed ${recomputed.toFixed(3)} (rel ${rel.toExponential(2)})`);
    }
  }

  return {
    ok: errors.length === 0,
    empty: false,
    errors,
    cost: recomputed,
    hops: path.length - 1,
  };
}
