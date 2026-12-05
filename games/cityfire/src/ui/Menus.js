// Wires up the pause menu, settings, start screen and death screen.
const $ = (id) => document.getElementById(id);

export function bindMenus(game) {
  const ui = game.ui;

  // ---- pause tabs --------------------------------------------------------
  const tabs = document.querySelectorAll('#pause-tabs .tab');
  const pages = document.querySelectorAll('.tab-page');
  tabs.forEach((t) => {
    t.addEventListener('click', () => {
      tabs.forEach((x) => x.classList.remove('active'));
      t.classList.add('active');
      pages.forEach((pg) => pg.classList.toggle('hidden', pg.dataset.page !== t.dataset.tab));
      game.audio.ui('click');
    });
  });

  // ---- pause buttons -----------------------------------------------------
  $('btn-resume')?.addEventListener('click', () => game.resume());
  $('btn-save')?.addEventListener('click', () => {
    const ok = game.saveGame();
    ui.setSaveStatus(ok ? 'Progress saved.' : 'Saving is unavailable on this device.');
    game.audio.ui(ok ? 'ok' : 'bad');
  });
  $('btn-load')?.addEventListener('click', () => {
    const ok = game.loadGame();
    ui.setSaveStatus(ok ? 'Save loaded.' : 'No save found.');
    game.audio.ui(ok ? 'ok' : 'bad');
    if (ok) game.resume();
  });
  $('btn-restart')?.addEventListener('click', () => {
    game.restart();
    game.resume();
  });
  $('btn-respawn')?.addEventListener('click', () => game.respawnPlayer());

  // ---- settings ----------------------------------------------------------
  const sens = $('set-sens'), vol = $('set-vol'), fov = $('set-fov');
  const quality = $('set-quality'), bob = $('set-bob'), invert = $('set-invert');

  const applyAll = () => {
    game.applySettings();
    game.saveSettings();
  };

  sens?.addEventListener('input', () => {
    game.settings.sensitivity = parseFloat(sens.value);
    $('out-sens').textContent = game.settings.sensitivity.toFixed(2);
    applyAll();
  });
  vol?.addEventListener('input', () => {
    game.settings.volume = parseFloat(vol.value);
    $('out-vol').textContent = Math.round(game.settings.volume * 100) + '%';
    applyAll();
  });
  fov?.addEventListener('input', () => {
    game.settings.fov = parseInt(fov.value, 10);
    $('out-fov').textContent = game.settings.fov;
    applyAll();
  });
  quality?.addEventListener('change', () => {
    game.settings.quality = quality.value;
    applyAll();
    ui.toast('Graphics set to ' + quality.value + ' (full effect on restart)', 'info');
  });
  bob?.addEventListener('change', () => { game.settings.bob = bob.checked; applyAll(); });
  invert?.addEventListener('change', () => { game.settings.invertY = invert.checked; applyAll(); });

  /** Push current settings into the controls. */
  game.syncSettingsUI = () => {
    if (sens) { sens.value = game.settings.sensitivity; $('out-sens').textContent = game.settings.sensitivity.toFixed(2); }
    if (vol) { vol.value = game.settings.volume; $('out-vol').textContent = Math.round(game.settings.volume * 100) + '%'; }
    if (fov) { fov.value = game.settings.fov; $('out-fov').textContent = game.settings.fov; }
    if (quality) quality.value = game.settings.quality;
    if (bob) bob.checked = game.settings.bob;
    if (invert) invert.checked = game.settings.invertY;
  };
  game.syncSettingsUI();

  // ---- start screen ------------------------------------------------------
  $('btn-play')?.addEventListener('click', () => game.startNewGame());
  $('btn-continue')?.addEventListener('click', () => game.startNewGame(true));

  // Clicking the canvas recaptures the mouse.
  game.canvas.addEventListener('click', () => {
    if (game.state === 'playing' && !game.input.locked) game.input.requestLock();
  });
}
