// Ammo, firing, reloading, weapon switching and hitscan resolution.
import * as THREE from 'three';
import { WEAPONS, WEAPON_ORDER, HIT_ZONES } from './WeaponDefs.js';
import { ViewModel } from './ViewModel.js';
import { clamp, lerp, rand, randomInDisc, invLerp } from '../core/Utils.js';

export class WeaponSystem {
  constructor(game) {
    this.game = game;
    this.viewModel = new ViewModel(game);

    this.owned = { pistol: true, smg: false, rifle: false, shotgun: false };
    this.mag = { pistol: 15, smg: 0, rifle: 0, shotgun: 0 };
    this.reserve = { pistol: 90, smg: 0, rifle: 0, shotgun: 0 };

    this.currentId = 'pistol';
    this.lastId = 'pistol';
    this.nextShotAt = 0;
    this.reloadEndsAt = 0;
    this.reloading = false;
    this.switchingUntil = 0;
    this.bloom = 0;
    this.triggerHeld = false;
    this.burstShots = 0;

    this.viewModel.setWeapon('pistol');

    this._dir = new THREE.Vector3();
    this._origin = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._end = new THREE.Vector3();
    this._disc = new THREE.Vector2();
  }

  get def() { return WEAPONS[this.currentId]; }
  get magAmmo() { return this.mag[this.currentId]; }
  get reserveAmmo() { return this.reserve[this.currentId]; }
  get isReloading() { return this.reloading; }

  // --------------------------------------------------------------- economy
  giveWeapon(id, withAmmo = true) {
    if (!WEAPONS[id]) return false;
    const isNew = !this.owned[id];
    this.owned[id] = true;
    if (isNew && withAmmo) {
      this.mag[id] = WEAPONS[id].magSize;
      this.reserve[id] = Math.min(WEAPONS[id].reserveMax, WEAPONS[id].magSize * 2);
    }
    return isNew;
  }

  addAmmo(id, amount) {
    if (!WEAPONS[id]) return 0;
    const before = this.reserve[id];
    this.reserve[id] = Math.min(WEAPONS[id].reserveMax, before + amount);
    return this.reserve[id] - before;
  }

  ammoFull(id) { return this.reserve[id] >= WEAPONS[id].reserveMax; }

  // -------------------------------------------------------------- switching
  selectSlot(slot) {
    const id = WEAPON_ORDER.find((w) => WEAPONS[w].slot === slot);
    if (id) this.select(id);
  }

  select(id) {
    if (!this.owned[id] || id === this.currentId) return;
    this.cancelReload();
    this.lastId = this.currentId;
    this.currentId = id;
    this.viewModel.setWeapon(id);
    this.viewModel.startSwitch();
    this.switchingUntil = this.game.elapsed + 0.34;
    this.bloom = 0;
    this.game.audio.reloadStep(1);
    this.game.ui.onWeaponChanged(this);
  }

  cycle(dir) {
    const ownedList = WEAPON_ORDER.filter((w) => this.owned[w]);
    if (ownedList.length < 2) return;
    let idx = ownedList.indexOf(this.currentId);
    idx = (idx + dir + ownedList.length) % ownedList.length;
    this.select(ownedList[idx]);
  }

  swapLast() { if (this.owned[this.lastId]) this.select(this.lastId); }

  // --------------------------------------------------------------- reload
  tryReload() {
    const d = this.def;
    if (this.reloading) return;
    if (this.mag[this.currentId] >= d.magSize) return;
    if (this.reserve[this.currentId] <= 0) return;
    if (this.game.elapsed < this.switchingUntil) return;
    this.reloading = true;
    this.reloadStart = this.game.elapsed;
    this.reloadEndsAt = this.game.elapsed + d.reloadTime;
    this.viewModel.startReload();
    this.game.audio.reloadStep(0);
    this._reloadClickAt = this.game.elapsed + d.reloadTime * 0.55;
    this.game.ui.onWeaponChanged(this);
  }

  cancelReload() {
    if (!this.reloading) return;
    this.reloading = false;
    this.viewModel.endReload();
  }

  _finishReload() {
    const id = this.currentId, d = WEAPONS[id];
    const need = d.magSize - this.mag[id];
    const take = Math.min(need, this.reserve[id]);
    this.mag[id] += take;
    this.reserve[id] -= take;
    this.reloading = false;
    this.viewModel.endReload();
    this.game.audio.reloadStep(2);
    this.game.ui.onWeaponChanged(this);
  }

  // ----------------------------------------------------------------- fire
  get canFire() {
    return !this.reloading &&
      this.game.elapsed >= this.nextShotAt &&
      this.game.elapsed >= this.switchingUntil &&
      this.mag[this.currentId] > 0;
  }

  pullTrigger(pressedThisFrame) {
    const d = this.def;
    if (!d.auto && !pressedThisFrame) return;
    if (this.reloading || this.game.elapsed < this.switchingUntil) return;

    if (this.mag[this.currentId] <= 0) {
      if (pressedThisFrame) {
        this.game.audio.dryFire();
        if (this.reserve[this.currentId] > 0) this.tryReload();
        else this.game.ui.toast('Out of ammo for ' + d.short, 'bad');
      }
      return;
    }
    if (this.game.elapsed < this.nextShotAt) return;
    this.fire();
  }

  fire() {
    const game = this.game;
    const d = this.def;
    const player = game.player;

    this.mag[this.currentId]--;
    this.nextShotAt = game.elapsed + 60 / d.rpm;

    // ---- spread ----------------------------------------------------------
    const moving = player.speed2D > 1.2;
    let spread = d.spreadBase;
    if (player.aiming) spread = d.spreadAim;
    if (moving) spread = Math.max(spread, d.spreadMove * clamp(player.speed2D / 6, 0.4, 1.2));
    if (player.crouching) spread *= 0.62;
    if (!player.grounded) spread *= 2.1;
    spread = Math.min(d.spreadMax, spread + this.bloom);
    this.bloom = Math.min(d.spreadMax, this.bloom + d.spreadPerShot);

    // ---- geometry --------------------------------------------------------
    const cam = game.camera;
    const origin = this._origin.copy(cam.position);
    const baseDir = player.getLookDirection(this._dir).clone();
    this._right.set(1, 0, 0).applyQuaternion(cam.quaternion);
    this._up.set(0, 1, 0).applyQuaternion(cam.quaternion);

    const muzzlePos = this.viewModel.getMuzzlePosition();

    for (let p = 0; p < d.pellets; p++) {
      const disc = randomInDisc(this._disc);
      const dir = this._dir.copy(baseDir)
        .addScaledVector(this._right, disc.x * spread)
        .addScaledVector(this._up, disc.y * spread)
        .normalize();
      this._resolveShot(origin, dir, d, muzzlePos);
    }

    // ---- feedback --------------------------------------------------------
    game.audio.gunshot(d.sound, player.position, true);
    this.viewModel.onFire(d);
    const aimK = player.aiming ? 0.68 : 1;
    player.applyRecoil(
      d.recoilPitch * rand(0.85, 1.15) * aimK * 0.14,   // visual spring kick
      d.recoilYaw * rand(-1, 1) * aimK * 0.14,
      d.recoilPitch * 0.0018 * aimK,                     // real climb the player must fight
      d.recoilYaw * rand(-1, 1) * 0.0012 * aimK
    );
    player.addShake(d.shakeAmount);
    game.effects.muzzleFlash(muzzlePos, baseDir, d.id === 'shotgun' ? 1.5 : d.id === 'rifle' ? 1.15 : 0.9);
    game.effects.shellCasing(muzzlePos, this._right, this._up);

    // Gunfire is a crime near witnesses and wakes up the whole neighbourhood.
    game.npcs?.reportNoise(player.position, d.id === 'shotgun' ? 68 : 55, 'gunshot');
    game.wanted?.onGunshot(player.position);
    game.stats.shotsFired++;
    game.ui.onWeaponChanged(this);

    if (this.mag[this.currentId] === 0 && this.reserve[this.currentId] > 0) {
      // auto-reload feels better than dry-clicking
      setTimeout(() => { if (!this.reloading) this.tryReload(); }, 180);
    }
  }

  /** Trace one bullet and apply damage to whatever it hits first. */
  _resolveShot(origin, dir, d, muzzlePos) {
    const game = this.game;
    const maxDist = d.range;

    const world = game.world.collision.raycast(origin, dir, maxDist);
    let bestDist = world.hit ? world.dist : maxDist;
    let hitType = world.hit ? 'world' : 'none';
    let hitData = world.hit ? { point: world.point.clone(), normal: world.normal.clone(), tag: world.tag } : null;

    const npcHit = game.npcs?.raycast(origin, dir, bestDist, null);
    if (npcHit && npcHit.dist < bestDist) {
      bestDist = npcHit.dist;
      hitType = 'npc';
      hitData = npcHit;
    }
    const vehHit = game.vehicles?.raycast(origin, dir, bestDist);
    if (vehHit && vehHit.dist < bestDist) {
      bestDist = vehHit.dist;
      hitType = 'vehicle';
      hitData = vehHit;
    }

    const end = this._end.copy(origin).addScaledVector(dir, bestDist);
    if (d.pellets === 1 || Math.random() < 0.4) game.effects.tracer(muzzlePos, end);

    // Distance falloff
    const falloff = lerp(1, d.falloffMin, invLerp(d.falloffStart, d.falloffEnd, bestDist));

    if (hitType === 'npc') {
      const zone = hitData.zone || 'torso';
      const dmg = d.damage * falloff * (HIT_ZONES[zone] || 1);
      game.effects.bloodHit(hitData.point, dir, zone === 'head');
      game.audio.impact(hitData.point, 'flesh');
      const killed = hitData.npc.takeDamage(dmg, dir, zone, 'player');
      game.ui.hitMarker(zone === 'head', killed);
      game.audio.hitmarker(zone === 'head');
      if (killed) {
        game.stats.kills++;
        game.wanted?.onNpcKilled(hitData.npc);
        game.missions?.onNpcKilled(hitData.npc);
      } else {
        game.wanted?.onNpcAttacked(hitData.npc);
      }
    } else if (hitType === 'vehicle') {
      game.effects.bulletImpact(hitData.point, hitData.normal, 'vehicle');
      game.audio.impact(hitData.point, 'metal');
      hitData.vehicle.takeDamage(d.damage * falloff * 0.8, hitData.point);
      game.ui.hitMarker(false, false);
    } else if (hitType === 'world') {
      game.effects.bulletImpact(hitData.point, hitData.normal, hitData.tag);
      game.audio.impact(hitData.point, hitData.tag === 'prop' ? 'metal' : 'concrete');
      game.checkExplosiveHit?.(hitData.point);
    }
  }

  /** The view model has no business being on screen while driving or dead. */
  setViewModelVisible(visible) {
    if (this.viewModel.root.visible !== visible) this.viewModel.root.visible = visible;
  }

  // ---------------------------------------------------------------- update
  update(dt, input) {
    const game = this.game;
    const player = game.player;

    // bloom recovery
    const d = this.def;
    this.bloom = Math.max(0, this.bloom - dt * (d.spreadMax * 1.35));

    if (this.reloading && game.elapsed >= this.reloadEndsAt) this._finishReload();
    if (this.reloading && this._reloadClickAt && game.elapsed >= this._reloadClickAt) {
      this._reloadClickAt = 0;
      game.audio.reloadStep(1);
    }

    const reloadProgress = this.reloading
      ? clamp((game.elapsed - this.reloadStart) / d.reloadTime, 0, 1) : 0;

    this.viewModel.update(dt, {
      player,
      aiming: player.aiming,
      moving: player.speed2D > 0.5,
      speed: player.speed2D,
      lookDX: input.mouse.dx,
      lookDY: input.mouse.dy,
      reloadProgress,
    });
  }

  /** Current crosshair spread in screen-ish units, for HUD feedback. */
  getCrosshairSpread() {
    const d = this.def;
    const player = this.game.player;
    let spread = player.aiming ? d.spreadAim : d.spreadBase;
    if (player.speed2D > 1.2) spread = Math.max(spread, d.spreadMove * clamp(player.speed2D / 6, 0.4, 1.2));
    if (player.crouching) spread *= 0.62;
    if (!player.grounded) spread *= 2.1;
    return Math.min(d.spreadMax, spread + this.bloom);
  }

  // ------------------------------------------------------------------ save
  serialize() {
    return { owned: { ...this.owned }, mag: { ...this.mag }, reserve: { ...this.reserve }, current: this.currentId };
  }

  deserialize(data) {
    if (!data) return;
    try {
      for (const id of WEAPON_ORDER) {
        if (data.owned && id in data.owned) this.owned[id] = !!data.owned[id];
        if (data.mag && typeof data.mag[id] === 'number') this.mag[id] = clamp(data.mag[id], 0, WEAPONS[id].magSize);
        if (data.reserve && typeof data.reserve[id] === 'number') this.reserve[id] = clamp(data.reserve[id], 0, WEAPONS[id].reserveMax);
      }
      this.owned.pistol = true;
      const cur = data.current && this.owned[data.current] ? data.current : 'pistol';
      this.currentId = cur;
      this.viewModel.setWeapon(cur);
      this.cancelReload();
      this.game.ui.onWeaponChanged(this);
    } catch (e) {
      console.warn('[weapons] load failed', e);
    }
  }

  resetLoadout() {
    this.owned = { pistol: true, smg: false, rifle: false, shotgun: false };
    this.mag = { pistol: 15, smg: 0, rifle: 0, shotgun: 0 };
    this.reserve = { pistol: 90, smg: 0, rifle: 0, shotgun: 0 };
    this.currentId = 'pistol';
    this.viewModel.setWeapon('pistol');
    this.cancelReload();
  }
}
