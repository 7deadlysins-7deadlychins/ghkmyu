/**
 * agent_actions.js - AI Game Master action interpreter.
 *
 * ActionInterpreter.apply() takes the JSON actions returned by the AI Game
 * Master and mutates the live game: spawning pedestrians/vehicles/dinos/
 * pickups/landmarks, recoloring buildings/sky/ocean, teleporting, and tweaking
 * fog/time/wanted/cash - plus the run_code escape hatch. Handlers are defensive
 * so apply() never throws and returns one result per action.
 */
import * as THREE from "three";
import { CITY } from "./world.js";
import { Vehicle, CAR_COLORS } from "./vehicle.js";
import { Motorcycle } from "./motorcycle.js";
import { Pedestrian } from "./pedestrians.js";
import {
  KINDS as LARGE_KINDS,
  createDino as createLargeDino,
} from "./dinos/ground_large.js";
import {
  KINDS as MISC_KINDS,
  createDino as createMiscDino,
} from "./dinos/ground_misc.js";
import { KINDS as FLYING_KINDS, createFlyingDino } from "./dinos/flying.js";
import { clamp, pick } from "./utils.js";
import { createHelpers } from "./agent_helpers.js";
import { spawnLandmark, resolveKind as resolveLandmarkKind } from "./landmarks.js";

// Combined ground-kinds table used for "random" dino spawns when the agent
// didn't ask specifically for flyers.
const ALL_GROUND_KINDS = [...LARGE_KINDS, ...MISC_KINDS];

// Forgiving color parser: accepts hex strings ("#rrggbb"), hex numbers
// (0xrrggbb), and CSS names ("red"). Returns a fresh THREE.Color; never throws.
function _color(value, fallback = 0xffffff) {
  try {
    if (value === undefined || value === null) return new THREE.Color(fallback);
    return new THREE.Color(value);
  } catch (_) {
    return new THREE.Color(fallback);
  }
}

/**
 * Applies JSON action objects produced by the in-game AI Game Master to the
 * live Game instance. See AGENT_PROTOCOL.md §3 for the action catalogue.
 *
 * apply() is the single entry point. It is defensive by contract: handlers
 * never throw out of it and every action gets an explicit result entry.
 */
export class ActionInterpreter {
  /**
   * @param {object} game - the live Game instance with all subsystems attached
   *   (player, world, vehicles, traffic, pedestrians, pickups, dinos,
   *   particles, ui, audio, scene, camera, ...).
   */
  constructor(game) {
    this.game = game;
    // Lazy: build helpers on first run_code call (helpers may not exist yet
    // at module-load time if integration is in flight).
    this._helpers = null;
  }

  _getHelpers() {
    if (!this._helpers) {
      this._helpers = createHelpers(this.game);
    }
    return this._helpers;
  }

  /**
   * Apply a list of actions in order.
   * @param {Array<{type: string, [key: string]: any}>} actions
   * @returns {Array<{type: string, ok: boolean, error?: string, data?: any}>}
   */
  apply(actions = []) {
    const results = [];
    if (!Array.isArray(actions)) return results;
    for (const action of actions) {
      let res;
      try {
        if (
          !action ||
          typeof action !== "object" ||
          typeof action.type !== "string"
        ) {
          res = {
            type: "invalid",
            ok: false,
            error: "missing or invalid type",
          };
        } else {
          const handler = this[`_do_${action.type}`];
          if (typeof handler !== "function") {
            console.warn(
              `ActionInterpreter: unknown action type "${action.type}"`
            );
            res = { type: action.type, ok: false, error: "unknown type" };
          } else {
            try {
              const data = handler.call(this, action);
              res = { type: action.type, ok: true, data };
            } catch (err) {
              console.warn(
                `ActionInterpreter: handler "${action.type}" threw:`,
                err
              );
              res = {
                type: action.type,
                ok: false,
                error: String(err?.message ?? err),
              };
            }
          }
        }
      } catch (outerErr) {
        // Last-resort guard so apply() truly cannot throw.
        console.warn(
          "ActionInterpreter: outer error processing action:",
          outerErr
        );
        res = {
          type: action?.type ?? "unknown",
          ok: false,
          error: String(outerErr?.message ?? outerErr),
        };
      }
      results.push(res);
    }
    return results;
  }

  // ====================================================================
  // Helpers
  // ====================================================================

  // Resolves `near` (the agent's spatial anchor) to a Vector3 in world space.
  // "player" or absent -> the live player position (returned by reference;
  // callers that need a stable point should .clone()).
  _resolveNear(near) {
    if (!near || near === "player") return this.game.player.position;
    if (typeof near === "object" && "x" in near) {
      return new THREE.Vector3(Number(near.x) || 0, 0, Number(near.z) || 0);
    }
    return this.game.player.position;
  }

  _nearestObstacle(pos) {
    const obs = this.game.world?.obstacles;
    if (!Array.isArray(obs) || obs.length === 0) return null;
    let best = null;
    let bestD2 = Infinity;
    for (const o of obs) {
      const dx = o.x - pos.x;
      const dz = o.z - pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = o;
      }
    }
    return best;
  }

  // Resolves an obstacle target spec ("nearest"|"all"|integer) to an array
  // of obstacle entries. Returns [] when no match.
  _resolveObstacle(target) {
    const obs = this.game.world?.obstacles ?? [];
    if (target === "all") return obs.slice();
    if (typeof target === "number" && Number.isFinite(target)) {
      const idx = Math.floor(target);
      if (idx >= 0 && idx < obs.length) return [obs[idx]];
      return [];
    }
    // Default: nearest to the player.
    const ob = this._nearestObstacle(this.game.player.position);
    return ob ? [ob] : [];
  }

  // Returns { ctor, listName, flying } for a dino kind. Useful when the
  // species can live in either dinos[] or fliers[].
  _kindToCtor(kind) {
    if (LARGE_KINDS.includes(kind)) {
      return { ctor: createLargeDino, flying: false };
    }
    if (MISC_KINDS.includes(kind)) {
      return { ctor: createMiscDino, flying: false };
    }
    if (FLYING_KINDS.includes(kind)) {
      return { ctor: createFlyingDino, flying: true };
    }
    return null;
  }

  // Player teleport with velocity reset + optional vehicle sync when driving.
  _teleportPlayer(x, y, z) {
    const p = this.game.player;
    p.position.set(x, y, z);
    if (p.velocity?.set) p.velocity.set(0, 0, 0);
    p.group.position.copy(p.position);
    if (this.game.mode === "drive" && this.game.drivingVehicle) {
      const v = this.game.drivingVehicle;
      v.position.set(x, Math.max(0.5, y), z);
      if (v.velocity?.set) v.velocity.set(0, 0, 0);
      v.speed = 0;
      v.group.position.copy(v.position);
    }
  }

  // Recolor a Mesh's material(s). Always CLONES first so that shared
  // singleton materials (the city is full of them) aren't mutated globally.
  _applyMatColor(mesh, color) {
    if (!mesh || !mesh.material) return false;
    const mIn = mesh.material;
    const isArr = Array.isArray(mIn);
    const arr = isArr ? mIn : [mIn];
    const next = arr.map((m) => {
      if (!m || typeof m.clone !== "function") return m;
      const c = m.clone();
      if (c.color) c.color = _color(color);
      return c;
    });
    mesh.material = isArr ? next : next[0];
    return true;
  }

  // ====================================================================
  // Action handlers
  // ====================================================================

  _do_spawn_pedestrians(action) {
    const count = clamp(Math.floor(Number(action.count ?? 5)), 1, 30);
    const opts = action.options ?? {};
    const center = this._resolveNear(opts.near).clone();
    const spread = clamp(Number(opts.spread ?? 6), 0.5, 80);
    const scene = this.game.scene;
    const crowd = this.game.pedestrians;
    if (!crowd || !Array.isArray(crowd.peds)) return { spawned: 0 };

    let spawned = 0;
    for (let i = 0; i < count; i++) {
      try {
        const ped = new Pedestrian(scene);

        // Uniform disc sample around `center`.
        const ang = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * spread;
        const x = center.x + Math.cos(ang) * r;
        const z = center.z + Math.sin(ang) * r;

        ped.position.set(x, 0, z);
        ped.heading = Math.random() * Math.PI * 2;
        ped.group.position.set(x, 0, z);
        ped.group.rotation.y = ped.heading;
        ped.target = null; // ped.update() will self-heal a fresh waypoint

        // Force-set requested clothing/skin/hair colors. Shared materials
        // get cloned first so other pedestrians keep their original look.
        // Ped mesh layout (see pedestrians.js _buildMesh):
        //   children = [body, head, (optional hair), lLeg, rLeg, lArm, rArm]
        const children = ped.group.children;
        if (opts.shirt) {
          this._applyMatColor(children[0], opts.shirt);
        }
        if (opts.skin) {
          this._applyMatColor(children[1], opts.skin);
          if (ped.arms) {
            for (const a of ped.arms) this._applyMatColor(a, opts.skin);
          }
        }
        if (opts.shorts && ped.legs) {
          for (const l of ped.legs) this._applyMatColor(l, opts.shorts);
        }
        if (opts.hair && children.length >= 7) {
          // children[2] only exists when the hair RNG kept it (children.length === 7).
          this._applyMatColor(children[2], opts.hair);
        }

        crowd.peds.push(ped);
        spawned++;
      } catch (e) {
        console.warn("spawn_pedestrians: per-instance failure", e);
      }
    }
    return { spawned, requested: count };
  }

  _do_spawn_vehicles(action) {
    const count = clamp(Math.floor(Number(action.count ?? 1)), 1, 8);
    const kind = action.kind ?? "coupe";
    const near = this._resolveNear(action.near).clone();
    const scene = this.game.scene;
    const list = this.game.vehicles;
    if (!Array.isArray(list)) return { spawned: 0 };

    let spawned = 0;
    for (let i = 0; i < count; i++) {
      try {
        let color;
        if (
          action.color === undefined ||
          action.color === null ||
          action.color === "random"
        ) {
          color = pick(CAR_COLORS);
        } else {
          color = _color(action.color).getHex();
        }
        const ang = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * 12;
        const x = near.x + Math.cos(ang) * r;
        const z = near.z + Math.sin(ang) * r;
        const heading = Math.random() * Math.PI * 2;
        const Ctor = kind === "motorcycle" ? Motorcycle : Vehicle;
        const v = new Ctor(scene, { x, z, heading, color, kind });
        list.push(v);
        spawned++;
      } catch (e) {
        console.warn("spawn_vehicles: per-instance failure", e);
      }
    }
    return { spawned, requested: count };
  }

  _do_spawn_dinosaurs(action) {
    const count = clamp(Math.floor(Number(action.count ?? 1)), 1, 8);
    const flyingHint = action.flying === true;
    const requestedKind = action.kind ?? "random";
    const near = this._resolveNear(action.near).clone();
    const scene = this.game.scene;
    const herd = this.game.dinos;
    if (!herd || !Array.isArray(herd.dinos) || !Array.isArray(herd.fliers)) {
      return { spawned: 0 };
    }

    let spawned = 0;
    for (let i = 0; i < count; i++) {
      try {
        let kind = requestedKind;
        if (kind === "random") {
          kind = flyingHint ? pick(FLYING_KINDS) : pick(ALL_GROUND_KINDS);
        }
        // Honor explicit flying:true even if the user named a ground species.
        if (flyingHint && !FLYING_KINDS.includes(kind)) {
          kind = pick(FLYING_KINDS);
        }
        const isFlying = FLYING_KINDS.includes(kind);

        const ang = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * 30;
        const x = near.x + Math.cos(ang) * r;
        const z = near.z + Math.sin(ang) * r;

        if (isFlying) {
          const flier = createFlyingDino(scene, kind, {
            centerX: x,
            centerZ: z,
            altitude: 50 + Math.random() * 40,
            radius: 80 + Math.random() * 80,
            speed: 14 + Math.random() * 8,
            startAngle: Math.random() * Math.PI * 2,
            scale: 0.9 + Math.random() * 0.3,
          });
          herd.fliers.push(flier);
          spawned++;
        } else {
          const dispatched = this._kindToCtor(kind);
          if (!dispatched) continue;
          const dino = dispatched.ctor(scene, kind, {
            x,
            z,
            heading: Math.random() * Math.PI * 2,
            scale: 0.9 + Math.random() * 0.3,
            wanderRadius: 40,
          });
          herd.dinos.push(dino);
          spawned++;
        }
      } catch (e) {
        console.warn("spawn_dinosaurs: per-instance failure", e);
      }
    }
    return { spawned, requested: count };
  }

  _do_spawn_pickups(action) {
    const count = clamp(Math.floor(Number(action.count ?? 5)), 1, 20);
    const near = this._resolveNear(action.near).clone();
    const ps = this.game.pickups;

    // Preferred path: reach into PickupSystem._makePickup() to drop
    // individual stars at desired spots. Falls back to respawn() if those
    // internals ever disappear.
    if (
      !ps ||
      typeof ps._makePickup !== "function" ||
      !Array.isArray(ps.pickups)
    ) {
      try {
        ps?.respawn?.();
        return { respawned: true, spawned: 0, requested: count };
      } catch (_) {
        return { respawned: false, spawned: 0, requested: count };
      }
    }

    let spawned = 0;
    for (let i = 0; i < count; i++) {
      try {
        const ang = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * 12;
        const x = near.x + Math.cos(ang) * r;
        const z = near.z + Math.sin(ang) * r;

        const p = ps._makePickup();
        p.mesh.position.set(x, 0, z);
        p.position.set(x, p.baseY, z);
        p.bobPhase = Math.random() * Math.PI * 2;
        p.spinSpeed = 1.2 + Math.random() * 0.6;
        p.collected = false;
        p.mesh.visible = true;
        ps.pickups.push(p);
        spawned++;
      } catch (e) {
        console.warn("spawn_pickups: per-instance failure", e);
      }
    }
    return { spawned, requested: count };
  }

  _do_recolor_building(action) {
    const targets = this._resolveObstacle(action.target ?? "nearest");
    if (targets.length === 0) {
      return { recolored: 0, error: "no matching obstacle" };
    }
    const color = action.color ?? "#22c55e";
    let recolored = 0;
    let missingMesh = 0;
    for (const ob of targets) {
      if (!ob || !ob.mesh) {
        missingMesh++;
        continue;
      }
      if (this._applyMatColor(ob.mesh, color)) recolored++;
    }
    return { recolored, missingMesh, requested: targets.length };
  }

  _do_recolor_sky(action) {
    const sky = this.game.world?.sky;
    if (!sky || !sky.material || !sky.material.uniforms) {
      return { changed: 0, error: "no sky uniforms" };
    }
    const u = sky.material.uniforms;
    const map = {
      horizon: "horizonColor",
      mid: "midColor",
      top: "topColor",
      sun: "sunColor",
    };
    let changed = 0;
    for (const k of Object.keys(map)) {
      if (action[k] !== undefined && u[map[k]] && u[map[k]].value) {
        u[map[k]].value.set(_color(action[k]).getHex());
        changed++;
      }
    }
    return { changed };
  }

  _do_recolor_ocean(action) {
    const ocean = this.game.world?.ocean;
    if (!ocean || !ocean.material || !ocean.material.uniforms) {
      return { changed: 0, error: "no ocean uniforms" };
    }
    const u = ocean.material.uniforms;
    let changed = 0;
    if (action.color1 !== undefined && u.uColor1 && u.uColor1.value) {
      u.uColor1.value.set(_color(action.color1).getHex());
      changed++;
    }
    if (action.color2 !== undefined && u.uColor2 && u.uColor2.value) {
      u.uColor2.value.set(_color(action.color2).getHex());
      changed++;
    }
    return { changed };
  }

  _do_set_fog(action) {
    const fog = this.game.scene?.fog;
    if (!fog) return { ok: false, error: "no fog" };
    if (action.color !== undefined && fog.color) {
      fog.color.set(_color(action.color).getHex());
    }
    if (action.density !== undefined && typeof fog.density === "number") {
      fog.density = clamp(Number(action.density), 0, 0.05);
    }
    return { color: fog.color?.getHexString?.(), density: fog.density };
  }

  _do_set_time(action) {
    const hour = clamp(Number(action.hour ?? 12), 0, 24);
    this.game.timeOfDay = hour;
    return { hour };
  }

  _do_teleport_player(action) {
    const half = CITY.worldHalf || 260;
    const x = clamp(Number(action.x ?? 0), -half, half);
    const y = clamp(Number(action.y ?? 0), -50, 500);
    const z = clamp(Number(action.z ?? 0), -half, half);
    this._teleportPlayer(x, y, z);
    return { x, y, z };
  }

  _do_teleport_to_rooftop(action) {
    let target = null;
    if (typeof action.target === "number") {
      const obs = this.game.world?.obstacles ?? [];
      const idx = Math.floor(action.target);
      if (idx >= 0 && idx < obs.length) target = obs[idx];
    } else {
      target = this._nearestObstacle(this.game.player.position);
    }
    if (!target) return { ok: false, error: "no obstacle" };
    const clearance = Math.max(0, Number(action.clearance ?? 0.5));
    const y = (target.h ?? 0) + clearance;
    this._teleportPlayer(target.x, y, target.z);
    return { x: target.x, y, z: target.z };
  }

  _do_set_player_scale(action) {
    const scale = clamp(Number(action.scale ?? 1), 0.25, 5);
    this.game.player.group.scale.setScalar(scale);
    return { scale };
  }

  _do_set_player_speed(action) {
    // TODO(parent): Player.update() reads WALK/RUN as module-local constants
    // today, so these multipliers are only stored, not consumed. Once the
    // Player class is updated to read _walkMult/_runMult/_speedMult, this
    // action takes effect without further interpreter changes.
    const walk = Number(action.walk ?? 1);
    const run = Number(action.run ?? action.walk ?? 1);
    const p = this.game.player;
    p._walkMult = walk;
    p._runMult = run;
    p._speedMult = walk;
    return {
      walk,
      run,
      todo:
        "Player.update needs to multiply WALK/RUN by _walkMult/_runMult to honor this.",
    };
  }

  _do_boost_jump(action) {
    const dy = clamp(Number(action.height ?? 5), 0, 200);
    this.game.player.position.y += dy;
    this.game.player.group.position.y = this.game.player.position.y;
    return { delta: dy };
  }

  _do_give_cash(action) {
    const amt = Math.floor(Number(action.amount ?? 0));
    this.game.cash = (this.game.cash || 0) + amt;
    if (this.game.ui?.setCash) this.game.ui.setCash(this.game.cash);
    return { cash: this.game.cash };
  }

  _do_set_wanted(action) {
    const level = clamp(Math.floor(Number(action.level ?? 0)), 0, 5);
    this.game.wanted = level;
    if (this.game.ui?.setStars) this.game.ui.setStars(level);
    return { wanted: level };
  }

  _do_set_camera_distance(action) {
    const d = clamp(Number(action.distance ?? 5), 0.5, 60);
    this.game.thirdDistance = d;
    // Drive cam is naturally further back; honor the request but never let
    // it drop below the foot cam.
    this.game.driveDistance = Math.max(d, Math.min(60, d * 1.5));
    return { thirdDistance: d, driveDistance: this.game.driveDistance };
  }

  _do_confetti(action) {
    const pos = this._resolveNear(action.near).clone();
    const color =
      action.color !== undefined ? _color(action.color).getHex() : 0xff3ea5;
    if (typeof this.game.particles?.emitConfetti !== "function") {
      return { ok: false, error: "no particles" };
    }
    // 3 bursts in quick succession so the effect is legible even when the
    // confetti emitter's pool is small (low quality).
    for (let i = 0; i < 3; i++) this.game.particles.emitConfetti(pos, color);
    return { bursts: 3 };
  }

  _do_impact(action) {
    const pos = this._resolveNear(action.near).clone();
    const color =
      action.color !== undefined ? _color(action.color).getHex() : 0xffaa55;
    if (typeof this.game.particles?.emitImpact !== "function") {
      return { ok: false, error: "no particles" };
    }
    this.game.particles.emitImpact(pos, color, 16);
    return { ok: true };
  }

  _do_delete_near(action) {
    const kind = action.kind;
    const radius = Math.max(0.5, Number(action.radius ?? 10));
    const r2 = radius * radius;
    const near = this._resolveNear(action.near).clone();
    let removed = 0;

    const within = (pos) => {
      if (!pos) return false;
      const dx = pos.x - near.x;
      const dz = pos.z - near.z;
      return dx * dx + dz * dz <= r2;
    };

    if (kind === "vehicle") {
      const arr = this.game.vehicles;
      if (Array.isArray(arr)) {
        for (let i = arr.length - 1; i >= 0; i--) {
          const v = arr[i];
          if (v === this.game.drivingVehicle) continue; // never yank the player's car
          if (within(v.position)) {
            if (v.group?.parent) v.group.parent.remove(v.group);
            arr.splice(i, 1);
            removed++;
          }
        }
      }
    } else if (kind === "pedestrian") {
      const arr = this.game.pedestrians?.peds;
      if (Array.isArray(arr)) {
        for (let i = arr.length - 1; i >= 0; i--) {
          const p = arr[i];
          if (within(p.position)) {
            try {
              p.dispose?.();
            } catch (_) {}
            arr.splice(i, 1);
            removed++;
          }
        }
      }
    } else if (kind === "dino") {
      const ground = this.game.dinos?.dinos;
      const fliers = this.game.dinos?.fliers;
      if (Array.isArray(ground)) {
        for (let i = ground.length - 1; i >= 0; i--) {
          const d = ground[i];
          if (within(d.position)) {
            try {
              d.dispose?.();
            } catch (_) {}
            ground.splice(i, 1);
            removed++;
          }
        }
      }
      if (Array.isArray(fliers)) {
        for (let i = fliers.length - 1; i >= 0; i--) {
          const f = fliers[i];
          if (within(f.position)) {
            try {
              f.dispose?.();
            } catch (_) {}
            fliers.splice(i, 1);
            removed++;
          }
        }
      }
    } else if (kind === "pickup") {
      const arr = this.game.pickups?.pickups;
      if (Array.isArray(arr)) {
        for (const p of arr) {
          if (p.collected) continue;
          if (within(p.position)) {
            p.collected = true;
            if (p.mesh) p.mesh.visible = false;
            removed++;
          }
        }
      }
    } else {
      return { ok: false, error: "unknown kind" };
    }
    return { removed, kind, radius };
  }

  _do_disable_traffic() {
    // The parent will check this flag in its per-frame loop. We just toggle
    // the bit; the loop owns the freeze semantics.
    this.game._trafficFrozen = true;
    return { frozen: true };
  }

  _do_enable_traffic() {
    this.game._trafficFrozen = false;
    return { frozen: false };
  }

  _do_toast(action) {
    const msg = String(action.message ?? "");
    if (this.game.ui?.toast) this.game.ui.toast(msg);
    return { message: msg };
  }

  _do_unknown_request(action) {
    return this._do_toast(action);
  }

  // ---------------------------------------------------------------------
  // The three "universal" escape hatches that let the AI Game Master do
  // anything the catalogue doesn't already cover.
  // ---------------------------------------------------------------------

  /**
   * Recolor a specific body part of the player avatar. Targets the
   * `game.player.parts` map populated in `player.js`.
   * Action: { type: "recolor_player_part", part: "body"|"head"|"hair"|"shades"|"legs"|"arms"|"all", color: hex }
   */
  _do_recolor_player_part(action) {
    const parts = this.game.player?.parts;
    if (!parts) return { ok: false, error: "player parts not exposed" };
    const which = String(action.part || "body").toLowerCase();
    const col = _color(action.color, 0xff3ea5);

    const recolorOne = (mesh) => {
      if (!mesh || !mesh.material) return false;
      const mat = mesh.material;
      // Clone so we don't recolor every other thing sharing that material.
      const cloned = Array.isArray(mat)
        ? mat.map((m) => m.clone())
        : mat.clone();
      const setColor = (m) => {
        if (m.color) m.color.copy(col);
        if (m.emissive) {
          // Keep emissive subtle for body parts unless action.emissive=true
          if (action.emissive) m.emissive.copy(col);
        }
      };
      if (Array.isArray(cloned)) cloned.forEach(setColor);
      else setColor(cloned);
      mesh.material = cloned;
      return true;
    };

    const targets = [];
    const collect = (key) => {
      const p = parts[key];
      if (Array.isArray(p)) p.forEach((m) => targets.push(m));
      else if (p) targets.push(p);
    };

    if (which === "all") {
      ["body", "head", "hair", "shades", "legs", "arms"].forEach(collect);
    } else {
      collect(which);
    }
    if (targets.length === 0) return { ok: false, error: `unknown part "${which}"` };
    let count = 0;
    for (const t of targets) if (recolorOne(t)) count++;
    return { recolored: count, part: which };
  }

  /**
   * Spawn a famous landmark by name.
   * Action: { type: "spawn_landmark", kind: "taj_mahal"|..., near: "player"|{x,z}, scale?, colorAccent? }
   */
  _do_spawn_landmark(action) {
    const raw = String(action.kind || "");
    const kind = resolveLandmarkKind(raw);
    if (!kind) return { ok: false, error: `unknown landmark "${raw}"` };

    let near = action.near ?? "player";
    let cx = 0;
    let cz = 0;
    if (near === "player" || !near || typeof near !== "object") {
      const p = this.game.player.position;
      // Place ~25 m in front of the player along their camera-yaw direction.
      const yaw = this.game.player.cameraYaw ?? 0;
      cx = p.x - Math.sin(yaw) * 30;
      cz = p.z - Math.cos(yaw) * 30;
    } else {
      cx = Number(near.x) || 0;
      cz = Number(near.z) || 0;
    }
    const scale = clamp(Number(action.scale) || 1, 0.2, 8);

    const result = spawnLandmark(this.game.scene, kind, {
      x: cx,
      z: cz,
      heading: 0,
      scale,
      colorAccent: action.colorAccent,
    });
    if (!result) return { ok: false, error: "spawnLandmark returned null" };
    return { kind: result.kind, x: cx, z: cz, scale };
  }

  /**
   * UNIVERSAL ESCAPE HATCH. Runs arbitrary JavaScript with `(game, THREE, helpers)`
   * in scope. The agent uses this whenever the typed catalogue can't express
   * the request. See AGENT_PROTOCOL.md §5 for the helpers menu.
   *
   * Action: { type: "run_code", code: "<javascript source>", narration?: "..." }
   *
   * Safety: code runs in the user's own browser with full game access. The
   * system prompt forbids access to window/document/localStorage/fetch and
   * advises a ~40-mesh budget per call. Errors are caught and surfaced as a
   * toast instead of crashing the game.
   */
  _do_run_code(action) {
    const code = typeof action.code === "string" ? action.code : "";
    if (!code.trim()) {
      const msg = "run_code: code field empty";
      this.game.ui?.toast?.(msg);
      return { ok: false, error: msg };
    }

    const helpers = this._getHelpers();
    let fn;
    try {
      // Wrap in an IIFE so `return` works for early-exits in the agent's code.
      fn = new Function(
        "game",
        "THREE",
        "helpers",
        `"use strict";\n(() => {\n${code}\n})();`
      );
    } catch (compileErr) {
      const msg = `run_code compile error: ${compileErr.message}`;
      console.warn(msg, "\n--- offending code ---\n", code);
      this.game.ui?.toast?.(msg);
      return { ok: false, error: msg, code };
    }

    // Track scene mutations so we can detect "ran but produced nothing".
    const sceneBefore = this.game.scene.children.length;
    let err = null;
    try {
      fn(this.game, THREE, helpers);
    } catch (runErr) {
      err = runErr;
    }
    const sceneAfter = this.game.scene.children.length;
    const added = sceneAfter - sceneBefore;

    if (err) {
      const msg = `run_code error: ${err.message}`;
      console.warn(msg, err, "\n--- offending code ---\n", code);
      this.game.ui?.toast?.(msg);
      return { ok: false, error: msg, added, code };
    }

    if (added <= 0) {
      // Code ran cleanly but didn't change the scene. Tell the user; this is
      // almost always a forgotten `helpers.addToScene(obj)` call.
      console.warn(
        "run_code finished without adding to scene. Code was:\n",
        code
      );
      this.game.ui?.toast?.(
        "AI code ran but added nothing to the scene (forgot addToScene?)"
      );
    }

    if (action.narration && this.game.ui?.toast) {
      this.game.ui.toast(String(action.narration));
    }
    return { ran: true, added, codeLength: code.length };
  }
}
