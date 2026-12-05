// Three hand-authored missions plus the marker/objective plumbing they need.
import * as THREE from 'three';
import { clamp, distance2D, rand, TAU } from '../core/Utils.js';

class Marker {
  constructor(scene, color = 0xffd23f) {
    this.group = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.30, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 30, 14, 1, true), mat);
    beam.position.y = 15;
    this.group.add(beam);

    const ringMat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.75, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.12, 6, 20), ringMat);
    this.ring.rotation.x = Math.PI / 2;
    this.ring.position.y = 0.4;
    this.group.add(this.ring);

    const disc = new THREE.Mesh(new THREE.CircleGeometry(1.9, 20), mat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.08;
    this.group.add(disc);

    this.group.visible = false;
    this.group.renderOrder = 4;
    scene.add(this.group);
    this.t = 0;
  }
  setColor(c) {
    this.group.traverse((o) => { if (o.material) o.material.color.set(c); });
  }
  show(x, y, z) { this.group.position.set(x, y, z); this.group.visible = true; }
  hide() { this.group.visible = false; }
  update(dt) {
    if (!this.group.visible) return;
    this.t += dt;
    this.ring.rotation.z += dt * 1.4;
    const s = 1 + Math.sin(this.t * 2.6) * 0.09;
    this.ring.scale.set(s, s, 1);
  }
}

export class MissionSystem {
  constructor(game) {
    this.game = game;
    this.marker = new Marker(game.scene, 0xffd23f);
    this.startMarker = new Marker(game.scene, 0xffb347);

    this.active = null;
    this.stepIndex = 0;
    this.data = {};
    this.completed = {};
    this.failReason = '';
    this.objectiveTarget = null;    // {x,z} for HUD/radar
    this.missionEnemies = [];
    this.props = [];                // meshes spawned by the current mission

    this.missions = buildMissions(game);
    this._startCooldown = 0;
  }

  // ================================================================== helpers
  get current() { return this.active; }

  availableMissions() {
    return this.missions.filter((m) => !this.completed[m.id]);
  }

  /** The next mission the player can walk up to and start. */
  nextAvailable() {
    return this.availableMissions().find((m) => !m.requires || this.completed[m.requires]) || null;
  }

  step() { return this.active ? this.active.steps[this.stepIndex] : null; }

  // ==================================================================== flow
  start(mission) {
    if (this.active) return false;
    this.active = mission;
    this.stepIndex = -1;
    this.data = {};
    this.failReason = '';
    this.game.ui.banner(mission.title, mission.brief);
    this.game.audio.ui('level');
    this._advance();
    return true;
  }

  _advance() {
    const m = this.active;
    if (!m) return;
    this.stepIndex++;
    if (this.stepIndex >= m.steps.length) { this.complete(); return; }
    const s = m.steps[this.stepIndex];
    try { s.onEnter?.(this.game, this.data, this); } catch (e) { console.warn('[mission] onEnter', e); }
    this.game.ui.onObjectiveChanged(m, s, this);
    this.game.audio.ui('click');
  }

  complete() {
    const m = this.active;
    if (!m) return;
    this.completed[m.id] = true;
    this.game.economy.add(m.reward, m.title);
    this.game.ui.banner('MISSION COMPLETE', `${m.title}  ·  +$${m.reward.toLocaleString('en-US')}`);
    this.game.stats.missionsCompleted++;
    this._cleanup();
    this.active = null;
    this.objectiveTarget = null;
    this.game.ui.onObjectiveChanged(null, null, this);
    this._startCooldown = 4;
  }

  fail(reason) {
    const m = this.active;
    if (!m) return;
    this.failReason = reason;
    this.game.ui.banner('MISSION FAILED', reason);
    this.game.audio.ui('bad');
    this._cleanup();
    this.active = null;
    this.objectiveTarget = null;
    this.game.ui.onObjectiveChanged(null, null, this);
    this._startCooldown = 3;
  }

  abandon() { if (this.active) this.fail('You walked away'); }

  _cleanup() {
    for (const e of this.missionEnemies) {
      if (e && !e.dead) this.game.npcs.remove(e, this.game.npcs.enemies);
    }
    this.missionEnemies.length = 0;
    for (const p of this.props) {
      this.game.scene.remove(p.mesh);
      p.mesh.geometry?.dispose?.();
      const idx = this.game.interactables.indexOf(p.interactable);
      if (idx >= 0) this.game.interactables.splice(idx, 1);
    }
    this.props.length = 0;
    if (this.data.vehicle && this.data.vehicle !== this.game.vehicles.playerVehicle) {
      this.data.vehicle.missionTag = null;
    }
    this.marker.hide();
  }

  // ------------------------------------------------------- spawning helpers
  spawnMissionEnemies(x, z, count, radius = 18, tag = 'mission') {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU + rand(-0.4, 0.4);
      const r = rand(radius * 0.35, radius);
      const e = this.game.npcs.spawnEnemy(x + Math.cos(a) * r, z + Math.sin(a) * r, null, tag);
      if (e) {
        e.camp = { x, z, radius: radius * 1.2 };
        e.pickPatrolPoint();
        this.missionEnemies.push(e);
      }
    }
  }

  aliveMissionEnemies() { return this.missionEnemies.filter((e) => e && !e.dead).length; }

  /** A pickup or interact target that belongs to the current mission. */
  spawnProp(x, z, { color = 0xffd23f, label = 'Collect', radius = 2.6, size = 0.7, onInteract = null, auto = false } = {}) {
    const y = this.game.world.collision.groundHeightAt(x, z) + 0.6;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(size, size, size),
      new THREE.MeshLambertMaterial({ color, emissive: new THREE.Color(color).multiplyScalar(0.35) })
    );
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    this.game.scene.add(mesh);

    const prop = { mesh, x, z, y, taken: false, auto, spin: rand(0, TAU) };
    const interactable = {
      x, z, radius, label,
      enabled: () => !prop.taken,
      onInteract: () => {
        if (prop.taken) return;
        prop.taken = true;
        mesh.visible = false;
        onInteract?.(prop);
      },
    };
    prop.interactable = interactable;
    if (!auto) this.game.interactables.push(interactable);
    this.props.push(prop);
    return prop;
  }

  // ================================================================== events
  onNpcKilled(npc) { /* handled through aliveMissionEnemies */ }
  onEnemyKilled(enemy) {
    if (this.active && this.missionEnemies.includes(enemy)) {
      this.game.ui.onObjectiveChanged(this.active, this.step(), this);
    }
  }
  onVehicleEntered(v) {
    if (this.active) this.step()?.onVehicleEntered?.(this.game, this.data, this, v);
  }
  onWantedCleared() { /* steps poll wanted.level */ }
  onPlayerDeath() { if (this.active) this.fail('You were killed'); }

  // ================================================================== update
  update(dt) {
    this.marker.update(dt);
    this.startMarker.update(dt);
    this._startCooldown = Math.max(0, this._startCooldown - dt);

    // spin pickups
    for (const p of this.props) {
      if (p.taken) continue;
      p.spin += dt * 2;
      p.mesh.rotation.y = p.spin;
      p.mesh.position.y = p.y + Math.sin(p.spin * 1.4) * 0.14;
      if (p.auto && distance2D(p.x, p.z, this.game.player.position.x, this.game.player.position.z) < 2.2) {
        p.interactable.onInteract();
      }
    }

    if (!this.active) {
      this._updateStartMarker();
      return;
    }
    this.startMarker.hide();

    const s = this.step();
    if (!s) return;

    // objective marker
    const target = s.getTarget?.(this.game, this.data, this);
    this.objectiveTarget = target || null;
    if (target) {
      const y = this.game.world.collision.groundHeightAt(target.x, target.z);
      this.marker.show(target.x, y + 0.02, target.z);
    } else {
      this.marker.hide();
    }

    let result = null;
    try { result = s.update?.(this.game, this.data, this, dt); } catch (e) { console.warn('[mission] update', e); }
    if (result === 'complete') this._advance();
    else if (result === 'fail') this.fail(s.failText || 'Objective failed');
  }

  _updateStartMarker() {
    const next = this.nextAvailable();
    if (!next || this._startCooldown > 0) { this.startMarker.hide(); return; }
    const y = this.game.world.collision.groundHeightAt(next.start.x, next.start.z);
    this.startMarker.show(next.start.x, y + 0.02, next.start.z);
    this.objectiveTarget = { x: next.start.x, z: next.start.z, label: next.title };

    const p = this.game.player.position;
    if (distance2D(p.x, p.z, next.start.x, next.start.z) < 3.2 && !this.game.player.inVehicle) {
      this.game.ui.setInteractPrompt(`Press <b>E</b> to start "${next.title}"`);
      if (this.game.input.hit('KeyE')) this.start(next);
    }
  }

  /** Text shown in the HUD objective panel. */
  objectiveText() {
    const s = this.step();
    if (!s) return '';
    return typeof s.text === 'function' ? s.text(this.game, this.data, this) : s.text;
  }

  // ==================================================================== save
  serialize() { return { completed: { ...this.completed } }; }
  deserialize(data) {
    if (data?.completed) this.completed = { ...data.completed };
  }
  reset() {
    if (this.active) this._cleanup();
    this.active = null;
    this.completed = {};
    this.objectiveTarget = null;
  }
}

// ============================================================== the missions
function buildMissions(game) {
  const layout = game.world.layout;
  const poi = (type) => layout.poiOfType(type) || { x: 0, z: 0 };
  const safehouse = poi('safehouse');
  const garage = poi('garage');
  const warehouse = poi('warehouse');
  const yard = poi('yard');
  const plaza = layout.blockAt.get('7,7');

  return [
    // ---------------------------------------------------------- MISSION 1
    {
      id: 'package',
      title: 'THE PACKAGE',
      brief: 'Pick up a delivery Ironvale never agreed to make.',
      reward: 1000,
      start: { x: safehouse.x + 11, z: safehouse.z + 13 },
      steps: [
        {
          text: 'Drive to the Dock 7 warehouse',
          getTarget: () => ({ x: warehouse.x, z: warehouse.z }),
          onEnter: (g) => g.ui.toast('Objective: Dock 7 Warehouse, Ironvale', 'info'),
          update: (g, d, m) => {
            const p = g.player.position;
            if (distance2D(p.x, p.z, warehouse.x, warehouse.z) < 26) {
              m.spawnMissionEnemies(warehouse.x, warehouse.z, 5, 20, 'package');
              g.ui.toast('They saw you coming', 'bad');
              return 'complete';
            }
            return null;
          },
        },
        {
          text: (g, d, m) => `Eliminate the crew  (${m.missionEnemies.length - m.aliveMissionEnemies()}/${m.missionEnemies.length})`,
          getTarget: (g, d, m) => {
            const e = m.missionEnemies.find((x) => x && !x.dead);
            return e ? { x: e.position.x, z: e.position.z } : { x: warehouse.x, z: warehouse.z };
          },
          update: (g, d, m) => (m.aliveMissionEnemies() === 0 ? 'complete' : null),
        },
        {
          text: 'Grab the package',
          getTarget: () => ({ x: warehouse.x, z: warehouse.z }),
          onEnter: (g, d, m) => {
            m.spawnProp(warehouse.x, warehouse.z, {
              color: 0xffd23f, label: 'Take the package', auto: false,
              onInteract: () => {
                d.hasPackage = true;
                g.ui.toast('Package secured - the cops know', 'bad');
                g.wanted.setLevel(2);
              },
            });
          },
          update: (g, d) => (d.hasPackage ? 'complete' : null),
        },
        {
          text: 'Lose the police',
          getTarget: () => null,
          update: (g) => (g.wanted.level === 0 ? 'complete' : null),
        },
        {
          text: 'Deliver the package to the lockup',
          getTarget: () => ({ x: garage.x, z: garage.z }),
          update: (g) => {
            const p = g.player.position;
            return distance2D(p.x, p.z, garage.x, garage.z) < 9 ? 'complete' : null;
          },
        },
      ],
    },

    // ---------------------------------------------------------- MISSION 2
    {
      id: 'hotwheels',
      title: 'HOT WHEELS',
      brief: 'A buyer wants something fast. Tonight.',
      reward: 1500,
      requires: 'package',
      start: { x: garage.x + 12, z: garage.z + 12 },
      steps: [
        {
          text: 'Find the marked sports car',
          getTarget: (g, d) => (d.vehicle ? { x: d.vehicle.position.x, z: d.vehicle.position.z } : null),
          onEnter: (g, d, m) => {
            const spot = pickCarSpot(g);
            const v = g.vehicles.spawnMissionCar('sports', spot.x, spot.z, spot.heading);
            d.vehicle = v;
            if (v) v.missionTag = 'hotwheels';
            g.ui.toast('The car is parked downtown', 'info');
          },
          onVehicleEntered: (g, d, m, v) => { if (v === d.vehicle) d.stolen = true; },
          update: (g, d) => {
            if (!d.vehicle) return 'fail';
            if (d.vehicle.destroyed) return 'fail';
            return d.stolen ? 'complete' : null;
          },
          failText: 'The car was wrecked',
        },
        {
          text: 'Lose the police - keep the car intact',
          getTarget: () => null,
          onEnter: (g, d) => {
            g.wanted.setLevel(2);
            g.ui.toast('Alarm tripped!', 'bad');
          },
          update: (g, d) => {
            if (!d.vehicle || d.vehicle.destroyed) return 'fail';
            return g.wanted.level === 0 ? 'complete' : null;
          },
          failText: 'The car was destroyed',
        },
        {
          text: 'Deliver the car to the lockup',
          getTarget: () => ({ x: garage.x, z: garage.z }),
          update: (g, d) => {
            if (!d.vehicle || d.vehicle.destroyed) return 'fail';
            const v = d.vehicle;
            if (distance2D(v.position.x, v.position.z, garage.x, garage.z) < 12 && Math.abs(v.speed) < 4) {
              if (g.vehicles.playerVehicle === v) g.vehicles.exitVehicle(g.player);
              return 'complete';
            }
            return null;
          },
          failText: 'The car was destroyed',
        },
      ],
    },

    // ---------------------------------------------------------- MISSION 3
    {
      id: 'cleanup',
      title: 'CLEANUP',
      brief: 'Ironvale yard is running product. Burn it down.',
      reward: 2500,
      requires: 'hotwheels',
      start: { x: plaza ? plaza.cx + 14 : 0, z: plaza ? plaza.cz + 14 : 0 },
      steps: [
        {
          text: 'Get to the Ironvale yard',
          getTarget: () => ({ x: yard.x, z: yard.z }),
          update: (g, d, m) => {
            const p = g.player.position;
            if (distance2D(p.x, p.z, yard.x, yard.z) < 32) {
              m.spawnMissionEnemies(yard.x, yard.z, 7, 24, 'cleanup');
              g.ui.toast('Contact!', 'bad');
              return 'complete';
            }
            return null;
          },
        },
        {
          text: (g, d, m) => `Wipe out the crew  (${m.missionEnemies.length - m.aliveMissionEnemies()}/${m.missionEnemies.length})`,
          getTarget: (g, d, m) => {
            const e = m.missionEnemies.find((x) => x && !x.dead);
            return e ? { x: e.position.x, z: e.position.z } : { x: yard.x, z: yard.z };
          },
          update: (g, d, m) => (m.aliveMissionEnemies() === 0 ? 'complete' : null),
        },
        {
          text: (g, d) => `Torch the supply crates  (${d.burned || 0}/3)`,
          getTarget: (g, d, m) => {
            const p = m.props.find((x) => !x.taken);
            return p ? { x: p.x, z: p.z } : null;
          },
          onEnter: (g, d, m) => {
            d.burned = 0;
            const offsets = [[-12, -8], [10, -11], [2, 12]];
            for (const [ox, oz] of offsets) {
              m.spawnProp(yard.x + ox, yard.z + oz, {
                color: 0xff6a2b, label: 'Plant a charge', size: 1.1,
                onInteract: (prop) => {
                  d.burned = (d.burned || 0) + 1;
                  g.ui.toast(`Charge planted (${d.burned}/3)`, 'info');
                  setTimeout(() => {
                    g.effects.explosion(new THREE.Vector3(prop.x, prop.y, prop.z), 5);
                  }, 1400);
                },
              });
            }
            g.wanted.addHeat(30, g.player.position);
          },
          update: (g, d) => ((d.burned || 0) >= 3 ? 'complete' : null),
        },
        {
          text: 'Get clear of the yard',
          getTarget: () => null,
          update: (g) => {
            const p = g.player.position;
            return distance2D(p.x, p.z, yard.x, yard.z) > 130 ? 'complete' : null;
          },
        },
      ],
    },
  ];
}

/** A downtown parking spot for the Hot Wheels car. */
function pickCarSpot(game) {
  const layout = game.world.layout;
  const candidates = layout.blocks.filter((b) => b.type === 'parking' && b.district === 'downtown');
  const b = candidates.length ? candidates[Math.floor(Math.random() * candidates.length)]
    : layout.blockAt.get('6,8');
  return { x: b.cx, z: b.cz, heading: 0 };
}
