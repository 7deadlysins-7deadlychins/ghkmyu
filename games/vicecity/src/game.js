/**
 * game.js - Central game orchestrator and main loop.
 *
 * Owns the renderer, scene, camera, and every subsystem (world, player,
 * vehicles, traffic, pedestrians, pickups, particles, dinos, UI, audio). Runs
 * the per-frame update/render tick with adaptive quality, on-foot vs driving
 * modes, camera follow, HUD/wanted/cash, and wires in the AI Game Master
 * console plus the intelligent-NPC brain system.
 */
import * as THREE from "three";
import { Input } from "./controls.js";
import { buildWorld, CITY } from "./world.js";
import { Player } from "./player.js";
import { Vehicle, TrafficCar, CAR_COLORS } from "./vehicle.js";
import { Motorcycle } from "./motorcycle.js";
import { createHelicopterPatrol } from "./helicopter.js";
import { PedestrianCrowd } from "./pedestrians.js";
import { ParticleSystem } from "./particles.js";
import { PickupSystem } from "./pickups.js";
import { DinoHerd } from "./dinos/herd.js";
import { UI } from "./ui.js";
import { AudioEngine } from "./audio.js";
import { AgentConsole } from "./agent_console.js";
import { ActionInterpreter } from "./agent_actions.js";
import { BrainSystem } from "./npc_brains.js";
import { clamp, damp, dampAngle, lerp, pick, rand } from "./utils.js";

const MODE_FOOT = "foot";
const MODE_DRIVE = "drive";

export class Game {
  constructor(canvas, { quality = "low" } = {}) {
    this.canvas = canvas;
    this.quality = quality;
    // Apply per-quality budgets up-front.
    const PRESETS = {
      low:  { pixelRatio: 0.75, renderScale: 0.85, shadows: false, antialias: false,
              pedestrians: 10, traffic: 4, pickups: 8, helicopters: 1, particlesMax: 140,
              dinosGround: 6, dinosFlying: 3,
              maxIntelligent: 4, initialIntelligent: 2 },
      med:  { pixelRatio: 1.0,  renderScale: 1.0,  shadows: true,  antialias: false,
              pedestrians: 16, traffic: 6, pickups: 12, helicopters: 1, particlesMax: 220,
              dinosGround: 12, dinosFlying: 5,
              maxIntelligent: 4, initialIntelligent: 3 },
      high: { pixelRatio: 1.0,  renderScale: 1.0,  shadows: true,  antialias: true,
              pedestrians: 22, traffic: 8, pickups: 14, helicopters: 1, particlesMax: 280,
              dinosGround: 20, dinosFlying: 8,
              maxIntelligent: 4, initialIntelligent: 4 },
    };
    const Q = PRESETS[quality] || PRESETS.low;
    this._q = Q;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: Q.antialias,
      powerPreference: "high-performance",
      stencil: false,
      depth: true,
    });
    this.renderScale = Q.renderScale;
    this.renderer.setPixelRatio(Math.min(Q.pixelRatio, window.devicePixelRatio));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = Q.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x150830);

    this.camera = new THREE.PerspectiveCamera(
      72,
      window.innerWidth / window.innerHeight,
      0.1,
      1500
    );
    this.camera.position.set(0, 6, 12);

    this.world = buildWorld(this.scene, 1337);
    this.player = new Player(this.scene);

    // Spawn the player on a sidewalk near a parked car.
    const spawnBlock = this.world.layout.blocks[Math.floor(this.world.layout.blocks.length / 2)];
    this.player.position.set(spawnBlock.cx + CITY.blockSize / 2 + 4, 0, spawnBlock.cz);
    this.player.cameraYaw = Math.PI; // looking south initially

    // Spawn parked vehicles in alleys / roadsides.
    this.vehicles = [];
    this.spawnVehicles();

    // Spawn ambient traffic on outer ring roads.
    this.traffic = [];
    this.spawnTraffic();

    // Atmosphere & gameplay layers — sized per quality preset.
    this.particles = new ParticleSystem(this.scene, { maxParticles: this._q.particlesMax });
    this.pedestrians = new PedestrianCrowd(this.scene, this.world.layout, this._q.pedestrians);
    this.pickups = new PickupSystem(this.scene, this.world.layout, { count: this._q.pickups });
    this.helicopterPatrol = createHelicopterPatrol(this.scene, this._q.helicopters);
    this.dinos = new DinoHerd(this.scene, this.world.layout, {
      ground: this._q.dinosGround,
      flying: this._q.dinosFlying,
      playerSpawn: { x: this.player.position.x, z: this.player.position.z },
    });

    this.input = new Input(this.canvas);
    this.ui = new UI();
    this.audio = new AudioEngine();

    // AI NPC brains — every intelligent NPC owns its own persistent Cursor
    // Agent CLI session, resumed (--resume <sessionId>) on each tick. Hard
    // cap on total NPCs to keep concurrent CLI processes under control on a
    // developer laptop. `helpers.makeIntelligent` forwards to this.
    this.brainSystem = new BrainSystem({
      scene: this.scene,
      camera: this.camera,
      player: this.player.position,
      bridgeUrl: "http://localhost:5174",
      hud: document.body,
      budget: {
        tickInterval: 22,
        maxBrains: this._q.maxIntelligent,
        maxConcurrent: this._q.maxIntelligent,
        bubbleTTL: 5,
        perCallTimeout: 60_000,
      },
    });

    // Enroll a few existing pedestrians as intelligent — gives them speech
    // bubbles and AI-driven behavior. Capped at this._q.initialIntelligent.
    this._enrollInitialIntelligentNPCs();

    // Live AI Game Master — backtick to open the prompt console.
    this.interpreter = new ActionInterpreter(this);
    this.agentConsole = new AgentConsole({
      bridgeUrl: "http://localhost:5174",
      getContext: () => this._agentContext(),
      onActions: (actions, narration) => {
        if (narration) this.ui.toast(narration);
        const results = this.interpreter.apply(actions);
        // Hand per-action results to the console UI for in-panel display.
        this.agentConsole?.recordResults?.(actions, results);
        const failures = results.filter((r) => r && r.ok === false);
        if (failures.length) {
          console.warn("Some agent actions failed:", failures);
        }
      },
      onError: (msg) => this.ui.toast(msg),
      onOpen: () => {
        this.input.releaseLock();
        this._consoleOpen = true;
      },
      onClose: () => {
        this._consoleOpen = false;
        // Wait a tick before re-locking so the click event used to close
        // doesn't trigger weird behavior.
        setTimeout(() => {
          if (!this._consoleOpen && document.visibilityState === "visible") {
            this.input.requestLock();
          }
        }, 50);
      },
    });
    this.agentConsole.mount();

    // Timers for periodic emitters
    this._exhaustTimer = 0;
    this._fireflyTimer = 0;

    this.mode = MODE_FOOT;
    this.drivingVehicle = null;
    this.nearestVehicle = null;

    this.cameraMode = "third"; // third | first
    this.timeOfDay = 19.5; // hours - we'll keep around dusk

    // Camera offsets
    this.thirdOffset = new THREE.Vector3(0, 2.0, 0); // anchor on player head
    this.thirdDistance = 5.0;
    this.driveDistance = 8.5;

    // Wanted level
    this.wanted = 0;
    this.cash = 0;
    this._wantedDecay = 0;

    this.clock = new THREE.Clock();

    window.addEventListener("resize", () => this.onResize());
    this.onResize();
  }

  spawnVehicles() {
    // Hard cap on parked-vehicle count so a dense city doesn't explode draw calls.
    const maxParked = Math.max(3, Math.round(this._q.traffic * 1.2));
    for (const b of this.world.layout.blocks) {
      if (this.vehicles.length >= maxParked) break;
      // Sparse parked cars — only ~30% of blocks get one, keeps draw call count low.
      if (Math.random() < 0.3) {
        const side = Math.floor(Math.random() * 4);
        let x = b.cx;
        let z = b.cz;
        let heading = 0;
        const offset = CITY.blockSize / 2 + 3.5;
        if (side === 0) {
          x = b.cx + rand(-CITY.blockSize / 2 + 4, CITY.blockSize / 2 - 4);
          z = b.cz - offset;
          heading = 0;
        } else if (side === 1) {
          x = b.cx + rand(-CITY.blockSize / 2 + 4, CITY.blockSize / 2 - 4);
          z = b.cz + offset;
          heading = Math.PI;
        } else if (side === 2) {
          x = b.cx - offset;
          z = b.cz + rand(-CITY.blockSize / 2 + 4, CITY.blockSize / 2 - 4);
          heading = Math.PI / 2;
        } else {
          x = b.cx + offset;
          z = b.cz + rand(-CITY.blockSize / 2 + 4, CITY.blockSize / 2 - 4);
          heading = -Math.PI / 2;
        }
        // Make sure it's not in beach water
        if (z >= CITY.beachStart - 2) continue;
        const isBike = Math.random() < 0.25;
        const Ctor = isBike ? Motorcycle : Vehicle;
        const v = new Ctor(this.scene, {
          x,
          z,
          heading,
          color: pick(CAR_COLORS),
          kind: isBike
            ? "motorcycle"
            : Math.random() < 0.5
            ? "convertible"
            : "coupe",
        });
        this.vehicles.push(v);
      }
    }
  }

  spawnTraffic() {
    // Build a list of all available lanes, then sample N of them based on quality.
    const lanes = [];
    for (let i = 0; i <= CITY.gridSize; i++) {
      const laneZ = -CITY.worldHalf + i * CITY.cell;
      if (laneZ >= CITY.beachStart - CITY.roadWidth) continue;
      for (const dir of [1, -1]) {
        lanes.push({
          axis: "x",
          dirSign: dir,
          lanePos: laneZ + dir * 3.5,
          x: rand(-CITY.worldHalf, CITY.worldHalf),
          z: laneZ + dir * 3.5,
          heading: dir > 0 ? -Math.PI / 2 : Math.PI / 2,
        });
      }
    }
    for (let i = 0; i <= CITY.gridSize; i++) {
      const laneX = -CITY.worldHalf + i * CITY.cell;
      for (const dir of [1, -1]) {
        lanes.push({
          axis: "z",
          dirSign: dir,
          lanePos: laneX + dir * 3.5,
          x: laneX + dir * 3.5,
          z: rand(-CITY.worldHalf, CITY.beachStart - 10),
          heading: dir > 0 ? Math.PI : 0,
        });
      }
    }
    // Pick at most this._q.traffic lanes randomly.
    const target = this._q.traffic;
    for (let i = lanes.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [lanes[i], lanes[j]] = [lanes[j], lanes[i]];
    }
    for (const l of lanes.slice(0, target)) {
      const v = new TrafficCar(this.scene, {
        ...l,
        color: pick(CAR_COLORS),
        kind: "coupe",
      });
      this.traffic.push(v);
    }
  }

  onResize() {
    const w = Math.floor(window.innerWidth * this.renderScale);
    const h = Math.floor(window.innerHeight * this.renderScale);
    this.renderer.setSize(w, h, false);
    // CSS-style sizing keeps it fullscreen even when internal buffer is smaller.
    this.canvas.style.width = window.innerWidth + "px";
    this.canvas.style.height = window.innerHeight + "px";
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
  }

  start() {
    this.ui.showHud(true);
    this.audio.start();
    this.audio.setMusicVolume(0.06);
    this.input.requestLock();
    this.ui.toast("Welcome to VICE. Click to look — F to enter a car.");
    this.clock.start();
    this._raf = requestAnimationFrame(this._tick);
  }

  stop() {
    cancelAnimationFrame(this._raf);
  }

  _tick = () => {
    // Clamp dt hard: avoids death spirals where a long frame causes everything
    // to integrate too far, which causes the next frame to be even slower.
    const raw = this.clock.getDelta();
    const dt = Math.min(0.05, raw);
    this.update(dt);
    this.render();
    // FPS-tracking for adaptive quality.
    this._fpsAccum = (this._fpsAccum || 0) + raw;
    this._fpsFrames = (this._fpsFrames || 0) + 1;
    if (this._fpsAccum >= 1.5) {
      const fps = this._fpsFrames / this._fpsAccum;
      this._fpsAccum = 0;
      this._fpsFrames = 0;
      this._maybeAdaptQuality(fps);
    }
    this._raf = requestAnimationFrame(this._tick);
  };

  _maybeAdaptQuality(fps) {
    // If we're running too slow, drop render resolution. If we're running fast
    // and previously dropped, bump it back up a notch.
    if (fps < 30 && this.renderScale > 0.55) {
      this.renderScale = Math.max(0.55, this.renderScale - 0.1);
      this.onResize();
    } else if (fps > 55 && this.renderScale < 1.0) {
      this.renderScale = Math.min(1.0, this.renderScale + 0.05);
      this.onResize();
    }
  }

  update(dt) {
    // Apply mouse look to camera yaw/pitch
    if (this.input.locked) {
      this.player.cameraYaw -= this.input.mouseDX * 0.0022;
      this.player.cameraPitch -= this.input.mouseDY * 0.0022;
      this.player.cameraPitch = clamp(this.player.cameraPitch, -0.9, 0.4);
    }

    // Toggle camera mode
    if (this.input.pressed("KeyC")) {
      this.cameraMode = this.cameraMode === "third" ? "first" : "third";
      this.ui.toast(`Camera: ${this.cameraMode === "third" ? "Third person" : "First person"}`, 1100);
    }

    // Respawn / flip
    if (this.input.pressed("KeyR")) {
      if (this.drivingVehicle) {
        this.drivingVehicle.resetUpright();
        this.audio.blip();
        this.ui.toast("Car flipped", 900);
      } else {
        this.player.position.set(0, 0, 0);
        this.player.velocity.set(0, 0, 0);
        this.ui.toast("Respawned", 900);
      }
    }

    // Enter / exit vehicle on F
    if (this.input.pressed("KeyF")) {
      if (this.mode === MODE_FOOT && this.nearestVehicle) {
        this.enterVehicle(this.nearestVehicle);
      } else if (this.mode === MODE_DRIVE) {
        this.exitVehicle();
      }
    }

    if (this.mode === MODE_FOOT) {
      const move = {
        axisX: this.input.axis("KeyA", "KeyD"),
        axisZ: this.input.axis("KeyS", "KeyW"),
        sprint: this.input.isDown("ShiftLeft") || this.input.isDown("ShiftRight"),
      };
      this.player.update(dt, move, this.player.cameraYaw, this.world.obstacles);
      // Find nearest car
      this.nearestVehicle = this.findNearestVehicle(3.0);
      if (this.nearestVehicle) {
        this.ui.showPrompt("Press <b>F</b> to enter vehicle");
      } else {
        this.ui.showPrompt(null);
      }
      this.audio.silenceEngine();
    } else if (this.mode === MODE_DRIVE) {
      const v = this.drivingVehicle;
      const driveInput = {
        throttle: this.input.axis("KeyS", "KeyW"),
        steer: -this.input.axis("KeyA", "KeyD"),
        brake: this.input.isDown("Space") ? 1 : 0,
        handbrake: this.input.isDown("Space"),
        boost: this.input.isDown("ShiftLeft") || this.input.isDown("ShiftRight"),
      };
      const prevSpeed = v.speed;
      v.update(dt, driveInput, this.world.obstacles);
      // sync player position to car
      this.player.position.copy(v.position);
      this.ui.showPrompt(null);

      // Engine audio
      const speedFrac = clamp(Math.abs(v.speed) / v.maxFwdSpeed, 0, 1);
      this.audio.setEngine(Math.max(0, driveInput.throttle), speedFrac);

      // Tire smoke from rear wheels during hard turns or hard braking at speed.
      const hardTurn =
        Math.abs(driveInput.steer) > 0.6 && Math.abs(v.speed) > 6;
      const hardBrake = driveInput.brake > 0.5 && Math.abs(v.speed) > 8;
      if (hardTurn || hardBrake) {
        const rearWheels = v.wheels?.filter((w) => !w.front) ?? [];
        const worldPos = new THREE.Vector3();
        for (const w of rearWheels) {
          w.mesh.getWorldPosition(worldPos);
          worldPos.y = 0.15;
          this.particles.emitTireSmoke(worldPos);
        }
      }

      // Exhaust puffs behind the car every ~0.18s while engine is on.
      this._exhaustTimer += dt;
      if (this._exhaustTimer > 0.18) {
        this._exhaustTimer = 0;
        const back = new THREE.Vector3(
          -Math.sin(v.heading),
          0,
          -Math.cos(v.heading)
        ).multiplyScalar(-2.1);
        const exhaustPos = v.position
          .clone()
          .add(back)
          .add(new THREE.Vector3(0, 0.45, 0));
        this.particles.emitExhaust(exhaustPos, new THREE.Vector3(back.x, 0, back.z));
      }

      // Impact spark + audio on big sudden speed changes (collision detection by speed jump).
      const speedDrop = Math.abs(prevSpeed) - Math.abs(v.speed);
      if (speedDrop > 4) {
        this.particles.emitImpact(
          v.position.clone().add(new THREE.Vector3(0, 0.8, 0)),
          0xffaa55,
          12
        );
        this.audio.impact(clamp(speedDrop / 12, 0.4, 1));
      }

      // Run over pedestrians — high-speed contact removes them and pings impact.
      if (Math.abs(v.speed) > 3) {
        const removed = this.pedestrians.despawnNear(v.position, 1.6);
        if (removed > 0) {
          this.particles.emitImpact(
            v.position.clone().add(new THREE.Vector3(0, 1.0, 0)),
            0xff3ea5,
            14
          );
          this.audio.impact(0.7);
          this.bumpWanted(1);
        }
      }
    }

    // Traffic update (frozen by the AI Game Master when requested)
    if (!this._trafficFrozen) {
      for (const t of this.traffic) t.updateAI(dt, this.world.obstacles);
    }

    // Pedestrians, particles, pickups, helicopters, dinosaurs
    this.pedestrians.update(dt, this.player.position);
    this.particles.update(dt);
    this.helicopterPatrol.update(dt);
    this.dinos.update(dt, this.player.position);

    // Tick AI-Game-Master animators (anything spawned via run_code that
    // registered helpers.spin / wander / orbit / chase / animate / ... ).
    // Optional-chained so it's safe before helpers expose the method.
    this.interpreter?._getHelpers?.()?._tickAnimators?.(dt);

    // Tick AI NPC brains (intent execution, bubble rendering, /brain dispatch).
    this.brainSystem?.update?.(dt);

    // Driving over a Compsognathus (tiny dino) splatters it: 1 star + small reward.
    if (this.mode === MODE_DRIVE && Math.abs(this.drivingVehicle.speed) > 4) {
      const squashed = this.dinos.squashNear(this.drivingVehicle.position, 1.8);
      if (squashed > 0) {
        for (let i = 0; i < squashed; i++) {
          this.particles.emitImpact(
            this.drivingVehicle.position.clone().add(new THREE.Vector3(0, 0.6, 0)),
            0xc8a566,
            10
          );
        }
        this.audio.impact(0.4);
        this.cash += squashed * 25;
        this.ui.setCash(this.cash);
        this.ui.toast(`Compy splat! +$${squashed * 25}`);
        this.bumpWanted(1);
      }
    }

    const collected = this.pickups.update(dt, this.player.position);
    if (collected.length) {
      let total = 0;
      for (const c of collected) {
        total += c.value;
        this.particles.emitConfetti(c.position, 0xff3ea5);
      }
      this.cash += total;
      this.ui.setCash(this.cash);
      this.ui.toast(`+$${total}  •  ${this.pickups.remaining()} stars remain`);
      this.audio.blip();
      if (this.pickups.remaining() === 0) {
        setTimeout(() => {
          this.pickups.respawn();
          this.ui.toast("Stars respawned across the city!");
        }, 1500);
      }
    }

    // Occasional fireflies near the player for atmosphere.
    this._fireflyTimer += dt;
    if (this._fireflyTimer > 1.2) {
      this._fireflyTimer = 0;
      this.particles.emitFireflies(this.player.position, 24);
    }

    // Camera follow
    this.updateCamera(dt);

    // Ocean shader time
    if (this.world.ocean) {
      this.world.ocean.material.uniforms.uTime.value += dt;
    }

    // HUD
    this.updateHud(dt);

    // Wanted decay (stars fade after a while of good behavior).
    this._wantedDecay += dt;
    if (this._wantedDecay > 12 && this.wanted > 0) {
      this.wanted--;
      this._wantedDecay = 0;
      this.ui.setStars(this.wanted);
    }

    // Cash drip from driving (very minor reward)
    if (this.mode === MODE_DRIVE) {
      this._cashAccum = (this._cashAccum || 0) + dt * Math.abs(this.drivingVehicle.speed) * 0.6;
      if (this._cashAccum > 1) {
        this.cash += Math.floor(this._cashAccum);
        this._cashAccum -= Math.floor(this._cashAccum);
        this.ui.setCash(this.cash);
      }
    }

    this.input.endFrame();
  }

  // Snapshot of relevant world state, sent to the AI Game Master with each
  // prompt so it can resolve relative references ("here", "this building").
  _agentContext() {
    const p = this.player.position;
    let nearestIdx = -1;
    let nearestD = Infinity;
    for (let i = 0; i < this.world.obstacles.length; i++) {
      const o = this.world.obstacles[i];
      const d = Math.hypot(o.x - p.x, o.z - p.z);
      if (d < nearestD) {
        nearestD = d;
        nearestIdx = i;
      }
    }
    return {
      player: { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, z: Math.round(p.z * 10) / 10 },
      cameraYaw: Math.round(this.player.cameraYaw * 100) / 100,
      mode: this.mode,
      drivingKind: this.drivingVehicle?.kind ?? null,
      nearestBuildingIndex: nearestIdx,
      nearestBuildingDistance: Math.round(nearestD * 10) / 10,
      buildingsCount: this.world.obstacles.length,
      timeOfDay: Math.round(this.timeOfDay * 100) / 100,
      cash: this.cash,
      wanted: this.wanted,
    };
  }

  _enrollInitialIntelligentNPCs() {
    const personas = [
      { name: "Lupita", personality: "anxious tourist clutching a paper map of Vice City" },
      { name: "Tony", personality: "swaggering off-duty bouncer with bad jokes" },
      { name: "Mae",  personality: "neon-fashionista convinced she's about to be discovered" },
      { name: "Jules", personality: "deadpan dog-walker who keeps losing the dog" },
      { name: "Rex",  personality: "old-school cabbie endlessly complaining about traffic" },
      { name: "Kiki", personality: "rollerskating delivery kid in a hurry" },
      { name: "Vince", personality: "retired stunt driver studying every passing car" },
      { name: "Sage", personality: "beach-life cosmic surfer who narrates everything in vibes" },
    ];
    const cap = Math.max(0, Math.min(this._q.initialIntelligent, this.pedestrians?.peds?.length ?? 0));
    for (let i = 0; i < cap; i++) {
      const p = this.pedestrians.peds[i];
      if (!p?.group) continue;
      const persona = personas[i % personas.length];
      const id = this.brainSystem.addBrain(p.group, {
        name: persona.name,
        personality: persona.personality,
        kind: "pedestrian",
        speed: 1.4,
        // Borrowed game pedestrian: on FIFO eviction, drop the brain but
        // leave the ped in the scene to resume procedural wandering.
        owned: false,
      });
      if (id) {
        // Tell PedestrianCrowd to stop ticking the built-in wander on this
        // ped so the brain's intent executor owns its movement.
        p.group.userData.brainOverride = true;
      }
    }
  }

  bumpWanted(amount = 1) {
    this.wanted = Math.min(5, this.wanted + amount);
    this._wantedDecay = 0;
    this.ui.setStars(this.wanted);
  }

  findNearestVehicle(maxDist) {
    let nearest = null;
    let best = maxDist;
    for (const v of this.vehicles) {
      const d = v.distanceTo(this.player.position);
      if (d < best) {
        best = d;
        nearest = v;
      }
    }
    return nearest;
  }

  enterVehicle(v) {
    this.mode = MODE_DRIVE;
    this.drivingVehicle = v;
    v.enter(this.player);
    this.player.setHidden(true);
    this.ui.setStatus(v.kind === "motorcycle" ? "Riding" : "Driving");
    this.ui.showSpeedo(true);
    this.audio.blip();
  }

  exitVehicle() {
    const v = this.drivingVehicle;
    const exitPos = v.getExitPosition();
    this.player.position.copy(exitPos);
    this.player.velocity.set(0, 0, 0);
    v.exit();
    this.drivingVehicle = null;
    this.mode = MODE_FOOT;
    this.player.setHidden(false);
    this.ui.setStatus("On foot");
    this.ui.showSpeedo(false);
    this.audio.silenceEngine();
    this.audio.blip();
  }

  updateCamera(dt) {
    let anchor;
    let dist;
    let pitch = this.player.cameraPitch;
    const yaw = this.player.cameraYaw;

    if (this.mode === MODE_FOOT) {
      anchor = this.player.group.position.clone().add(new THREE.Vector3(0, 1.7, 0));
      dist = this.cameraMode === "first" ? 0.001 : this.thirdDistance;
    } else {
      anchor = this.drivingVehicle.group.position.clone().add(new THREE.Vector3(0, 1.4, 0));
      // Chase cam follows car heading lightly mixed with mouse yaw
      const carHeading = this.drivingVehicle.heading;
      // Snap yaw to car heading when player isn't actively looking around fast
      const speedFrac = clamp(Math.abs(this.drivingVehicle.speed) / 8, 0, 1);
      this.player.cameraYaw = dampAngle(
        this.player.cameraYaw,
        carHeading,
        2.0 * speedFrac + 0.1,
        dt
      );
      dist = this.cameraMode === "first" ? 0.001 : this.driveDistance;
      pitch = clamp(pitch, -0.5, 0.3);
    }

    // Compute camera position from spherical offset behind the anchor
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const ox = Math.sin(yaw) * cosP * dist;
    const oy = -sinP * dist;
    const oz = Math.cos(yaw) * cosP * dist;
    const desired = anchor.clone().add(new THREE.Vector3(ox, oy + 0.3, oz));

    // Smooth camera
    this.camera.position.lerp(desired, 1 - Math.exp(-12 * dt));
    this.camera.lookAt(anchor.x, anchor.y - 0.15, anchor.z);
  }

  updateHud(dt) {
    if (this.mode === MODE_DRIVE) {
      const mph = Math.abs(this.drivingVehicle.speed) * 2.237;
      const gear = this.drivingVehicle.speed < -0.3 ? "R" : this.drivingVehicle.speed > 0.3 ? "D" : "N";
      this.ui.setSpeed(mph, gear);
    }
    this.ui.setHealth(this.player.health);
    this.ui.setArmor(this.player.armor);
    this.timeOfDay += dt * (1 / 480); // 8-minute full day
    if (this.timeOfDay >= 24) this.timeOfDay -= 24;
    const h = Math.floor(this.timeOfDay);
    const m = Math.floor((this.timeOfDay - h) * 60);
    this.ui.setClock(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);

    // Throttle the minimap to ~12 fps to skip a big canvas redraw each frame.
    this._mmTimer = (this._mmTimer || 0) + dt;
    if (this._mmTimer >= 0.085) {
      this._mmTimer = 0;
      this.ui.drawMinimap(this.player, this.world, this.traffic, this.dinos);
    }
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
