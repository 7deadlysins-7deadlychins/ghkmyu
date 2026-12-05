// Broadphase + narrowphase collision against a static AABB soup.
// The whole city is static geometry, so a uniform spatial hash on XZ is plenty
// and far cheaper than raycasting the scene graph.
import * as THREE from 'three';

const CELL = 24;

export class CollisionWorld {
  constructor() {
    this.boxes = [];
    this.grid = new Map();
    this._stamp = 0;
    this._out = [];
    this._hit = {
      hit: false, dist: 0, point: new THREE.Vector3(),
      normal: new THREE.Vector3(), box: null, tag: '',
    };
  }

  static key(cx, cz) { return cx * 73856093 ^ cz * 19349663; }

  /**
   * Register a static box. `tag` lets gameplay code react differently
   * (e.g. 'building', 'prop', 'vehicle-block').
   */
  addBox(cx, cy, cz, sx, sy, sz, tag = 'world') {
    const box = {
      minX: cx - sx / 2, maxX: cx + sx / 2,
      minY: cy - sy / 2, maxY: cy + sy / 2,
      minZ: cz - sz / 2, maxZ: cz + sz / 2,
      tag, _s: -1,
    };
    this.boxes.push(box);
    const x0 = Math.floor(box.minX / CELL), x1 = Math.floor(box.maxX / CELL);
    const z0 = Math.floor(box.minZ / CELL), z1 = Math.floor(box.maxZ / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const k = CollisionWorld.key(x, z);
        let bucket = this.grid.get(k);
        if (!bucket) { bucket = []; this.grid.set(k, bucket); }
        bucket.push(box);
      }
    }
    return box;
  }

  /** Boxes whose cells overlap the given XZ rectangle. Result array is reused. */
  query(minX, minZ, maxX, maxZ) {
    const out = this._out;
    out.length = 0;
    const s = ++this._stamp;
    const x0 = Math.floor(minX / CELL), x1 = Math.floor(maxX / CELL);
    const z0 = Math.floor(minZ / CELL), z1 = Math.floor(maxZ / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const bucket = this.grid.get(CollisionWorld.key(x, z));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const b = bucket[i];
          if (b._s === s) continue;
          b._s = s;
          if (b.maxX < minX || b.minX > maxX || b.maxZ < minZ || b.minZ > maxZ) continue;
          out.push(b);
        }
      }
    }
    return out;
  }

  /**
   * Resolve a vertical cylinder (an actor) against the world.
   * Mutates `pos` (feet position). Returns ground info.
   */
  resolveActor(pos, radius, height, stepHeight = 0.55) {
    const feet = pos.y;
    let groundY = 0;              // street level baseline
    let groundTag = 'ground';

    const cand = this.query(pos.x - radius - 1, pos.z - radius - 1, pos.x + radius + 1, pos.z + radius + 1);

    // --- Pass 1: find the surface we're standing on -------------------------
    for (let i = 0; i < cand.length; i++) {
      const b = cand[i];
      if (b.maxY > feet + stepHeight) continue;      // too tall to step onto
      if (b.maxY < groundY) continue;                // lower than what we have
      // Slightly shrink so you don't hover off the edge of a kerb.
      const px = Math.max(b.minX, Math.min(pos.x, b.maxX));
      const pz = Math.max(b.minZ, Math.min(pos.z, b.maxZ));
      const dx = pos.x - px, dz = pos.z - pz;
      if (dx * dx + dz * dz <= radius * radius * 0.9) {
        groundY = b.maxY;
        groundTag = b.tag;
      }
    }

    // --- Pass 2: push out of walls -----------------------------------------
    const top = feet + height;
    for (let pass = 0; pass < 2; pass++) {
      let moved = false;
      for (let i = 0; i < cand.length; i++) {
        const b = cand[i];
        if (b.maxY <= feet + stepHeight) continue;   // walkable, handled above
        if (b.minY >= top) continue;                 // overhead, ignore
        const px = Math.max(b.minX, Math.min(pos.x, b.maxX));
        const pz = Math.max(b.minZ, Math.min(pos.z, b.maxZ));
        let dx = pos.x - px, dz = pos.z - pz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= radius * radius) continue;

        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          const push = radius - d;
          pos.x += (dx / d) * push;
          pos.z += (dz / d) * push;
        } else {
          // Centre is inside the box: escape along the shallowest axis.
          const toL = pos.x - b.minX, toR = b.maxX - pos.x;
          const toB = pos.z - b.minZ, toF = b.maxZ - pos.z;
          const m = Math.min(toL, toR, toB, toF);
          if (m === toL) pos.x = b.minX - radius;
          else if (m === toR) pos.x = b.maxX + radius;
          else if (m === toB) pos.z = b.minZ - radius;
          else pos.z = b.maxZ + radius;
        }
        moved = true;
      }
      if (!moved) break;
    }

    return { groundY, groundTag };
  }

  /** Height of the walkable surface directly under a point (ignores walls). */
  groundHeightAt(x, z, maxY = 200) {
    let g = 0;
    const cand = this.query(x - 0.1, z - 0.1, x + 0.1, z + 0.1);
    for (let i = 0; i < cand.length; i++) {
      const b = cand[i];
      if (b.maxY > maxY || b.maxY < g) continue;
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) g = b.maxY;
    }
    return g;
  }

  /** True if a cylinder would fit here without intersecting anything solid. */
  isClear(x, y, z, radius, height) {
    const cand = this.query(x - radius, z - radius, x + radius, z + radius);
    for (let i = 0; i < cand.length; i++) {
      const b = cand[i];
      if (b.maxY <= y + 0.35 || b.minY >= y + height) continue;
      const px = Math.max(b.minX, Math.min(x, b.maxX));
      const pz = Math.max(b.minZ, Math.min(z, b.maxZ));
      const dx = x - px, dz = z - pz;
      if (dx * dx + dz * dz < radius * radius) return false;
    }
    return true;
  }

  /**
   * Ray vs. static world. Returns a shared result object (copy what you need).
   * Includes the y=0 ground plane so shots always land somewhere.
   */
  raycast(origin, dir, maxDist = 200) {
    const res = this._hit;
    res.hit = false; res.dist = maxDist; res.box = null; res.tag = '';

    // Ground plane
    if (dir.y < -1e-6) {
      const t = -origin.y / dir.y;
      if (t > 0 && t < res.dist) {
        res.hit = true; res.dist = t; res.tag = 'ground';
        res.normal.set(0, 1, 0);
      }
    }

    const ex = origin.x + dir.x * maxDist, ez = origin.z + dir.z * maxDist;
    const cand = this.query(Math.min(origin.x, ex) - 1, Math.min(origin.z, ez) - 1,
                            Math.max(origin.x, ex) + 1, Math.max(origin.z, ez) + 1);

    const invx = 1 / (dir.x || 1e-9), invy = 1 / (dir.y || 1e-9), invz = 1 / (dir.z || 1e-9);
    for (let i = 0; i < cand.length; i++) {
      const b = cand[i];
      let t1 = (b.minX - origin.x) * invx, t2 = (b.maxX - origin.x) * invx;
      let tmin = Math.min(t1, t2), tmax = Math.max(t1, t2);
      t1 = (b.minY - origin.y) * invy; t2 = (b.maxY - origin.y) * invy;
      tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
      t1 = (b.minZ - origin.z) * invz; t2 = (b.maxZ - origin.z) * invz;
      tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
      if (tmax < 0 || tmin > tmax || tmin > res.dist) continue;

      const t = tmin >= 0 ? tmin : tmax;
      if (t < 0 || t > res.dist) continue;
      res.hit = true; res.dist = t; res.box = b; res.tag = b.tag;

      // Face normal: whichever slab produced tmin.
      const hx = origin.x + dir.x * t, hy = origin.y + dir.y * t, hz = origin.z + dir.z * t;
      const eps = 0.02;
      if (Math.abs(hx - b.minX) < eps) res.normal.set(-1, 0, 0);
      else if (Math.abs(hx - b.maxX) < eps) res.normal.set(1, 0, 0);
      else if (Math.abs(hy - b.minY) < eps) res.normal.set(0, -1, 0);
      else if (Math.abs(hy - b.maxY) < eps) res.normal.set(0, 1, 0);
      else if (Math.abs(hz - b.minZ) < eps) res.normal.set(0, 0, -1);
      else res.normal.set(0, 0, 1);
    }

    if (res.hit) res.point.copy(origin).addScaledVector(dir, res.dist);
    return res;
  }

  /** Line of sight between two world points (no static geometry in the way). */
  lineOfSight(a, b, slack = 0.4) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.001) return true;
    const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
    const r = this.raycast(a, dir, len - slack);
    return !r.hit;
  }
}
