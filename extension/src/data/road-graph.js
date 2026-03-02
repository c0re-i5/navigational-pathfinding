/**
 * Road Graph — Real road data from OpenStreetMap
 * ═══════════════════════════════════════════════════════
 *
 * Fetches road network data via the Overpass API, builds a graph where
 * nodes are OSM intersections and edges are road segments with real
 * distances. Caches results in IndexedDB so the same area doesn't
 * re-download.
 *
 * Graph interface (consumed by pathfinding.js):
 *   getNeighbors(nodeId) → [{node, cost}]
 *   heuristic(a, b)      → haversine distance in meters
 *   getNodeLatLng(nodeId) → {lat, lng}
 *   snapToNearest(lat, lng) → nodeId
 */

class RoadGraph {
  constructor() {
    this.nodes = new Map();       // nodeId (string) → {lat, lng}
    this.adjacency = new Map();   // nodeId → [{node, cost}]
    this.nodeCount = 0;
    this.edgeCount = 0;
  }

  // ─────────────────────────────────────────────────────
  // Graph interface (used by pathfinding algorithms)
  // ─────────────────────────────────────────────────────

  getNeighbors(nodeId) {
    return this.adjacency.get(nodeId) || [];
  }

  getNodeLatLng(nodeId) {
    return this.nodes.get(nodeId);
  }

  heuristic(a, b) {
    const na = this.nodes.get(a);
    const nb = this.nodes.get(b);
    if (!na || !nb) return Infinity;
    return haversineDistance(na.lat, na.lng, nb.lat, nb.lng);
  }

  /**
   * Find the nearest graph node to a given lat/lng.
   * Brute-force O(n) — fast enough for a few thousand nodes.
   */
  snapToNearest(lat, lng) {
    let bestId = null;
    let bestDist = Infinity;

    for (const [id, pos] of this.nodes) {
      // Only snap to nodes that have edges (are part of the road network)
      if (!this.adjacency.has(id) || this.adjacency.get(id).length === 0) continue;
      const d = haversineDistance(lat, lng, pos.lat, pos.lng);
      if (d < bestDist) {
        bestDist = d;
        bestId = id;
      }
    }

    return { nodeId: bestId, distance: bestDist };
  }

  // ─────────────────────────────────────────────────────
  // Build graph from Overpass API response
  // ─────────────────────────────────────────────────────

  buildFromOverpassData(elements) {
    this.nodes.clear();
    this.adjacency.clear();
    this.edgeCount = 0;

    // Pass 1: Collect all node positions
    const nodePositions = new Map();
    for (const el of elements) {
      if (el.type === 'node' && el.lat !== undefined) {
        nodePositions.set(String(el.id), { lat: el.lat, lng: el.lon });
      }
    }

    // Pass 2: Process ways → build edges
    for (const el of elements) {
      if (el.type !== 'way' || !el.nodes || !el.tags) continue;
      if (!el.tags.highway) continue;

      const wayNodes = el.nodes.map(String);
      const isOneway = this._isOneway(el.tags);
      const isReverse = this._isReverseOneway(el.tags);

      for (let i = 0; i < wayNodes.length - 1; i++) {
        const a = wayNodes[i];
        const b = wayNodes[i + 1];
        const posA = nodePositions.get(a);
        const posB = nodePositions.get(b);
        if (!posA || !posB) continue;

        // Register nodes
        if (!this.nodes.has(a)) this.nodes.set(a, posA);
        if (!this.nodes.has(b)) this.nodes.set(b, posB);

        const dist = haversineDistance(posA.lat, posA.lng, posB.lat, posB.lng);

        if (isReverse) {
          // Reverse one-way: only b → a
          this._addEdge(b, a, dist);
        } else if (isOneway) {
          // Forward one-way: only a → b
          this._addEdge(a, b, dist);
        } else {
          // Bidirectional
          this._addEdge(a, b, dist);
          this._addEdge(b, a, dist);
        }
      }
    }

    this.nodeCount = this.nodes.size;
  }

  _addEdge(from, to, cost) {
    if (!this.adjacency.has(from)) this.adjacency.set(from, []);
    this.adjacency.get(from).push({ node: to, cost });
    this.edgeCount++;
  }

  _isOneway(tags) {
    if (tags.oneway === 'yes' || tags.oneway === '1' || tags.oneway === 'true') return true;
    if (tags.junction === 'roundabout') return true;
    if (tags.highway === 'motorway' || tags.highway === 'motorway_link') return true;
    return false;
  }

  _isReverseOneway(tags) {
    return tags.oneway === '-1' || tags.oneway === 'reverse';
  }

  // ─────────────────────────────────────────────────────
  // Overpass API fetching
  // ─────────────────────────────────────────────────────

  static buildOverpassQuery(bounds) {
    const s = bounds.south.toFixed(6);
    const w = bounds.west.toFixed(6);
    const n = bounds.north.toFixed(6);
    const e = bounds.east.toFixed(6);

    const highways = [
      'motorway', 'trunk', 'primary', 'secondary', 'tertiary',
      'residential', 'service', 'unclassified', 'living_street',
      'motorway_link', 'trunk_link', 'primary_link',
      'secondary_link', 'tertiary_link'
    ].join('|');

    return `[out:json][timeout:30];
way["highway"~"^(${highways})$"](${s},${w},${n},${e});
out body;
>;
out skel qt;`;
  }

  static async fetchFromOverpass(bounds, onProgress = null) {
    const query = RoadGraph.buildOverpassQuery(bounds);
    const endpoints = [
      'https://overpass-api.de/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter',
    ];

    let lastError = null;

    for (const endpoint of endpoints) {
      try {
        if (onProgress) onProgress(`Fetching roads from ${new URL(endpoint).hostname}...`);

        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query),
        });

        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}: ${resp.statusText}`);
        }

        const data = await resp.json();

        if (!data.elements || data.elements.length === 0) {
          throw new Error('No road data returned for this area');
        }

        return data;
      } catch (err) {
        lastError = err;
        if (onProgress) onProgress(`${new URL(endpoint).hostname} failed, trying fallback...`);
      }
    }

    throw new Error(`All Overpass endpoints failed: ${lastError?.message}`);
  }

  // ─────────────────────────────────────────────────────
  // IndexedDB cache
  // ─────────────────────────────────────────────────────

  static _cacheKey(bounds) {
    // Round to ~500m grid for cache keys
    const r = (v, d) => (Math.round(v / d) * d).toFixed(4);
    return `${r(bounds.south, 0.005)},${r(bounds.west, 0.005)},${r(bounds.north, 0.005)},${r(bounds.east, 0.005)}`;
  }

  static async _openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('road-graph-cache', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('tiles')) {
          db.createObjectStore('tiles');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  static async getCached(bounds) {
    try {
      const db = await RoadGraph._openDB();
      const key = RoadGraph._cacheKey(bounds);
      return new Promise((resolve) => {
        const tx = db.transaction('tiles', 'readonly');
        const store = tx.objectStore('tiles');
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  }

  static async putCached(bounds, data) {
    try {
      const db = await RoadGraph._openDB();
      const key = RoadGraph._cacheKey(bounds);
      return new Promise((resolve) => {
        const tx = db.transaction('tiles', 'readwrite');
        const store = tx.objectStore('tiles');
        store.put(data, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Cache write failure is non-fatal
    }
  }

  // ─────────────────────────────────────────────────────
  // High-level: load graph with caching
  // ─────────────────────────────────────────────────────

  static async load(bounds, onProgress = null) {
    const graph = new RoadGraph();

    // Check cache first
    if (onProgress) onProgress('Checking cache...');
    const cached = await RoadGraph.getCached(bounds);

    let data;
    if (cached) {
      if (onProgress) onProgress('Loading from cache...');
      data = cached;
    } else {
      data = await RoadGraph.fetchFromOverpass(bounds, onProgress);
      // Cache for next time
      if (onProgress) onProgress('Caching road data...');
      await RoadGraph.putCached(bounds, data);
    }

    if (onProgress) onProgress('Building road graph...');
    graph.buildFromOverpassData(data.elements);

    if (graph.nodeCount === 0) {
      throw new Error('No roads found in this area. Try zooming in to a city area.');
    }

    return graph;
  }
}
