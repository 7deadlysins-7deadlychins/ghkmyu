import RAPIER from '@dimforge/rapier3d-compat';

// Thin wrapper around the Rapier physics world. Initialised once (async) and
// stepped at a fixed timestep from the game loop.

export class Physics {
  world!: RAPIER.World;
  eventQueue!: RAPIER.EventQueue;
  private ready = false;

  async init() {
    await RAPIER.init();
    const gravity = { x: 0, y: -9.81, z: 0 };
    this.world = new RAPIER.World(gravity);
    this.eventQueue = new RAPIER.EventQueue(true);
    this.ready = true;
  }

  get isReady() { return this.ready; }

  step() {
    if (!this.ready) return;
    this.world.step(this.eventQueue);
  }

  /** Remove every collider + rigid body currently in the world (used on restart). */
  clear() {
    if (!this.ready) return;
    // Rapier has no bulk clear; iterate and remove
    const toRemove: RAPIER.RigidBody[] = [];
    this.world.forEachRigidBody((b) => toRemove.push(b));
    toRemove.forEach((b) => this.world.removeRigidBody(b));
  }
}

export { RAPIER };
