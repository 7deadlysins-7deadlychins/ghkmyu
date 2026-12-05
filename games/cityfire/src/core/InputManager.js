// Keyboard / mouse state + pointer lock handling.
export class InputManager {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.pressed = new Set();     // edge-triggered, cleared each frame
    this.released = new Set();
    this.mouse = { dx: 0, dy: 0, left: false, right: false, wheel: 0 };
    this.mousePressed = { left: false, right: false };
    this.locked = false;
    this.enabled = true;          // false while a menu owns the mouse
    this.sensitivity = 1;
    this.invertY = false;
    this.onLockChange = null;
    this._bind();
  }

  _bind() {
    window.addEventListener('keydown', (e) => {
      // Never let the browser steal these while playing.
      if (['Tab', 'Space', 'F1', 'F3', 'Slash', 'Quote'].includes(e.code)) e.preventDefault();
      if (e.repeat) return;
      const c = e.code;
      this.keys.add(c);
      this.pressed.add(c);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      this.released.add(e.code);
    });
    // Losing focus must not leave keys stuck down.
    window.addEventListener('blur', () => this.clear());

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) { this.mouse.left = false; this.mouse.right = false; this.keys.clear(); }
      this.onLockChange?.(this.locked);
    });
    document.addEventListener('pointerlockerror', () => { this.locked = false; });

    document.addEventListener('mousemove', (e) => {
      if (!this.locked || !this.enabled) return;
      const s = 0.0022 * this.sensitivity;
      this.mouse.dx += e.movementX * s;
      this.mouse.dy += e.movementY * s * (this.invertY ? -1 : 1);
    });
    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      if (e.button === 0) { this.mouse.left = true; this.mousePressed.left = true; }
      if (e.button === 2) { this.mouse.right = true; this.mousePressed.right = true; }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouse.left = false;
      if (e.button === 2) this.mouse.right = false;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('wheel', (e) => {
      if (this.locked) this.mouse.wheel += Math.sign(e.deltaY);
    }, { passive: true });
  }

  requestLock() {
    if (!this.locked) {
      const p = this.canvas.requestPointerLock?.();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  }
  exitLock() { if (this.locked) document.exitPointerLock?.(); }

  down(code) { return this.enabled && this.keys.has(code); }
  anyDown(...codes) { return codes.some((c) => this.down(c)); }
  /** True only on the frame the key went down (works even when input is "disabled"). */
  hit(code) { return this.pressed.has(code); }

  get moveX() { return (this.down('KeyD') ? 1 : 0) - (this.down('KeyA') ? 1 : 0); }
  get moveZ() { return (this.down('KeyW') ? 1 : 0) - (this.down('KeyS') ? 1 : 0); }

  clear() {
    this.keys.clear();
    this.mouse.left = this.mouse.right = false;
    this.mouse.dx = this.mouse.dy = 0;
  }

  /** Call at the very end of each frame. */
  endFrame() {
    this.pressed.clear();
    this.released.clear();
    this.mouse.dx = 0; this.mouse.dy = 0; this.mouse.wheel = 0;
    this.mousePressed.left = false; this.mousePressed.right = false;
  }
}
