import { Game } from './core/Game';

// Bootstrap: wait for the START button (so pointer lock + audio can engage on a
// user gesture), then build and run the game.

const canvas = document.getElementById('game') as HTMLCanvasElement;
const overlay = document.getElementById('overlay') as HTMLElement;
const startBtn = document.getElementById('startBtn') as HTMLButtonElement;

const game = new Game(canvas);

startBtn.addEventListener('click', async () => {
  overlay.style.display = 'none';
  canvas.requestPointerLock();
  await game.start();
});

// Re-lock pointer when clicking the canvas after it's been released.
canvas.addEventListener('click', () => {
  if (document.pointerLockElement !== canvas) canvas.requestPointerLock();
});

// ---------- Mobile touch controls ----------
function setupTouchControls(game: Game) {
  const isTouch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
  if (!isTouch) return;
  const touch = document.getElementById('touch')!;
  touch.classList.add('active');
  const input = game.inputRef;

  // Movement joystick (left)
  const joyBase = document.getElementById('joyBase')!;
  const joyKnob = document.getElementById('joyKnob')!;
  let joyId: number | null = null;
  let joyCx = 0, joyCy = 0;
  const joyRadius = 50;

  const joyStart = (e: TouchEvent) => {
    const t = e.changedTouches[0];
    joyId = t.identifier;
    const rect = joyBase.getBoundingClientRect();
    joyCx = rect.left + rect.width / 2;
    joyCy = rect.top + rect.height / 2;
    e.preventDefault();
  };
  const joyMove = (e: TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier !== joyId) continue;
      let dx = t.clientX - joyCx;
      let dy = t.clientY - joyCy;
      const len = Math.hypot(dx, dy);
      if (len > joyRadius) { dx = dx / len * joyRadius; dy = dy / len * joyRadius; }
      joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
      input.touchMoveX = dx / joyRadius;
      input.touchMoveY = dy / joyRadius;
    }
    e.preventDefault();
  };
  const joyEnd = (e: TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier !== joyId) continue;
      joyId = null;
      joyKnob.style.transform = 'translate(0px, 0px)';
      input.touchMoveX = 0;
      input.touchMoveY = 0;
    }
  };
  joyBase.addEventListener('touchstart', joyStart, { passive: false });
  joyBase.addEventListener('touchmove', joyMove, { passive: false });
  joyBase.addEventListener('touchend', joyEnd);
  joyBase.addEventListener('touchcancel', joyEnd);

  // Look pad (right half)
  const lookPad = document.getElementById('lookPad')!;
  let lookId: number | null = null;
  let lastX = 0, lastY = 0;
  lookPad.addEventListener('touchstart', (e) => {
    const t = e.changedTouches[0];
    lookId = t.identifier; lastX = t.clientX; lastY = t.clientY;
    e.preventDefault();
  }, { passive: false });
  lookPad.addEventListener('touchmove', (e) => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier !== lookId) continue;
      input.touchLookDX += (t.clientX - lastX) * 1.5;
      input.touchLookDY += (t.clientY - lastY) * 1.5;
      lastX = t.clientX; lastY = t.clientY;
    }
    e.preventDefault();
  }, { passive: false });
  const lookEnd = (e: TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === lookId) lookId = null;
  };
  lookPad.addEventListener('touchend', lookEnd);
  lookPad.addEventListener('touchcancel', lookEnd);

  // Action buttons
  const bindBtn = (id: string, onDown: () => void, onUp?: () => void) => {
    const el = document.getElementById(id)!;
    el.addEventListener('touchstart', (e) => { e.preventDefault(); onDown(); }, { passive: false });
    if (onUp) el.addEventListener('touchend', (e) => { e.preventDefault(); onUp!(); });
  };
  bindBtn('btnEnter', () => { input.touchAction = true; });
  bindBtn('btnJump', () => { input.touchJump = true; });
  bindBtn('btnFire', () => { input.touchShoot = true; }, () => { input.touchShoot = false; });
  bindBtn('btnBrake', () => { input.touchBrake = true; }, () => { input.touchBrake = false; });
  bindBtn('btnWeapon', () => {
    // cycle weapon 1->2->3->4->1
    const cur = (window as any).__game?.weapon?.index ?? 0;
    const next = (cur + 1) % 4;
    (window as any).__game?.weapon?.select?.(next);
  });
}

setupTouchControls(game);
