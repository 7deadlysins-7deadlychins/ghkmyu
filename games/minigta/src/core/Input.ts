// Centralised keyboard + mouse input. Tracks held keys, edge-triggered presses,
// mouse movement (for camera) and mouse button state.

export class Input {
  private held = new Set<string>();
  private pressedThisFrame = new Set<string>();
  // mouse delta accumulated since last consume
  mouseDX = 0;
  mouseDY = 0;
  mouseDown = false;
  mousePressed = false; // edge: true only on the frame the button went down
  locked = false;

  // touch state (mobile)
  touchMoveX = 0;   // -1..1 left/right
  touchMoveY = 0;   // -1..1 forward/back (up = forward)
  touchLookDX = 0;  // accumulated look delta X
  touchLookDY = 0;  // accumulated look delta Y
  touchShoot = false;
  touchJump = false;
  touchAction = false;   // E / enter car
  touchBrake = false;

  private el: HTMLElement;

  constructor(canvas: HTMLElement) {
    this.el = canvas;

    window.addEventListener('keydown', (e) => {
      const k = e.code;
      if (!this.held.has(k)) this.pressedThisFrame.add(k);
      this.held.add(k);
      // prevent page scroll on space / arrows
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) e.preventDefault();
    });

    window.addEventListener('keyup', (e) => {
      this.held.delete(e.code);
    });

    canvas.addEventListener('mousedown', (e) => {
      if (e.button === 0) { this.mouseDown = true; this.mousePressed = true; }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
    });

    window.addEventListener('mousemove', (e) => {
      if (this.locked) {
        this.mouseDX += e.movementX;
        this.mouseDY += e.movementY;
      }
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
    });
  }

  requestLock() {
    this.el.requestPointerLock?.();
  }

  isDown(code: string): boolean {
    return this.held.has(code);
  }

  /** Edge-triggered: true only on the frame the key was first pressed. */
  wasPressed(code: string): boolean {
    return this.pressedThisFrame.has(code);
  }

  /** Call at the END of each frame to clear edge state + mouse delta. */
  endFrame() {
    this.pressedThisFrame.clear();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.mousePressed = false;
    this.touchLookDX = 0;
    this.touchLookDY = 0;
    this.touchJump = false;
    this.touchAction = false;
  }

  // Convenience helpers
  get forward(): boolean { return this.held.has('KeyW') || this.held.has('ArrowUp') || this.touchMoveY < -0.3; }
  get back(): boolean { return this.held.has('KeyS') || this.held.has('ArrowDown') || this.touchMoveY > 0.3; }
  get left(): boolean { return this.held.has('KeyA') || this.held.has('ArrowLeft') || this.touchMoveX < -0.3; }
  get right(): boolean { return this.held.has('KeyD') || this.held.has('ArrowRight') || this.touchMoveX > 0.3; }
  get sprint(): boolean {
    return this.held.has('ShiftLeft') || this.held.has('ShiftRight') ||
           this.held.has('ControlLeft') || this.held.has('ControlRight');
  }
  get jump(): boolean { return this.wasPressed('Space'); }
  get shoot(): boolean { return this.mouseDown; }
}
