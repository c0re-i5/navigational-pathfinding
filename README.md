# Pathfinder

A static page for point-to-point search on real directed road networks. Search any city, load the streets in view from OpenStreetMap, drop a start and a goal, and watch several algorithms race. No backend, no API key, no paid service.

The previous browser app lives in `extension/` and is kept for history. It is not the app described below.

## Run it

```bash
cd web
npm install
npm test
npm run dev
```

Open `http://localhost:5173`. `npm run bench` prints the expansion and timing table. `npm run build` typechecks and writes a static bundle to `web/dist/`.

## What you can do

- Search a city (Nominatim) or use Chicago, Rome, or Lisbon. A city button loads that municipality, tiled so a single Overpass call is never asked to build the whole thing.
- **Load view** fetches the roads currently on screen. **Load more** adds the area you have panned to, or one more ring of tiles if the view is already loaded. The loader stops at 180 tiles, which is larger than Chicago or Rome.
- Click once for the start and again for the goal. The click snaps to the nearest loaded intersection within 80 m.
- Pick algorithms and press **Race**. The search runs in a Web Worker. The map plays the expansions back on one canvas.
- Pause, step, and the speed slider control playback only. The table is the measured run, not the animation.
- **Close roads** drops a segment out of the graph and reruns the race. Closed segments are not driven in either direction.

Loaded areas are cached in IndexedDB. If a mirror fails, the loader tries the next one and shows the error.

## Algorithms

Edge weights are haversine lengths in meters. On that weighting the straight-line distance is a consistent heuristic: `h(u) <= w(u, v) + h(v)`. Searches that need it use that fact and do not reopen settled nodes. Weighted A* and greedy best-first are not consistent; they are labeled not optimal instead of being patched into looking exact.

Backward searches walk the reversed graph. A one-way street is not legal in the other direction.

| Algorithm | Optimal | What it actually does |
|---|---|---|
| Dijkstra | Yes | Reference. Settle by distance traveled. |
| A* | Yes | Same, ordered by `g + h`. |
| Weighted A* | No | Priority `g + 1.5 h`. The first time the goal is settled can be early. |
| Greedy best-first | No | Priority is `h` only. |
| Bidirectional Dijkstra | Yes | Forward on outgoing edges, backward on incoming edges. Stop when the sum of the two frontier distances is at least the best meeting path. |
| Bidirectional A* | Yes | The same search on reduced costs `w(u,v) - π(u) + π(v)` with `π(v) = (h(v, goal) - h(v, start)) / 2` (Goldberg and Harrelson). |
| ALT | Yes | A* with four farthest landmarks. The heuristic is the best triangle lower bound from distances to and from those landmarks. Landmark construction is once per load (and once per set of closures). |
| Bounded A* | Yes | A forward greedy search builds a feasible ceiling. A* then ignores any node that cannot beat it. If the pruned search finds nothing better, the greedy route is kept, and it is a real directed path. |
| Corridor A* | No | A* inside a band around that greedy route. The band can cut off the shortest path. |
| Chain Bi-A* | Yes | Experimental. Degree-2 chains are contracted once when the roads load, then each query is bidirectional A* on the junctions. See `docs/NOVEL_IDEAS.md`. |
| CH · edge difference | Yes | Lab. Contraction hierarchy in the standard edge-difference order; see `docs/LAB.md`. |
| CH · curvature order | Yes | Lab. Shape points first, then junctions by Forman–Ricci curvature. Slow on big loads. |
| CH · ED + curvature | Yes | Lab. Edge-difference priority minus the node's curvature. |

The Lab panel also has free-energy routing (randomised shortest paths with a temperature slider and a flow overlay), route classes around holes (homology signatures), and a curvature map. None of these are racers; see `docs/LAB.md` for the formulas, the limits and the benchmark.

Every finished route is checked against Dijkstra: the path has to be a walk on forward edges, and the table shows the percent gap to the optimal length. `web/test/harness.test.ts` runs the same check on a directed grid and on saved extracts of Chicago, Rome, and Lisbon, all of which contain one-way streets. It also checks that a city-sized window splits into a stable tile grid and that two tiles sharing a border merge into one graph.

## How big an area loads

The previous limit was a hard 3.2 km side. That is what made a city impossible. A single Overpass call also fails on a whole municipality, by timeout or by response size. Drawing every edge on the main thread would hitch after that, but it was not the wall you hit.

v2 splits the request into 0.06° tiles (about 6.7 km north–south), fetches three at a time, caches each tile in IndexedDB, and builds the graph in a worker. Above 8 tiles the status line warns and continues. At 180 tiles it stops. Chicago’s boundary is 56 tiles and Rome’s is 108, so both fit.

Measured with that loader:

| Area | Tiles | Fetch | Build | Chain contraction | Graph |
|---|---:|---:|---:|---:|---|
| Chicago city boundary | 56 | 59 s | 0.24 s | 0.81 s | 359,603 nodes, 656,545 edges, 60,751 junctions, about 40 × 47 km |
| Lisbon city boundary, in the browser | 9 | 16–24 s | included | 0.25–0.30 s | about 154,000 nodes, 240,000 edges, 30,000 junctions, 16 × 20 km |

One Chicago tile failed in that timed run after every mirror returned an error. The loader now retries a failed tile once. A later load of the same city is served from IndexedDB.

On the Lisbon graph a 3.14 km route was exact for every optimal algorithm. Chain Bi-A* expanded 96 nodes in 2.9 ms, A* 738 in 2.4 ms, bidirectional A* 506 in 6.5 ms. Greedy was valid and 43% longer.

### Additional racers & Lab modes

- **Racers:** `D* Lite` (exact incremental replanner that locally repairs routes on road closures), `Arc Flags` (exact 16-cell k-d spatial pruning with streamed build progress and target-region highlight), and `Delta-Stepping` (exact bucketed light/heavy edge waves). All three match Dijkstra 100% on directed OSM graphs.
- **Lab modes:** `Free energy` (Boltzmann / randomised shortest paths + live Anneal), `Route classes` (homotopy/homology alternatives with obstacle rays), `Curvature` (Forman–Ricci per street), `Physarum` (Tero et al. slime-mould adaptive tube network, heuristic), and `Ant colony` (MMAS pheromone trails, heuristic). Full notes and measurements live in `docs/LAB.md`.

## Benchmark

One seeded run of `npm run bench`, 24 reachable pairs per graph. Chain contraction and ALT landmarks are timed once and left out of the query column. Sub-millisecond times move between runs. Chain Bi-A* matched Dijkstra on every pair.

| Graph | A* expanded / ms | Bidirectional A* expanded / ms | Chain Bi-A* expanded / ms | Chain prep |
|---|---:|---:|---:|---:|
| Directed grid 14×14 (196 nodes) | 30 / 0.030 | 32 / 0.074 | 32 / 0.117 | 2.1 ms |
| Chain grid, 6 shape points (736 nodes) | 109 / 0.034 | 115 / 0.150 | 10 / 0.049 | 2.6 ms |
| Large chain grid 30×30 (11,340 nodes) | 774 / 0.294 | 895 / 1.200 | 72 / 0.179 | 30 ms |
| Chicago extract (752 nodes) | 94 / 0.029 | 156 / 0.085 | 24 / 0.034 | 1.5 ms |
| Rome extract (885 nodes) | 150 / 0.036 | 205 / 0.102 | 27 / 0.036 | 1.3 ms |
| Lisbon extract (2,698 nodes) | 597 / 0.161 | 703 / 0.297 | 112 / 0.123 | 5.6 ms |

On the 11,340-node grid, a chain query is faster than A* and about 7× faster than bidirectional A* after the 30 ms contraction. On the small Chicago extract it ties A* on time and still expands about 4× fewer nodes. Greedy mean gap versus Dijkstra: 0.76% on the small grid, 5.66% Chicago, 2.43% Rome, 13.71% Lisbon. The full table is in `docs/NOVEL_IDEAS.md`.

## Data and attribution

Road geometry and tags are from OpenStreetMap, © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/). The app requests a drivable subset (motorway down through residential and living street, including links) through public Overpass instances, in this order: the [Dresel](https://ovp.dresel.systems/) continent extract for the window, VK Maps (`maps.mail.ru` and `maps.vk.com`), [private.coffee](https://overpass.private.coffee/), and the FOSSGIS instance last. Those servers are best-effort. A regional Dresel extract that answers with zero ways is not trusted, because the continent boxes overlap (Central America's box covers most of Mexico, Caracas and Havana; Africa's covers Tel Aviv) and a tile outside an extract comes back as HTTP 200 with no roads. The loader then asks the next extract or a global mirror, and only a global mirror can confirm an empty tile. Failed tiles are retried twice, after 2 s and 6 s, and the status line names the last error. FOSSGIS in particular asks apps not to use it as a general road API; it is only a last resort. Each tile is one query with a 30 s / 32 MB cap. The drivable highway filter omits service roads and footways.

The basemap is the [OpenFreeMap](https://openfreemap.org/) dark vector style, drawn with [MapLibre GL](https://maplibre.org/). Place search uses the public [Nominatim](https://nominatim.openstreetmap.org/) service: one request at a time, no per-keystroke traffic, results cached in the tab. Their [usage policy](https://operations.osmfoundation.org/policies/nominatim/) applies.

## What v1 claimed, and what was dropped

`extension/`, `algorithms/`, and `docs/ALGORITHMS.md` are the previous project. These were removed from v2 and should not be read as working algorithms:

- Wave Interference
- Phased / multi-frequency wave search
- Convergent Wave, described as a resistor network the code never built
- Quantum Corridor Collapse
- Entangled Frontier / “Grover”

Bounded A* is the old greedy-sprint-plus-ceiling idea (the part of “Surge” that can be exact), under a plain name. Corridor A* is the band restriction, labeled not optimal. The v1 JavaScript also ran the backward leg of bidirectional search on outgoing edges, and the weighted sprint did not reopen closed nodes. Those bugs are not carried over. There is no fallback from a failed directed search to an undirected path.

## License

[MIT](LICENSE) © 2026 c0re-i5.
