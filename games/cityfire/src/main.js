// CITYFIRE entry point.
import { Game } from './core/Game.js';

const canvas = document.getElementById('canvas');
if (!canvas) throw new Error('Canvas element missing from the page.');

// Fail loudly but gracefully if WebGL is unavailable.
const probe = document.createElement('canvas');
if (!probe.getContext('webgl2') && !probe.getContext('webgl')) {
  const el = document.getElementById('fatal');
  const box = document.getElementById('fatal-msg');
  if (el && box) {
    el.classList.remove('hidden');
    box.textContent = 'WebGL is not available in this browser.\n\nEnable hardware acceleration or try a different browser.';
  }
  throw new Error('WebGL unavailable');
}

const game = new Game(canvas);
await game.boot();

// Handy for debugging from the console.
window.CITYFIRE = game;
