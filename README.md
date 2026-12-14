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

- Search a city (Nominatim) or use Chicago, Rome, or Thunder Bay. A search loads a window around the result, not the entire municipal boundary.
- **Load view** fetches the roads currently on screen, if the long side is at most 3.2 km.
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
| Chain Bi-A* | Yes | Experimental. Degree-2 chains are contracted, then bidirectional A* runs on the junctions and the path is unpacked. See `docs/NOVEL_IDEAS.md`. |

Every finished route is checked against Dijkstra: the path has to be a walk on forward edges, and the table shows the percent gap to the optimal length. `web/test/harness.test.ts` runs the same check on a directed grid and on saved extracts of Chicago, Rome, and Thunder Bay, all of which contain one-way streets.

## Benchmark

One seeded run of `npm run bench`, 24 reachable pairs per graph. Wall-clock figures under a millisecond move around between runs; expansion counts do not. Chain Bi-A* times include rebuilding the contracted graph on every query. ALT’s query column does not include landmark construction; that cost is the preprocess line under each graph.

Chain Bi-A* is exact on every pair below (mean gap 0). It expands fewer nodes than A* and bidirectional A* on the road graphs, and it is slower, because contraction costs more than the smaller search saves at this size. On a plain grid, where there is nothing to contract, it matches bidirectional A* on expansions and loses on time.

| Graph | A* expanded / ms | Bi-A* expanded / ms | Chain Bi-A* expanded / ms |
|---|---:|---:|---:|
| Directed grid 14×14 (196 nodes) | 30 / 0.029 | 32 / 0.075 | 32 / 0.880 |
| Chain grid, 6 shape points (736 nodes) | 109 / 0.035 | 115 / 0.172 | 12 / 0.588 |
| Chicago extract (752 nodes, mostly one-way) | 94 / 0.027 | 156 / 0.111 | 26 / 0.720 |
| Rome extract (885 nodes) | 150 / 0.034 | 205 / 0.107 | 29 / 0.760 |
| Thunder Bay extract (998 nodes, mostly two-way) | 112 / 0.052 | 110 / 0.212 | 20 / 1.115 |

Greedy is often exact on these pairs and sometimes not. Mean gap versus Dijkstra: 0.76% on the grid, 5.66% Chicago, 2.43% Rome, 2.92% Thunder Bay. Bounded A* stays exact, and on these graphs it expands more nodes than plain A* because the greedy sprint is counted and the ceiling does not remove enough of the search to pay for it. The full table is in `docs/NOVEL_IDEAS.md`.

## Data and attribution

Road geometry and tags are from OpenStreetMap, © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/). The app requests a drivable subset (motorway down through residential and living street, including links) through public Overpass instances, in this order: the [Dresel](https://ovp.dresel.systems/) continent extract for the window, VK Maps (`maps.mail.ru` and `maps.vk.com`), [private.coffee](https://overpass.private.coffee/), the older kumi host, and the FOSSGIS instance last. Those servers are best-effort. FOSSGIS in particular asks apps not to use it as a general road API; it is only a last resort. Queries are limited to a 3.2 km window and a 25 s / 16 MB Overpass cap.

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
