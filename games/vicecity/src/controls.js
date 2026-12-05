/**
 * controls.js - Keyboard and pointer-lock input manager.
 *
 * Tracks held keys and one-frame "just pressed" edges, accumulates pointer-lock
 * mouse deltas for camera look, and exposes axis/isDown/pressed helpers plus
 * lock request/release. Call endFrame() once per frame, after game logic, to
 * clear the per-frame just-pressed and mouse-delta state.
 */
export class Input {
  constructor(domElement) {
    this.dom = domElement;
    this.keys = new Set();
    this.justPressed = new Set();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.locked = false;

    this._onKeyDown = (e) => {
      if (e.repeat) return;
      const code = e.code;
      this.keys.add(code);
      this.justPressed.add(code);
      // Don't preventDefault on dev tools / refresh keys etc.
      if (
        [
          "KeyW",
          "KeyA",
          "KeyS",
          "KeyD",
          "Space",
          "ShiftLeft",
          "ShiftRight",
          "ArrowUp",
          "ArrowDown",
          "ArrowLeft",
          "ArrowRight",
        ].includes(code)
      ) {
        e.preventDefault();
      }
    };
    this._onKeyUp = (e) => {
      this.keys.delete(e.code);
    };
    this._onMouseMove = (e) => {
      if (!this.locked) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    };
    this._onPointerLockChange = () => {
      this.locked = document.pointerLockElement === this.dom;
    };
    this._onClick = () => {
      if (!this.locked) this.requestLock();
    };

    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
    document.addEventListener("mousemove", this._onMouseMove);
    document.addEventListener("pointerlockchange", this._onPointerLockChange);
    this.dom.addEventListener("click", this._onClick);
  }

  requestLock() {
    this.dom.requestPointerLock?.();
  }

  releaseLock() {
    document.exitPointerLock?.();
  }

  isDown(code) {
    return this.keys.has(code);
  }

  pressed(code) {
    return this.justPressed.has(code);
  }

  // Axes returning -1..+1
  axis(neg, pos) {
    return (this.isDown(pos) ? 1 : 0) - (this.isDown(neg) ? 1 : 0);
  }

  // Call once per frame AFTER all game logic so justPressed is consumed.
  endFrame() {
    this.justPressed.clear();
    this.mouseDX = 0;
    this.mouseDY = 0;
  }
}
