// Pure data model of the city: road grid, districts, block plans and points of
// interest. WorldGenerator turns this into meshes; AI, traffic, missions and the
// map all read from the same structure so everything stays consistent.
import { makeRng, clamp } from '../core/Utils.js';

export const CITY = {
  CELL: 80,          // block pitch (metres)
  LINES: 16,         // road lines per axis -> 15x15 blocks
  HALF: 600,         // world extends -600..600
  SIDEWALK: 4,
  ROAD: 16,          // standard road width
  AVENUE: 24,        // central avenues
  HIGHWAY: 26,       // perimeter highway
  KERB_H: 0.18,
};

/** World X (or Z) coordinate of road line `i`. */
export const lineAt = (i) => -CITY.HALF + i * CITY.CELL;

/** Width of road line `i`. */
export function roadWidth(i) {
  if (i === 0 || i === CITY.LINES - 1) return CITY.HIGHWAY;
  if (i === 7 || i === 8) return CITY.AVENUE;
  return CITY.ROAD;
}

export const DISTRICTS = {
  downtown:    { name: 'Kestrel Heights', color: 0x2b3140 },
  residential: { name: 'Marrow Park',     color: 0x2f3a30 },
  industrial:  { name: 'Ironvale',        color: 0x3a332b },
  outskirts:   { name: 'Dust Flats',      color: 0x3d3a2e },
};

export function districtAtPoint(x, z) {
  const d = Math.max(Math.abs(x), Math.abs(z));
  if (d > 440) return 'outskirts';
  if (d < 175) return 'downtown';
  return x + z < 0 ? 'residential' : 'industrial';
}

export class CityLayout {
  constructor(seed = 20260815) {
    this.rng = makeRng(seed);
    this.blocks = [];
    this.blockAt = new Map();       // "i,j" -> block
    this.nodes = [];                // road graph
    this.nodeGrid = [];
    this.edges = [];
    this.pois = [];
    this.parkingSpots = [];         // world positions for parked cars
    this.enemyCamps = [];           // hostile spawn clusters

    this._buildGraph();
    this._planBlocks();
    this._placePOIs();
  }

  // ------------------------------------------------------------- road graph
  _buildGraph() {
    const N = CITY.LINES;
    for (let i = 0; i < N; i++) {
      this.nodeGrid[i] = [];
      for (let j = 0; j < N; j++) {
        const node = {
          id: this.nodes.length, i, j,
          x: lineAt(i), z: lineAt(j),
          neighbors: [],
          // Intersections of two wide roads get traffic lights.
          light: (roadWidth(i) > CITY.ROAD || roadWidth(j) > CITY.ROAD) && i > 0 && i < N - 1 && j > 0 && j < N - 1,
        };
        this.nodes.push(node);
        this.nodeGrid[i][j] = node;
      }
    }
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const n = this.nodeGrid[i][j];
        if (i > 0) n.neighbors.push(this.nodeGrid[i - 1][j]);
        if (i < N - 1) n.neighbors.push(this.nodeGrid[i + 1][j]);
        if (j > 0) n.neighbors.push(this.nodeGrid[i][j - 1]);
        if (j < N - 1) n.neighbors.push(this.nodeGrid[i][j + 1]);
      }
    }
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const n = this.nodeGrid[i][j];
        if (i < N - 1) this.edges.push([n, this.nodeGrid[i + 1][j]]);
        if (j < N - 1) this.edges.push([n, this.nodeGrid[i][j + 1]]);
      }
    }
  }

  nodeAt(i, j) {
    if (i < 0 || j < 0 || i >= CITY.LINES || j >= CITY.LINES) return null;
    return this.nodeGrid[i][j];
  }

  /** Closest graph node to a world point. */
  nearestNode(x, z) {
    const i = clamp(Math.round((x + CITY.HALF) / CITY.CELL), 0, CITY.LINES - 1);
    const j = clamp(Math.round((z + CITY.HALF) / CITY.CELL), 0, CITY.LINES - 1);
    return this.nodeGrid[i][j];
  }

  randomNode(rng = Math.random) {
    return this.nodes[Math.floor(rng() * this.nodes.length) % this.nodes.length];
  }

  /** A random point on the tarmac, useful for spawning traffic. */
  randomRoadPoint(rng = Math.random) {
    const e = this.edges[Math.floor(rng() * this.edges.length) % this.edges.length];
    const t = rng();
    return { x: e[0].x + (e[1].x - e[0].x) * t, z: e[0].z + (e[1].z - e[0].z) * t, edge: e };
  }

  /** Distance from a point to the nearest road centreline (crude but fast). */
  distanceToRoad(x, z) {
    const fx = (x + CITY.HALF) / CITY.CELL;
    const fz = (z + CITY.HALF) / CITY.CELL;
    const dx = Math.abs(fx - Math.round(fx)) * CITY.CELL;
    const dz = Math.abs(fz - Math.round(fz)) * CITY.CELL;
    return Math.min(dx, dz);
  }

  isOnRoad(x, z) { return this.distanceToRoad(x, z) < CITY.ROAD / 2 + 1; }

  // ---------------------------------------------------------------- blocks
  /** Buildable plot rectangle of a block (inside road + sidewalk). */
  plotOf(i, j) {
    const x0 = lineAt(i) + roadWidth(i) / 2, x1 = lineAt(i + 1) - roadWidth(i + 1) / 2;
    const z0 = lineAt(j) + roadWidth(j) / 2, z1 = lineAt(j + 1) - roadWidth(j + 1) / 2;
    return { x0, x1, z0, z1 };            // includes the sidewalk ring
  }

  _planBlocks() {
    const rng = this.rng;
    const N = CITY.LINES - 1;
    // Blocks reserved for hand-placed landmarks.
    const special = new Map([
      ['4,4', 'safehouse'], ['5,9', 'gunshop'], ['9,5', 'store'],
      ['10,10', 'garage'], ['12,3', 'mission_warehouse'], ['11,12', 'mission_yard'],
      ['7,7', 'plaza'], ['3,10', 'park'], ['10,3', 'park'],
      ['13,13', 'gas'], ['2,13', 'gas'],
    ]);

    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const pad = this.plotOf(i, j);
        const cx = (pad.x0 + pad.x1) / 2, cz = (pad.z0 + pad.z1) / 2;
        const district = districtAtPoint(cx, cz);
        const key = `${i},${j}`;
        let type = special.get(key);

        if (!type) {
          const r = rng();
          if (district === 'downtown') {
            type = r < 0.55 ? 'tower' : r < 0.82 ? 'office' : r < 0.92 ? 'parking' : 'plaza';
          } else if (district === 'residential') {
            type = r < 0.45 ? 'house' : r < 0.78 ? 'apartment' : r < 0.9 ? 'park' : 'parking';
          } else if (district === 'industrial') {
            type = r < 0.5 ? 'warehouse' : r < 0.78 ? 'yard' : r < 0.9 ? 'office' : 'parking';
          } else {
            type = r < 0.34 ? 'scrub' : r < 0.57 ? 'ruins' : r < 0.78 ? 'yard' : r < 0.97 ? 'house' : 'gas';
          }
        }

        const block = {
          i, j, key, district, type,
          x0: pad.x0 + CITY.SIDEWALK, x1: pad.x1 - CITY.SIDEWALK,
          z0: pad.z0 + CITY.SIDEWALK, z1: pad.z1 - CITY.SIDEWALK,
          padX0: pad.x0, padX1: pad.x1, padZ0: pad.z0, padZ1: pad.z1,
          cx, cz,
          buildings: [],
        };
        this._planBuildings(block, rng);
        this.blocks.push(block);
        this.blockAt.set(key, block);
      }
    }
  }

  _planBuildings(b, rng) {
    const W = b.x1 - b.x0, D = b.z1 - b.z0;
    const push = (x, z, w, d, h, kind, extra = {}) => {
      b.buildings.push({ x, z, w, d, h, kind, ...extra });
    };

    switch (b.type) {
      case 'tower': {
        const n = rng.int(1, 2);
        if (n === 1) {
          const w = W * rng.range(0.68, 0.92), d = D * rng.range(0.68, 0.92);
          push(b.cx + rng.range(-3, 3), b.cz + rng.range(-3, 3), w, d, rng.range(34, 78), 'tower');
        } else {
          const cells = splitGrid(b, 2, 1, 4, rng);
          for (const c of cells) push(c.x, c.z, c.w, c.d, rng.range(26, 56), 'tower');
        }
        break;
      }
      case 'office': {
        const cells = splitGrid(b, rng.int(1, 2), rng.int(1, 2), 5, rng);
        for (const c of cells) push(c.x, c.z, c.w, c.d, rng.range(14, 30), 'office');
        break;
      }
      case 'apartment': {
        const cells = splitGrid(b, rng.int(2, 3), rng.int(1, 2), 6, rng);
        for (const c of cells) push(c.x, c.z, c.w, c.d, rng.range(11, 24), 'apartment');
        break;
      }
      case 'house': {
        const cols = rng.int(2, 3), rows = rng.int(2, 3);
        const cells = splitGrid(b, cols, rows, 7, rng);
        for (const c of cells) {
          if (rng.chance(0.16)) continue;            // gaps become gardens
          const w = Math.min(c.w, rng.range(9, 15)), d = Math.min(c.d, rng.range(8, 13));
          push(c.x, c.z, w, d, rng.range(4.2, 7.4), 'house', { roof: true });
        }
        break;
      }
      case 'warehouse': {
        const n = rng.int(1, 2);
        const cells = splitGrid(b, n, 1, 6, rng);
        for (const c of cells) push(c.x, c.z, c.w, Math.min(c.d, D * 0.86), rng.range(8, 15), 'warehouse');
        break;
      }
      case 'mission_warehouse':
        push(b.cx, b.cz, W * 0.78, D * 0.7, 11, 'warehouse', { mission: true });
        break;
      case 'mission_yard':
        push(b.cx, b.cz - D * 0.3, W * 0.42, D * 0.3, 9, 'warehouse');
        break;
      case 'gunshop':
        push(b.cx, b.cz, 20, 16, 5.2, 'shop', { interior: 'gunshop' });
        push(b.cx + 22, b.cz - 12, W * 0.3, D * 0.34, rng.range(12, 18), 'apartment');
        break;
      case 'store':
        push(b.cx, b.cz, 18, 15, 4.8, 'shop', { interior: 'store' });
        push(b.cx - 20, b.cz + 14, W * 0.3, D * 0.3, rng.range(10, 16), 'apartment');
        break;
      case 'safehouse':
        push(b.cx, b.cz, 17, 14, 5.6, 'shop', { interior: 'safehouse' });
        break;
      case 'garage':
        push(b.cx, b.cz, 24, 18, 7, 'shop', { interior: 'garage' });
        break;
      case 'gas':
        push(b.cx - W * 0.24, b.cz, 14, 11, 4.4, 'shop', { interior: 'gasmart' });
        break;
      case 'ruins': {
        const n = rng.int(1, 3);
        for (let k = 0; k < n; k++) {
          push(b.x0 + rng.range(6, W - 6), b.z0 + rng.range(6, D - 6),
               rng.range(8, 18), rng.range(8, 16), rng.range(3, 7), 'ruin');
        }
        break;
      }
      // 'park' | 'parking' | 'plaza' | 'yard' | 'scrub' have no buildings.
      default: break;
    }
  }

  // ------------------------------------------------------------------ POIs
  _placePOIs() {
    const add = (type, name, i, j, extra = {}) => {
      const b = this.blockAt.get(`${i},${j}`);
      if (!b) return null;
      const poi = { type, name, x: b.cx, z: b.cz, block: b, ...extra };
      this.pois.push(poi);
      return poi;
    };
    add('gunshop', 'AMMU-CITY', 5, 9);
    add('store', 'QUICKSTOP', 9, 5);
    add('safehouse', 'SAFE HOUSE', 4, 4);
    add('garage', 'LOCKUP GARAGE', 10, 10);
    add('warehouse', 'DOCK 7 WAREHOUSE', 12, 3);
    add('yard', 'IRONVALE YARD', 11, 12);
    add('gas', 'FUEL STOP', 13, 13);
    add('gas', 'FUEL STOP', 2, 13);
    add('hospital', 'CITY CLINIC', 6, 6);

    // Hostile territory: a few industrial / outskirt blocks hold gangs.
    const campBlocks = ['12,3', '11,12', '13,6', '3,12', '12,9', '9,13'];
    for (const key of campBlocks) {
      const b = this.blockAt.get(key);
      if (b) this.enemyCamps.push({ x: b.cx, z: b.cz, radius: 34, block: b, count: 4 });
    }
  }

  /** Spawn position just outside the safe house door. */
  get spawnPoint() {
    const b = this.blockAt.get('4,4');
    return { x: b.cx, z: b.cz + 13, y: CITY.KERB_H };
  }

  poiOfType(type) { return this.pois.find((p) => p.type === type); }
}

/** Split a block's plot into a grid of sub-plots with a gap between them. */
function splitGrid(b, cols, rows, gap, rng) {
  const out = [];
  const W = (b.x1 - b.x0 - gap * (cols - 1)) / cols;
  const D = (b.z1 - b.z0 - gap * (rows - 1)) / rows;
  if (W < 5 || D < 5) return [{ x: b.cx, z: b.cz, w: Math.max(6, b.x1 - b.x0), d: Math.max(6, b.z1 - b.z0) }];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const x = b.x0 + c * (W + gap) + W / 2;
      const z = b.z0 + r * (D + gap) + D / 2;
      const shrink = rng ? rng.range(0.86, 1.0) : 1;
      out.push({ x, z, w: W * shrink, d: D * shrink });
    }
  }
  return out;
}
