// Owns every car: parked, traffic AI, police pursuit and the one the player is
// driving. Also handles the driving camera and enter/exit.
import * as THREE from 'three';
import { Vehicle, VEHICLE_TYPES } from './Vehicle.js';
import { VehicleRenderer, VehicleRig } from './VehicleRenderer.js';
import { CITY, lineAt, roadWidth } from '../world/CityLayout.js';
import { clamp, lerp, damp, rand, randInt, pick, chance, TAU, distance2D, angleDelta, makeRng } from '../core/Utils.js';

const LANE = 4.2;
const CAPACITY = 56;

export class VehicleManager {
  constructor(game, quality = 'medium') {
    this.game = game;
    this.renderer = new VehicleRenderer(game.scene, CAPACITY);
    this.rig = new VehicleRig();
    this.vehicles = [];

    this.maxTraffic = quality === 'low' ? 7 : quality === 'high' ? 16 : 12;
    this.maxParked = quality === 'low' ? 12 : 22;
    this.maxPolice = 10;

    this.parkedSpots = [];
    this.playerVehicle = null;

    // driving camera state
    this.camYaw = 0;
    this.camPitch = 0.18;
    this.camDist = 7.2;
    this.camPos = new THREE.Vector3();
    this.camLook = new THREE.Vector3();
    this.firstPerson = false;
    this.engineSound = null;
    this.sirens = [];

    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();
    this._loc = { x: 0, z: 0 };
    this._loc2 = { x: 0, z: 0 };
    this._spawnTimer = 0;
    this._barPhase = 0;

    this._buildParkingSpots();
  }

  // ================================================================= spawning
  _buildParkingSpots() {
    const rng = makeRng(9182);
    const layout = this.game.world.layout;
    for (const b of layout.blocks) {
      if (b.type === 'parking') {
        const cols = Math.max(2, Math.floor((b.x1 - b.x0) / 3.2) - 1);
        for (let c = 0; c < cols; c++) {
          if (!rng.chance(0.55)) continue;
          this.parkedSpots.push({
            x: b.x0 + 1.8 + c * 3.2, z: b.cz + rng.range(-2, 2),
            heading: rng.chance(0.5) ? 0 : Math.PI, taken: null,
          });
        }
      } else if (b.district === 'residential' || b.district === 'downtown' || b.type === 'yard') {
        // kerbside parking
        const n = rng.int(1, 3);
        for (let k = 0; k < n; k++) {
          const side = rng.int(0, 3);
          const t = rng.range(0.2, 0.8);
          let x, z, heading;
          const off = 3.0;
          if (side === 0) { x = lerp(b.padX0 + 6, b.padX1 - 6, t); z = b.padZ0 - off; heading = rng.chance(.5) ? Math.PI / 2 : -Math.PI / 2; }
          else if (side === 1) { x = lerp(b.padX0 + 6, b.padX1 - 6, t); z = b.padZ1 + off; heading = rng.chance(.5) ? Math.PI / 2 : -Math.PI / 2; }
          else if (side === 2) { x = b.padX0 - off; z = lerp(b.padZ0 + 6, b.padZ1 - 6, t); heading = rng.chance(.5) ? 0 : Math.PI; }
          else { x = b.padX1 + off; z = lerp(b.padZ0 + 6, b.padZ1 - 6, t); heading = rng.chance(.5) ? 0 : Math.PI; }
          this.parkedSpots.push({ x, z, heading, taken: null });
        }
      }
    }
  }

  _create(typeId) {
    const v = new Vehicle(this.game, typeId);
    v.renderIndex = this.renderer.acquire();
    if (v.renderIndex < 0) return null;
    const spec = v.spec;
    v.color = pick(spec.colors);
    this.renderer.setBodyColor(v.renderIndex, v.color);
    this.renderer.setLightColors(v.renderIndex, 0x101010, 0x200404);
    this.vehicles.push(v);
    return v;
  }

  destroyVehicle(v) {
    const i = this.vehicles.indexOf(v);
    if (i >= 0) this.vehicles.splice(i, 1);
    this.renderer.release(v.renderIndex);
    v.renderIndex = -1;
    if (v.spot) v.spot.taken = null;
    if (v.siren) { v.siren.stop(); v.siren = null; }
  }

  spawnParked() {
    const p = this.game.player.position;
    const candidates = [];
    for (const s of this.parkedSpots) {
      if (s.taken) continue;
      const d = distance2D(s.x, s.z, p.x, p.z);
      if (d > 40 && d < 130) candidates.push(s);
    }
    if (!candidates.length) return null;
    const spot = pick(candidates);
    const v = this._create(pick(['sedan', 'sedan', 'sports', 'van', 'pickup']));
    if (!v) return null;
    v.spawn(spot.x, spot.z, spot.heading);
    v.mode = 'parked';
    v.spot = spot;
    spot.taken = v;
    return v;
  }

  spawnTraffic() {
    const layout = this.game.world.layout;
    const p = this.game.player.position;
    for (let attempt = 0; attempt < 12; attempt++) {
      const node = layout.randomNode();
      const d = distance2D(node.x, node.z, p.x, p.z);
      if (d < 70 || d > 190) continue;
      const nbrs = node.neighbors;
      if (!nbrs.length) continue;
      const next = pick(nbrs);
      const v = this._create(pick(['sedan', 'sedan', 'sedan', 'sports', 'van', 'pickup']));
      if (!v) return null;
      v.mode = 'traffic';
      v.node = node;
      v.nextNode = next;
      const h = Math.atan2(-(next.x - node.x), -(next.z - node.z));
      const off = laneOffset(node, next, LANE);
      v.spawn(node.x + off.x, node.z + off.z, h);
      v.speed = rand(6, 12);
      return v;
    }
    return null;
  }

  spawnPoliceCar(level) {
    const layout = this.game.world.layout;
    const p = this.game.player.position;
    for (let attempt = 0; attempt < 14; attempt++) {
      const node = layout.randomNode();
      const d = distance2D(node.x, node.z, p.x, p.z);
      if (d < 85 || d > 210) continue;
      const v = this._create('police');
      if (!v) return null;
      const next = pick(node.neighbors);
      v.mode = 'police';
      v.node = node;
      v.nextNode = next;
      const off = laneOffset(node, next, LANE);
      v.spawn(node.x + off.x, node.z + off.z, Math.atan2(-(next.x - node.x), -(next.z - node.z)));
      v.siren = this.game.audio.createSiren();
      v.copsInside = level >= 3 ? 2 : 1;
      v.deployed = false;
      this.renderer.setBarColors(v.renderIndex, 0xff2020, 0x2040ff);
      return v;
    }
    return null;
  }

  /** A specific car placed for a mission; never culled while tagged. */
  spawnMissionCar(typeId, x, z, heading = 0) {
    const v = this._create(typeId);
    if (!v) return null;
    v.mode = 'parked';
    v.spawn(x, z, heading);
    v.missionTag = 'pending';
    v.color = 0xffd23f;
    this.renderer.setBodyColor(v.renderIndex, v.color);
    return v;
  }

  /** Place a cruiser at an exact spot (used for roadblocks). */
  spawnPoliceCarAt(x, z, heading, level) {
    const v = this._create('police');
    if (!v) return null;
    v.mode = 'police';
    v.spawn(x, z, heading);
    v.siren = this.game.audio.createSiren();
    v.copsInside = 0;
    v.deployed = true;
    v.node = this.game.world.layout.nearestNode(x, z);
    this.renderer.setBarColors(v.renderIndex, 0xff2020, 0x2040ff);
    return v;
  }

  countPoliceCars() {
    let n = 0;
    for (const v of this.vehicles) if (v.mode === 'police' && !v.destroyed) n++;
    return n;
  }

  clearPoliceCars() {
    for (const v of [...this.vehicles]) {
      if (v.mode === 'police' && v !== this.playerVehicle) this.destroyVehicle(v);
    }
  }

  // ================================================================== update
  update(dt, input) {
    const game = this.game;
    const player = game.player;
    const pp = player.position;

    // ---- population -------------------------------------------------------
    this._spawnTimer -= dt;
    if (this._spawnTimer <= 0) {
      this._spawnTimer = 0.55;
      let traffic = 0, parked = 0;
      for (const v of this.vehicles) {
        if (v.mode === 'traffic') traffic++;
        else if (v.mode === 'parked') parked++;
      }
      if (traffic < this.maxTraffic) this.spawnTraffic();
      if (parked < this.maxParked) this.spawnParked();
    }

    this._barPhase += dt;
    const barOn = Math.floor(this._barPhase * 5) % 2 === 0;
    const lightsOn = game.world.nightFactor > 0.25;

    // ---- per vehicle ------------------------------------------------------
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      const d = distance2D(v.position.x, v.position.z, pp.x, pp.z);

      // cull distant cars (never the player's, never mission cars)
      if (v !== this.playerVehicle && !v.missionTag && d > 260) { this.destroyVehicle(v); continue; }
      if (v.destroyed && v.deadTimer === undefined) v.deadTimer = 0;
      if (v.destroyed) {
        v.deadTimer += dt;
        if (v.deadTimer > 22 && d > 45) { this.destroyVehicle(v); continue; }
      }

      if (v === this.playerVehicle) this._drivePlayer(v, dt, input);
      else if (v.mode === 'traffic') this._driveTraffic(v, dt, d);
      else if (v.mode === 'police') this._drivePolice(v, dt, d);
      else v.setInput(0, 0, true);

      // Distant cars use a coarser step to save time.
      if (d < 140 || v === this.playerVehicle) v.update(dt);
      else if ((game.frame + i) % 3 === 0) v.update(dt * 3);

      // sirens
      if (v.siren) {
        const vol = clamp(1 - d / 110, 0, 1);
        const pan = clamp((v.position.x - pp.x) / 60, -1, 1);
        v.siren.update(v.destroyed ? 0 : vol, pan);
      }
      if (v.isPolice && v.renderIndex >= 0) {
        this.renderer.setBarColors(v.renderIndex,
          barOn ? 0xff2020 : 0x300808, barOn ? 0x101030 : 0x3050ff);
      }

      // run people over
      if (Math.abs(v.speed) > 4.5) this._runOverCheck(v);

      v.applyRig(this.rig);
      this.renderer.write(v.renderIndex, this.rig, {
        lightsOn: lightsOn || v.isPolice,
        hasBar: v.isPolice,
      });
      if (v.renderIndex >= 0 && (lightsOn || v.isPolice)) {
        this.renderer.setLightColors(v.renderIndex, 0xfff0d0, v.throttle < 0 ? 0xff3020 : 0x902020);
      }
    }

    this._resolveVehicleCollisions(dt);
    if (!player.inVehicle) this._pushPlayerOut(player);
    this.renderer.flush();
  }

  // =============================================================== player car
  _drivePlayer(v, dt, input) {
    const game = this.game;
    let throttle = 0, steer = 0;
    if (input.down('KeyW')) throttle += 1;
    if (input.down('KeyS')) throttle -= 1;
    if (input.down('KeyA')) steer -= 1;
    if (input.down('KeyD')) steer += 1;
    v.setInput(throttle, steer, input.down('Space'));

    if (input.hit('KeyH') && game.elapsed - v.hornAt > 0.5) {
      v.hornAt = game.elapsed;
      game.audio.horn(v.position);
      game.npcs?.reportNoise(v.position, 26, 'horn');
    }

    // engine audio
    if (!this.engineSound) this.engineSound = game.audio.createEngine();
    const rpm = clamp(Math.abs(v.speed) / v.spec.maxSpeed, 0, 1);
    this.engineSound.update(rpm * 0.75 + (throttle > 0 ? 0.25 : 0.05), 1, 0);
  }

  updateDrivingCamera(dt, input) {
    const v = this.playerVehicle;
    if (!v) return;
    const player = this.game.player;
    const cam = this.game.camera;

    // Mouse nudges the camera and recentres behind the car.
    this.camYaw -= input.mouse.dx * 1.4;
    this.camPitch = clamp(this.camPitch - input.mouse.dy * 1.4, -0.35, 0.9);
    this.camYaw = damp(this.camYaw, 0, 1.6, dt);
    this.camPitch = damp(this.camPitch, 0.18, 1.2, dt);

    const yaw = v.heading + this.camYaw;
    const speedK = clamp(Math.abs(v.speed) / v.spec.maxSpeed, 0, 1);

    if (this.firstPerson) {
      // Driver's seat: forward-left of centre, at eye height.
      const seat = v.toWorld(-0.34, -0.15, this._loc);
      this.camPos.set(
        v.position.x + seat.x,
        v.position.y + v.spec.wheelRadius + v.spec.height + 0.44,
        v.position.z + seat.z
      );
      cam.position.lerp(this.camPos, clamp(dt * 24, 0, 1));
      const lookDir = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
      this.camLook.set(
        this.camPos.x + lookDir.x * 12,
        this.camPos.y + Math.tan(this.camPitch - 0.18) * 12,
        this.camPos.z + lookDir.z * 12
      );
      cam.lookAt(this.camLook);
    } else {
      const dist = this.camDist + speedK * 1.6;
      const height = 2.5 + this.camPitch * 3.4;
      this.camPos.set(
        v.position.x + Math.sin(yaw) * dist,
        v.position.y + height,
        v.position.z + Math.cos(yaw) * dist
      );
      // Keep the camera out of walls.
      const target = this._tmp.copy(v.position).setY(v.position.y + 1.2);
      const dir = this._tmp2.copy(this.camPos).sub(target);
      const len = dir.length();
      dir.normalize();
      const hit = this.game.world.collision.raycast(target, dir, len);
      if (hit.hit) this.camPos.copy(target).addScaledVector(dir, Math.max(1.6, hit.dist - 0.4));

      cam.position.lerp(this.camPos, clamp(dt * 9, 0, 1));
      const f = v.forward;
      this.camLook.set(
        v.position.x + f.x * 7,
        v.position.y + 1.5,
        v.position.z + f.z * 7
      );
      cam.lookAt(this.camLook);
    }

    // FOV punch with speed
    const targetFov = player.baseFov + speedK * 12;
    player.currentFov = damp(player.currentFov, targetFov, 6, dt);
    if (Math.abs(cam.fov - player.currentFov) > 0.01) {
      cam.fov = player.currentFov;
      cam.updateProjectionMatrix();
    }
    // Keep the player's yaw roughly aligned so exiting isn't disorienting.
    player.yaw = v.heading + this.camYaw;
  }

  // ================================================================ traffic AI
  _driveTraffic(v, dt, distToPlayer) {
    if (v.destroyed) { v.setInput(0, 0, true); return; }
    const world = this.game.world;
    if (!v.nextNode) { v.nextNode = pick(v.node?.neighbors || world.layout.nodes); }

    const off = laneOffset(v.node, v.nextNode, LANE);
    const tx = v.nextNode.x + off.x, tz = v.nextNode.z + off.z;
    const dist = distance2D(v.position.x, v.position.z, tx, tz);

    if (dist < 7) {
      const prev = v.node;
      v.node = v.nextNode;
      v.nextNode = pickNextNode(v.node, prev);
    }

    const desired = Math.atan2(-(tx - v.position.x), -(tz - v.position.z));
    const err = angleDelta(v.heading, desired);
    const steer = clamp(err * 1.9, -1, 1);

    // ---- obey signals -----------------------------------------------------
    let throttle = 1;
    const axis = v.node && v.nextNode ? (Math.abs(v.nextNode.x - v.node.x) > Math.abs(v.nextNode.z - v.node.z) ? 1 : 0) : 0;
    v.axis = axis;
    if (v.nextNode?.light && dist < 16 && dist > 4 && !world.isGreen(v.nextNode, axis)) throttle = -1;

    // ---- don't rear-end anyone -------------------------------------------
    if (this._blockedAhead(v, 9 + Math.abs(v.speed) * 0.45)) throttle = -1;

    // slow for sharp turns
    if (Math.abs(err) > 0.7 && Math.abs(v.speed) > 9) throttle = -0.4;
    if (Math.abs(v.speed) > 17) throttle = Math.min(throttle, 0.2);

    // unstick
    if (v.stuckTimer > 1.6) {
      throttle = -1;
      if (v.stuckTimer > 3) { v.stuckTimer = 0; v.nextNode = pick(v.node.neighbors); }
    }
    v.setInput(throttle, steer, false);
  }

  _drivePolice(v, dt, distToPlayer) {
    const game = this.game;
    const wanted = game.wanted;
    if (v.destroyed || !wanted || wanted.level === 0) {
      v.setInput(0, 0, true);
      if (wanted && wanted.level === 0 && distToPlayer > 90) this.destroyVehicle(v);
      return;
    }

    const target = wanted.searchPoint;

    // Close enough: stop and let the officers out.
    if (!v.deployed && distToPlayer < 34) {
      v.setInput(-1, 0, Math.abs(v.speed) < 6);
      if (Math.abs(v.speed) < 4) {
        v.deployed = true;
        for (let i = 0; i < (v.copsInside || 1); i++) {
          const side = i === 0 ? -1 : 1;
          const r = v.right;
          const cop = game.npcs.spawnPolice(
            v.position.x + r.x * side * 1.8, v.position.z + r.z * side * 1.8, wanted.level);
          if (cop) cop.fromVehicle = v;
        }
      }
      return;
    }
    if (v.deployed) {
      // Park and idle - it becomes scenery (and cover).
      v.setInput(0, 0, true);
      return;
    }

    // ---- greedy road-graph navigation ------------------------------------
    if (!v.node) v.node = game.world.layout.nearestNode(v.position.x, v.position.z);
    if (!v.nextNode) v.nextNode = bestNeighbor(v.node, target);

    const off = laneOffset(v.node, v.nextNode, LANE * 0.6);
    const tx = v.nextNode.x + off.x, tz = v.nextNode.z + off.z;
    const dist = distance2D(v.position.x, v.position.z, tx, tz);
    if (dist < 8) {
      const prev = v.node;
      v.node = v.nextNode;
      v.nextNode = bestNeighbor(v.node, target, prev);
    }
    const desired = Math.atan2(-(tx - v.position.x), -(tz - v.position.z));
    const err = angleDelta(v.heading, desired);
    let throttle = 1;
    if (Math.abs(err) > 0.8 && Math.abs(v.speed) > 11) throttle = -0.3;
    if (this._blockedAhead(v, 8)) throttle = -1;
    if (v.stuckTimer > 1.5) {
      throttle = -1;
      if (v.stuckTimer > 3.2) { v.stuckTimer = 0; v.nextNode = pick(v.node.neighbors); }
    }
    v.setInput(throttle, clamp(err * 2.0, -1, 1), false);
  }

  _blockedAhead(v, range) {
    const f = v.forward;
    const px = v.position.x + f.x * range * 0.5;
    const pz = v.position.z + f.z * range * 0.5;
    for (const o of this.vehicles) {
      if (o === v) continue;
      const dx = o.position.x - v.position.x, dz = o.position.z - v.position.z;
      const along = dx * f.x + dz * f.z;
      if (along < 0.5 || along > range) continue;
      const side = Math.abs(dx * -f.z + dz * f.x);
      if (side < 2.2) return true;
    }
    // the player counts as an obstacle too
    const p = this.game.player;
    if (!p.inVehicle) {
      const dx = p.position.x - v.position.x, dz = p.position.z - v.position.z;
      const along = dx * f.x + dz * f.z;
      const side = Math.abs(dx * -f.z + dz * f.x);
      if (along > 0.5 && along < range * 0.7 && side < 1.8) return true;
    }
    return false;
  }

  // ============================================================== interactions
  _resolveVehicleCollisions(dt) {
    for (let i = 0; i < this.vehicles.length; i++) {
      const a = this.vehicles[i];
      for (let j = i + 1; j < this.vehicles.length; j++) {
        const b = this.vehicles[j];
        const dx = b.position.x - a.position.x, dz = b.position.z - a.position.z;
        const d2 = dx * dx + dz * dz;
        const minD = (a.spec.length + b.spec.length) * 0.34;
        if (d2 > minD * minD || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        const push = (minD - d) * 0.5;
        const nx = dx / d, nz = dz / d;
        a.position.x -= nx * push; a.position.z -= nz * push;
        b.position.x += nx * push; b.position.z += nz * push;
        const rel = Math.abs(a.speed - b.speed);
        if (rel > 7) {
          const strength = clamp(rel / 22, 0.1, 1.2);
          a._onCrash(strength * 0.7);
          b._onCrash(strength * 0.7);
        }
        a.speed *= 0.72; b.speed *= 0.72;
      }
    }
  }

  /** Stop the player walking through parked cars. */
  _pushPlayerOut(player) {
    const pr = player.radius;
    for (const v of this.vehicles) {
      const dx = player.position.x - v.position.x;
      const dz = player.position.z - v.position.z;
      if (Math.abs(dx) > 6 || Math.abs(dz) > 6) continue;
      if (player.position.y > v.position.y + v.spec.height + v.spec.wheelRadius + 0.3) continue;

      // Transform into the car's local frame and treat it as a box.
      const l = v.toLocal(dx, dz, this._loc);
      const hw = v.spec.width / 2 + pr, hl = v.spec.length / 2 + pr;
      if (Math.abs(l.x) > hw || Math.abs(l.z) > hl) continue;

      const penX = hw - Math.abs(l.x), penZ = hl - Math.abs(l.z);
      let nlx = l.x, nlz = l.z;
      if (penX < penZ) nlx = Math.sign(l.x || 1) * hw;
      else nlz = Math.sign(l.z || 1) * hl;

      const w = v.toWorld(nlx, nlz, this._loc2);
      player.position.x = v.position.x + w.x;
      player.position.z = v.position.z + w.z;
    }
  }

  _runOverCheck(v) {
    const npcs = this.game.npcs;
    if (!npcs) return;
    const speed = Math.abs(v.speed);
    const check = (list) => {
      for (const n of list) {
        if (n.dead) continue;
        const dx = n.position.x - v.position.x, dz = n.position.z - v.position.z;
        if (Math.abs(dx) > 4 || Math.abs(dz) > 4) continue;
        const l = v.toLocal(dx, dz, this._loc);
        if (Math.abs(l.x) > v.spec.width / 2 + 0.4 || Math.abs(l.z) > v.spec.length / 2 + 0.3) continue;
        const dmg = speed * 9;
        const dir = this._tmp.set(dx, 0, dz).normalize();
        const killed = n.takeDamage(dmg, dir, 'torso', v === this.playerVehicle ? 'player' : 'vehicle');
        this.game.effects.bloodHit(n.centerPosition().clone(), dir, true);
        this.game.audio.impact(n.position, 'flesh');
        if (killed && v === this.playerVehicle) {
          this.game.stats.kills++;
          this.game.wanted?.onNpcKilled(n);
          this.game.missions?.onNpcKilled(n);
        } else if (v === this.playerVehicle) {
          this.game.wanted?.onNpcAttacked(n);
        }
        v.speed *= 0.93;
      }
    };
    check(npcs.peds); check(npcs.enemies); check(npcs.police);
  }

  // ============================================================== enter / exit
  findNearest(pos, maxDist = 3.6) {
    let best = null, bestD = maxDist;
    for (const v of this.vehicles) {
      if (v.destroyed) continue;
      // Distance to the car's body, not its centre.
      const dx = pos.x - v.position.x, dz = pos.z - v.position.z;
      const l = v.toLocal(dx, dz, this._loc);
      const lx = Math.abs(l.x) - v.spec.width / 2;
      const lz = Math.abs(l.z) - v.spec.length / 2;
      const d = Math.hypot(Math.max(0, lx), Math.max(0, lz));
      if (d < bestD) { bestD = d; best = v; }
    }
    return best;
  }

  enterVehicle(player, v) {
    if (!v || v.destroyed || player.inVehicle) return false;
    player.vehicle = v;
    v.driver = 'player';
    v.isPlayerVehicle = true;
    v.occupants = ['player'];
    v.mode = 'player';
    this.playerVehicle = v;
    this.camYaw = 0;
    this.camPitch = 0.18;
    if (v.spot) { v.spot.taken = null; v.spot = null; }

    if (!this.engineSound) this.engineSound = this.game.audio.createEngine();
    this.game.audio.ui('click');

    if (!v.owned) {
      v.owned = true;
      this.game.wanted?.onVehicleStolen(v);
      this.game.missions?.onVehicleEntered(v);
    }
    this.game.ui.toast(`${v.spec.name}${v.isPolice ? ' (POLICE)' : ''}`, 'info');
    return true;
  }

  exitVehicle(player, forced = false) {
    const v = player.vehicle;
    if (!v) return false;
    const col = this.game.world.collision;
    const r = v.right;
    let placed = false;
    const candidates = [
      { x: v.position.x - r.x * 2.1, z: v.position.z - r.z * 2.1 },
      { x: v.position.x + r.x * 2.1, z: v.position.z + r.z * 2.1 },
      { x: v.position.x - v.forward.x * 3.4, z: v.position.z - v.forward.z * 3.4 },
    ];
    for (const c of candidates) {
      const gy = col.groundHeightAt(c.x, c.z);
      if (col.isClear(c.x, gy, c.z, player.radius, 1.7)) {
        player.teleport(c.x, c.z, gy + 0.05);
        placed = true;
        break;
      }
    }
    if (!placed) player.teleport(v.position.x, v.position.z, v.position.y + 0.6);

    player.vehicle = null;
    player.currentFov = player.baseFov;
    v.driver = null;
    v.isPlayerVehicle = false;
    v.occupants = [];
    v.mode = v.isPolice ? 'parked' : 'parked';
    v.setInput(0, 0, true);
    this.playerVehicle = null;
    if (this.engineSound) { this.engineSound.stop(); this.engineSound = null; }
    this.game.audio.ui('click');
    return true;
  }

  forceExit(player) { if (player.vehicle) this.exitVehicle(player, true); }

  // ================================================================== queries
  /** Ray vs. car bodies (oriented boxes). */
  raycast(origin, dir, maxDist) {
    let best = null;
    for (const v of this.vehicles) {
      const dx = v.position.x - origin.x, dz = v.position.z - origin.z;
      if (dx * dx + dz * dz > (maxDist + 6) * (maxDist + 6)) continue;

      // Transform ray into the car's local space.
      const o = v.toLocal(origin.x - v.position.x, origin.z - v.position.z, this._loc);
      const dd = v.toLocal(dir.x, dir.z, this._loc2);
      const oy = origin.y - v.position.y;

      const hw = v.spec.width / 2, hl = v.spec.length / 2;
      const h0 = 0.05, h1 = v.spec.height + v.spec.wheelRadius + v.spec.cabinH;

      const t = rayBox(o.x, oy, o.z, dd.x, dir.y, dd.z, hw, h0, h1, hl, maxDist);
      if (t === false) continue;
      if (!best || t < best.dist) {
        const px = origin.x + dir.x * t, py = origin.y + dir.y * t, pz = origin.z + dir.z * t;
        best = {
          vehicle: v, dist: t,
          point: new THREE.Vector3(px, py, pz),
          normal: new THREE.Vector3(px - v.position.x, 0.35, pz - v.position.z).normalize(),
        };
      }
    }
    return best;
  }

  damageRadius(pos, radius, damage) {
    for (const v of this.vehicles) {
      const d = distance2D(v.position.x, v.position.z, pos.x, pos.z);
      if (d > radius) continue;
      v.takeDamage(damage * (1 - d / radius), pos);
    }
  }

  /** Nearest car to a point, ignoring distance limits (mission helpers). */
  findByTag(tag) { return this.vehicles.find((v) => v.missionTag === tag) || null; }

  reset() {
    for (const v of [...this.vehicles]) this.destroyVehicle(v);
    this.vehicles.length = 0;
    this.playerVehicle = null;
    for (const s of this.parkedSpots) s.taken = null;
    if (this.engineSound) { this.engineSound.stop(); this.engineSound = null; }
  }
}

// ------------------------------------------------------------------ helpers
function laneOffset(from, to, lane) {
  if (!from || !to) return { x: 0, z: 0 };
  const dx = to.x - from.x, dz = to.z - from.z;
  const l = Math.hypot(dx, dz) || 1;
  // Right-hand side of the direction of travel: right = (-dz, dx).
  return { x: (-dz / l) * lane, z: (dx / l) * lane };
}

function pickNextNode(node, prev) {
  const opts = node.neighbors.filter((n) => n !== prev);
  if (!opts.length) return prev || node.neighbors[0];
  // Prefer carrying straight on.
  if (prev) {
    const dx = node.x - prev.x, dz = node.z - prev.z;
    const straight = opts.find((n) => Math.sign(n.x - node.x) === Math.sign(dx) && Math.sign(n.z - node.z) === Math.sign(dz));
    if (straight && Math.random() < 0.62) return straight;
  }
  return opts[Math.floor(Math.random() * opts.length)];
}

function bestNeighbor(node, target, prev = null) {
  let best = null, bestD = Infinity;
  for (const n of node.neighbors) {
    if (n === prev && node.neighbors.length > 1) continue;
    const d = distance2D(n.x, n.z, target.x, target.z);
    if (d < bestD) { bestD = d; best = n; }
  }
  return best || node.neighbors[0];
}

/** Slab test in the box's local space. Returns entry distance or false. */
function rayBox(ox, oy, oz, dx, dy, dz, hw, y0, y1, hl, maxDist) {
  const inv = (v) => 1 / (Math.abs(v) < 1e-9 ? 1e-9 : v);
  const ix = inv(dx), iy = inv(dy), iz = inv(dz);
  let t1 = (-hw - ox) * ix, t2 = (hw - ox) * ix;
  let tmin = Math.min(t1, t2), tmax = Math.max(t1, t2);
  t1 = (y0 - oy) * iy; t2 = (y1 - oy) * iy;
  tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
  t1 = (-hl - oz) * iz; t2 = (hl - oz) * iz;
  tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
  if (tmax < 0 || tmin > tmax) return false;
  const t = tmin >= 0 ? tmin : tmax;
  if (t < 0 || t > maxDist) return false;
  return t;
}
