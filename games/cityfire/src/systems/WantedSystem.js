// GTA-style heat. Crimes add heat; heat maps to stars; stars decide how much
// law shows up. Police only know where you are while they can see you - after
// that they work a search circle centred on your last known position.
import * as THREE from 'three';
import { clamp, lerp, rand, distance2D } from '../core/Utils.js';

const THRESHOLDS = [22, 52, 92, 145, 215];   // heat needed for 1..5 stars

const CRIME_HEAT = {
  gunshot: 9,
  npcAttacked: 11,
  npcKilled: 26,
  policeAttacked: 34,
  policeKilled: 55,
  vehicleStolen: 16,
  vehicleDestroyed: 22,
  witnessCall: 14,
  explosion: 30,
};

export class WantedSystem {
  constructor(game) {
    this.game = game;
    this.heat = 0;
    this.level = 0;
    this.searchPoint = new THREE.Vector3();
    this.searchRadius = 45;
    this.lastSeenAt = -999;
    this.hasBeenSeen = false;
    this.evading = false;

    this.spawnTimer = 0;
    this.roadblockTimer = 0;
    this._lastCrimeAt = -99;
    this._gunshotCooldown = 0;
    this._maxLevelThisChase = 0;
  }

  // ================================================================== crimes
  addHeat(amount, position = null, reason = '') {
    if (this.game.player.dead) return;
    const before = this.level;
    this.heat = clamp(this.heat + amount, 0, 320);
    this._lastCrimeAt = this.game.elapsed;
    this._recomputeLevel();

    // A reported crime is as good as a sighting: dispatch now has a location,
    // which is what lets reinforcements roll out (see _dispatch).
    if (position) {
      this.searchPoint.set(position.x, 0, position.z);
      this.hasBeenSeen = true;
      this.lastSeenAt = this.game.elapsed;
    }
    if (this.level > before) this._onLevelUp(before);
  }

  _recomputeLevel() {
    let lvl = 0;
    for (let i = 0; i < THRESHOLDS.length; i++) if (this.heat >= THRESHOLDS[i]) lvl = i + 1;
    this.level = lvl;
  }

  _onLevelUp(previous) {
    const game = this.game;
    game.audio.wantedSting(this.level);
    game.ui.onWantedChanged(this.level, previous);
    this._maxLevelThisChase = Math.max(this._maxLevelThisChase, this.level);
    this.searchRadius = 42 + this.level * 14;
    if (previous === 0) {
      game.ui.toast('WANTED', 'bad');
      this.searchPoint.copy(game.player.position);
      this.spawnTimer = 1.2;
    }
  }

  /** Only crimes with a witness count. */
  _witnessed(pos, radius = 42) {
    const npcs = this.game.npcs;
    if (!npcs) return false;
    for (const c of npcs.police) {
      if (!c.dead && c.distanceTo(pos) < 75 && c.canSee(this.game.npcs.playerEye, 75, -0.3)) return true;
    }
    for (const p of npcs.peds) {
      if (!p.dead && p.distanceTo(pos) < radius) return true;
    }
    return false;
  }

  onGunshot(pos) {
    if (this.game.elapsed < this._gunshotCooldown) return;
    this._gunshotCooldown = this.game.elapsed + 1.4;
    if (this.level > 0 || this._witnessed(pos, 34)) {
      this.addHeat(CRIME_HEAT.gunshot, pos, 'gunfire');
    }
  }

  onNpcAttacked(npc) {
    if (!npc) return;
    if (npc.kind === 'police') { this.onPoliceAttacked(); return; }
    if (npc.kind === 'enemy') return;                 // nobody mourns the gang
    this.addHeat(CRIME_HEAT.npcAttacked, npc.position, 'assault');
  }

  onNpcKilled(npc) {
    if (!npc) return;
    if (npc.kind === 'police') { this.onPoliceKilled(npc); return; }
    if (npc.kind === 'enemy') {
      // Killing gangsters only matters if the law is watching.
      if (this._witnessed(npc.position, 30)) this.addHeat(8, npc.position, 'gang killing');
      return;
    }
    this.addHeat(CRIME_HEAT.npcKilled, npc.position, 'murder');
    this.game.stats.civiliansKilled++;
  }

  onPoliceAttacked() { this.addHeat(CRIME_HEAT.policeAttacked, this.game.player.position, 'assault on an officer'); }

  onPoliceKilled(npc) {
    this.addHeat(CRIME_HEAT.policeKilled, npc?.position || this.game.player.position, 'cop killer');
    this.game.stats.policeKilled++;
  }

  onVehicleStolen(v) {
    if (v.isPolice) { this.addHeat(CRIME_HEAT.vehicleStolen * 2, v.position, 'stole a cruiser'); return; }
    if (this._witnessed(v.position, 38)) this.addHeat(CRIME_HEAT.vehicleStolen, v.position, 'grand theft auto');
  }

  onVehicleDestroyed(v) {
    if (this.level > 0 || this._witnessed(v.position, 50)) {
      this.addHeat(CRIME_HEAT.vehicleDestroyed, v.position, 'destruction');
    }
  }

  onWitnessCall(pos) {
    if (this.level >= 2) return;         // they've already called it in
    this.addHeat(CRIME_HEAT.witnessCall, pos, 'a witness called it in');
  }

  /** An officer currently has eyes on the player. */
  reportSighting(pos, cop) {
    this.lastSeenAt = this.game.elapsed;
    this.searchPoint.set(pos.x, 0, pos.z);
  }

  // ================================================================== update
  update(dt) {
    const game = this.game;
    const player = game.player;

    if (this.level === 0) {
      this.heat = Math.max(0, this.heat - dt * 6);
      this.evading = false;
      return;
    }

    const seen = game.npcs.anyPoliceSeesPlayer();
    if (seen) {
      this.lastSeenAt = game.elapsed;
      this.searchPoint.set(player.position.x, 0, player.position.z);
    }
    const sinceSeen = game.elapsed - this.lastSeenAt;
    const distFromSearch = distance2D(player.position.x, player.position.z, this.searchPoint.x, this.searchPoint.z);

    // You're evading once you're out of sight AND outside the search circle.
    this.evading = !seen && sinceSeen > 3 && distFromSearch > this.searchRadius * 0.85;

    // ---- cool down --------------------------------------------------------
    const cooldownDelay = 4 + this.level * 1.5;
    if (!seen && sinceSeen > cooldownDelay) {
      // Hiding inside the circle cools slowly; being clean out of it is fast.
      const rate = this.evading ? 9 + this.level * 2.2 : 2.4;
      this.heat = Math.max(0, this.heat - dt * rate);
      const before = this.level;
      this._recomputeLevel();
      if (this.level < before) {
        game.ui.onWantedChanged(this.level, before);
        if (this.level === 0) this._endChase();
      }
    }

    // ---- dispatch ---------------------------------------------------------
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = lerp(4.5, 1.8, (this.level - 1) / 4);
      this._dispatch();
    }

    if (this.level >= 4) {
      this.roadblockTimer -= dt;
      if (this.roadblockTimer <= 0) {
        this.roadblockTimer = 22;
        this._spawnRoadblock();
      }
    }
  }

  _dispatch() {
    const game = this.game;

    // Reinforcements are only sent while dispatch actually knows where you are.
    // Once you've broken away, the units already out there have to find you -
    // otherwise fresh officers would keep materialising beside the player and
    // escaping would be impossible.
    const sinceSeen = game.elapsed - this.lastSeenAt;
    if (sinceSeen > 6) return;

    const wantFoot = [0, 2, 4, 6, 8, 10][this.level];
    const wantCars = [0, 1, 2, 3, 4, 5][this.level];

    const foot = game.npcs.livingPolice();
    const cars = game.vehicles.countPoliceCars();

    if (cars < wantCars) game.vehicles.spawnPoliceCar(this.level);
    if (foot < wantFoot) {
      // On foot patrols show up behind the player, never in their face.
      game.npcs.spawnPoliceWave(Math.min(2, wantFoot - foot), this.level);
    }
  }

  /** Two cruisers parked across a road the player is heading toward. */
  _spawnRoadblock() {
    const game = this.game;
    const player = game.player;
    const v = player.vehicle;
    const dirX = v ? v.forward.x : player.forward.x;
    const dirZ = v ? v.forward.z : player.forward.z;
    const ahead = 95;
    const tx = player.position.x + dirX * ahead;
    const tz = player.position.z + dirZ * ahead;
    const node = game.world.layout.nearestNode(tx, tz);
    if (!node) return;
    if (distance2D(node.x, node.z, player.position.x, player.position.z) < 55) return;

    const across = Math.abs(dirX) > Math.abs(dirZ) ? 0 : 1;
    for (let i = -1; i <= 1; i += 2) {
      const car = game.vehicles.spawnPoliceCarAt(
        node.x + (across === 0 ? 0 : i * 4.5),
        node.z + (across === 0 ? i * 4.5 : 0),
        across === 0 ? Math.PI / 2 : 0,
        this.level
      );
      if (car) { car.deployed = true; car.mode = 'police'; }
    }
    for (let i = -1; i <= 1; i += 2) {
      game.npcs.spawnPolice(node.x + (across === 0 ? 2.5 : i * 7), node.z + (across === 0 ? i * 7 : 2.5), this.level);
    }
    game.ui.toast('ROADBLOCK AHEAD', 'bad');
  }

  _endChase() {
    const game = this.game;
    game.ui.toast('LOST THE COPS', 'good');
    game.audio.ui('ok');
    game.npcs.clearPolice();
    game.vehicles.clearPoliceCars();
    this.hasBeenSeen = false;
    this._maxLevelThisChase = 0;
    game.missions?.onWantedCleared();
  }

  clear(silent = false) {
    this.heat = 0;
    const before = this.level;
    this.level = 0;
    this.hasBeenSeen = false;
    this.evading = false;
    this.game.npcs?.clearPolice();
    this.game.vehicles?.clearPoliceCars();
    if (!silent && before > 0) this.game.ui.onWantedChanged(0, before);
  }

  setLevel(level) {
    const target = clamp(level, 0, 5);
    if (target === 0) { this.clear(); return; }
    const before = this.level;
    this.heat = Math.max(this.heat, THRESHOLDS[target - 1] + 4);
    this._recomputeLevel();
    if (this.level > before) this._onLevelUp(before);
    this.searchPoint.copy(this.game.player.position);
    this.hasBeenSeen = true;
    this.lastSeenAt = this.game.elapsed;
  }
}
