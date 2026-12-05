// Spawns, updates, culls and raycasts every character in the city.
import * as THREE from 'three';
import { CharacterRenderer, Rig } from './CharacterRenderer.js';
import { Pedestrian } from './Pedestrian.js';
import { Enemy } from './EnemyAI.js';
import { Police } from './PoliceAI.js';
import { STATE } from './Character.js';
import { CITY } from '../world/CityLayout.js';
import { rand, randInt, chance, clamp, TAU, distance2D } from '../core/Utils.js';

const CAPACITY = 112;
const CORPSE_LIFETIME = 26;

export class NPCManager {
  constructor(game, quality = 'medium') {
    this.game = game;
    this.renderer = new CharacterRenderer(game.scene, CAPACITY);
    this.rig = new Rig();

    this.peds = [];
    this.enemies = [];
    this.police = [];
    this.corpses = [];

    this.maxPeds = quality === 'low' ? 14 : quality === 'high' ? 30 : 22;
    this.maxEnemies = 26;
    this.maxPolice = 16;

    this.playerEye = new THREE.Vector3();
    this.frame = 0;
    this._spawnTimer = 0;
    this._tmp = new THREE.Vector3();
    this._hit = { npc: null, zone: 'torso', dist: 0, point: new THREE.Vector3() };
    this.activeCamps = new Set();
  }

  get all() { return [this.peds, this.enemies, this.police]; }

  count() { return this.peds.length + this.enemies.length + this.police.length; }

  // ============================================================== lifecycle
  _attach(npc) {
    npc.renderIndex = this.renderer.acquire();
    if (npc.renderIndex >= 0) this.renderer.setColors(npc.renderIndex, npc.colors);
    return npc.renderIndex >= 0;
  }

  _detach(npc) {
    if (npc.renderIndex >= 0) {
      this.renderer.release(npc.renderIndex);
      npc.renderIndex = -1;
    }
  }

  remove(npc, list) {
    const idx = list.indexOf(npc);
    if (idx >= 0) list.splice(idx, 1);
    this._detach(npc);
    npc.active = false;
  }

  // ================================================================ spawning
  /** A sidewalk point roughly `dist` metres from the player, behind them. */
  _findSpawnPoint(minDist, maxDist, avoidView = true) {
    const p = this.game.player.position;
    const fwd = this.game.player.forward;
    const col = this.game.world.collision;
    for (let attempt = 0; attempt < 14; attempt++) {
      const a = rand(0, TAU);
      const d = rand(minDist, maxDist);
      const x = p.x + Math.cos(a) * d;
      const z = p.z + Math.sin(a) * d;
      if (Math.abs(x) > 590 || Math.abs(z) > 590) continue;
      if (avoidView) {
        const dot = (Math.cos(a) * fwd.x + Math.sin(a) * fwd.z);
        if (dot > 0.35 && d < maxDist * 0.8) continue;   // in front of the player
      }
      const y = col.groundHeightAt(x, z);
      if (!col.isClear(x, y, z, 0.45, 1.7)) continue;
      return { x, z, y };
    }
    return null;
  }

  spawnPedestrian() {
    if (this.peds.length >= this.maxPeds) return null;
    const spot = this._findSpawnPoint(38, 90);
    if (!spot) return null;
    const ped = new Pedestrian(this.game);
    if (!this._attach(ped)) return null;
    ped.spawn(spot.x, spot.z, spot.y);
    this.peds.push(ped);
    return ped;
  }

  spawnEnemy(x, z, camp = null, missionTag = null) {
    if (this.enemies.length >= this.maxEnemies) return null;
    const col = this.game.world.collision;
    let px = x, pz = z;
    for (let i = 0; i < 10; i++) {
      const y = col.groundHeightAt(px, pz);
      if (col.isClear(px, y, pz, 0.45, 1.7)) break;
      px = x + rand(-8, 8); pz = z + rand(-8, 8);
    }
    const e = new Enemy(this.game, camp);
    if (!this._attach(e)) return null;
    e.spawn(px, pz);
    e.missionTag = missionTag;
    this.enemies.push(e);
    return e;
  }

  spawnPolice(x, z, level = 1) {
    if (this.police.length >= this.maxPolice) return null;
    const cop = new Police(this.game);
    cop.applyWantedTier(level);
    if (!this._attach(cop)) return null;
    cop.spawn(x, z);
    const sp = this.game.wanted?.searchPoint;
    cop.searchAnchor.x = sp ? sp.x : x;
    cop.searchAnchor.z = sp ? sp.z : z;
    this.police.push(cop);
    return cop;
  }

  /** Drop a squad of officers somewhere out of sight near the player. */
  spawnPoliceWave(count, level) {
    let spawned = 0;
    for (let i = 0; i < count; i++) {
      const spot = this._findSpawnPoint(48, 95, true);
      if (!spot) continue;
      if (this.spawnPolice(spot.x, spot.z, level)) spawned++;
    }
    return spawned;
  }

  clearPolice() {
    for (const c of [...this.police]) {
      if (c.dead) continue;
      this.remove(c, this.police);
    }
  }

  // ================================================================== update
  update(dt) {
    this.frame++;
    const game = this.game;
    const player = game.player;
    this.playerEye.copy(player.eyePosition);

    // ---- population control ---------------------------------------------
    this._spawnTimer -= dt;
    if (this._spawnTimer <= 0) {
      this._spawnTimer = 0.4;
      if (this.peds.length < this.maxPeds) this.spawnPedestrian();
      this._updateCamps();
    }

    // ---- pedestrians ------------------------------------------------------
    for (let i = this.peds.length - 1; i >= 0; i--) {
      const n = this.peds[i];
      const d = n.distanceTo(player.position);
      if (n.dead) {
        n.deadTime += dt;
        if (n.deadTime > CORPSE_LIFETIME || d > 170) { this.remove(n, this.peds); continue; }
      } else if (d > 155) {
        this.remove(n, this.peds);
        continue;
      } else {
        this._tickNpc(n, dt, d);
      }
      this._pose(n, dt, d);
    }

    // ---- enemies ----------------------------------------------------------
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const n = this.enemies[i];
      const d = n.distanceTo(player.position);
      if (n.dead) {
        n.deadTime += dt;
        if (n.deadTime > CORPSE_LIFETIME * 1.6 || d > 220) { this.remove(n, this.enemies); continue; }
      } else if (d > 230) {
        this.remove(n, this.enemies);
        continue;
      } else {
        this._tickNpc(n, dt, d);
      }
      this._pose(n, dt, d);
    }

    // ---- police -----------------------------------------------------------
    for (let i = this.police.length - 1; i >= 0; i--) {
      const n = this.police[i];
      const d = n.distanceTo(player.position);
      if (n.dead) {
        n.deadTime += dt;
        if (n.deadTime > CORPSE_LIFETIME || d > 200) { this.remove(n, this.police); continue; }
      } else if (d > 230 || (game.wanted && game.wanted.level === 0 && d > 70)) {
        this.remove(n, this.police);
        continue;
      } else {
        this._tickNpc(n, dt, d);
      }
      this._pose(n, dt, d);
    }

    this.renderer.flush();
  }

  /** Distance-based update rate: distant NPCs think less often. */
  _tickNpc(n, dt, dist) {
    if (dist < 70) {
      n.update(dt);
    } else {
      const stride = dist < 120 ? 2 : 4;
      if ((this.frame + n.id) % stride === 0) n.update(dt * stride);
    }
  }

  _pose(n, dt, dist) {
    if (dist > 165) return;
    n.pose(this.rig, this.renderer, dt);
  }

  _updateCamps() {
    const layout = this.game.world.layout;
    const p = this.game.player.position;
    for (const camp of layout.enemyCamps) {
      const d = distance2D(camp.x, camp.z, p.x, p.z);
      const key = camp.x + ',' + camp.z;
      if (d < 150 && !this.activeCamps.has(key)) {
        this.activeCamps.add(key);
        for (let i = 0; i < camp.count; i++) {
          const a = rand(0, TAU), r = rand(3, camp.radius * 0.8);
          this.spawnEnemy(camp.x + Math.cos(a) * r, camp.z + Math.sin(a) * r, camp);
        }
      } else if (d > 260 && this.activeCamps.has(key)) {
        this.activeCamps.delete(key);
      }
    }
  }

  // ================================================================ queries
  /**
   * Ray against every living character's three hit spheres.
   * Returns { npc, zone, dist, point } or null.
   */
  raycast(origin, dir, maxDist, exclude = null) {
    let best = null;
    let bestDist = maxDist;

    const test = (list) => {
      for (let i = 0; i < list.length; i++) {
        const n = list[i];
        if (n.dead || n === exclude || !n.active) continue;
        // Quick reject with a bounding sphere around the whole body.
        const cx = n.position.x, cy = n.position.y + 0.95 * n.scale, cz = n.position.z;
        const r0 = 1.15 * n.scale;
        if (!raySphere(origin, dir, cx, cy, cz, r0, bestDist)) continue;

        const zones = [
          ['head', n.position.y + 1.66 * n.scale, 0.20 * n.scale],
          ['torso', n.position.y + 1.20 * n.scale, 0.34 * n.scale],
          ['limb', n.position.y + 0.55 * n.scale, 0.30 * n.scale],
        ];
        for (const [zone, y, r] of zones) {
          const t = raySphere(origin, dir, n.position.x, y, n.position.z, r, bestDist);
          if (t !== false && t < bestDist) {
            bestDist = t;
            best = best || { npc: null, zone: '', dist: 0, point: new THREE.Vector3() };
            best.npc = n;
            best.zone = zone;
            best.dist = t;
            best.point.set(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t);
          }
        }
      }
    };
    test(this.peds); test(this.enemies); test(this.police);
    return best;
  }

  /** Everyone within earshot reacts. */
  reportNoise(pos, radius, type = 'gunshot', source = null) {
    const r2 = radius * radius;
    const react = (list) => {
      for (const n of list) {
        if (n.dead || n === source) continue;
        const dx = n.position.x - pos.x, dz = n.position.z - pos.z;
        if (dx * dx + dz * dz > r2) continue;
        n.onNoise?.(pos, type, radius, source);
      }
    };
    react(this.peds); react(this.enemies);
    if (type === 'gunshot' || type === 'explosion') {
      for (const c of this.police) {
        if (c.dead) continue;
        const dx = c.position.x - pos.x, dz = c.position.z - pos.z;
        if (dx * dx + dz * dz > r2) continue;
        if (!c.hasLastKnown) {
          c.lastKnownPlayer.set(pos.x, 1, pos.z);
          c.hasLastKnown = true;
        }
      }
    }
  }

  /** Enemies near one who spotted the player join the fight. */
  alertNearbyEnemies(source, playerPos) {
    for (const e of this.enemies) {
      if (e === source || e.dead) continue;
      if (e.distanceTo(source.position) > 32) continue;
      e.lastKnownPlayer.copy(playerPos);
      e.hasLastKnown = true;
      if (e.state === STATE.PATROL || e.state === STATE.IDLE || e.state === STATE.SUSPICIOUS) {
        e.state = STATE.ALERT;
        e.stateTime = 0;
        e.alertTimer = e.reactionDelay + rand(0.1, 0.5);
      }
    }
  }

  damageRadius(pos, radius, damage, source = 'explosion') {
    const hit = [];
    const apply = (list) => {
      for (let i = list.length - 1; i >= 0; i--) {
        const n = list[i];
        if (n.dead) continue;
        const d = distance2D(n.position.x, n.position.z, pos.x, pos.z);
        if (d > radius) continue;
        const falloff = 1 - d / radius;
        const dir = this._tmp.set(n.position.x - pos.x, 0, n.position.z - pos.z).normalize();
        const killed = n.takeDamage(damage * falloff * falloff, dir, 'torso', source);
        hit.push({ npc: n, killed });
      }
    };
    apply(this.peds); apply(this.enemies); apply(this.police);
    for (const h of hit) {
      if (h.killed) {
        this.game.wanted?.onNpcKilled(h.npc);
        this.game.missions?.onNpcKilled(h.npc);
        this.game.stats.kills++;
      }
    }
    return hit;
  }

  /** Nearest living character of a kind, for HUD hints and mission logic. */
  nearest(kind, pos, maxDist = 999) {
    const list = kind === 'ped' ? this.peds : kind === 'enemy' ? this.enemies : this.police;
    let best = null, bestD = maxDist;
    for (const n of list) {
      if (n.dead) continue;
      const d = n.distanceTo(pos);
      if (d < bestD) { bestD = d; best = n; }
    }
    return best;
  }

  livingPolice() { return this.police.filter((c) => !c.dead).length; }

  /** True if any officer currently has eyes on the player. */
  anyPoliceSeesPlayer() {
    for (const c of this.police) if (!c.dead && c.seesTarget) return true;
    return false;
  }

  reset() {
    for (const list of [this.peds, this.enemies, this.police]) {
      for (const n of [...list]) this.remove(n, list);
    }
    this.peds.length = 0; this.enemies.length = 0; this.police.length = 0;
    this.activeCamps.clear();
  }
}

/** Ray/sphere intersection. Returns entry distance or false. */
function raySphere(origin, dir, cx, cy, cz, radius, maxDist) {
  const ox = origin.x - cx, oy = origin.y - cy, oz = origin.z - cz;
  const b = ox * dir.x + oy * dir.y + oz * dir.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  if (c > 0 && b > 0) return false;
  const disc = b * b - c;
  if (disc < 0) return false;
  const sq = Math.sqrt(disc);
  let t = -b - sq;
  if (t < 0) t = -b + sq;
  if (t < 0 || t > maxDist) return false;
  return t;
}
