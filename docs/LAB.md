# Pathfinding lab

Three experimental ideas, built on the same CSR road graph as the racers. Each one is checked against Dijkstra, and the benchmark keeps every number, including the ones where the idea loses. Everything here runs in the browser worker and in Node; nothing needs a server.

Run the tests with `npm test` (in `web/`). The lab benchmark runs on the bundled fixtures with `npm run bench:lab`. To include real OpenStreetMap extracts, download them with `node --experimental-strip-types test/fetch-extract.ts` and set `LAB_EXTRACTS=<folder>`.

## 1. Free-energy routing (randomised shortest paths)

**Idea.** Pick a reference random walk with transition probabilities p_ij = 1/outdeg(i), the "drunk driver". Give every s→t path P the weight

  π(P) ∝ p_ref(P) · exp(−β·C(P)),

so the probability falls off exponentially with its length C(P). This is the distribution that minimises E[C] + T·KL(π ‖ p_ref) (Saerens, Achbany, Fouss & Yen 2009; Kivimäki, Shimbo & Saerens 2014). The app scales the inverse temperature as β = 1/(T·d*), where d* is the shortest length, so T is a dimensionless knob: T → 0 recovers the shortest path, and T → ∞ recovers the random walk.

**Computation.** With W_ij = p_ij·exp(−β c_ij), the backward partition function z_i = Σ_paths i→t of the path weights solves z = W z + e_t, and the forward one solves α = Wᵀα + e_s. Edge flows are n_ij = α_i W_ij z_j / z_s. Raw exp(−βC) underflows for any real trip, so the code works in the log domain with a gauge: ψ_i = log z_i + β·d(i,t), which turns every weight into exp(−β·reduced cost), where reduced costs are ≥ 0 and are 0 along shortest paths. The system is solved by Gauss–Seidel sweeps until the largest log change is below 1e-11.

**Corridor.** The exact distribution sums over every path in the city, including paths that wander for 50 km. The lab restricts it to the corridor {v : d(s,v) + d(v,t) ≤ ρ·d*} with ρ = 1.4. This is a truncation, not an approximation that vanishes: results are "free-energy routing inside the 1.4× corridor". Each corridor node has a shortest path to t inside the corridor, so every walk is absorbed at t.

**Readouts.** Expected length E[C] = Σ n_ij c_ij; KL(π ‖ p_ref) = β(d* − E[C]) − ψ_s (exact identity, in nats); path entropy H(π) = Σ_i n_i log outdeg(i) − KL, where n_i is the expected number of visits to i. "Spread" is the total length of roads carrying at least 1% of the trips, divided by d*. The white route is the most probable single path (Dijkstra on −log of the policy edge probabilities), and the pink routes are samples drawn from the policy, with loops erased.

**What is proved and what is not.**
- dE[C]/dT = Var(C)/(T²d*) ≥ 0, so E[C] never falls as T rises. dKL/dT ≤ 0 likewise. The benchmark counts violations of both; there are none.
- **Path entropy and spread are not monotone in T.** This is a finding, not a bug. On the Lisbon fixture pair 1823 → 246, H falls from 28.36 to 18.64 nats between T = 0.01 and 0.03 while E[C] rises from 1,469.6 to 1,979.3 m. A dense linear solve (independent of the iterative solver) gives the same numbers. As T rises, the walk can lose many near-equal short variants while gaining one long detour. The test suite asserts the two monotone quantities and keeps this case as a documented counterexample.
- At T = 1e-5 the most probable route has the Dijkstra length on every benchmarked pair.

## 2. Route classes (homology signatures)

**Idea.** Two routes are really different if you cannot slide one onto the other without crossing a hole: a park, a lake, a rail yard, or a closed road. The lab finds the fastest route in each of the K cheapest classes.

**Signature.** For each hole o_k, draw a ray due north from it. A route's signature is the vector of signed crossing counts (+1 crossing west→east, −1 east→west), summed over its edges. This is an h-signature (Bhattacharya, Likhachev & Kumar 2012). It is a **homology** invariant, the abelian shadow of homotopy: two routes with different signatures are certainly in different homotopy classes, but two routes that wind around two holes in a different order can share a signature. The code and UI say "classes" and do not claim more.

**Search.** A* on the product graph (node, signature), with signatures packed into one integer in base 2W+1 (W = 2 windings per hole, at most 6 holes) and up to 3 million states. The first time the goal is settled with a new signature, that route is the exact shortest route in its class. Routes that revisit a node are skipped and counted.

**Holes.** Users can place them, closures can count as holes, and "empty areas" are found automatically: rasterise the roads near the trip, flood-fill the empty cells, keep regions of at least 4 ha inside the s–t ellipse, and use the deepest cell of each as the puncture point.

**Baselines.** Yen's k-shortest simple paths (exact) and the iterative edge penalty (×1.5 on both directions of every used segment). Overlap is the length of the shared segments divided by the shorter route.

**Weakness, visible in the numbers.** The classes are genuinely different, but they are often long: a class can be the shortest route plus a loop around a small park next to it (high overlap and high stretch at once). Edge penalty gives low overlap at 1.2× stretch but usually stays in one class. Yen gives near-copies (overlap ≈ 0.9) at 1.01× stretch.

## 3. Forman–Ricci curvature as a contraction order

**Formula.** On the undirected junction graph (shape points with degree 2 suppressed), with chordless cycles of length 3, 4 and 5 as 2-cells (city blocks), the augmented Forman curvature of edge e = uv is

  F(e) = 4 − deg(u) − deg(v) + 3·#triangles(e) + 2·#quadrangles(e) + 1·#pentagons(e).

The 3/2/1 weights come from Forman's (2003) formula with unit weights, where a k-cell contributes (6 − k), the 1-skeleton term being 4 − deg u − deg v. In a square grid each interior edge has degree 4 at both ends and is in 2 quadrangles: 4 − 8 + 4 = 0, so grids are flat; a star centre is negative; tightly triangulated blocks are positive. The node curvature is the mean over its incident edges, and every shape-point segment inherits the value of its junction edge.

**Hypothesis.** Contracting positive-curvature nodes (inside dense blocks) first and negative ones (bridges, hubs) last should build a good hierarchy cheaply.

**Orders compared.** All use the same witness search (500 settled nodes) and the same bidirectional upward query, without stall-on-demand.
- Edge difference: the classical lazy priority (shortcuts added − edges removed + contracted neighbours).
- Curvature: shape points first by lazy edge difference, then junctions in fixed order of −κ.
- Hybrid: edge difference − κ, lazy.
- Curvature-naive (fixture benchmark only): every node in fixed order of −κ. On the Chicago extract it made 1,633,887 shortcuts in 527.6 s, against 107,546 in 2.9 s for edge difference. It is not offered in the UI.

**Verdict, honestly.** Curvature alone loses to edge difference everywhere, by a little on small graphs and catastrophically on large dense ones: 823 s and 5.2 shortcuts per edge in Mexico City, against 15 s and 1.3. The hybrid ties edge difference within noise (a few hundred fewer shortcuts, query work within ±15%). Every CH answer matched Dijkstra exactly. None of the CH racers beat the existing Chain Bi-A* on query time once you count the build, and the build is paid on every load. The curvature *map* remains useful as a picture of where a city is tree-like versus gridded.

## Road loading fix (same branch)

Roads did not load for much of Mexico, the north of South America, Cuba and Israel. **Root cause:** the regional Overpass extracts (Dresel) have overlapping bounding boxes, and the loader tried the smallest box first. A tile outside the data actually held by an extract returns HTTP 200 with zero elements, and the loader accepted empty answers as "no roads here". Central America was asked first for Mexico City, Guadalajara, Cancún, Caracas and Medellín, and was empty there; Africa was asked first for Tel Aviv. Havana fell outside Central America's box and into North America, which was empty there.

**Fix:** an empty answer from a regional extract now falls through to the next mirror; only a global mirror can confirm an empty tile. Misses are remembered per ½° cell. The timeout is 35 s, there are two retry rounds (2 s and 6 s pauses), the user sees how many tiles failed and that Load more retries them, a dead mirror was removed, and the Central America box was corrected. Tile maths was already correct for negative coordinates; longitude now wraps across the antimeridian. Tests are in `test/loading.test.ts`.

## Benchmark results

Machine: the development box (Node 22, one thread). Times are wall-clock and noisy. "Settled" counts nodes taken off the queue. Pairs are random with a fixed seed.

### Bundled fixtures and real extracts

#### chicago fixture

Graph: 752 nodes, 903 directed edges, 121 junctions, 177 junction edges. Blocks: 11 triangles, 25 quadrangles, 13 pentagons. Forman–Ricci F on segments: mean -1.04, range -4…2; 74% negative, 21% flat, 5% positive (2 ms).

##### Contraction hierarchies (40 pairs)

| Method | Preprocess s | Shortcuts | Shortcuts / edge | Median settled | Mean settled | Median query ms | Exact |
|---|---:|---:|---:|---:|---:|---:|---:|
| CH · edge-difference | 0.03 | 873 | 0.97 | 18 | 18 | 0.028 | 40/40 |
| CH · curvature | 0.01 | 1,055 | 1.17 | 24 | 23 | 0.019 | 40/40 |
| CH · hybrid | 0.01 | 878 | 0.97 | 19 | 19 | 0.014 | 40/40 |
| CH · curvature-naive | 0.01 | 2,019 | 2.24 | 66 | 62 | 0.019 | 40/40 |
| A* | 0 | — | — | 93 | 116 | 0.034 | 40/40 |
| Bidirectional A* | 0 | — | — | 93 | 118 | 0.054 | 40/40 |
| Chain Bi-A* | 0.00 | — | — | 18 | 21 | 0.026 | 40/40 |

##### Free-energy routing, ρ = 1.4 (10 pairs)

At T = 1e-5 the most probable route equals the Dijkstra length on 10/10 pairs.

| T | Median E[C]/d* | Median H (nats) | Median KL | Median spread (length/d*) | Median corridor nodes | Median sweeps | Median ms |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.001 | 1.000 | 0.22 | 5.79 | 1.00 | 148 | 9 | 0.6 |
| 0.01 | 1.003 | 0.92 | 4.86 | 1.44 | 148 | 25 | 0.5 |
| 0.03 | 1.013 | 1.81 | 4.18 | 1.56 | 148 | 51 | 0.8 |
| 0.1 | 1.077 | 4.44 | 2.89 | 2.82 | 148 | 112 | 1.5 |
| 0.3 | 1.317 | 11.48 | 1.53 | 4.18 | 148 | 217 | 1.7 |

Monotonicity over 40 consecutive-T steps: E[C] fell 0×, KL rose 0× (both must be 0); path entropy fell 1×, spread fell 1× (not guaranteed).

##### Alternative routes, K = 4 (1 of 10 pairs had a road-free region ≥ 4 ha near the trip; 1 obstacles)

Class 0 equals the Dijkstra length on 1/1 pairs.

| Method | Mean routes | Mean distinct classes | Mean stretch of alternatives | Mean max stretch | Mean pairwise overlap | Median ms |
|---|---:|---:|---:|---:|---:|---:|
| Homotopy classes (exact per class) | 1.00 | 1.00 | — | — | — | 1.3 |
| Yen k-shortest (exact) | 4.00 | 1.00 | 1.033 | 1.049 | 0.445 | 1.9 |
| Edge penalty ×1.5 | 4.00 | 1.00 | 1.034 | 1.052 | 0.310 | 0.6 |

#### rome fixture

Graph: 885 nodes, 1,140 directed edges, 108 junctions, 131 junction edges. Blocks: 8 triangles, 7 quadrangles, 4 pentagons. Forman–Ricci F on segments: mean -0.53, range -4…3; 46% negative, 36% flat, 18% positive (1 ms).

##### Contraction hierarchies (40 pairs)

| Method | Preprocess s | Shortcuts | Shortcuts / edge | Median settled | Mean settled | Median query ms | Exact |
|---|---:|---:|---:|---:|---:|---:|---:|
| CH · edge-difference | 0.00 | 1,049 | 0.92 | 15 | 14 | 0.017 | 40/40 |
| CH · curvature | 0.00 | 1,067 | 0.94 | 17 | 17 | 0.015 | 40/40 |
| CH · hybrid | 0.00 | 1,036 | 0.91 | 13 | 14 | 0.013 | 40/40 |
| CH · curvature-naive | 0.00 | 1,041 | 0.91 | 36 | 37 | 0.014 | 40/40 |
| A* | 0 | — | — | 186 | 244 | 0.031 | 40/40 |
| Bidirectional A* | 0 | — | — | 212 | 225 | 0.068 | 40/40 |
| Chain Bi-A* | 0.00 | — | — | 29 | 29 | 0.023 | 40/40 |

##### Free-energy routing, ρ = 1.4 (10 pairs)

At T = 1e-5 the most probable route equals the Dijkstra length on 10/10 pairs.

| T | Median E[C]/d* | Median H (nats) | Median KL | Median spread (length/d*) | Median corridor nodes | Median sweeps | Median ms |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.001 | 1.000 | 0.48 | 21.74 | 1.00 | 390 | 21 | 0.6 |
| 0.01 | 1.026 | 11.02 | 16.66 | 1.27 | 390 | 137 | 2.6 |
| 0.03 | 1.109 | 24.19 | 12.73 | 1.65 | 390 | 271 | 5.0 |
| 0.1 | 1.362 | 49.64 | 8.55 | 2.54 | 390 | 538 | 9.1 |
| 0.3 | 2.014 | 94.57 | 4.89 | 3.31 | 390 | 981 | 16.8 |

Monotonicity over 40 consecutive-T steps: E[C] fell 0×, KL rose 0× (both must be 0); path entropy fell 0×, spread fell 0× (not guaranteed).

##### Alternative routes, K = 4 (6 of 10 pairs had a road-free region ≥ 4 ha near the trip; 8 obstacles)

Class 0 equals the Dijkstra length on 6/6 pairs.

| Method | Mean routes | Mean distinct classes | Mean stretch of alternatives | Mean max stretch | Mean pairwise overlap | Median ms |
|---|---:|---:|---:|---:|---:|---:|
| Homotopy classes (exact per class) | 1.33 | 1.33 | 2.405 | 2.405 | 0.662 | 0.7 |
| Yen k-shortest (exact) | 4.00 | 1.17 | 1.300 | 1.335 | 0.861 | 2.2 |
| Edge penalty ×1.5 | 3.83 | 1.17 | 1.447 | 1.641 | 0.718 | 0.3 |

#### lisbon fixture

Graph: 2,698 nodes, 3,694 directed edges, 456 junctions, 593 junction edges. Blocks: 25 triangles, 46 quadrangles, 28 pentagons. Forman–Ricci F on segments: mean -0.76, range -4…3; 53% negative, 36% flat, 11% positive (2 ms).

##### Contraction hierarchies (40 pairs)

| Method | Preprocess s | Shortcuts | Shortcuts / edge | Median settled | Mean settled | Median query ms | Exact |
|---|---:|---:|---:|---:|---:|---:|---:|
| CH · edge-difference | 0.01 | 3,479 | 0.94 | 21 | 20 | 0.026 | 40/40 |
| CH · curvature | 0.01 | 3,867 | 1.05 | 33 | 35 | 0.028 | 40/40 |
| CH · hybrid | 0.02 | 3,454 | 0.94 | 24 | 23 | 0.022 | 40/40 |
| CH · curvature-naive | 0.02 | 5,088 | 1.38 | 76 | 78 | 0.032 | 40/40 |
| A* | 0 | — | — | 433 | 546 | 0.065 | 40/40 |
| Bidirectional A* | 0 | — | — | 525 | 561 | 0.110 | 40/40 |
| Chain Bi-A* | 0.00 | — | — | 73 | 88 | 0.034 | 40/40 |

##### Free-energy routing, ρ = 1.4 (10 pairs)

At T = 1e-5 the most probable route equals the Dijkstra length on 10/10 pairs.

| T | Median E[C]/d* | Median H (nats) | Median KL | Median spread (length/d*) | Median corridor nodes | Median sweeps | Median ms |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.001 | 1.001 | 0.70 | 29.82 | 1.01 | 1,036 | 20 | 1.9 |
| 0.01 | 1.066 | 11.38 | 21.46 | 1.49 | 1,036 | 93 | 6.1 |
| 0.03 | 1.166 | 22.88 | 15.11 | 2.17 | 1,036 | 201 | 13.5 |
| 0.1 | 1.497 | 43.97 | 9.18 | 3.98 | 1,036 | 417 | 24.7 |
| 0.3 | 2.155 | 81.33 | 5.43 | 6.08 | 1,036 | 812 | 48.2 |

Monotonicity over 40 consecutive-T steps: E[C] fell 0×, KL rose 0× (both must be 0); path entropy fell 0×, spread fell 0× (not guaranteed).

##### Alternative routes, K = 4 (10 of 10 pairs had a road-free region ≥ 4 ha near the trip; 24 obstacles)

Class 0 equals the Dijkstra length on 10/10 pairs.

| Method | Mean routes | Mean distinct classes | Mean stretch of alternatives | Mean max stretch | Mean pairwise overlap | Median ms |
|---|---:|---:|---:|---:|---:|---:|
| Homotopy classes (exact per class) | 2.80 | 2.80 | 1.905 | 2.285 | 0.595 | 3.3 |
| Yen k-shortest (exact) | 4.00 | 1.10 | 1.110 | 1.132 | 0.742 | 10.0 |
| Edge penalty ×1.5 | 4.00 | 1.60 | 1.253 | 1.382 | 0.458 | 0.5 |

#### chicago (4 tiles)

Graph: 55,299 nodes, 92,287 directed edges, 7,684 junctions, 12,469 junction edges. Blocks: 405 triangles, 2,543 quadrangles, 871 pentagons. Forman–Ricci F on segments: mean -0.75, range -7…4; 57% negative, 34% flat, 9% positive (51 ms).

##### Contraction hierarchies (60 pairs)

| Method | Preprocess s | Shortcuts | Shortcuts / edge | Median settled | Mean settled | Median query ms | Exact |
|---|---:|---:|---:|---:|---:|---:|---:|
| CH · edge-difference | 3.02 | 107,546 | 1.17 | 242 | 235 | 0.607 | 60/60 |
| CH · curvature | 6.24 | 148,579 | 1.61 | 496 | 510 | 0.781 | 60/60 |
| CH · hybrid | 2.92 | 107,480 | 1.16 | 211 | 219 | 0.608 | 60/60 |
| A* | 0 | — | — | 5,142 | 6,640 | 1.147 | 60/60 |
| Bidirectional A* | 0 | — | — | 3,898 | 5,874 | 1.438 | 60/60 |
| Chain Bi-A* | 0.09 | — | — | 637 | 922 | 0.288 | 60/60 |

##### Free-energy routing, ρ = 1.4 (8 pairs)

At T = 1e-5 the most probable route equals the Dijkstra length on 8/8 pairs.

| T | Median E[C]/d* | Median H (nats) | Median KL | Median spread (length/d*) | Median corridor nodes | Median sweeps | Median ms |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.001 | 1.002 | 3.51 | 60.15 | 1.02 | 3,369 | 22 | 13.2 |
| 0.01 | 1.110 | 22.73 | 26.01 | 2.25 | 3,369 | 100 | 33.5 |
| 0.03 | 1.231 | 43.19 | 20.40 | 3.34 | 3,369 | 191 | 61.7 |
| 0.1 | 1.660 | 78.79 | 14.72 | 6.52 | 3,369 | 397 | 131.8 |
| 0.3 | 2.393 | 145.28 | 10.46 | 12.24 | 3,369 | 857 | 269.5 |

Monotonicity over 32 consecutive-T steps: E[C] fell 0×, KL rose 0× (both must be 0); path entropy fell 0×, spread fell 0× (not guaranteed).

##### Alternative routes, K = 4 (8 of 8 pairs had a road-free region ≥ 4 ha near the trip; 24 obstacles)

Class 0 equals the Dijkstra length on 8/8 pairs.

| Method | Mean routes | Mean distinct classes | Mean stretch of alternatives | Mean max stretch | Mean pairwise overlap | Median ms |
|---|---:|---:|---:|---:|---:|---:|
| Homotopy classes (exact per class) | 4.00 | 4.00 | 1.973 | 2.241 | 0.305 | 14.9 |
| Yen k-shortest (exact) | 4.00 | 1.00 | 1.007 | 1.010 | 0.882 | 148.5 |
| Edge penalty ×1.5 | 4.00 | 1.25 | 1.167 | 1.350 | 0.211 | 7.5 |

#### lisbon (9 tiles)

Graph: 154,683 nodes, 241,285 directed edges, 27,591 junctions, 38,003 junction edges. Blocks: 2,460 triangles, 2,716 quadrangles, 1,403 pentagons. Forman–Ricci F on segments: mean -0.71, range -6…4; 56% negative, 27% flat, 17% positive (131 ms).

##### Contraction hierarchies (60 pairs)

| Method | Preprocess s | Shortcuts | Shortcuts / edge | Median settled | Mean settled | Median query ms | Exact |
|---|---:|---:|---:|---:|---:|---:|---:|
| CH · edge-difference | 5.00 | 261,811 | 1.09 | 217 | 210 | 1.404 | 60/60 |
| CH · curvature | 133.94 | 577,017 | 2.39 | 934 | 937 | 1.906 | 60/60 |
| CH · hybrid | 4.63 | 259,414 | 1.08 | 221 | 210 | 1.206 | 60/60 |
| A* | 0 | — | — | 15,917 | 19,519 | 3.546 | 60/60 |
| Bidirectional A* | 0 | — | — | 12,609 | 18,054 | 4.643 | 60/60 |
| Chain Bi-A* | 0.17 | — | — | 2,682 | 3,553 | 1.007 | 60/60 |

##### Free-energy routing, ρ = 1.4 (8 pairs)

At T = 1e-5 the most probable route equals the Dijkstra length on 8/8 pairs.

| T | Median E[C]/d* | Median H (nats) | Median KL | Median spread (length/d*) | Median corridor nodes | Median sweeps | Median ms |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.001 | 1.002 | 3.66 | 67.83 | 1.05 | 3,790 | 34 | 19.6 |
| 0.01 | 1.095 | 28.29 | 42.91 | 2.26 | 3,790 | 175 | 66.3 |
| 0.03 | 1.342 | 49.74 | 28.48 | 4.10 | 3,790 | 367 | 127.4 |
| 0.1 | 1.930 | 86.15 | 17.22 | 5.88 | 3,790 | 859 | 277.5 |
| 0.3 | 3.126 | 177.72 | 11.41 | 11.87 | 3,790 | 1,929 | 613.5 |

Monotonicity over 32 consecutive-T steps: E[C] fell 0×, KL rose 0× (both must be 0); path entropy fell 1×, spread fell 0× (not guaranteed).

##### Alternative routes, K = 4 (8 of 8 pairs had a road-free region ≥ 4 ha near the trip; 24 obstacles)

Class 0 equals the Dijkstra length on 8/8 pairs.

| Method | Mean routes | Mean distinct classes | Mean stretch of alternatives | Mean max stretch | Mean pairwise overlap | Median ms |
|---|---:|---:|---:|---:|---:|---:|
| Homotopy classes (exact per class) | 4.00 | 4.00 | 2.220 | 2.663 | 0.275 | 23.3 |
| Yen k-shortest (exact) | 4.00 | 1.00 | 1.008 | 1.012 | 0.913 | 570.0 |
| Edge penalty ×1.5 | 4.00 | 1.38 | 1.223 | 1.398 | 0.166 | 12.1 |

#### mexico-city (9 tiles)

Graph: 154,750 nodes, 263,787 directed edges, 57,416 junctions, 86,431 junction edges. Blocks: 2,345 triangles, 14,512 quadrangles, 5,288 pentagons. Forman–Ricci F on segments: mean -0.71, range -9…4; 55% negative, 33% flat, 12% positive (290 ms).

##### Contraction hierarchies (60 pairs)

| Method | Preprocess s | Shortcuts | Shortcuts / edge | Median settled | Mean settled | Median query ms | Exact |
|---|---:|---:|---:|---:|---:|---:|---:|
| CH · edge-difference | 14.95 | 348,463 | 1.32 | 448 | 425 | 1.243 | 60/60 |
| CH · curvature | 822.89 | 1,360,857 | 5.16 | 1,690 | 1,582 | 3.937 | 60/60 |
| CH · hybrid | 16.50 | 345,628 | 1.31 | 488 | 439 | 1.605 | 60/60 |
| A* | 0 | — | — | 9,085 | 13,861 | 2.282 | 60/60 |
| Bidirectional A* | 0 | — | — | 4,987 | 8,990 | 3.001 | 60/60 |
| Chain Bi-A* | 0.21 | — | — | 2,232 | 3,780 | 1.478 | 60/60 |

##### Free-energy routing, ρ = 1.4 (8 pairs)

At T = 1e-5 the most probable route equals the Dijkstra length on 8/8 pairs.

| T | Median E[C]/d* | Median H (nats) | Median KL | Median spread (length/d*) | Median corridor nodes | Median sweeps | Median ms |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.001 | 1.000 | 0.27 | 25.00 | 1.04 | 1,858 | 15 | 8.8 |
| 0.01 | 1.022 | 4.92 | 20.85 | 1.98 | 1,858 | 65 | 17.9 |
| 0.03 | 1.090 | 10.80 | 15.39 | 3.25 | 1,858 | 139 | 19.4 |
| 0.1 | 1.507 | 25.54 | 10.41 | 9.10 | 1,858 | 284 | 30.9 |
| 0.3 | 2.138 | 52.29 | 6.37 | 20.11 | 1,858 | 512 | 47.4 |

Monotonicity over 32 consecutive-T steps: E[C] fell 0×, KL rose 0× (both must be 0); path entropy fell 1×, spread fell 0× (not guaranteed).

##### Alternative routes, K = 4 (8 of 8 pairs had a road-free region ≥ 4 ha near the trip; 24 obstacles)

Class 0 equals the Dijkstra length on 8/8 pairs.

| Method | Mean routes | Mean distinct classes | Mean stretch of alternatives | Mean max stretch | Mean pairwise overlap | Median ms |
|---|---:|---:|---:|---:|---:|---:|
| Homotopy classes (exact per class) | 4.00 | 4.00 | 2.111 | 2.420 | 0.467 | 14.6 |
| Yen k-shortest (exact) | 4.00 | 1.00 | 1.006 | 1.008 | 0.892 | 405.4 |
| Edge penalty ×1.5 | 4.00 | 1.38 | 1.220 | 1.348 | 0.171 | 14.7 |

#### rome (6 tiles)

Graph: 159,127 nodes, 222,078 directed edges, 15,882 junctions, 23,163 junction edges. Blocks: 1,222 triangles, 2,401 quadrangles, 1,361 pentagons. Forman–Ricci F on segments: mean -0.73, range -6…4; 59% negative, 27% flat, 14% positive (147 ms).

##### Contraction hierarchies (60 pairs)

| Method | Preprocess s | Shortcuts | Shortcuts / edge | Median settled | Mean settled | Median query ms | Exact |
|---|---:|---:|---:|---:|---:|---:|---:|
| CH · edge-difference | 2.90 | 237,943 | 1.07 | 144 | 148 | 1.469 | 60/60 |
| CH · curvature | 7.67 | 283,927 | 1.28 | 393 | 416 | 1.657 | 60/60 |
| CH · hybrid | 3.16 | 236,808 | 1.07 | 163 | 148 | 1.441 | 60/60 |
| A* | 0 | — | — | 16,746 | 21,378 | 3.564 | 60/60 |
| Bidirectional A* | 0 | — | — | 12,243 | 14,150 | 4.620 | 60/60 |
| Chain Bi-A* | 0.12 | — | — | 1,460 | 1,701 | 0.595 | 60/60 |

##### Free-energy routing, ρ = 1.4 (8 pairs)

At T = 1e-5 the most probable route equals the Dijkstra length on 8/8 pairs.

| T | Median E[C]/d* | Median H (nats) | Median KL | Median spread (length/d*) | Median corridor nodes | Median sweeps | Median ms |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.001 | 1.001 | 1.53 | 47.94 | 1.05 | 1,907 | 24 | 7.0 |
| 0.01 | 1.079 | 29.91 | 33.23 | 1.95 | 1,907 | 130 | 17.1 |
| 0.03 | 1.239 | 36.23 | 20.05 | 3.27 | 1,907 | 292 | 30.3 |
| 0.1 | 1.680 | 72.33 | 13.52 | 7.52 | 1,907 | 667 | 59.9 |
| 0.3 | 2.564 | 127.04 | 7.77 | 11.44 | 1,907 | 1,318 | 116.4 |

Monotonicity over 32 consecutive-T steps: E[C] fell 0×, KL rose 0× (both must be 0); path entropy fell 2×, spread fell 0× (not guaranteed).

##### Alternative routes, K = 4 (8 of 8 pairs had a road-free region ≥ 4 ha near the trip; 24 obstacles)

Class 0 equals the Dijkstra length on 8/8 pairs.

| Method | Mean routes | Mean distinct classes | Mean stretch of alternatives | Mean max stretch | Mean pairwise overlap | Median ms |
|---|---:|---:|---:|---:|---:|---:|
| Homotopy classes (exact per class) | 4.00 | 4.00 | 2.202 | 2.517 | 0.279 | 25.5 |
| Yen k-shortest (exact) | 4.00 | 1.00 | 1.014 | 1.019 | 0.902 | 1243.4 |
| Edge penalty ×1.5 | 4.00 | 1.38 | 1.235 | 1.411 | 0.269 | 13.8 |

#### sao-paulo (9 tiles)

Graph: 230,793 nodes, 380,912 directed edges, 47,032 junctions, 70,418 junction edges. Blocks: 3,572 triangles, 6,984 quadrangles, 4,593 pentagons. Forman–Ricci F on segments: mean -0.83, range -6…4; 60% negative, 26% flat, 14% positive (268 ms).

##### Contraction hierarchies (60 pairs)

| Method | Preprocess s | Shortcuts | Shortcuts / edge | Median settled | Mean settled | Median query ms | Exact |
|---|---:|---:|---:|---:|---:|---:|---:|
| CH · edge-difference | 16.18 | 465,093 | 1.22 | 360 | 375 | 2.113 | 60/60 |
| CH · curvature | 875.60 | 1,472,213 | 3.86 | 1,360 | 1,478 | 4.930 | 60/60 |
| CH · hybrid | 16.99 | 461,891 | 1.21 | 414 | 378 | 2.091 | 60/60 |
| A* | 0 | — | — | 15,543 | 20,644 | 4.607 | 60/60 |
| Bidirectional A* | 0 | — | — | 8,919 | 13,701 | 5.063 | 60/60 |
| Chain Bi-A* | 0.32 | — | — | 2,040 | 2,964 | 1.031 | 60/60 |

##### Free-energy routing, ρ = 1.4 (8 pairs)

At T = 1e-5 the most probable route equals the Dijkstra length on 8/8 pairs.

| T | Median E[C]/d* | Median H (nats) | Median KL | Median spread (length/d*) | Median corridor nodes | Median sweeps | Median ms |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.001 | 1.000 | 0.26 | 42.06 | 1.00 | 2,343 | 31 | 13.3 |
| 0.01 | 1.048 | 12.57 | 26.88 | 1.99 | 2,343 | 107 | 26.6 |
| 0.03 | 1.230 | 21.07 | 19.97 | 3.23 | 2,343 | 221 | 42.0 |
| 0.1 | 1.566 | 42.55 | 13.84 | 6.10 | 2,343 | 433 | 86.5 |
| 0.3 | 2.322 | 89.27 | 9.40 | 13.41 | 2,343 | 926 | 167.0 |

Monotonicity over 32 consecutive-T steps: E[C] fell 0×, KL rose 0× (both must be 0); path entropy fell 1×, spread fell 0× (not guaranteed).

##### Alternative routes, K = 4 (8 of 8 pairs had a road-free region ≥ 4 ha near the trip; 24 obstacles)

Class 0 equals the Dijkstra length on 8/8 pairs.

| Method | Mean routes | Mean distinct classes | Mean stretch of alternatives | Mean max stretch | Mean pairwise overlap | Median ms |
|---|---:|---:|---:|---:|---:|---:|
| Homotopy classes (exact per class) | 4.00 | 4.00 | 2.067 | 2.441 | 0.281 | 29.8 |
| Yen k-shortest (exact) | 4.00 | 1.00 | 1.003 | 1.004 | 0.898 | 1168.0 |
| Edge penalty ×1.5 | 4.00 | 1.00 | 1.121 | 1.181 | 0.113 | 32.2 |

Exactness failures: 0

"4 tiles" etc. are square groups of ½° Overpass tiles around the city centre.

## 4. Additional racers and bio-inspired lab modes

Five further algorithms sit on the same CSR graph and live filament/overlay renderer:

- **D* Lite (exact incremental replanner, Koenig & Likhachev 2002)** — `web/src/search/dstar.ts`. Searches backward from goal to start with one-step lookahead `rhs[u]` and consistent haversine heuristic `h(start, u)`. Cached per `(graph, start, goal)`: when road segments are closed or reopened, it updates only affected tail vertices and performs an incremental local repair wave instead of restarting from scratch. Matches Dijkstra 100% before and after closures.
- **Arc Flags (exact 16-cell spatial pruning, Lauther 2004 / Möhring et al. 2007)** — `web/src/lab/arcflags.ts`. Partitions the loaded graph into 16 balanced spatial cells via a 4-level k-d split, contracts intra-region degree-2 chains (keeping all region-boundary nodes uncontracted), and runs backward Dijkstra from each region's boundary nodes to set 16-bit edge flags (streaming cell progress to the canvas). Interior edges of degree-2 chains stay open so mid-chain starts reach their exit junction cleanly, while junction entry edges enforce exact pruning. Matches Dijkstra 100% and draws the target cell boundary on the map.
- **Delta-Stepping (exact bucketed shortest path, Meyer & Sanders 2003)** — `web/src/search/algorithms.ts`. Auto-selects `Δ = max(15 m, 1.5 × median edge length)`, repeatedly relaxes light edges (`≤ Δ`) inside each distance bucket, finalises the bucket in distance order, and relaxes heavy edges (`> Δ`). Pulses outward in quantized waves and matches Dijkstra 100%.
- **Physarum polycephalum (slime mould, Tero et al. 2010 — heuristic Lab mode)** — `web/src/lab/physarum.ts`. Runs on the ρ-corridor subgraph around `(start, goal)`. Solves the nodal pressure Laplacian `L(D) p = b` with warm-started Jacobi-preconditioned Conjugate Gradient, updates tube conductivities via `D_e ← max(D_min, D_e + Δt (f(|Q_e|) − γ D_e))`, streams glowing amber veins as they thicken and self-prune, and extracts a valid directed drivable spine on `g`, reporting true length and stretch vs Dijkstra.
- **Ant Colony Optimization (MMAS, Stützle & Hoos 2000 — heuristic Lab mode)** — `web/src/lab/aco.ts`. Virtual ants traverse the directed ρ-corridor guided by `τ^α · η^β` with a local haversine progress heuristic `η` (avoiding immediate U-turns and loop-erasing walks), evaporating pheromones and reinforcing iteration-best and global-best trails while streaming emerald/cyan pheromone waves and reporting best-found length and stretch vs Dijkstra.
