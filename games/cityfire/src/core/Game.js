// Top-level orchestration: renderer, system wiring, the frame loop and all the
// cross-system glue (interaction, death, arrest, saving).
import * as THREE from 'three';
import { InputManager } from './InputManager.js';
import { AudioManager } from './AudioManager.js';
import { SaveSystem } from './SaveSystem.js';
import { World } from '../world/WorldGenerator.js';
import { Player } from '../player/Player.js';
import { WeaponSystem } from '../weapons/WeaponSystem.js';
import { NPCManager } from '../npc/NPCManager.js';
import { VehicleManager } from '../vehicles/VehicleManager.js';
import { EffectsManager } from '../systems/EffectsManager.js';
import { WantedSystem } from '../systems/WantedSystem.js';
import { MissionSystem } from '../systems/MissionSystem.js';
import { Economy } from '../systems/Economy.js';
import { UIManager } from '../ui/UIManager.js';
import { bindMenus } from '../ui/Menus.js';
import { clamp, distance2D, formatMoney } from './Utils.js';

const DEFAULT_SETTINGS = {
  sensitivity: 1, volume: 0.7, fov: 78, quality: 'medium', bob: true, invertY: false,
};

export class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.state = 'loading';        // loading | menu | playing | paused | dead
    this.elapsed = 0;
    this.frame = 0;
    this.difficulty = 1;
    this.godMode = false;
    this.explosiveProps = [];
    this.interactables = [];
    this.stats = { kills: 0, shotsFired: 0, missionsCompleted: 0, civiliansKilled: 0, policeKilled: 0, deaths: 0 };

    this.save = new SaveSystem();
    this.settings = { ...DEFAULT_SETTINGS, ...(this.save.loadSettings() || {}) };

    this._initRenderer();
    this.input = new InputManager(canvas);
    this.audio = new AudioManager();

    this._mapOpen = false;
    this._invOpen = false;
    this._deathTimer = 0;
    this._lastTime = 0;
    this._accum = 0;
    this._fpsFrames = 0;
    this._fpsTime = 0;
    this.fps = 60;
  }

  _initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas, antialias: this.settings.quality !== 'low', powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.settings.quality === 'high' ? 2 : 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = this.settings.quality !== 'low';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      this.settings.fov, window.innerWidth / window.innerHeight, 0.06, 1500);
    this.camera.position.set(0, 2, 0);
    // The weapon view model is a child of the camera, so the camera must be in
    // the scene graph for it to render.
    this.scene.add(this.camera);

    window.addEventListener('resize', () => this._onResize());
  }

  _onResize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  // ==================================================================== boot
  async boot() {
    this.ui = new UIManager(this);
    this.ui.setLoading(4, 'Building the city…');

    this.world = new World(this, this.settings.quality);
    await this.world.build((pct, label) => this.ui.setLoading(pct, label));

    this.player = new Player(this);
    this.player.baseFov = this.settings.fov;
    this.player.currentFov = this.settings.fov;
    this.player.enableBob = this.settings.bob;

    this.effects = new EffectsManager(this);
    this.weapons = new WeaponSystem(this);
    this.npcs = new NPCManager(this, this.settings.quality);
    this.vehicles = new VehicleManager(this, this.settings.quality);
    this.economy = new Economy(this, 500);
    this.wanted = new WantedSystem(this);
    this.missions = new MissionSystem(this);

    this._registerShopInteractables();
    bindMenus(this);
    this.applySettings();

    this.input.onLockChange = (locked) => {
      if (!locked && this.state === 'playing') this.pause();
    };

    const spawn = this.world.layout.spawnPoint;
    this.player.teleport(spawn.x, spawn.z);
    this.player.yaw = Math.PI;

    this.ui.showStartActions(this.save.hasSave());
    this.state = 'menu';
    this._lastTime = performance.now();
    this._loop();
  }

  _registerShopInteractables() {
    for (const s of this.world.shops) {
      this.interactables.push({
        x: s.triggerX, z: s.triggerZ, radius: Math.max(3.2, s.radius),
        label: `Press <b>E</b> — ${s.name}`,
        enabled: () => !this.player.inVehicle,
        onInteract: () => this.openShop(s.kind),
      });
    }
  }

  // =================================================================== state
  startNewGame(loadSave = false) {
    this.audio.init();
    this.audio.resume();
    this.audio.setVolume(this.settings.volume);

    if (loadSave) {
      const data = this.save.load();
      if (data) this.save.apply(this, data);
    } else {
      this.resetProgress();
    }
    this.ui.hideStart();
    this.ui.showHud(true);
    this.ui.onWeaponChanged(this.weapons);
    this.ui.onMoneyChanged(this.economy.money);
    this.ui.renderStars(this.wanted.level);
    this.state = 'playing';
    this.input.requestLock();
    this.ui.banner('CITYFIRE', 'Follow the orange marker to start a job');
  }

  resetProgress() {
    this.economy.setMoney(500);
    this.weapons.resetLoadout();
    this.missions.reset();
    this.wanted.clear(true);
    this.player.health = 100;
    this.player.armor = 0;
    this.player.dead = false;
    this.stats = { kills: 0, shotsFired: 0, missionsCompleted: 0, civiliansKilled: 0, policeKilled: 0, deaths: 0 };
    const spawn = this.world.layout.spawnPoint;
    this.player.teleport(spawn.x, spawn.z);
    this.world.dayTime = 10.5;
  }

  restart() {
    if (this.player.inVehicle) this.vehicles.forceExit(this.player);
    this.npcs.reset();
    this.vehicles.reset();
    this.resetProgress();
    this.ui.showDeath(false);
    this.ui.onWeaponChanged(this.weapons);
    this.ui.onObjectiveChanged(null, null, this.missions);
    this.ui.toast('New game started', 'info');
  }

  pause() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.ui.showPause(true);
    this.input.exitLock();
    this.input.clear();
  }

  resume() {
    if (this.state !== 'paused') return;
    this.ui.showPause(false);
    this.state = 'playing';
    this.input.requestLock();
    this.audio.resume();
  }

  // ================================================================ settings
  applySettings() {
    const s = this.settings;
    this.input.sensitivity = s.sensitivity;
    this.input.invertY = s.invertY;
    this.audio.setVolume(s.volume);
    if (this.player) {
      this.player.baseFov = s.fov;
      this.player.enableBob = s.bob;
    }
    this.renderer.shadowMap.enabled = s.quality !== 'low';
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, s.quality === 'high' ? 2 : s.quality === 'low' ? 1 : 1.5));
    if (this.scene.fog) this.scene.fog.far = s.quality === 'low' ? 380 : s.quality === 'high' ? 700 : 620;
    this._onResize();
  }

  saveSettings() { this.save.saveSettings(this.settings); }

  saveGame() {
    const ok = this.save.save(this);
    if (ok) this.ui.toast('Game saved', 'good');
    return ok;
  }

  loadGame() {
    const data = this.save.load();
    if (!data) { this.ui.toast('No save found', 'bad'); return false; }
    if (this.player.inVehicle) this.vehicles.forceExit(this.player);
    this.wanted.clear(true);
    this.npcs.reset();
    this.vehicles.reset();
    const ok = this.save.apply(this, data);
    this.ui.onWeaponChanged(this.weapons);
    this.ui.onMoneyChanged(this.economy.money);
    this.ui.showDeath(false);
    this.player.dead = false;
    if (ok) this.ui.toast('Save loaded', 'good');
    return ok;
  }

  // ================================================================ shopping
  openShop(kind) {
    if (this.state !== 'playing') return;
    if (!this.ui.openShop(kind)) return;
    this.state = 'paused';
    this.input.exitLock();
    this.input.clear();
    this._shopMode = true;
  }

  closeShop() {
    this.ui.closeShop();
    this._shopMode = false;
    this.state = 'playing';
    this.input.requestLock();
  }

  // ==================================================================== death
  onPlayerDeath() {
    this.state = 'dead';
    this.stats.deaths++;
    const lost = Math.min(this.economy.money, Math.max(50, Math.floor(this.economy.money * 0.1)));
    this._pendingLoss = lost;
    this.missions.onPlayerDeath();
    this.audio.ui('bad');
    this._deathTimer = 0;
    this.input.exitLock();
    setTimeout(() => this.ui.showDeath(true, lost), 900);
  }

  respawnPlayer() {
    const safe = this.world.layout.poiOfType('safehouse') || this.world.layout.spawnPoint;
    this.economy.add(-(this._pendingLoss || 0));
    this._pendingLoss = 0;
    this.wanted.clear(true);
    this.ui.renderStars(0);
    this.player.respawn(safe.x, safe.z + 13);
    this.player.armor = 0;
    this.ui.showDeath(false);
    this.state = 'playing';
    this.input.requestLock();
    this.ui.toast('Patched up at the safe house', 'info');
  }

  onArrested(cop) {
    if (this.state !== 'playing') return;
    const lost = Math.min(this.economy.money, Math.max(100, Math.floor(this.economy.money * 0.15)));
    this.economy.add(-lost);
    this.wanted.clear(true);
    this.ui.renderStars(0);
    this.missions.abandon();
    const safe = this.world.layout.poiOfType('safehouse') || this.world.layout.spawnPoint;
    this.player.teleport(safe.x, safe.z + 13);
    this.player.health = Math.max(this.player.health, 50);
    this.ui.banner('BUSTED', `Bail and fees: ${formatMoney(lost)}`);
    this.audio.ui('bad');
  }

  /** Gas pumps and similar props detonate when shot. */
  checkExplosiveHit(point) {
    for (const p of this.explosiveProps) {
      if (p.used) continue;
      if (distance2D(p.x, p.z, point.x, point.z) < p.r + 0.6 && Math.abs(p.y - point.y) < 2.2) {
        p.used = true;
        setTimeout(() => {
          this.effects.explosion(new THREE.Vector3(p.x, p.y, p.z), 7);
          this.wanted.addHeat(18, { x: p.x, z: p.z });
        }, 260);
        this.effects.smoke(new THREE.Vector3(p.x, p.y, p.z), 3, 0x333333);
      }
    }
  }

  // ==================================================================== loop
  _loop() {
    requestAnimationFrame(() => this._loop());
    const now = performance.now();
    let dt = (now - this._lastTime) / 1000;
    this._lastTime = now;
    if (!isFinite(dt) || dt < 0) dt = 0;
    dt = Math.min(dt, 0.05);          // never let a stall become a teleport

    this._fpsFrames++;
    this._fpsTime += dt;
    if (this._fpsTime > 0.5) {
      this.fps = this._fpsFrames / this._fpsTime;
      this._fpsFrames = 0; this._fpsTime = 0;
    }

    try {
      this.tick(dt);
    } catch (e) {
      console.error('[frame]', e);
    }
    this.renderer.render(this.scene, this.camera);
    this.input.endFrame();
  }

  tick(dt) {
    this.frame++;
    this._handleGlobalKeys();

    if (this.state === 'playing') {
      this.elapsed += dt;
      this.update(dt);
    } else if (this.state === 'dead') {
      this.elapsed += dt;
      this.weapons.setViewModelVisible(false);
      this.player.update(dt, this.input);
      this.effects.update(dt, this.camera);
      this.world.update(dt, this.player.position);
      this.npcs.update(dt * 0.5);
      this.ui.update(dt);
    } else {
      // Menus still animate the world so the background isn't frozen.
      this.world.update(dt * 0.25, this.player?.position);
      this.effects?.update(dt, this.camera);
      if (this.state === 'menu' && this.player) {
        this.weapons.setViewModelVisible(false);
        this._menuCamera(dt);
      }
    }
  }

  _menuCamera(dt) {
    // Slow orbit over the safe house while the start screen is up.
    const t = performance.now() / 1000;
    const c = this.world.layout.spawnPoint;
    this.camera.position.set(c.x + Math.cos(t * 0.09) * 34, 17, c.z + Math.sin(t * 0.09) * 34);
    this.camera.lookAt(c.x, 4, c.z);
  }

  update(dt) {
    const input = this.input;
    const player = this.player;

    // ---- look ------------------------------------------------------------
    if (!player.inVehicle) {
      player.handleLook(input.mouse.dx, input.mouse.dy);
      player.aiming = input.mouse.right && !player.sprinting;
    }

    // ---- weapons ---------------------------------------------------------
    if (!player.inVehicle && !player.dead) {
      if (input.hit('Digit1')) this.weapons.selectSlot(1);
      if (input.hit('Digit2')) this.weapons.selectSlot(2);
      if (input.hit('Digit3')) this.weapons.selectSlot(3);
      if (input.hit('Digit4')) this.weapons.selectSlot(4);
      if (input.hit('KeyQ')) this.weapons.swapLast();
      if (input.mouse.wheel) this.weapons.cycle(input.mouse.wheel > 0 ? 1 : -1);
      if (input.hit('KeyR')) this.weapons.tryReload();
      if (input.mouse.left) this.weapons.pullTrigger(input.mousePressed.left);
    } else {
      player.aiming = false;
    }

    // ---- movement / driving ---------------------------------------------
    player.update(dt, input);
    player.updateRegen(dt);

    this.weapons.setViewModelVisible(!player.inVehicle && !player.dead);
    if (!player.inVehicle) this.weapons.update(dt, input);

    // ---- world systems ----------------------------------------------------
    this.npcs.update(dt);
    this.vehicles.update(dt, input);
    if (player.inVehicle) this.vehicles.updateDrivingCamera(dt, input);
    this.wanted.update(dt);
    this.missions.update(dt);
    this.effects.update(dt, this.camera);
    this.world.update(dt, player.position);

    this._handleInteraction();

    // ---- audio listener ---------------------------------------------------
    this.audio.updateListener(this.camera.position, player.inVehicle && player.vehicle
      ? player.vehicle.forward : player.forward);

    this.ui.update(dt);
  }

  // ============================================================ interaction
  _handleInteraction() {
    const player = this.player;
    const input = this.input;
    if (player.dead) return;

    // ---- vehicles ---------------------------------------------------------
    if (player.inVehicle) {
      this.ui.setInteractPrompt('<b>F</b> exit  ·  <b>V</b> camera  ·  <b>H</b> horn');
      if (input.hit('KeyF')) this.vehicles.exitVehicle(player);
      if (input.hit('KeyV')) this.vehicles.firstPerson = !this.vehicles.firstPerson;
      return;
    }

    const nearCar = this.vehicles.findNearest(player.position, 2.6);
    let prompt = '';

    // ---- interactables ----------------------------------------------------
    let best = null, bestD = Infinity;
    for (const it of this.interactables) {
      if (it.enabled && !it.enabled()) continue;
      const d = distance2D(it.x, it.z, player.position.x, player.position.z);
      if (d < it.radius && d < bestD) { bestD = d; best = it; }
    }

    if (best) {
      prompt = best.label.includes('<b>') ? best.label : `Press <b>E</b> — ${best.label}`;
      if (input.hit('KeyE')) best.onInteract();
    } else if (nearCar && !nearCar.destroyed) {
      prompt = `Press <b>F</b> — ${nearCar.spec.name}`;
      if (input.hit('KeyF')) this.vehicles.enterVehicle(player, nearCar);
    }

    if (prompt) this.ui.setInteractPrompt(prompt);
  }

  // ========================================================== global inputs
  _handleGlobalKeys() {
    const input = this.input;

    if (input.hit('Escape')) {
      if (this._shopMode) { this.closeShop(); return; }
      if (this._mapOpen) { this._mapOpen = false; this.ui.showMap(false); return; }
      if (this._invOpen) { this._invOpen = false; this.ui.showInventory(false); return; }
      if (this.state === 'paused') this.resume();
      else if (this.state === 'playing') this.pause();
      return;
    }

    if (this._shopMode) {
      if (input.hit('KeyE')) this.closeShop();
      return;
    }

    if (this.state !== 'playing') return;

    if (input.hit('KeyM')) {
      this._mapOpen = !this._mapOpen;
      this.ui.showMap(this._mapOpen);
      if (this._mapOpen) { this._invOpen = false; this.ui.showInventory(false); }
      this.audio.ui('click');
    }
    if (input.hit('Tab')) {
      this._invOpen = !this._invOpen;
      this.ui.showInventory(this._invOpen);
      if (this._invOpen) { this._mapOpen = false; this.ui.showMap(false); }
      this.audio.ui('click');
    }
  }
}
