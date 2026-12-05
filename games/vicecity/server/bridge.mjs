#!/usr/bin/env node
// Live AI Game Master bridge for VICE.
//
// HTTP server that translates player prompts into structured game-action JSON
// by shelling out to the Cursor `agent` CLI. See AGENT_PROTOCOL.md for the
// full request/response contract.
//
// Runs with: `node server/bridge.mjs` (no external dependencies).

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// -------------------- Configuration --------------------

const MODEL = 'claude-opus-4-7-thinking-max-fast';
// The Cursor Agent CLI is named `agent` (NOT `cursor-agent`). Override with
// the CURSOR_AGENT_BIN env var if installed under a different name.
const CURSOR_AGENT_BIN = process.env.CURSOR_AGENT_BIN || 'agent';
// Bumped from 60s to 120s because the agent may now decompose complex prompts
// into parallel subagents (Task tool), which adds spin-up time.
const AGENT_TIMEOUT_MS = 120_000;
// /brain calls run every BrainSystem tick and MUST stay snappy. The brain
// prompt forbids Task subagents so 60s is the realistic ceiling.
const BRAIN_TIMEOUT_MS = 60_000;
const MAX_REQUEST_BYTES = 1 * 1024 * 1024;

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROTOCOL_PATH = resolve(__dirname, '..', 'AGENT_PROTOCOL.md');

function parsePort() {
  const flagIdx = process.argv.indexOf('--port');
  if (flagIdx !== -1 && process.argv[flagIdx + 1]) {
    const n = Number(process.argv[flagIdx + 1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  if (process.env.PORT) {
    const n = Number(process.env.PORT);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 5174;
}

const PORT = parsePort();

// Compact stand-in used only when AGENT_PROTOCOL.md cannot be read. The
// authoritative copy lives in section 5 of that file.
const FALLBACK_SYSTEM_PROMPT = [
  'You are the in-game AI Game Master for VICE, a Three.js GTA Vice City-style',
  'browser game. The player types natural-language requests during gameplay.',
  '',
  'OUTPUT FORMAT — STRICT:',
  'Reply with a single JSON object only, no markdown, no commentary outside',
  'the JSON. The object must have:',
  '  - "narration": short (<=140 char) sentence shown to the player.',
  '  - "actions": array of action objects (may be empty).',
  '',
  'Each action has a "type" plus type-specific args. The catalogue lives in',
  'AGENT_PROTOCOL.md. NEVER invent action types — use {"type":"toast",',
  '"message":"<reason>"} as a fallback instead.',
].join('\n');

// Compact stand-in for the per-NPC brain prompt; full version lives in
// section 7.5 of AGENT_PROTOCOL.md. Each NPC has its own persistent CLI
// session so the prompt is sent only on the very first tick.
const FALLBACK_BRAIN_SYSTEM_PROMPT = [
  'You ARE one specific NPC in VICE, a Three.js GTA Vice City-style browser',
  'game. This is a PERSISTENT session — you remember every prior tick of YOUR',
  'life. Stay in character. Don\'t reset.',
  '',
  'INPUT shape on every tick:',
  '{ npc: { id, name, personality, kind, position:{x,z}, intent, mood,',
  '         distanceToPlayer, nearby:[{kind,distance}], memory:[...] },',
  '  world: { timeOfDay, weather, playerMode } }',
  '',
  'OUTPUT — STRICT JSON, no markdown, no commentary:',
  '{ "intent": {',
  '    "intent": "idle"|"wander"|"walk_to"|"follow_player"|"flee_player"',
  '              |"dance"|"observe"|"chase_target"|"sit"|"jump",',
  '    "target": {"x":number,"z":number} (omit if not needed),',
  '    "mood": "happy"|"angry"|"curious"|"afraid"|"bored"|"excited"|"mischievous",',
  '    "say": "<= 60 chars or omit" } }',
  '',
  'World coords are in [-260, 260]. Vary intents — boredom is a sin.',
  'NEVER write files / shell / Task subagents — latency-sensitive.',
].join('\n');

// -------------------- System-prompt loader --------------------

// Returns the first fenced ```...``` block following the heading matched by
// headingRe, or null if either the heading or the fence is missing.
function extractFencedAfterHeading(text, headingRe) {
  const match = headingRe.exec(text);
  if (!match) return { ok: false, reason: 'heading' };
  const after = text.slice(match.index + match[0].length);
  const fenceRe = /```(?:[\w-]+)?\r?\n([\s\S]*?)```/;
  const fence = fenceRe.exec(after);
  if (!fence) return { ok: false, reason: 'fence' };
  return { ok: true, content: fence[1].trim() };
}

async function loadSystemPrompt() {
  try {
    const text = await readFile(PROTOCOL_PATH, 'utf8');
    const headingRe = /^##\s*5\)\s*System prompt \(verbatim\)\s*$/m;
    const result = extractFencedAfterHeading(text, headingRe);
    if (!result.ok) {
      const why = result.reason === 'heading'
        ? 'missing section 5'
        : 'section 5 has no fenced block';
      console.error(`[bridge] AGENT_PROTOCOL.md ${why}; using fallback prompt.`);
      return FALLBACK_SYSTEM_PROMPT;
    }
    return result.content;
  } catch (err) {
    console.error(`[bridge] could not read AGENT_PROTOCOL.md (${err.message}); using fallback prompt.`);
    return FALLBACK_SYSTEM_PROMPT;
  }
}

async function loadBrainSystemPrompt() {
  try {
    const text = await readFile(PROTOCOL_PATH, 'utf8');
    const headingRe = /^###\s*7\.5\)\s*System prompt block\s*$/m;
    const result = extractFencedAfterHeading(text, headingRe);
    if (!result.ok) {
      const why = result.reason === 'heading'
        ? 'missing section 7.5'
        : 'section 7.5 has no fenced block';
      console.error(`[bridge] AGENT_PROTOCOL.md ${why}; using fallback brain prompt.`);
      return FALLBACK_BRAIN_SYSTEM_PROMPT;
    }
    return result.content;
  } catch (err) {
    console.error(`[bridge] could not read AGENT_PROTOCOL.md (${err.message}); using fallback brain prompt.`);
    return FALLBACK_BRAIN_SYSTEM_PROMPT;
  }
}

// -------------------- JSON extraction --------------------

function stripCodeFences(input) {
  const trimmed = input.trim();
  if (!trimmed.startsWith('```')) return trimmed;
  const firstNl = trimmed.indexOf('\n');
  if (firstNl === -1) return trimmed;
  let inner = trimmed.slice(firstNl + 1);
  const lastFence = inner.lastIndexOf('```');
  if (lastFence !== -1) inner = inner.slice(0, lastFence);
  return inner.trim();
}

// Walks the string tracking string-literal state so braces inside strings are
// ignored. Returns the first balanced {...} substring, or null.
function extractFirstJsonObject(input) {
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (inString) {
      if (escape) { escape = false; continue; }
      if (c === '\\') { escape = true; continue; }
      if (c === '"') { inString = false; }
      continue;
    }
    if (c === '"') { inString = true; continue; }
    if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}') {
      if (depth === 0) continue;
      depth--;
      if (depth === 0 && start !== -1) {
        return input.slice(start, i + 1);
      }
    }
  }
  return null;
}

function tryParseJson(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  try { return JSON.parse(text); } catch { /* fall through */ }
  const stripped = stripCodeFences(text);
  if (stripped !== text) {
    try { return JSON.parse(stripped); } catch { /* fall through */ }
  }
  const block = extractFirstJsonObject(stripped) || extractFirstJsonObject(text);
  if (block) {
    try { return JSON.parse(block); } catch { /* fall through */ }
  }
  return null;
}

function validateResponseShape(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const narration = typeof obj.narration === 'string' ? obj.narration : null;
  const actions = Array.isArray(obj.actions) ? obj.actions : null;
  if (narration === null || actions === null) return null;
  return { narration, actions };
}

// Accepts the per-tick brain output: { intent: { intent, target?, mood?, say? } }.
// Returns the normalized { intent } wrapper, or null if the shape doesn't fit.
function validateBrainResponse(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const intent = obj.intent;
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return null;
  if (typeof intent.intent !== 'string' || intent.intent.length === 0) return null;
  return { intent };
}

function safeFallback(reason) {
  return {
    narration: 'AI response unusable.',
    actions: [{ type: 'toast', message: reason || 'AI returned malformed JSON' }],
  };
}

// Tries assistant-text shapes the CLI is known to emit, plus generic
// fallbacks in case the envelope ever changes.
function extractAssistantText(wrapper) {
  if (!wrapper || typeof wrapper !== 'object') return null;
  if (typeof wrapper.result === 'string') return wrapper.result;
  if (typeof wrapper.text === 'string') return wrapper.text;
  if (wrapper.message) {
    const m = wrapper.message;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      const joined = m.content
        .map((c) => (typeof c === 'string' ? c : (c && typeof c.text === 'string' ? c.text : '')))
        .join('');
      if (joined) return joined;
    }
  }
  if (Array.isArray(wrapper.messages)) {
    const assistant = wrapper.messages.filter((m) => m && m.role === 'assistant').pop();
    if (assistant) return extractAssistantText({ message: assistant });
  }
  return null;
}

// -------------------- agent CLI runner --------------------

const activeChildren = new Set();

// Low-level spawn shared by /prompt and /brain.
//
//   systemPrompt — prepended to userPrompt with a `---` separator UNLESS
//                  sessionId is set (in which case the agent already has it
//                  in session memory from the first tick).
//   sessionId    — when provided, adds `--resume <sessionId>` so the CLI
//                  resumes the same chat. The first call for a brand-new
//                  session omits this and lets the CLI mint a new id.
//   timeoutMs    — wall-clock cap; on expiry we SIGTERM then SIGKILL.
function spawnAgentCli({ systemPrompt, userPrompt, timeoutMs, sessionId }) {
  return new Promise((resolveP) => {
    // No --system flag exists in this CLI, so on the FIRST call we prepend
    // the system block to the user prompt. On --resume calls the agent
    // already remembers it, so we just send the new tick body verbatim.
    const fullPrompt = sessionId
      ? userPrompt
      : `${systemPrompt}\n\n---\n\n${userPrompt}`;
    // No --mode flag: default ("full") mode is required so the agent has
    // access to its built-in `Task` tool (used by /prompt for parallel
    // decomposition). The system prompts strictly forbid file writes /
    // shell commands; combined with --sandbox enabled and the model
    // ignoring those tools, this stays safe.
    // --force auto-approves tool invocations so subagents / resumes can run
    // without interactive confirmation prompts. --resume goes between
    // --model and --force to match the protocol document exactly.
    const args = [
      '--print',
      '--output-format', 'json',
      '--model', MODEL,
      ...(sessionId ? ['--resume', sessionId] : []),
      '--force',
      '--sandbox', 'enabled',
      '--trust',
      fullPrompt,
    ];

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    let child;
    try {
      child = spawn(CURSOR_AGENT_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolveP({ ok: false, code: null, stdout: '', stderr: '', spawnError: err.message, timedOut: false });
      return;
    }
    activeChildren.add(child);

    const killTimer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* noop */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } }, 2_000).unref();
    }, timeoutMs);
    killTimer.unref();

    child.stdout.on('data', (b) => { stdout += b.toString('utf8'); });
    child.stderr.on('data', (b) => { stderr += b.toString('utf8'); });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      activeChildren.delete(child);
      resolveP({ ok: false, code: null, stdout, stderr, spawnError: err.message, timedOut });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      activeChildren.delete(child);
      resolveP({ ok: code === 0 && !timedOut, code, stdout, stderr, timedOut });
    });
  });
}

function runCursorAgent(systemPrompt, userPrompt) {
  return spawnAgentCli({ systemPrompt, userPrompt, timeoutMs: AGENT_TIMEOUT_MS });
}

// Per-NPC brain call. Pass sessionId=null/undefined for the very first tick;
// pass the previous tick's sessionId on every subsequent call so the agent
// resumes the same chat (and the system prompt is NOT re-prepended).
function runBrainAgent(systemPrompt, userPrompt, sessionId) {
  return spawnAgentCli({
    systemPrompt,
    userPrompt,
    timeoutMs: BRAIN_TIMEOUT_MS,
    sessionId: sessionId || undefined,
  });
}

// -------------------- HTTP plumbing --------------------

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '600',
};

function sendJson(res, status, body) {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    ...CORS_HEADERS,
  });
  res.end(payload);
}

function readRequestBody(req) {
  return new Promise((resolveP, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_REQUEST_BYTES) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveP(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

let SYSTEM_PROMPT = FALLBACK_SYSTEM_PROMPT;
let BRAIN_SYSTEM_PROMPT = FALLBACK_BRAIN_SYSTEM_PROMPT;

async function handlePromptRequest(req, res) {
  const t0 = Date.now();
  const log = (status, note) => {
    const ms = Date.now() - t0;
    console.error(`[bridge] POST /prompt ${status} ${ms}ms${note ? ' ' + note : ''}`);
  };

  let raw;
  try {
    raw = await readRequestBody(req);
  } catch (err) {
    sendJson(res, 400, { narration: `Bridge error: ${err.message}`, actions: [] });
    log(400, '(body read)');
    return;
  }

  let body;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    sendJson(res, 400, { narration: 'Bridge error: invalid JSON body', actions: [] });
    log(400, '(invalid json)');
    return;
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const context = body.context && typeof body.context === 'object' && !Array.isArray(body.context)
    ? body.context
    : {};

  if (!prompt) {
    sendJson(res, 400, { narration: 'Bridge error: prompt is required', actions: [] });
    log(400, '(empty prompt)');
    return;
  }

  const userPrompt = `Player context: ${JSON.stringify(context)}\n\nPlayer request: ${prompt}`;

  let result;
  try {
    result = await runCursorAgent(SYSTEM_PROMPT, userPrompt);
  } catch (err) {
    sendJson(res, 500, { narration: `Bridge error: ${err.message}`, actions: [] });
    log(500, '(runAgent threw)');
    return;
  }

  if (result.timedOut) {
    sendJson(res, 200, {
      narration: 'AI request timed out.',
      actions: [{ type: 'toast', message: `agent CLI timed out after ${AGENT_TIMEOUT_MS / 1000}s` }],
    });
    log(200, '(timeout)');
    return;
  }

  if (result.spawnError) {
    sendJson(res, 200, {
      narration: 'AI unavailable.',
      actions: [{ type: 'toast', message: `agent CLI spawn failed: ${result.spawnError}` }],
    });
    log(200, '(spawn error)');
    return;
  }

  if (!result.ok) {
    const tail = (result.stderr || '').slice(-200).trim();
    sendJson(res, 200, {
      narration: 'AI call failed.',
      actions: [{ type: 'toast', message: `agent CLI exit ${result.code}${tail ? ': ' + tail : ''}` }],
    });
    log(200, `(cli exit ${result.code})`);
    return;
  }

  // The CLI emits a single JSON envelope on stdout in --output-format json
  // mode, e.g. {"type":"result","result":"<assistant text>","usage":{...}}.
  // We unwrap it, then parse the assistant text as the protocol response.
  const wrapper = tryParseJson(result.stdout);

  // Direct match: if the wrapper itself already matches our protocol shape
  // (some CLI versions might do that), use it.
  const directShape = validateResponseShape(wrapper);
  if (directShape) {
    sendJson(res, 200, directShape);
    log(200, `ok actions=${directShape.actions.length} direct`);
    return;
  }

  const assistantText = extractAssistantText(wrapper);
  if (!assistantText) {
    // Last-ditch: try to extract a JSON object directly from raw stdout.
    const lastDitch = tryParseJson(result.stdout);
    const shape = validateResponseShape(lastDitch);
    if (shape) {
      sendJson(res, 200, shape);
      log(200, `ok actions=${shape.actions.length} raw`);
      return;
    }
    sendJson(res, 200, safeFallback('AI returned no assistant text'));
    log(200, '(no assistant text)');
    return;
  }

  const parsed = tryParseJson(assistantText);
  const shape = validateResponseShape(parsed);
  if (shape) {
    sendJson(res, 200, shape);
    log(200, `ok actions=${shape.actions.length}`);
  } else {
    sendJson(res, 200, safeFallback('AI returned malformed JSON'));
    log(200, '(malformed)');
  }
}

// First 8 chars of a sessionId for log lines; "new" before we have one.
function abbrSession(s) {
  if (typeof s !== 'string' || s.length === 0) return 'new';
  return s.slice(0, 8);
}

// /brain serves ONE NPC per call and ALWAYS responds 200. The BrainSystem
// is expected to keep its prior intent when we return {intent: null}; that's
// why we never propagate 4xx/5xx upstream. The session id flows in via the
// request body and back out via wrapper.session_id (captured from the CLI
// envelope) so each NPC keeps its own persistent agent chat.
async function handleBrain(req, res) {
  const t0 = Date.now();
  const log = (status, note) => {
    const ms = Date.now() - t0;
    console.error(`[bridge] POST /brain ${status} ${ms}ms${note ? ' ' + note : ''}`);
  };

  let raw;
  try {
    raw = await readRequestBody(req);
  } catch (err) {
    sendJson(res, 200, { intent: null, sessionId: null });
    log(200, `(body read: ${err.message})`);
    return;
  }

  let body;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    sendJson(res, 200, { intent: null, sessionId: null });
    log(200, '(invalid body)');
    return;
  }

  // sessionId may be present even when npc is malformed — preserve and echo it
  // back so the BrainSystem doesn't lose its session reference on a bad tick.
  const incomingSessionId = (body && typeof body === 'object' && typeof body.sessionId === 'string' && body.sessionId.length > 0)
    ? body.sessionId
    : null;

  const npc = body && typeof body === 'object' && !Array.isArray(body) ? body.npc : null;
  const npcOk = npc
    && typeof npc === 'object'
    && !Array.isArray(npc)
    && typeof npc.id === 'string'
    && typeof npc.name === 'string'
    && typeof npc.personality === 'string';

  if (!npcOk) {
    sendJson(res, 200, { intent: null, sessionId: incomingSessionId });
    log(200, '(invalid body)');
    return;
  }

  const world = body.world && typeof body.world === 'object' && !Array.isArray(body.world)
    ? body.world
    : {};

  // "First tick." on session bootstrap matches the cue the system prompt
  // looks for (see AGENT_PROTOCOL §7.5).
  const tickLabel = incomingSessionId ? 'Tick.' : 'First tick.';
  const userPrompt = `${tickLabel}\nNPC: ${JSON.stringify(npc, null, 2)}\nWorld: ${JSON.stringify(world, null, 2)}`;

  const failClosed = (note) => {
    sendJson(res, 200, { intent: null, sessionId: incomingSessionId });
    log(200, note);
  };

  let result;
  try {
    result = await runBrainAgent(BRAIN_SYSTEM_PROMPT, userPrompt, incomingSessionId);
  } catch (err) {
    failClosed(`(runAgent threw: ${err.message})`);
    return;
  }

  if (result.timedOut) { failClosed('(timeout)'); return; }
  if (result.spawnError) { failClosed(`(spawn error: ${result.spawnError})`); return; }
  if (!result.ok) {
    const tail = (result.stderr || '').slice(-200).trim();
    failClosed(`(cli exit ${result.code}${tail ? ': ' + tail : ''})`);
    return;
  }

  // CLI envelope: {"type":"result","result":"<assistant text>","session_id":"...",...}.
  // session_id is what we feed back to --resume on the next tick.
  const wrapper = tryParseJson(result.stdout);
  const envelopeSessionId = (wrapper && typeof wrapper.session_id === 'string' && wrapper.session_id.length > 0)
    ? wrapper.session_id
    : incomingSessionId;

  // Direct match: wrapper itself may already be the brain shape (rare).
  const direct = validateBrainResponse(wrapper);
  if (direct) {
    sendJson(res, 200, { intent: direct.intent, sessionId: envelopeSessionId });
    log(200, `ok session=${abbrSession(envelopeSessionId)} intent=${direct.intent.intent} direct`);
    return;
  }

  const assistantText = extractAssistantText(wrapper);
  if (!assistantText) {
    sendJson(res, 200, { intent: null, sessionId: envelopeSessionId });
    log(200, '(no assistant text)');
    return;
  }

  const parsed = tryParseJson(assistantText);
  const shape = validateBrainResponse(parsed);
  if (shape) {
    sendJson(res, 200, { intent: shape.intent, sessionId: envelopeSessionId });
    log(200, `ok session=${abbrSession(envelopeSessionId)} intent=${shape.intent.intent}`);
  } else {
    sendJson(res, 200, { intent: null, sessionId: envelopeSessionId });
    log(200, '(malformed)');
  }
}

// -------------------- Server --------------------

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    if (req.method === 'GET' && (req.url === '/health' || req.url?.startsWith('/health?'))) {
      sendJson(res, 200, {
        ok: true,
        model: MODEL,
        endpoints: ['/prompt', '/brain'],
        npc_brains: { model: MODEL, timeout_ms: BRAIN_TIMEOUT_MS },
      });
      return;
    }

    if (req.method === 'POST' && (req.url === '/prompt' || req.url?.startsWith('/prompt?'))) {
      await handlePromptRequest(req, res);
      return;
    }

    if (req.method === 'POST' && (req.url === '/brain' || req.url?.startsWith('/brain?'))) {
      await handleBrain(req, res);
      return;
    }

    sendJson(res, 404, { narration: 'Bridge error: not found', actions: [] });
  } catch (err) {
    console.error(`[bridge] uncaught in request handler: ${err && err.stack || err}`);
    if (!res.headersSent) {
      sendJson(res, 500, { narration: `Bridge error: ${err.message || String(err)}`, actions: [] });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.on('error', (err) => {
  console.error(`[bridge] server error: ${err.message}`);
  process.exit(1);
});

// -------------------- Boot --------------------

(async () => {
  [SYSTEM_PROMPT, BRAIN_SYSTEM_PROMPT] = await Promise.all([
    loadSystemPrompt(),
    loadBrainSystemPrompt(),
  ]);
  server.listen(PORT, () => {
    console.error(`[bridge] listening on http://localhost:${PORT}`);
    console.error(`[bridge] model: ${MODEL}`);
    console.error(`[bridge] agent CLI: ${CURSOR_AGENT_BIN}`);
    console.error(`[bridge] system prompt: ${SYSTEM_PROMPT.length} chars (source: ${PROTOCOL_PATH})`);
    console.error(`[bridge] brain system prompt: ${BRAIN_SYSTEM_PROMPT.length} chars (source: ${PROTOCOL_PATH})`);
    console.error(`[bridge] endpoints: POST /prompt, POST /brain, GET /health (timeouts ${AGENT_TIMEOUT_MS / 1000}s / ${BRAIN_TIMEOUT_MS / 1000}s)`);
  });
})();

// -------------------- Cleanup --------------------

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(`[bridge] received ${signal}, shutting down (${activeChildren.size} active child${activeChildren.size === 1 ? '' : 'ren'})...`);
  for (const child of activeChildren) {
    try { child.kill('SIGTERM'); } catch { /* noop */ }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  console.error(`[bridge] uncaughtException: ${err && err.stack || err}`);
});
process.on('unhandledRejection', (err) => {
  console.error(`[bridge] unhandledRejection: ${err && err.stack || err}`);
});
