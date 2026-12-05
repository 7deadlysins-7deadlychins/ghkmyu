/**
 * main.js - Browser entry point and boot sequence.
 *
 * Wires up the loader animation, quality picker, and start screen, then
 * constructs and starts the Game when the player clicks PLAY (deferred so a
 * cold start can't hang the page). Also installs the on-screen error overlay
 * and silences engine audio when the tab is hidden.
 */
import { Game } from "./game.js";

const canvas = document.getElementById("game");
const loader = document.getElementById("loader");
const barFill = document.getElementById("bar-fill");
const loaderHint = document.getElementById("loader-hint");
const startScreen = document.getElementById("start");
const playBtn = document.getElementById("play-btn");
const errlog = document.getElementById("errlog");

// On-screen error display for runtime debugging.
function showError(label, detail) {
  if (!errlog) return;
  errlog.classList.remove("hidden");
  const row = document.createElement("div");
  row.className = "row";
  row.innerHTML = `<b>${label}</b> ${detail}`;
  errlog.prepend(row);
  while (errlog.children.length > 20) errlog.removeChild(errlog.lastChild);
}
window.addEventListener("error", (e) => {
  showError("Error:", `${e.message} @ ${e.filename}:${e.lineno}`);
});
window.addEventListener("unhandledrejection", (e) => {
  showError("Promise rejection:", `${e.reason?.message ?? e.reason}`);
});

const steps = [
  "Pouring asphalt...",
  "Planting palm trees...",
  "Painting neon...",
  "Tuning V8 engines...",
  "Lighting the sunset...",
  "Spawning traffic...",
  "Ready to drive.",
];

let game = null;
let chosenQuality = "low";

async function boot() {
  // Show the loader animation, then reveal start screen. We defer Game
  // construction until the user picks a quality and clicks PLAY so cold
  // start can't hang the laptop unexpectedly.
  for (let i = 0; i < steps.length; i++) {
    loaderHint.textContent = steps[i];
    barFill.style.width = `${((i + 1) / steps.length) * 100}%`;
    await sleep(140);
  }
  loader.classList.add("hidden");
  startScreen.classList.remove("hidden");
}

// Quality button selector
document.querySelectorAll(".q-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".q-btn").forEach((b) => b.classList.remove("selected"));
    btn.classList.add("selected");
    chosenQuality = btn.dataset.quality;
  });
});

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
function yieldToBrowser() {
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

playBtn.addEventListener("click", async () => {
  playBtn.disabled = true;
  playBtn.textContent = "BUILDING CITY...";
  // Construct the (heavy) game synchronously after a yield so the UI updates.
  await yieldToBrowser();
  try {
    game = new Game(canvas, { quality: chosenQuality });
    await yieldToBrowser();
    startScreen.classList.add("hidden");
    game.start();
  } catch (err) {
    showError("Boot failure:", err?.message ?? String(err));
    playBtn.disabled = false;
    playBtn.textContent = "DRIVE INTO THE SUNSET";
  }
});

// Pause music when tab is hidden
document.addEventListener("visibilitychange", () => {
  if (!game) return;
  if (document.hidden) {
    game.audio?.silenceEngine?.();
  }
});

boot();
