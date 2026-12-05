import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Physics } from '../systems/Physics';
import { Input } from './Input';
import { FollowCamera } from '../systems/Camera';
import { Save } from './Save';
import { World } from '../world/World';
import { Player } from '../entities/Player';
import { Vehicle } from '../entities/Vehicle';
import { WeaponSystem } from '../entities/Weapon';
import { PedestrianManager } from '../entities/Pedestrians';
import { Traffic } from '../world/Traffic';
import { PoliceManager } from '../entities/Police';
import { Combat } from '../systems/Combat';
import { Wanted } from '../systems/Wanted';
import { MissionSystem, MissionContext } from '../systems/Missions';
import { HUD } from '../ui/HUD';
import { Minimap } from '../ui/Minimap';

// Top-level game: owns the renderer, scene, all systems and entities, and runs
// the fixed-step loop. Handles enter/exit vehicle, shooting, respawn, missions.

export class Game {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private physics = new Physics();
  private input: Input;
  /** Exposed for mobile touch UI wiring in main.ts. */
  get inputRef(): Input { return this.input; }
  private cam: FollowCamera;
  private world!: World;
  private player!: Player;
  private weapon!: WeaponSystem;
  private peds!: PedestrianManager;
  private traffic!: Traffic;
  private police!: PoliceManager;
  private combat!: Combat;
  private wanted!: Wanted;
  private missions!: MissionSystem;
  private hud = new HUD();
  private minimap!: Minimap;

  private vehicles: Vehicle[] = [];
  private money = 0;
  private lastCrimePos: THREE.Vector3 | null = null;
  private accumulator = 0;
  private readonly fixedDt = 1 / 60;
  private lastTime = 0;
  private running = false;
  private tmpOrigin = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene.background = new THREE.Color(0x87a7c9);
    this.scene.fog = new THREE.Fog(0x87a7c9, 120, 400);

    this.input = new Input(canvas);
    this.cam = new FollowCamera(window.innerWidth / window.innerHeight);

    window.addEventListener('resize', () => this.onResize());
  }

  async start() {
    await this.physics.init();
    (window as any).__game = this;
    this.setupLights();
    this.buildWorld();
    this.hud.show();
    this.running = true;
    this.lastTime = performance.now();
    requestAnimationFrame((t) => this.loop(t));
  }

  private setupLights() {
    const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x3a5a40, 0.8);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff2d6, 1.1);
    sun.position.set(80, 120, 40);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const s = 200;
    sun.shadow.camera.left = -s;
    sun.shadow.camera.right = s;
    sun.shadow.camera.top = s;
    sun.shadow.camera.bottom = -s;
    sun.shadow.camera.far = 400;
    this.scene.add(sun);
  }

  private buildWorld() {
    this.world = new World(this.physics.world);
    this.scene.add(this.world.group);

    // restore save if present
    const save = Save.load();
    const spawn = save ? new THREE.Vector3(save.x, save.y, save.z) : this.world.spawnPoint.clone();
    this.money = save ? save.money : 0;

    this.player = new Player(this.physics.world, this.scene, spawn);
    this.weapon = new WeaponSystem(this.scene);
    this.peds = new PedestrianManager(this.physics.world, this.scene, 60, this.world.worldSize);
    this.traffic = new Traffic(this.physics.world, this.scene, this.world, this.player, 10);

    // a few parked cars to steal (no driver — free to take)
    for (let i = 0; i < 14; i++) {
      const x = (Math.random() * 2 - 1) * (this.world.worldSize - 20);
      const z = (Math.random() * 2 - 1) * (this.world.worldSize - 20);
      this.vehicles.push(new Vehicle(this.physics.world, this.scene, new THREE.Vector3(x, 1, z), { styleIndex: i % 4 }));
    }

    this.wanted = new Wanted(() => this.player.position);
    this.police = new PoliceManager(this.physics.world, this.scene, this.player, () => this.wanted.level);

    this.combat = new Combat(
      this.physics.world,
      this.player,
      this.peds,
      this.weapon,
      this.vehicles,
      () => this.getAim()
    );
    this.combat.setPolice(this.police.cars);
    this.combat.onCrime = (sev) => {
      this.wanted.commitCrime(sev);
      this.lastCrimePos = this.player.position.clone();
    };

    const ctx = (): MissionContext => ({
      player: this.player,
      vehicles: this.vehicles,
      money: this.money,
      wantedLevel: this.wanted.level,
      nearestVehicle: () => this.nearestVehicle(),
      distanceToHospital: () => this.player.position.distanceTo(this.world.hospitalPos)
    });
    this.missions = new MissionSystem(ctx);
    if (save) this.missions.index = Math.min(save.missionIndex, 3);

    this.minimap = new Minimap(this.world);
  }

  private getAim(): { origin: THREE.Vector3; dir: THREE.Vector3 } {
    // When driving, aim from the car (the player body stays at the entry point).
    const focus = this.player.inVehicle
      ? (this.vehicles.find((v) => v.active)?.position ?? this.player.position)
      : this.player.position;
    this.tmpOrigin.set(focus.x, focus.y + 1.2, focus.z);
    this.cam.getAimDirection(this.tmpDir);
    return { origin: this.tmpOrigin, dir: this.tmpDir };
  }

  private loop(time: number) {
    if (!this.running) return;
    const frameDt = Math.min(0.05, (time - this.lastTime) / 1000);
    this.lastTime = time;

    this.accumulator += frameDt;
    while (this.accumulator >= this.fixedDt) {
      this.fixedUpdate(this.fixedDt);
      this.accumulator -= this.fixedDt;
    }

    this.renderUpdate(frameDt);
    requestAnimationFrame((t) => this.loop(t));
  }

  private fixedUpdate(dt: number) {
    // camera mouse look (desktop + touch)
    this.cam.addMouseDelta(this.input.mouseDX + this.input.touchLookDX, this.input.mouseDY + this.input.touchLookDY);

    // weapon selection
    if (this.input.wasPressed('Digit1')) this.weapon.select(0);
    if (this.input.wasPressed('Digit2')) this.weapon.select(1);
    if (this.input.wasPressed('Digit3')) this.weapon.select(2);
    if (this.input.wasPressed('Digit4')) this.weapon.select(3);
    if (this.input.wasPressed('KeyR')) this.weapon.reload();

    // enter / exit vehicle (E or ENTER, or touch action button)
    if (this.input.wasPressed('KeyE') || this.input.wasPressed('Enter') || this.input.touchAction) this.toggleVehicle();

    // action / interact (F) — honk + quick toast for feedback
    if (this.input.wasPressed('KeyF')) {
      if (this.player.inVehicle) this.hud.toast('Honk! 🚗', 0.8);
      else this.hud.toast('Nothing to interact with', 0.8);
    }

    // shooting (mouse or touch fire button)
    const shooting = this.input.shoot || this.input.touchShoot;
    if (shooting) {
      if (this.player.inVehicle) {
        this.combat.fireFromVehicle(dt, shooting, this.input.mousePressed || this.input.touchShoot);
      } else if (this.player.alive) {
        this.combat.fire(dt, shooting, this.input.mousePressed || this.input.touchShoot);
      }
    }

    // player movement (only when on foot)
    if (!this.player.inVehicle) {
      this.player.update(
        dt,
        {
          forward: this.input.forward,
          back: this.input.back,
          left: this.input.left,
          right: this.input.right,
          sprint: this.input.sprint,
          jump: this.input.jump || this.input.touchJump
        },
        this.cam,
        this.physics.world
      );
    }

    // vehicles — feed player input to whichever car is active (parked, traffic, or police)
    const allVehicles = [...this.vehicles, ...this.traffic.cars, ...this.police.cars];
    for (const v of allVehicles) {
      if (v.active) {
        v.update(dt, {
          forward: this.input.forward,
          back: this.input.back,
          left: this.input.left,
          right: this.input.right,
          brake: this.input.isDown('Space') || this.input.touchBrake
        }, this.physics.world);
      } else {
        v.update(dt, { forward: false, back: false, left: false, right: false, brake: false }, this.physics.world);
      }
    }

    this.traffic.update(dt);
    this.peds.update(dt, this.player.position);
    this.police.update(dt, this.player.position);
    this.wanted.update(dt, this.lastCrimePos);

    // scare peds when shooting (visual feedback)
    if (this.input.shoot && this.player.alive) {
      this.peds.scareNear(this.player.position, 25);
    }

    // death / respawn
    if (!this.player.alive) {
      this.player.respawn(this.world.hospitalPos.clone().add(new THREE.Vector3(0, 2, 8)));
      this.wanted.reset();
      this.lastCrimePos = null;
      this.hud.toast('WASTED — respawned at hospital', 2.5);
    }

    // missions
    const res = this.missions.update();
    if (res.justCompleted) {
      this.money += res.justCompleted.reward;
      this.hud.toast(`Mission complete! +$${res.justCompleted.reward}`, 3);
      if (this.missions.index >= 3) this.hud.toast('All missions done — free roam!', 4);
    }

    // persist occasionally
    this.saveTimer += dt;
    if (this.saveTimer > 3) {
      this.saveTimer = 0;
      Save.save({
        money: this.money,
        x: this.player.position.x,
        y: this.player.position.y,
        z: this.player.position.z,
        missionIndex: this.missions.index,
        version: 1
      });
    }

    this.physics.step();
    this.input.endFrame();
  }

  private saveTimer = 0;

  private toggleVehicle() {
    if (this.player.inVehicle) {
      // exit — find whichever car the player is currently driving
      const v = [...this.vehicles, ...this.traffic.cars, ...this.police.cars].find((x) => x.active);
      if (v) {
        v.active = false;
        this.player.inVehicle = false;
        this.player.setDriving(false);
        // place player beside the car
        const pos = v.position;
        this.player.body.setTranslation({ x: pos.x + 2.5, y: pos.y + 1, z: pos.z }, true);
        this.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      }
    } else {
      // ENTER: hijack the nearest car (parked, traffic, or police) within range.
      const v = this.nearestVehicle(4.5);
      if (v) {
        // eject any current driver (AI or cop) — player takes over
        v.ejectDriver();
        v.active = true;
        this.player.inVehicle = true;
        this.player.setDriving(true);
        // hide player mesh while driving (optional: keep at car)
        this.player.body.setTranslation({ x: v.position.x, y: v.position.y + 1, z: v.position.z }, true);
        this.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.hud.toast(v.isPolice ? 'Stole a police car!' : 'Carjacked!', 1.5);
      } else {
        this.hud.toast('No vehicle nearby', 1.2);
      }
    }
  }

  /** Nearest vehicle from any pool (parked + traffic + police) within maxDist. */
  private nearestVehicle(maxDist = 4): Vehicle | null {
    let best: Vehicle | null = null;
    let bestD = maxDist;
    const all = [...this.vehicles, ...this.traffic.cars, ...this.police.cars];
    for (const v of all) {
      const d = v.position.distanceTo(this.player.position);
      if (d < bestD) { best = v; bestD = d; }
    }
    return best;
  }

  private renderUpdate(dt: number) {
    // camera follows player (or active vehicle)
    const focus = this.player.inVehicle
      ? (this.vehicles.find((v) => v.active)?.position ?? this.player.position)
      : this.player.position;
    this.cam.update(focus, dt);

    // hide player mesh when driving
    this.player.mesh.visible = !this.player.inVehicle;

    this.hud.tick(dt);
    this.hud.update({
      health: this.player.health,
      armor: this.player.armor,
      money: this.money,
      weaponName: this.weapon.current.name,
      ammo: this.weapon.ammo[this.weapon.index],
      wanted: this.wanted.level,
      missionTitle: this.missions.current?.title ?? 'Free Roam',
      missionObjective: this.missions.current?.objective ?? 'Cause chaos or explore the city!'
    });

    this.minimap.draw(this.player, this.vehicles, this.peds.peds, this.world.hospitalPos);

    this.renderer.render(this.scene, this.cam.camera);
  }

  private onResize() {
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.cam.setAspect(window.innerWidth / window.innerHeight);
  }
}
