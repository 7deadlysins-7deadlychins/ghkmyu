// In-game AI Game Master console.
//
// Hotkeys:
//   Backquote (`)  — toggle open/close
//   Escape         — close
//   Enter          — submit (Shift+Enter inserts a newline)
//   ArrowUp        — load previous prompt from history (when input is empty
//                    or while already browsing history)
//   ArrowDown      — newer prompt while browsing history
//
// While open, every keydown is intercepted in the capture phase and its
// propagation is stopped so the game's window-level `Input` listener never
// sees gameplay keys (W/A/S/D/Space/Shift/Arrows). preventDefault is only
// invoked for keys we fully consume, so the textarea still receives normal
// typing, Backspace, Tab, clipboard shortcuts, etc.

const LS_HISTORY_KEY = "vice.console.history";
const HISTORY_MAX = 20;
const TRANSCRIPT_MAX = 8;
const HEALTH_POLL_MS = 8000;

export class AgentConsole {
  constructor(opts = {}) {
    this.bridgeUrl = (opts.bridgeUrl || "http://localhost:5174").replace(
      /\/+$/,
      ""
    );
    this.getContext = typeof opts.getContext === "function"
      ? opts.getContext
      : () => ({});
    this.onActions = typeof opts.onActions === "function"
      ? opts.onActions
      : () => {};
    this.onResults =
      typeof opts.onResults === "function" ? opts.onResults : null;
    this.onError = typeof opts.onError === "function" ? opts.onError : () => {};
    this.onOpen = typeof opts.onOpen === "function" ? opts.onOpen : () => {};
    this.onClose = typeof opts.onClose === "function" ? opts.onClose : () => {};

    this.isOpen = false;
    this.online = true; // optimistic; first health poll will correct.
    this.pending = false;

    this.history = this._loadHistory();
    this.historyCursor = -1; // -1 = not browsing; 0..N = index into history (newest-first).
    this.transcript = []; // shown in the panel; capped at TRANSCRIPT_MAX.

    // Last action batch + per-action results, kept for rendering & debugging.
    this.lastActions = [];
    this.lastResults = [];

    // Stable monotonic id per transcript entry so the "expanded JSON" disclosure
    // state survives re-renders.
    this._nextEntryId = 0;
    this._expanded = new Set();

    this._mounted = false;
    this._healthTimer = null;
    // One-shot timer scheduled after a bridge failure to re-check /health
    // independently of the user pressing submit again.
    this._reHealthTimer = null;
    this._stylesInjected = false;

    this.root = null;
    this.statusEl = null;
    this.input = null;
    this.sendBtn = null;
    this.closeBtn = null;
    this.historyEl = null;
  }

  mount() {
    if (this._mounted) return;
    this._mounted = true;

    this._injectStyles();

    let root = document.getElementById("agent-console");
    if (!root) {
      root = document.createElement("div");
      root.id = "agent-console";
      document.body.appendChild(root);
    }
    root.className = "agent-console hidden";
    root.innerHTML = "";

    const header = document.createElement("div");
    header.className = "ac-header";

    const title = document.createElement("span");
    title.className = "ac-title";
    title.textContent = "AI GAME MASTER";

    const status = document.createElement("span");
    status.className = "ac-status";
    status.id = "ac-status";
    status.textContent = "\u25CF  online";

    const close = document.createElement("button");
    close.className = "ac-close";
    close.id = "ac-close";
    close.type = "button";
    close.title = "Close (Esc)";
    close.textContent = "\u00D7";

    header.append(title, status, close);

    const input = document.createElement("textarea");
    input.className = "ac-input";
    input.id = "ac-input";
    input.rows = 2;
    input.placeholder =
      "Tell the city what to do\u2026  (e.g. spawn 10 women in pink, make this building green, teleport me to that rooftop)";
    input.autocomplete = "off";
    input.spellcheck = false;

    const footer = document.createElement("div");
    footer.className = "ac-footer";

    const hint = document.createElement("span");
    hint.className = "ac-hint";
    hint.textContent =
      "Backtick to open  \u00B7  Enter to send  \u00B7  Shift+Enter for newline  \u00B7  \u2191 for history";

    const send = document.createElement("button");
    send.className = "ac-send";
    send.id = "ac-send";
    send.type = "button";
    send.textContent = "SEND";

    footer.append(hint, send);

    const histDom = document.createElement("div");
    histDom.className = "ac-history";
    histDom.id = "ac-history";

    root.append(header, input, footer, histDom);

    this.root = root;
    this.statusEl = status;
    this.input = input;
    this.sendBtn = send;
    this.closeBtn = close;
    this.historyEl = histDom;

    this._onSendClick = (e) => {
      e?.preventDefault?.();
      this.submit(this.input.value).catch(() => {});
    };
    this._onCloseClick = (e) => {
      e?.preventDefault?.();
      this.close();
    };
    this._onInputChange = () => {
      // User edited the input → leave history-browsing mode.
      this.historyCursor = -1;
    };
    // Make sure clicks inside the console don't bubble out to the game canvas
    // (which would call requestPointerLock and yank focus from the textarea).
    this._onRootMouseDown = (e) => {
      e.stopPropagation();
    };

    this.sendBtn.addEventListener("click", this._onSendClick);
    this.closeBtn.addEventListener("click", this._onCloseClick);
    this.input.addEventListener("input", this._onInputChange);
    this.root.addEventListener("mousedown", this._onRootMouseDown);

    // Capture-phase keydown listener so we intercept BEFORE the game's
    // bubble-phase window listener runs. stopImmediatePropagation kills every
    // remaining listener for this event (capture and bubble, anywhere).
    this._onWindowKeyDown = (e) => this._handleKeyDown(e);
    window.addEventListener("keydown", this._onWindowKeyDown, true);

    this._pollHealth();
    this._healthTimer = setInterval(
      () => this._pollHealth(),
      HEALTH_POLL_MS
    );
  }

  _handleKeyDown(e) {
    // Backtick toggles regardless of open state.
    if (e.code === "Backquote") {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.toggle();
      return;
    }

    if (!this.isOpen) return;

    if (e.code === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
      return;
    }

    if (e.code === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.submit(this.input.value).catch(() => {});
      return;
    }

    if (
      e.code === "ArrowUp" &&
      (this.input.value === "" || this.historyCursor >= 0)
    ) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this._cycleHistory(-1);
      return;
    }

    if (e.code === "ArrowDown" && this.historyCursor >= 0) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this._cycleHistory(1);
      return;
    }

    // All other keys while the console is open: stop them from reaching the
    // game's window listener, but don't preventDefault so the textarea and
    // browser shortcuts (Cmd+A, Cmd+C, Tab, Backspace, …) keep working.
    e.stopPropagation();
    e.stopImmediatePropagation();
  }

  _cycleHistory(direction) {
    if (this.history.length === 0) return;
    if (direction < 0) {
      this.historyCursor = Math.min(
        this.history.length - 1,
        this.historyCursor + 1
      );
    } else {
      this.historyCursor = Math.max(-1, this.historyCursor - 1);
    }
    const value =
      this.historyCursor < 0 ? "" : this.history[this.historyCursor] || "";
    this.input.value = value;
    try {
      this.input.setSelectionRange(value.length, value.length);
    } catch (_) {
      /* selection may not be supported on hidden inputs */
    }
  }

  open() {
    if (!this._mounted) this.mount();
    if (this.isOpen) return;
    this.isOpen = true;
    this.root.classList.remove("hidden");
    this.historyCursor = -1;
    // Defer focus so it doesn't race with the toggle keystroke.
    setTimeout(() => {
      if (!this.isOpen || !this.input) return;
      try {
        this.input.focus({ preventScroll: true });
      } catch (_) {
        try { this.input.focus(); } catch (__) {}
      }
      try {
        const len = this.input.value.length;
        this.input.setSelectionRange(len, len);
      } catch (_) {}
    }, 0);
    try { this.onOpen(); } catch (_) {}
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    if (this.root) this.root.classList.add("hidden");
    if (this.input) {
      try { this.input.blur(); } catch (_) {}
    }
    try { this.onClose(); } catch (_) {}
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  async submit(promptText) {
    const text = String(promptText == null ? "" : promptText).trim();
    if (!text) return { narration: "", actions: [] };
    if (this.pending) return { narration: "", actions: [] };

    this._setPending(true);

    if (this.history[0] !== text) {
      this.history.unshift(text);
      if (this.history.length > HISTORY_MAX) {
        this.history.length = HISTORY_MAX;
      }
      this._saveHistory();
    }
    this.historyCursor = -1;
    if (this.input) this.input.value = "";

    let context = {};
    try {
      const ctx = this.getContext();
      if (ctx && typeof ctx === "object") context = ctx;
    } catch (_) {
      context = {};
    }

    try {
      const res = await fetch(this.bridgeUrl + "/prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: text, context }),
      });

      if (!res.ok) {
        let msg = `Bridge error (${res.status})`;
        try {
          const j = await res.json();
          if (j && typeof j.narration === "string" && j.narration) msg = j.narration;
          else if (j && typeof j.error === "string" && j.error) msg = j.error;
        } catch (_) {
          /* response wasn't JSON */
        }
        const err = new Error(msg);
        err._bridgeStatus = res.status;
        throw err;
      }

      const json = await res.json();
      const narration =
        typeof json?.narration === "string" ? json.narration : "";
      const actions = Array.isArray(json?.actions) ? json.actions : [];

      this._addTranscript({ prompt: text, narration, error: false });
      this.setOnline(true);

      try { this.onActions(actions, narration); } catch (_) {}

      return { narration, actions };
    } catch (err) {
      const raw = err && err.message ? err.message : String(err || "unknown");
      const status = err?._bridgeStatus;
      const isNetwork =
        !status &&
        (err?.name === "TypeError" || /failed to fetch|networkerror|load failed/i.test(raw));
      const is5xx =
        typeof status === "number" && status >= 500 && status < 600;
      const display = isNetwork
        ? "Bridge offline \u2014 start it with `npm run bridge`"
        : raw;

      this._addTranscript({ prompt: text, narration: display, error: true });
      if (isNetwork || is5xx) this.setOnline(false);
      try { this.onError(display); } catch (_) {}
      // Update the status pill quickly, and also schedule a delayed re-poll
      // so the pill can self-heal without waiting for the next user submit.
      this._pollHealth();
      this._scheduleHealthRecheck(30000);
      throw err;
    } finally {
      this._setPending(false);
    }
  }

  setOnline(ok) {
    this.online = !!ok;
    if (!this.statusEl) return;
    if (this.online) {
      this.statusEl.classList.remove("offline");
      this.statusEl.textContent = "\u25CF  online";
    } else {
      this.statusEl.classList.add("offline");
      this.statusEl.textContent = "\u25CF  offline";
    }
  }

  // Called by the parent (game.js) after it runs the interpreter on the
  // actions returned by the most recent /prompt response. Attaches the
  // results to the newest non-error transcript entry so the row can render
  // per-action ✓/✗ badges, an actions summary, and an expandable JSON view.
  // Safe to call with empty arrays — that will render "→ no actions",
  // which is the whole point: silent successes shouldn't look successful.
  recordResults(actions, results) {
    const safeActions = Array.isArray(actions) ? actions.slice() : [];
    const safeResults = Array.isArray(results) ? results.slice() : [];
    this.lastActions = safeActions;
    this.lastResults = safeResults;

    // Attach to the most recent success entry that hasn't been annotated yet.
    for (const entry of this.transcript) {
      if (entry && !entry.error && !("actions" in entry)) {
        entry.actions = safeActions;
        entry.results = safeResults;
        break;
      }
    }
    this._renderTranscript();

    if (typeof this.onResults === "function") {
      try { this.onResults(safeActions, safeResults); } catch (_) {}
    }
  }

  dispose() {
    if (!this._mounted) return;
    this._mounted = false;
    if (this._healthTimer) {
      clearInterval(this._healthTimer);
      this._healthTimer = null;
    }
    if (this._reHealthTimer) {
      clearTimeout(this._reHealthTimer);
      this._reHealthTimer = null;
    }
    try {
      window.removeEventListener("keydown", this._onWindowKeyDown, true);
    } catch (_) {}
    if (this.sendBtn) this.sendBtn.removeEventListener("click", this._onSendClick);
    if (this.closeBtn) this.closeBtn.removeEventListener("click", this._onCloseClick);
    if (this.input) this.input.removeEventListener("input", this._onInputChange);
    if (this.root) this.root.removeEventListener("mousedown", this._onRootMouseDown);
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
    this.root = null;
    this.statusEl = null;
    this.input = null;
    this.sendBtn = null;
    this.closeBtn = null;
    this.historyEl = null;
  }

  // ---------- internals ----------

  _setPending(on) {
    this.pending = !!on;
    if (this.sendBtn) this.sendBtn.disabled = !!on;
    if (this.input) {
      this.input.classList.toggle("pending", !!on);
    }
  }

  async _pollHealth() {
    try {
      const res = await fetch(this.bridgeUrl + "/health", { method: "GET" });
      this.setOnline(!!res && res.ok);
    } catch (_) {
      this.setOnline(false);
    }
  }

  _addTranscript(entry) {
    const id = ++this._nextEntryId;
    const item = { id, ts: Date.now(), error: false, ...entry };
    this.transcript.unshift(item);
    if (this.transcript.length > TRANSCRIPT_MAX) {
      // Drop expanded-state for entries that fell out of the window.
      const dropped = this.transcript.splice(TRANSCRIPT_MAX);
      for (const d of dropped) this._expanded.delete(d.id);
    }
    this._renderTranscript();
  }

  _renderTranscript() {
    if (!this.historyEl) return;
    this.historyEl.innerHTML = "";
    for (const item of this.transcript) {
      const row = document.createElement("div");
      row.className = "ac-history-item" + (item.error ? " error" : "");

      const tsLine = document.createElement("span");
      tsLine.className = "ac-history-ts";
      tsLine.textContent = this._formatTime(item.ts);

      const promptLine = document.createElement("div");
      promptLine.className = "ac-history-prompt";
      promptLine.textContent = "\u203A " + this._sanitize(item.prompt);

      const narrLine = document.createElement("div");
      narrLine.className =
        "ac-history-narration" + (item.error ? " ac-history-error" : "");
      narrLine.textContent = this._sanitize(item.narration || "");

      row.append(tsLine, promptLine, narrLine);

      const actions = Array.isArray(item.actions) ? item.actions : null;
      const results = Array.isArray(item.results) ? item.results : null;

      if (actions) {
        const summary = document.createElement("div");
        summary.className = "ac-history-actions-summary";
        summary.textContent = this._formatActionsSummary(actions);
        row.appendChild(summary);

        if (actions.length > 0) {
          const statusList = document.createElement("div");
          statusList.className = "ac-history-statuses";

          for (let i = 0; i < actions.length; i++) {
            const a = actions[i];
            const r = results ? results[i] : null;
            const ok = r ? r.ok !== false : true;

            const line = document.createElement("div");
            line.className = "ac-history-status";

            const badge = document.createElement("span");
            badge.className = "ac-status-badge " + (ok ? "ok" : "fail");
            badge.textContent = ok ? "\u2713" : "\u2717";

            const typeSpan = document.createElement("span");
            typeSpan.className = "ac-status-type";
            const typeName = a && typeof a.type === "string" ? a.type : "(unknown)";
            typeSpan.textContent = " " + this._sanitize(typeName);

            line.append(badge, typeSpan);

            const okDetail = ok ? this._formatStatusDetail(a, r) : "";
            if (okDetail) {
              const meta = document.createElement("span");
              meta.className = "ac-status-meta";
              meta.textContent = okDetail;
              line.appendChild(meta);
            }

            if (!ok && r && typeof r.error === "string" && r.error) {
              const detail = document.createElement("span");
              detail.className = "ac-status-detail";
              const full = r.error;
              const trunc =
                full.length > 80 ? full.slice(0, 77) + "\u2026" : full;
              detail.textContent = " error: " + this._sanitize(trunc);
              detail.title = full; // full message on hover
              line.appendChild(detail);
            }

            statusList.appendChild(line);

            // run_code soft-failure warning: the snippet executed but added
            // nothing to the scene — almost always a forgotten addToScene().
            if (
              typeName === "run_code" &&
              r && r.ok && r.data &&
              r.data.ran === true &&
              (typeof r.data.added !== "number" || r.data.added <= 0)
            ) {
              const warn = document.createElement("div");
              warn.className = "ac-history-warn";
              warn.textContent =
                "\u26A0 no scene additions \u2014 likely forgot addToScene";
              statusList.appendChild(warn);
            }
          }

          row.appendChild(statusList);

          const isExpanded = this._expanded.has(item.id);

          const details = document.createElement("div");
          details.className =
            "ac-history-details" + (isExpanded ? "" : " hidden");
          for (let i = 0; i < actions.length; i++) {
            const a = actions[i];
            const pre = document.createElement("pre");
            pre.className = "ac-history-json";
            let json;
            try {
              json = JSON.stringify(a, null, 2);
            } catch (_) {
              json = "[unserializable action]";
            }
            pre.textContent = json;
            details.appendChild(pre);

            if (
              a && a.type === "run_code" &&
              typeof a.code === "string" && a.code.length > 0
            ) {
              const codePre = document.createElement("pre");
              codePre.className = "ac-history-json ac-history-code";
              const code =
                a.code.length > 600 ? a.code.slice(0, 600) + "\u2026" : a.code;
              codePre.textContent = code;
              details.appendChild(codePre);
            }
          }
          row.appendChild(details);

          const toggle = document.createElement("div");
          toggle.className = "ac-history-toggle";
          toggle.textContent = isExpanded
            ? "\u25BC click to collapse"
            : "\u25B6 click to expand JSON";
          row.appendChild(toggle);

          row.classList.add("expandable");
          row.addEventListener("click", (e) => {
            // Don't toggle when the user is selecting text inside the row,
            // or when they clicked a link / interactive element later added.
            const sel = window.getSelection
              ? String(window.getSelection() || "")
              : "";
            if (sel && sel.length > 0) return;
            e.stopPropagation();
            if (this._expanded.has(item.id)) this._expanded.delete(item.id);
            else this._expanded.add(item.id);
            this._renderTranscript();
          });
        }
      }

      this.historyEl.appendChild(row);
    }
  }

  _formatActionsSummary(actions) {
    if (!Array.isArray(actions) || actions.length === 0) {
      return "\u2192 no actions";
    }
    const order = [];
    const counts = new Map();
    for (const a of actions) {
      const t = a && typeof a.type === "string" ? a.type : "(unknown)";
      if (!counts.has(t)) order.push(t);
      counts.set(t, (counts.get(t) || 0) + 1);
    }
    const parts = order.map((t) => {
      const n = counts.get(t);
      return n > 1 ? `${t} \u00D7 ${n}` : t;
    });
    const label = actions.length === 1 ? "action" : "actions";
    return `\u2192 ${actions.length} ${label}: ${parts.join(", ")}`;
  }

  // Short trailing context for successful actions, e.g.
  //   run_code        -> " (ran, added 14)"
  //   spawn_pedestrians -> " (spawned 12/14)"
  //   recolor_building -> " (recolored 1)"
  _formatStatusDetail(action, result) {
    if (!action || !result || result.ok === false) return "";
    const d = result.data;
    if (!d || typeof d !== "object") return "";
    const type = action.type;

    if (type === "run_code") {
      const bits = [];
      if (d.ran === true) bits.push("ran");
      if (typeof d.added === "number") bits.push(`added ${d.added}`);
      return bits.length ? ` (${bits.join(", ")})` : "";
    }

    if (typeof d.spawned === "number") {
      return typeof d.requested === "number"
        ? ` (spawned ${d.spawned}/${d.requested})`
        : ` (spawned ${d.spawned})`;
    }
    if (typeof d.recolored === "number") return ` (recolored ${d.recolored})`;
    if (typeof d.removed === "number") return ` (removed ${d.removed})`;
    if (typeof d.changed === "number") return ` (changed ${d.changed})`;
    if (typeof d.respawned === "boolean" && d.respawned) return " (respawned)";
    return "";
  }

  _scheduleHealthRecheck(ms) {
    if (this._reHealthTimer) {
      clearTimeout(this._reHealthTimer);
      this._reHealthTimer = null;
    }
    this._reHealthTimer = setTimeout(() => {
      this._reHealthTimer = null;
      this._pollHealth();
    }, ms);
  }

  _injectStyles() {
    if (this._stylesInjected) return;
    this._stylesInjected = true;
    if (typeof document === "undefined") return;
    if (document.getElementById("ac-extra-styles")) return;
    const style = document.createElement("style");
    style.id = "ac-extra-styles";
    // textContent only — never innerHTML — so a stylesheet that somehow ends
    // up containing untrusted markup can't introduce script execution.
    style.textContent = `
.ac-history-item.expandable {
  cursor: pointer;
  transition: background 120ms linear;
}
.ac-history-item.expandable:hover {
  background: rgba(0, 0, 0, 0.5);
}
.ac-history-actions-summary {
  margin-top: 4px;
  color: var(--vc-cyan);
  opacity: 0.62;
  font-size: 10px;
  letter-spacing: 0.3px;
}
.ac-history-statuses {
  margin-top: 2px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.ac-history-status {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.88);
}
.ac-status-badge {
  display: inline-block;
  min-width: 10px;
  font-weight: 700;
}
.ac-status-badge.ok {
  color: #54e6a4;
  text-shadow: 0 0 4px rgba(84, 230, 164, 0.55);
}
.ac-status-badge.fail {
  color: #ff5a8c;
  text-shadow: 0 0 4px rgba(255, 90, 140, 0.55);
}
.ac-status-type {
  color: #fff;
  opacity: 0.95;
}
.ac-status-meta {
  color: rgba(255, 255, 255, 0.6);
}
.ac-status-detail {
  color: #ff8ed6;
  opacity: 0.95;
  word-break: break-word;
}
.ac-history-warn {
  margin: 1px 0 2px 14px;
  color: #ffd166;
  opacity: 0.95;
  font-size: 10px;
}
.ac-history-toggle {
  margin-top: 4px;
  color: var(--vc-cyan);
  opacity: 0.5;
  font-size: 9px;
  letter-spacing: 0.5px;
  user-select: none;
}
.ac-history-details.hidden {
  display: none;
}
.ac-history-details {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ac-history-json {
  background: rgba(10, 4, 30, 0.55);
  padding: 6px 8px;
  border-radius: 6px;
  max-height: 220px;
  overflow: auto;
  font-size: 11px;
  line-height: 1.35;
  color: #ffd2e3;
  white-space: pre-wrap;
  margin: 0;
}
.ac-history-code {
  border-left: 2px solid var(--vc-pink);
}
`;
    (document.head || document.documentElement).appendChild(style);
  }

  _sanitize(s) {
    // Defense-in-depth — we already render through textContent, but stripping
    // <script> tags keeps the raw text harmless even if a future change
    // accidentally switches to innerHTML.
    return String(s == null ? "" : s).replace(
      /<script[\s\S]*?<\/script\s*>/gi,
      ""
    );
  }

  _formatTime(ts) {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }

  _loadHistory() {
    try {
      const raw = localStorage.getItem(LS_HISTORY_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr
        .filter((x) => typeof x === "string" && x.trim().length > 0)
        .slice(0, HISTORY_MAX);
    } catch (_) {
      return [];
    }
  }

  _saveHistory() {
    try {
      localStorage.setItem(
        LS_HISTORY_KEY,
        JSON.stringify(this.history.slice(0, HISTORY_MAX))
      );
    } catch (_) {
      /* localStorage may be full or disabled in private mode */
    }
  }
}
