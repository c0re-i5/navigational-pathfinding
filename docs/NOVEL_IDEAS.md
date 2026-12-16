# Point-to-point ideas worth trying

Six ideas for directed road search. Each one can be made exact. None of them depends on a physical analogy. The one that was implemented is Chain Bi-A*, because a loaded street extract is mostly shape points and those points do not branch.

Known work this sits next to:

- Dijkstra (1959) and A* (Hart, Nilsson, Raphael, 1968).
- Bidirectional search (Nicholson, 1966) and feasible potentials so bidirectional A* stays optimal (Goldberg and Harrelson, SODA 2005).
- ALT, reach (Goldberg, Kaplan, Werneck), arc flags, contraction hierarchies (Geisberger, Sanders, Schultes, Delling, 2008), and customizable contraction hierarchies (Dibbelt, Strasser, Wagner, 2014).
- Jump point search (Harabor and Grastien, 2011) is for uniform grids. It does not transfer to a directed road graph.
- Duan, Mao, Mao, Shu, and Yin, “Breaking the Sorting Barrier for Directed Single-Source Shortest Paths”, STOC 2025, [arXiv:2504.17033](https://arxiv.org/abs/2504.17033). Deterministic `O(m log^{2/3} n)` single-source distances in the comparison-addition model.
- Haeupler, Hladík, Rozhoň, Tarjan, and Tětek, “Universal Optimality of Dijkstra via Beyond-Worst-Case Heaps”, FOCS 2024, [arXiv:2311.11793](https://arxiv.org/abs/2311.11793). With a working-set heap, Dijkstra is universally optimal for the distance-ordering problem: on each fixed topology it matches the best algorithm for worst-case weights. That does not contradict the 2025 result. Universal optimality is per graph, for producing an order. Duan et al. improve the worst case over all graphs for reporting distances, which does not require sorting every vertex.

## 1. Chain Bidirectional A* (implemented)

**Intuition.** On an OpenStreetMap extract, most nodes are bends in a road, not intersections. If a node has exactly one way in and one way out, or exactly the two directions of a single two-way street, every path through it is forced. Replace the chain by one shortcut between its junctions, search the junction graph, and expand the shortcut back into the original nodes.

**Exact.** Yes. Shortcut weight is the sum of the segment lengths, which is at least the straight-line distance between the junctions, so a consistent heuristic on the core stays consistent. One-way chains only grow a shortcut in the legal direction. Start and goal are kept as junctions even when they sit mid-block, so the query is not forced onto a neighboring intersection. The unpacked walk is checked against the original directed edges.

**Relation.** This is the cheap first step inside contraction hierarchies, stopped before any real contraction of branches. The search on top is bidirectional A* with the Goldberg–Harrelson potential. It is not a hierarchy, and it has no hop limit.

**Expected benefit.** Fewer heap operations, proportional to how many nodes are shape points. Little or no gain on a plain grid. The contraction is paid once per load. On a few hundred nodes that cost used to dominate every query; on a city it is well under a second and the queries get smaller.

## 2. Bisector portals

**Intuition.** Draw the infinite perpendicular bisector of the start–goal segment. In the embedding, every continuous route from the start’s side to the goal’s side uses at least one directed edge that crosses the line. Enumerate those edges, throw out any crossing that cannot beat a known feasible route, and solve two pruned Dijkstras: start to the tails, goal backward to the heads. The best portal is the optimum.

**Exact.** Yes, for a geometric embedding, including bridges, as long as every crossing of that infinite line is included. It is not exact if the line is only a short cut across the greedy corridor, and it is not exact if crossings are filtered by a band that is tighter than a proven upper bound.

**Relation.** A one-cut version of geometric containers (Wagner and Willhalm) and of arc flags. Coarser than a partition, so the preprocessing is a scan of the edges in the window.

**Expected benefit.** Helpful when the cut is sparse: a river, a ridge, a limited-access highway. In a downtown grid the bisector crosses a lot of streets, and each side still explores a large ball. It can lose to A* there. Not implemented.

## 3. Landmarks on the contracted core

**Intuition.** ALT’s lower bound is only as tight as its landmarks, and its preprocess is a Dijkstra per landmark. After chain contraction the core is several times smaller, so the same four landmarks are cheaper and the triangle bounds ignore shape points that A* would otherwise settle one by one.

**Exact.** Yes, if landmark distances are true shortest paths on the same directed core the query searches, including any closures. Distances computed on a smaller ellipse are not safe: a shortcut around the ellipse makes the stored distance too long, and the difference of two overestimates is not a lower bound.

**Relation.** ALT (Goldberg and Harrelson) composed with the chain contraction above. The shipped ALT runs on the full road graph. The shipped Chain Bi-A* uses Euclidean potentials only, not landmarks.

**Expected benefit.** Fewer expansions than Euclidean bidirectional A* on the core. Preprocess is a handful of Dijkstras on the junction graph, which is worth it when several pairs are asked against one frozen extract and a waste when the user asks once. Not implemented as its own mode.

## 4. A contraction hierarchy for the loaded window

**Intuition.** The extract already fits in memory and dies when the user loads a new view. Build a small contraction hierarchy or CCH once per load. Each later pin drop is then a bidirectional upward search.

**Exact.** Yes, if shortcuts respect one-way streets and closures either rebuild the hierarchy or are applied as a customization on top of a metric-independent order (the CCH approach).

**Relation.** Geisberger et al. 2008 and Dibbelt et al. 2014. Chain contraction is the fragment of this that stays small enough to audit in one file.

**Expected benefit.** Query expansions drop to the upward fringe, often a tiny fraction of A*. The preprocess is the whole product: on a few thousand nodes it can already cost more than one Dijkstra, so a single pair loses and a race of many pairs wins. Easy to get wrong (shortcut direction, stalling, unpacking). Not implemented.

## 5. Reusing the previous search tree as a landmark

**Intuition.** Dragging the goal a block away throws away a Dijkstra tree that is still a true distance field from the start. For the new goal `t'`, `dist(s, v)` from the old tree gives lower bounds on `dist(v, t')` only in combination with a real distance to a landmark, not by itself. The settled nodes of the old search can be treated as landmarks whose distances are already known, and the triangle inequality applies unchanged.

**Exact.** Yes when the stored numbers are shortest-path distances in the current graph. A closure since that search invalidates them. A partial, un-settled label is only an upper bound and must not be used as a landmark distance.

**Relation.** Online / query-dependent ALT. Different from preprocessing four geographic landmarks up front, which is what the app does now.

**Expected benefit.** Real for an interactive pin: the second query should settle fewer nodes than a cold A*. No benefit on a cold pair, and a bookkeeping cost if the old tree is large. Not implemented.

## 6. A point-to-point form of the 2025 sorting-barrier algorithm

**Intuition.** Duan et al. avoid paying `log n` per vertex by recursively finding a small pivot set and running bounded Bellman-Ford from those pivots instead of sorting the whole frontier. A feasible potential (Euclidean or ALT) makes reduced costs non-negative, and single-source distances on the reduced graph are original distances up to a shift. Run the pivot procedure on the reduced graph and stop once the goal’s distance is final.

**Exact.** Yes if the potential is feasible and the pivot procedure is the real one, not a bucket queue with a guessed threshold. A wrong “limited hop” cutoff is not exact.

**Relation.** Duan, Mao, Mao, Shu, Yin, STOC 2025, on top of a Johnson-style reduction that A* already uses implicitly. The FOCS 2024 universal-optimality result is why this is a weak bet for roads: it does not say Dijkstra is the fastest worst-case SSSP anymore, and it does say that on a given street topology you should not expect an asymptotic win over Dijkstra for ordering vertices by distance. A* already refuses to order most of them.

**Expected benefit.** On a city window of `10^3` to `10^5` nodes the comparison-model improvement is smaller than the constant factors, and a haversine A* already skips most vertices. A faithful implementation would be long and, on these extracts, slower. Not implemented.

## Measured prototype

Chain Bi-A* against A* and bidirectional A*. Same harness as `npm run bench`: 24 seeded reachable pairs, gaps versus Dijkstra. Chain contraction and ALT landmarks are timed once per graph and left out of the query columns. Expansion counts are stable. The millisecond column is not, below about 1 ms.

### Directed grid 14×14 (196 nodes, 613 edges)

No meaningful chain contraction. ALT preprocess 1.3 ms. Chain contraction 2.1 ms.

| Algorithm | Median expanded | Median ms | Median Δ% | Mean Δ% |
|---|---:|---:|---:|---:|
| Dijkstra | 108 | 0.062 | 0.00 | 0.00 |
| A* | 30 | 0.029 | 0.00 | 0.00 |
| Bidirectional A* | 32 | 0.075 | 0.00 | 0.00 |
| Chain Bi-A* | 32 | 0.117 | 0.00 | 0.00 |
| Bounded A* | 42 | 0.057 | 0.00 | 0.00 |
| Greedy | 12 | 0.015 | 0.00 | 0.76 |
| ALT | 15 | 0.045 | 0.00 | 0.00 |

### Chain grid, 8×8 junctions, 6 shape points (736 nodes)

The synthetic case the contraction is for. ALT preprocess 1.4 ms. Chain contraction 2.6 ms.

| Algorithm | Median expanded | Median ms | Median Δ% | Mean Δ% |
|---|---:|---:|---:|---:|
| Dijkstra | 532 | 0.051 | 0.00 | 0.00 |
| A* | 109 | 0.035 | 0.00 | 0.00 |
| Bidirectional A* | 115 | 0.172 | 0.00 | 0.00 |
| Chain Bi-A* | 10 | 0.049 | 0.00 | 0.00 |
| Bounded A* | 147 | 0.050 | 0.00 | 0.00 |
| Greedy | 39 | 0.018 | 0.00 | 0.78 |
| ALT | 48 | 0.028 | 0.00 | 0.00 |

### Chicago (752 nodes, 903 directed edges, mostly one-way)

ALT preprocess 0.5 ms. Chain contraction 1.5 ms.

| Algorithm | Median expanded | Median ms | Median Δ% | Mean Δ% |
|---|---:|---:|---:|---:|
| Dijkstra | 419 | 0.038 | 0.00 | 0.00 |
| A* | 94 | 0.029 | 0.00 | 0.00 |
| Bidirectional A* | 156 | 0.085 | 0.00 | 0.00 |
| Chain Bi-A* | 24 | 0.034 | 0.00 | 0.00 |
| Bounded A* | 162 | 0.046 | 0.00 | 0.00 |
| Greedy | 51 | 0.016 | 0.00 | 5.66 |
| ALT | 54 | 0.027 | 0.00 | 0.00 |

### Rome (885 nodes, 1140 directed edges)

ALT preprocess 0.4 ms. Chain contraction 1.3 ms.

| Algorithm | Median expanded | Median ms | Median Δ% | Mean Δ% |
|---|---:|---:|---:|---:|
| Dijkstra | 361 | 0.030 | 0.00 | 0.00 |
| A* | 150 | 0.036 | 0.00 | 0.00 |
| Bidirectional A* | 205 | 0.102 | 0.00 | 0.00 |
| Chain Bi-A* | 27 | 0.036 | 0.00 | 0.00 |
| Bounded A* | 253 | 0.062 | 0.00 | 0.00 |
| Greedy | 108 | 0.026 | 0.00 | 2.43 |
| ALT | 85 | 0.031 | 0.00 | 0.00 |

### Lisbon (2,698 nodes, 3,694 directed edges)

ALT preprocess 1.4 ms. Chain contraction 5.6 ms.

| Algorithm | Median expanded | Median ms | Median Δ% | Mean Δ% |
|---|---:|---:|---:|---:|
| Dijkstra | 1227 | 0.133 | 0.00 | 0.00 |
| A* | 597 | 0.161 | 0.00 | 0.00 |
| Bidirectional A* | 703 | 0.297 | 0.00 | 0.00 |
| Chain Bi-A* | 112 | 0.123 | 0.00 | 0.00 |
| Bounded A* | 869 | 0.231 | 0.00 | 0.00 |
| Greedy | 216 | 0.064 | 6.53 | 13.71 |
| ALT | 307 | 0.104 | 0.00 | 0.00 |

### Large chain grid, 30×30 junctions, 6 shape points (11,340 nodes)

The case the contraction is for, at a size where the query time is not just noise. ALT preprocess 11.7 ms. Chain contraction 30.2 ms.

| Algorithm | Median expanded | Median ms | Median Δ% | Mean Δ% |
|---|---:|---:|---:|---:|
| Dijkstra | 4006 | 0.463 | 0.00 | 0.00 |
| A* | 774 | 0.294 | 0.00 | 0.00 |
| Bidirectional A* | 895 | 1.200 | 0.00 | 0.00 |
| Chain Bi-A* | 72 | 0.179 | 0.00 | 0.00 |
| Bounded A* | 881 | 0.462 | 0.00 | 0.00 |
| Greedy | 120 | 0.089 | 0.01 | 0.16 |
| ALT | 339 | 0.258 | 0.00 | 0.00 |

**Reading.** Chain Bi-A* matched Dijkstra on every pair in this run, including the Lisbon extract. Query time excludes the one-time contraction. On the 11,340-node grid it expanded about 10× fewer nodes than A* and was faster (0.179 ms vs 0.294 ms), and about 7× faster than bidirectional A*. On the Lisbon extract it was also faster than both (0.123 ms vs 0.161 and 0.297) with about 5× fewer expansions than A*. On the plain grid, where nothing contracts, it ties bidirectional A* on expansions (32) and is a little slower. Bounded A* stayed exact and did not beat A* on expansions once the sprint was counted.

A separate load of the whole city of Chicago (56 tiles, about 40 × 47 km) took 59 s to fetch, 0.24 s to build, and 0.81 s to contract 359,603 nodes down to 60,751 junctions. One tile failed in that run. In the browser, the whole of Lisbon (9 tiles, about 154,000 nodes) loaded in 16–24 s. One 3.14 km route there: Chain Bi-A* 96 expansions in 2.9 ms, A* 738 in 2.4 ms, bidirectional A* 506 in 6.5 ms, all exact. Greedy was valid and 43% longer. At that size chain wins on expansions and roughly ties A* on time; it beats bidirectional A*.
