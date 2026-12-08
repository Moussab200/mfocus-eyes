'use strict';

const nodeFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');


const MAX_OUTPUT = 256 * 1024;
const MAX_BINARY_STDOUT = 150 * 1024 * 1024;
const MAX_LOCAL = 32 * 1024 * 1024;
const MAX_STATE = 8 * 1024 * 1024;
const MAX_PIN = 256 * 1024 * 1024;
const MAX_MEDIA = 4 * 1024 * 1024 * 1024;
const MAX_LAUNCHES = 6;
const MAX_TOOL_LAUNCHES = 16;
const MAX_TOTAL_LAUNCHES = MAX_LAUNCHES + MAX_TOOL_LAUNCHES;
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const VERSION = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

const SECRET = /\b(?:authorization|proxy-authorization|cookie|set-cookie|api[_ -]?key|password|passwd|secret|(?:access|refresh|id)[_ -]?token|private[_ -]?key)\s*[:=]|\bbearer\s+\S+|\bsk-[a-z0-9_-]{8,}|\bAKIA[A-Z0-9]{16}\b/i;
const SECRET_KEY = /^(?:authorization|proxy[_ -]?authorization|cookie|set[_ -]?cookie|api[_ -]?key|password|passwd|secret|(?:access|refresh|id)[_ -]?token|private[_ -]?key|credentials?|env(?:ironment)?)$/i;
const MESSAGES = {
  invalid_path: 'المسار غير مسموح.',
  invalid_artifact: 'الملف الموجود غير صالح.',
  invalid_input: 'المدخلات غير صالحة.',
  invalid_manifest: 'قائمة الإطارات غير معتمدة.',
  read_limit: 'حجم الملف أكبر من المسموح.',
  safety_unavailable: 'ضوابط التشغيل الآمن غير متاحة.',
  launch_limit: 'وصل هذا النوع إلى حد المحاولات.',
  uncertain_running: 'لم يتأكد توقف العملية بعد.',
  authentication_refused: 'رُفض الحساب؛ توقف التشغيل.',
  output_limit: 'تجاوز الخرج الحجم المسموح؛ توقف التشغيل.',
  execution_failed: 'فشل تنفيذ العملية.',
  invalid_result: 'النتيجة لا تطابق المخطط المعتمد.',
  operation_failed: 'تعذر إكمال العملية بأمان.',
};

/*
 * All dependencies, including an optional test filesystem, are trusted
 * application capabilities, never model input. Importing creates no process,
 * directory, timer or gate. There is no default launcher or substitute gate.
 *
 * Required owner contract:
 * - acquireExclusive({runId, root, outDir}) uses the owner's existing GLOBAL
 *   concurrency-one gate, shared with every other launch path. Its idempotent
 *   lease.release() is allowed only after the supervised process tree stops.
 *   While leased, the owner protects the media tree against other writers and
 *   reparse/replacement races. readLocal/writeArtifact await this same gate.
 * - Infrastructure pins and binaries are immutable, outside the media tree.
 *   Pins identify the application actually implementing this contract.
 *   Hashing unrelated code establishes no capability.
 * - loadCheckpoint/commitCheckpoint/verifyCheckpoint use a private, durable,
 *   rollback-resistant journal. commitCheckpoint(runId, expectedRevision, state)
 *   is an atomic revision CAS, durable before returning {revision, state}.
 *   verifyCheckpoint recognizes exact previously committed envelopes.
 * - approveManifest independently approves frame extraction against mediaHash.
 *   It does not approve a model-supplied image list.
 * - createToolDisabledProfile({runId, tool}) creates no process. It returns
 *   {launch, dispose}, an enforced capability disabling ALL model tools at the
 *   actual runner/OS boundary. dispose is idempotent. Boolean declarations,
 *   prompts, guessed flags and an ordinary sandbox are not this capability.
 * - profile.launch(spec) and launchTool(spec) synchronously return
 *   {done, terminate}. They honor the executable, separate arguments,
 *   shell:false, windowsHide:true and the runner's spec.text text channel.
 *   The owner registers spec.token durably BEFORE starting any process.
 * - Output arrives through spec.onOutput('stdout'|'stderr', Buffer|string).
 *   done resolves AFTER the entire process tree and its streams stop, with
 *   {terminated:true, exitCode:integer|null, auth:'clear'|'refused'}.
 *   The owner independently recognizes authentication refusal, including output
 *   beyond this module's capture limit, and durably retains that refusal.
 *   Rejection, a PID disappearing, or unknown authentication is not proof.
 * - confirmTerminated(token) returns that proof, or null. It may prove a known
 *   reservation never launched only when no former host can later invoke it.
 *   Unknown tokens must not be presumed terminated. After host failure the owner
 *   reconciles supervision and gate ownership; it never frees a live tree.
 * - validateResult is a trusted schema validator admitting only result fields,
 *   not raw diagnostics, credentials or environment dumps.
 *
 * States and allowed transitions:
 * ready -> prepared -> uncertain -> ready|stopped.
 * prepared -> ready recovers a reservation which could not have launched.
 * uncertain -> ready|stopped requires owner termination proof.
 * Preconditions: protected paths, verified pins, shared gate, durable journal;
 * Codex also requires approved frames and an enforced disabled-tool capability.
 * Postconditions: hashes/settings/versions/IDs/count are durable before launch.
 * Invariants: history.length === launches <= 22, with at most 6 Codex and
 * 16 tool entries, including failed, interrupted and uncertain reservations.
 * Prepared attempts require free allowance but consume none until in history.
 * Only validated Codex successes enter cache; cache hits consume no allowance.
 * Uncertainty retains the gate; refusal/overflow permanently halt.
 * Authentication refusal dominates overflow and success and is never cleared.
 * Only valid owner termination proof.auth === 'refused' establishes refusal.
 * Arbitrary stdout/stderr supplies no independent authentication proof.
 * Unacknowledged launches cannot supply result data.
 * Postconditions: refusal is durable before gate release and blocks all launches.
 * Eventually: supervision proves termination, or uncertainty remains visible.
 * Finalization is serialized per ticket. Its result describes reconciliation;
 * ticket.response separately describes the invocation's success or failure.
 *
 * Trusted local-tool configuration alone may set binaryStdoutLimit, an integer
 * byte limit in [1, MAX_BINARY_STDOUT]; Codex cannot use it.
 * Ephemeral pixel states: collecting -> delivered|discarded, never resumed.
 * Preconditions: validated policy, verified pins, durable launch reservation.
 * Delivery requires acknowledged launch and clear successful termination proof.
 * Postconditions: delivered stdout is an owned Buffer; failures expose no bytes.
 * Invariants: pixels never enter checkpoints/cache/logs; stderr retains MAX_OUTPUT.
 * Eventually: deliver after proof or discard on failure; uncertainty holds the gate.
 */

function fail(code) {
  const safe = Object.hasOwn(MESSAGES, code) ? code : 'operation_failed';
  return Object.assign(new Error(MESSAGES[safe]), { code: safe });
}

function safeCode(error) {
  return error && Object.hasOwn(MESSAGES, error.code)
    ? error.code : 'operation_failed';
}

function failure(code) {
  const error = fail(code);
  return { ok: false, code: error.code, error: error.message };
}

function hash(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function object(value) {
  return value !== null && typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype;
}

function validId(value) {
  return typeof value === 'string' && ID.test(value) &&
    !['constructor', 'prototype', '__proto__'].includes(value);
}

function validVersion(value) {
  return typeof value === 'string' && VERSION.test(value);
}

function normalize(value, depth = 0) {
  if (depth > 20) throw fail('invalid_input');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    if (value.length > 1024) throw fail('invalid_input');
    return Array.from(value, entry => normalize(entry, depth + 1));
  }
  if (!object(value)) throw fail('invalid_input');
  const output = {};
  const keys = Object.keys(value).sort();
  if (keys.length > 256) throw fail('invalid_input');
  for (const key of keys) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) {
      throw fail('invalid_input');
    }
    output[key] = normalize(value[key], depth + 1);
  }
  return output;
}

function encode(value) {
  return JSON.stringify(normalize(value));
}

function credentialFree(value) {
  if (typeof value === 'string') return !SECRET.test(value);
  if (!value || typeof value !== 'object') return true;
  return Object.entries(value).every(([key, entry]) =>
    !SECRET_KEY.test(key) && credentialFree(entry));
}

function lexical(value, absolute) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f\x7f]/.test(value)) {
    throw fail('invalid_path');
  }
  const text = value.replace(/\\/g, '/');
  if (text.startsWith('//') || /[*?"<>|]/.test(text) ||
      absolute !== path.isAbsolute(value) ||
      (absolute && process.platform === 'win32' && !/^[a-z]:\//i.test(text)) ||
      (!absolute && (/^[a-z]:/i.test(text) || text.startsWith('/')))) {
    throw fail('invalid_path');
  }
  const segments = text.split('/').filter(Boolean);
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    if (absolute && index === 0 && /^[a-z]:$/i.test(segment)) continue;
    if (segment === '.' || segment === '..' || /[ .]$/.test(segment) ||
        segment.includes(':') ||
        /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(segment)) {
      throw fail('invalid_path');
    }
  }
}

function pathKey(value) {
  const normalized = path.normalize(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function inside(root, target, allowRoot = false) {
  const relative = path.relative(root, target);
  return relative === '' ? allowRoot :
    !path.isAbsolute(relative) && relative !== '..' &&
    !relative.startsWith(`..${path.sep}`);
}

function fileAccess(fs) {
  function checked(absolute, missing = false) {
    lexical(absolute, true);
    const parsed = path.parse(absolute);
    const segments = path.relative(parsed.root, absolute).split(path.sep).filter(Boolean);
    let current = parsed.root;
    const paths = [current];
    for (const segment of segments) {
      current = path.join(current, segment);
      paths.push(current);
    }
    let last;
    for (let index = 0; index < paths.length; index++) {
      const item = paths[index];
      try {
        last = fs.lstatSync(item);
      } catch (error) {
        if (missing && error.code === 'ENOENT') return null;
        throw fail('invalid_artifact');
      }
      if (last.isSymbolicLink() ||
          (index < paths.length - 1 && !last.isDirectory()) ||
          (!last.isDirectory() && (!last.isFile() || last.nlink !== 1)) ||
          pathKey(fs.realpathSync.native(item)) !== pathKey(item)) {
        throw fail('invalid_artifact');
      }
    }
    return last;
  }

  function relativePath(root, relative) {
    lexical(relative, false);
    const absolute = path.resolve(root, relative.replace(/[\\/]/g, path.sep));
    if (!inside(root, absolute)) throw fail('invalid_path');
    checked(absolute, true);
    return absolute;
  }

  function withFile(file, maximum, consume) {
    const before = checked(file);
    if (!before.isFile()) throw fail('invalid_artifact');
    if (before.size > maximum) throw fail('read_limit');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 ||
          opened.dev !== before.dev || opened.ino !== before.ino ||
          opened.size > maximum) throw fail('invalid_artifact');
      const value = consume(fd);
      const after = checked(file);
      const final = fs.fstatSync(fd);
      if (after.dev !== opened.dev || after.ino !== opened.ino ||
          final.size !== opened.size || final.mtimeMs !== opened.mtimeMs ||
          final.ctimeMs !== opened.ctimeMs || final.nlink !== 1) {
        throw fail('invalid_artifact');
      }
      return value;
    } finally {
      fs.closeSync(fd);
    }
  }

  function consumeFile(file, maximum, digestOnly) {
    return withFile(file, maximum, fd => {
      const digest = digestOnly ? crypto.createHash('sha256') : null;
      const chunks = [];
      const buffer = Buffer.alloc(Math.min(64 * 1024, maximum + 1));
      let used = 0;
      let head = Buffer.alloc(0);
      for (;;) {
        const count = fs.readSync(fd, buffer, 0,
          Math.min(buffer.length, maximum - used + 1), null);
        if (!count) break;
        used += count;
        if (used > maximum) throw fail('read_limit');
        const bytes = buffer.subarray(0, count);
        if (digest) {
          digest.update(bytes);
          if (head.length < 16) {
            head = Buffer.concat([head, bytes.subarray(0, 16 - head.length)]);
          }
        } else chunks.push(Buffer.from(bytes));
      }
      return digest
        ? { sha256: digest.digest('hex'), head }
        : Buffer.concat(chunks, used);
    });
  }

  return {
    checked, relativePath,
    readFile: (file, maximum) => consumeFile(file, maximum, false),
    digestFile: (file, maximum) => consumeFile(file, maximum, true),
  };
}

function emptyState() {
  return {
    format: 1, launches: 0, phase: 'ready', halted: null,
    pending: null, history: [], cache: {},
  };
}

function proofValid(proof) {
  return proof?.terminated === true &&
    ['clear', 'refused'].includes(proof.auth) &&
    (proof.exitCode === null || Number.isSafeInteger(proof.exitCode));
}

function launchesOfKind(state, kind) {
  return state.history.filter(attempt => attempt.kind === kind).length;
}

function validateState(value) {
  const state = normalize(value);
  if (!object(state) || state.format !== 1 ||
      !Number.isInteger(state.launches) || state.launches < 0 ||
      state.launches > MAX_TOTAL_LAUNCHES ||
      !['ready', 'prepared', 'uncertain', 'stopped'].includes(state.phase) ||
      ![null, 'authentication_refused', 'output_limit'].includes(state.halted) ||
      !Array.isArray(state.history) || state.history.length !== state.launches ||
      !object(state.cache) || Object.keys(state.cache).length > MAX_LAUNCHES ||
      (state.pending === null) !== ['ready', 'stopped'].includes(state.phase) ||
      (state.phase === 'stopped') !== (state.halted !== null && state.pending === null) ||
      (['ready', 'prepared'].includes(state.phase) && state.halted !== null) ||
      !credentialFree(state)) {
    throw fail('invalid_artifact');
  }
  const attemptValid = attempt =>
    object(attempt) && validId(attempt.id) && HASH.test(attempt.token || '') &&
    HASH.test(attempt.key || '') && ['codex', 'tool'].includes(attempt.kind) &&
    Number.isInteger(attempt.launch) && attempt.launch >= 1 &&
    attempt.launch <= MAX_TOTAL_LAUNCHES && object(attempt.inputs) &&
    HASH.test(attempt.inputs.toolHash || '') &&
    HASH.test(attempt.inputs.promptHash || '') &&
    object(attempt.inputs.settings) && object(attempt.inputs.versions) &&
    validVersion(attempt.inputs.versions.prompt) &&
    validVersion(attempt.inputs.versions.schema) &&
    validVersion(attempt.inputs.versions.tool) &&
    attempt.key === hash(encode(attempt.inputs));

  const tokens = new Set();
  for (let index = 0; index < state.history.length; index++) {
    const attempt = state.history[index];
    if (!attemptValid(attempt) || attempt.launch !== index + 1 ||
        tokens.has(attempt.token) ||
        !['uncertain', 'success', 'failed', 'interrupted',
          'authentication_refused', 'output_limit'].includes(attempt.outcome) ||
        (attempt.outcome === 'uncertain' &&
         (state.phase !== 'uncertain' || index !== state.history.length - 1))) {
      throw fail('invalid_artifact');
    }
    tokens.add(attempt.token);
  }
  if (launchesOfKind(state, 'codex') > MAX_LAUNCHES ||
      launchesOfKind(state, 'tool') > MAX_TOOL_LAUNCHES) {
    throw fail('invalid_artifact');
  }
  if (state.pending !== null) {
    if (!attemptValid(state.pending) ||
        state.pending.launch !== state.launches + (state.phase === 'prepared' ? 1 : 0)) {
      throw fail('invalid_artifact');
    }
    if (state.phase === 'prepared' &&
        (tokens.has(state.pending.token) ||
         launchesOfKind(state, state.pending.kind) >=
           (state.pending.kind === 'codex' ? MAX_LAUNCHES : MAX_TOOL_LAUNCHES))) {
      throw fail('invalid_artifact');
    }
    if (state.phase === 'uncertain') {
      const last = state.history.at(-1);
      if (last?.outcome !== 'uncertain') throw fail('invalid_artifact');
      const { outcome, ...attempt } = last;
      if (encode(attempt) !== encode(state.pending)) throw fail('invalid_artifact');
    }
  }
  for (const [id, entry] of Object.entries(state.cache)) {
    if (!validId(id) || !object(entry) || !HASH.test(entry.key || '') ||
        entry.hash !== hash(encode(entry.value)) || entry.value?.ok !== true ||
        Buffer.byteLength(encode(entry.value)) > MAX_OUTPUT ||
        !state.history.some(attempt =>
          attempt.kind === 'codex' && attempt.id === id &&
          attempt.key === entry.key && attempt.outcome === 'success')) {
      throw fail('invalid_artifact');
    }
  }
  return state;
}

function openRun(config = {}, deps = {}) {
  try {
    const fs = deps.fs ?? nodeFs;
    const { checked, relativePath, readFile, digestFile } = fileAccess(fs);
    lexical(config.mp4Path, true);
    lexical(config.outDir, true);
    if (path.extname(config.mp4Path).toLowerCase() !== '.mp4' ||
        !checked(config.mp4Path).isFile()) throw fail('invalid_path');

    const mp4 = fs.realpathSync.native(config.mp4Path);
    const root = fs.realpathSync.native(path.dirname(mp4));
    const filmDir = config.filmDir ?? root;
    lexical(filmDir, true);
    if (!inside(root, filmDir, true) || !checked(filmDir).isDirectory() ||
        !inside(root, config.outDir)) throw fail('invalid_path');
    const outputStat = checked(config.outDir, true);
    if (outputStat && !outputStat.isDirectory()) throw fail('invalid_artifact');

    const outDir = path.resolve(config.outDir);
    const privateDir = path.join(outDir, '.watch');
    const statePath = path.join(privateDir, 'state.json');
    const runId = hash(encode({ mp4: pathKey(mp4), outDir: pathKey(outDir) }));
    const owner = deps.owner;
    const setTimer = deps.setTimer || setTimeout;
    const clearTimer = deps.clearTimer || clearTimeout;
    const settings = normalize(config.settings ?? {});
    const versions = normalize(config.versions ?? {});
    const pins = Array.isArray(config.infrastructurePins)
      ? config.infrastructurePins.map(entry => ({ ...entry })) : [];
    const tools = {};
    for (const [name, entry] of Object.entries(config.tools || {})) {
      if (!validId(name) || !object(entry)) throw fail('invalid_input');
      const copy = { ...entry };
      if (Object.hasOwn(copy, 'binaryStdoutLimit') &&
          (name === 'codex' || !Number.isSafeInteger(copy.binaryStdoutLimit) ||
           copy.binaryStdoutLimit < 1 || copy.binaryStdoutLimit > MAX_BINARY_STDOUT)) {
        throw fail('invalid_input');
      }
      tools[name] = copy;
    }
    const validateResult = config.validateResult;
    if (!object(settings) || !object(versions) || !credentialFree(settings) ||
        Buffer.byteLength(encode(settings)) > 8192 ||
        !validVersion(versions.prompt) || !validVersion(versions.schema) ||
        !credentialFree(versions) || typeof validateResult !== 'function') {
      throw fail('invalid_input');
    }
    let held = null;

    function directories(target) {
      if (!inside(root, target, true)) throw fail('invalid_path');
      checked(root);
      let current = root;
      for (const segment of path.relative(root, target).split(path.sep).filter(Boolean)) {
        current = path.join(current, segment);
        const stat = checked(current, true);
        if (!stat) {
          fs.mkdirSync(current, { mode: 0o700 });
          if (!checked(current).isDirectory()) throw fail('invalid_artifact');
        } else if (!stat.isDirectory()) throw fail('invalid_artifact');
      }
    }

    function atomic(file, data, maximum = MAX_LOCAL) {
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
      if (bytes.length > maximum) throw fail('read_limit');
      if (!inside(outDir, file)) throw fail('invalid_path');
      directories(path.dirname(file));
      const existing = checked(file, true);
      if (existing && (!existing.isFile() || existing.size > maximum)) {
        throw fail('invalid_artifact');
      }
      const temporary = path.join(path.dirname(file),
        `.watch-tmp-${crypto.randomBytes(16).toString('hex')}`);
      let fd;
      try {
        fd = fs.openSync(temporary, 'wx', 0o600);
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        deps.onAtomic?.({ stage: 'beforeRename', file });
        checked(path.dirname(file));
        const current = checked(file, true);
        if (current && (!current.isFile() || current.size > maximum)) {
          throw fail('invalid_artifact');
        }
        checked(temporary);
        fs.renameSync(temporary, file);
        checked(file);
        deps.onAtomic?.({ stage: 'afterRename', file });
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
        try {
          fs.unlinkSync(temporary);
        } catch (error) {
          if (error.code !== 'ENOENT') throw fail('operation_failed');
        }
      }
    }

    function pin(entry) {
      try {
        if (!entry || !HASH.test(entry.sha256 || '')) throw fail('safety_unavailable');
        lexical(entry.path, true);
        if (inside(root, entry.path, true) ||
            digestFile(entry.path, MAX_PIN).sha256 !== entry.sha256) {
          throw fail('safety_unavailable');
        }
        return entry;
      } catch {
        throw fail('safety_unavailable');
      }
    }

    function infrastructure() {
      if (!pins.length ||
          !['acquireExclusive', 'loadCheckpoint', 'commitCheckpoint',
            'verifyCheckpoint', 'approveManifest', 'createToolDisabledProfile',
            'confirmTerminated'].every(name => typeof owner?.[name] === 'function')) {
        throw fail('safety_unavailable');
      }
      for (const entry of pins) pin(entry);
    }

    function tool(name) {
      if (!Object.hasOwn(tools, name)) throw fail('invalid_input');
      const entry = pin(tools[name]);
      if (!validVersion(entry.version) ||
          (process.platform === 'win32' &&
           path.extname(entry.path).toLowerCase() !== '.exe')) {
        throw fail('safety_unavailable');
      }
      return entry;
    }

    async function load() {
      const localStat = checked(statePath, true);
      let local = null;
      if (localStat) {
        try {
          if (!localStat.isFile()) throw fail('invalid_artifact');
          local = JSON.parse(readFile(statePath, MAX_STATE).toString('utf8'));
          if (!object(local) || !Number.isSafeInteger(local.revision) ||
              local.revision < 1) throw fail('invalid_artifact');
          validateState(local.state);
          if (!await owner.verifyCheckpoint(runId, local)) throw fail('invalid_artifact');
        } catch {
          throw fail('invalid_artifact');
        }
      }
      const envelope = await owner.loadCheckpoint(runId);
      if (envelope === null) {
        if (local) throw fail('invalid_artifact');
        return { revision: 0, state: emptyState() };
      }
      if (!object(envelope) || !Number.isSafeInteger(envelope.revision) ||
          envelope.revision < 1 || (local && local.revision > envelope.revision)) {
        throw fail('invalid_artifact');
      }
      return { revision: envelope.revision, state: validateState(envelope.state) };
    }

    async function persist(record) {
      const state = validateState(record.state);
      const envelope = await owner.commitCheckpoint(runId, record.revision, state);
      if (envelope?.revision !== record.revision + 1 ||
          encode(envelope.state) !== encode(state)) throw fail('safety_unavailable');
      record.revision = envelope.revision;
      record.state = state;
      atomic(statePath, encode(envelope), MAX_STATE);
      deps.onCheckpoint?.(normalize(state));
    }

    function enqueue(ticket, action) {
      const next = (ticket.queue || Promise.resolve()).then(action);
      ticket.queue = next.catch(() => {});
      return next;
    }

    async function close(ticket) {
      if (ticket.released) return;
      if (ticket.dispose) {
        await ticket.dispose();
        ticket.dispose = null;
      }
      await ticket.lease.release();
      ticket.released = true;
      if (held === ticket) held = null;
    }

    async function gated(action) {
      let ticket;
      let value;
      let problem;
      try {
        infrastructure();
        const lease = await owner.acquireExclusive({ runId, root, outDir });
        if (typeof lease?.release !== 'function') throw fail('safety_unavailable');
        ticket = { lease, retained: false, released: false, dispose: null, finish: null };
        held = ticket;
        checked(mp4);
        checked(filmDir);
        checked(outDir, true);
        value = await action(ticket);
      } catch (error) {
        problem = fail(safeCode(error));
      }
      if (ticket && !ticket.retained) {
        try {
          await close(ticket);
        } catch {
          ticket.retained = true;
          ticket.finish ||= () => enqueue(ticket, async () => {
            await close(ticket);
            return { ok: true };
          });
          problem = fail('operation_failed');
        }
      }
      if (problem) throw problem;
      return value;
    }

    async function manifest() {
      const media = digestFile(mp4, MAX_MEDIA);
      if (media.head.subarray(4, 8).toString('ascii') !== 'ftyp') {
        throw fail('invalid_artifact');
      }
      const approved = normalize(await owner.approveManifest({
        runId, mp4Path: mp4, filmDir, mediaHash: media.sha256,
      }));
      if (!object(approved) || !Array.isArray(approved.images) ||
          !approved.images.length || approved.images.length > 256) {
        throw fail('invalid_manifest');
      }
      const entries = new Map();
      for (const image of approved.images) {
        if (!object(image)) throw fail('invalid_manifest');
        const absolute = relativePath(filmDir, image.path);
        const key = pathKey(absolute);
        if (entries.has(key) || !HASH.test(image.sha256 || '') ||
            image.mediaHash !== media.sha256 ||
            !Number.isSafeInteger(image.frame) || image.frame < 0) {
          throw fail('invalid_manifest');
        }
        const content = digestFile(absolute, MAX_LOCAL);
        const extension = path.extname(absolute).toLowerCase();
        const png = extension === '.png' &&
          content.head.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
        const jpeg = ['.jpg', '.jpeg'].includes(extension) &&
          content.head.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
        const webp = extension === '.webp' &&
          content.head.subarray(0, 4).toString('ascii') === 'RIFF' &&
          content.head.subarray(8, 12).toString('ascii') === 'WEBP';
        if ((!png && !jpeg && !webp) || content.sha256 !== image.sha256) {
          throw fail('invalid_manifest');
        }
        entries.set(key, { ...image, absolute });
      }
      return { mediaHash: media.sha256, manifestHash: hash(encode(approved)), entries };
    }

    /*
     * Generation states: absent, staged, published, invalid.
     * Transitions: absent -> staged -> published; invalid current lists block.
     * Preconditions: owner gate, independently approved and verified manifest,
     * validated selection and protected paths.
     * Postcondition: publication contains exactly the ordered approved paths.
     * Invariants: identity includes the verified manifest and ordered selected
     * image identities, including their exact absolute paths. Published lists
     * are verified without rewriting; previous generations remain untouched.
     * Invalid current lists block cache hits and launches. Before rename a
     * crash leaves the destination absent; after rename it leaves a complete
     * list. Temporary files are never consumed as published lists.
     * Eventually: retry verifies the current list or atomically publishes it.
     */
    function imageList(batch, approved) {
      const selected = [];
      const seen = new Set();
      for (const relative of batch.images) {
        const absolute = relativePath(filmDir, relative);
        const key = pathKey(absolute);
        const image = approved.entries.get(key);
        if (!image || seen.has(key)) throw fail('invalid_manifest');
        seen.add(key);
        selected.push(image);
      }
      const generation = hash(encode({
        mediaHash: approved.mediaHash, manifestHash: approved.manifestHash,
        images: selected.map(({ absolute, sha256, frame }) => ({
          path: absolute, sha256, frame,
        })),
      }));
      const file = path.join(privateDir, 'batches', batch.id,
        'generations', generation, 'images.txt');
      const expected = Buffer.from(
        selected.map(image => image.absolute).join('\n') + '\n', 'utf8',
      );
      if (checked(file, true)) {
        const bytes = readFile(file, MAX_OUTPUT);
        const text = bytes.toString('utf8');
        if (!Buffer.from(text, 'utf8').equals(bytes)) {
          throw fail('invalid_artifact');
        }
        const lines = text.split('\n');
        if (lines.pop() !== '' || !lines.length || lines.length > 32) {
          throw fail('invalid_artifact');
        }
        const unique = new Set();
        for (const line of lines) {
          lexical(line, true);
          const key = pathKey(line);
          if (!inside(filmDir, line) || !approved.entries.has(key) || unique.has(key)) {
            throw fail('invalid_artifact');
          }
          unique.add(key);
          if (!checked(line).isFile()) throw fail('invalid_artifact');
        }
        if (!bytes.equals(expected)) throw fail('invalid_artifact');
      } else atomic(file, expected, MAX_OUTPUT);
      return { file, selected };
    }

    function finishState(record, attempt, proof, live) {
      const reason = proof.auth === 'refused'
        ? 'authentication_refused'
        : record.state.halted || live?.reason;
      const halted = ['authentication_refused', 'output_limit'].includes(reason)
        ? reason : null;
      let response;
      let outcome = 'interrupted';
      let cache = record.state.cache;
      if (halted) {
        response = failure(halted);
        outcome = halted;
      } else if (!live || !live.acknowledged) {
        response = { ok: true };
      } else if (reason === 'timeout' || proof.exitCode !== 0 || live.discarded) {
        response = failure('execution_failed');
        outcome = 'failed';
      } else {
        outcome = 'failed';
        try {
          const bytes = Buffer.concat(live.stdout);
          if (live.binaryStdoutLimit !== null) {
            response = { ok: true, stdout: bytes };
          } else {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            if (attempt.kind === 'tool') {
              const stderr = new TextDecoder('utf-8', { fatal: true })
                .decode(Buffer.concat(live.stderr));
              if (!credentialFree(text) || !credentialFree(stderr)) {
                throw fail('invalid_result');
              }
              response = { ok: true, stdout: text, stderr };
            } else {
              const value = normalize(JSON.parse(text));
              if (value?.ok !== true || !credentialFree(value) ||
                  validateResult(normalize(value)) !== true ||
                  Buffer.byteLength(encode(value)) > MAX_OUTPUT) {
                throw fail('invalid_result');
              }
              cache = {
                ...cache,
                [attempt.id]: { key: attempt.key, value, hash: hash(encode(value)) },
              };
              response = { ok: true, cached: false, value };
            }
          }
          outcome = 'success';
        } catch {
          response = failure('invalid_result');
        }
      }
      if (live && live.binaryStdoutLimit !== null) live.stdout = [];
      if (live?.stderr) live.stderr = [];
      record.state = {
        ...record.state, halted, phase: halted ? 'stopped' : 'ready',
        pending: null, cache,
        history: record.state.history.map(entry => entry.token === attempt.token
          ? { ...entry, outcome } : entry),
      };
      return response;
    }

    function attachFinalizer(ticket, attempt, live) {
      ticket.finish = suppliedProof => enqueue(ticket, async () => {
        if (ticket.released) return ticket.finalized || { ok: true };
        const record = await load();
        if (record.state.phase === 'prepared' &&
            record.state.pending.token === attempt.token) {
          record.state = { ...record.state, phase: 'ready', pending: null };
          ticket.response = { ok: true };
        } else if (record.state.phase === 'uncertain' &&
                   record.state.pending.token === attempt.token) {
          const proof = suppliedProof === undefined
            ? await owner.confirmTerminated(attempt.token) : suppliedProof;
          if (!proofValid(proof)) return failure('uncertain_running');
          ticket.response = finishState(record, attempt, proof, live);
        } else {
          const completed = record.state.history.find(entry =>
            entry.token === attempt.token && entry.outcome !== 'uncertain');
          if (!completed) throw fail('invalid_artifact');
          ticket.response ||= record.state.halted
            ? failure(record.state.halted) : { ok: true };
        }
        // A lost commit reply or failed local rename must not reduce counters.
        await persist(record);
        const finalized = terminal(record.state) || { ok: true };
        await close(ticket);
        ticket.finalized = finalized;
        return finalized;
      });
    }

    async function readyRecord(ticket) {
      const record = await load();
      if (record.state.phase === 'prepared') {
        record.state = { ...record.state, phase: 'ready', pending: null };
        await persist(record);
      }
      if (record.state.phase === 'uncertain') {
        const attempt = record.state.pending;
        ticket.retained = true;
        try {
          const proof = await owner.confirmTerminated(attempt.token);
          if (!proofValid(proof)) {
            attachFinalizer(ticket, attempt, null);
            return record;
          }
          finishState(record, attempt, proof, null);
          await persist(record);
          ticket.retained = false;
        } catch (error) {
          attachFinalizer(ticket, attempt, null);
          throw error;
        }
      }
      return record;
    }

    function terminal(state) {
      if (state.halted) return failure(state.halted);
      return state.phase === 'uncertain' ? failure('uncertain_running') : null;
    }

    async function execute(record, ticket, request, launcher) {
      const attempt = {
        id: request.id, kind: request.kind,
        token: crypto.randomBytes(32).toString('hex'),
        key: hash(encode(request.inputs)), inputs: request.inputs,
        launch: record.state.launches + 1,
      };
      record.state = { ...record.state, phase: 'prepared', pending: attempt };
      await persist(record);
      ticket.retained = true;
      record.state = {
        ...record.state, phase: 'uncertain', launches: attempt.launch,
        history: [...record.state.history, { ...attempt, outcome: 'uncertain' }],
      };
      try {
        await persist(record);
      } catch (error) {
        attachFinalizer(ticket, attempt, null);
        throw error;
      }

      const binaryStdoutLimit = request.kind === 'tool'
        ? request.tool.binaryStdoutLimit ?? null : null;
      const live = {
        reason: null, stdout: [], acknowledged: false,
        stderr: request.kind === 'tool' && binaryStdoutLimit === null ? [] : null,
        binaryStdoutLimit, discarded: false,
      };
      let used = 0;
      let stdoutUsed = 0;
      let stderrUsed = 0;
      function discardBinaryOutput() {
        if (binaryStdoutLimit !== null) {
          live.stdout = [];
          live.discarded = true;
          ticket.response = undefined;
        }
      }
      let interrupt;
      const interrupted = new Promise(resolve => { interrupt = resolve; });
      const onOutput = (stream, chunk) => {
        if (!['stdout', 'stderr'].includes(stream) ||
            (!Buffer.isBuffer(chunk) && typeof chunk !== 'string')) {
          live.reason ||= 'output_limit';
          discardBinaryOutput();
          interrupt();
          return;
        }
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
        if (binaryStdoutLimit === null) {
          used = Math.min(MAX_OUTPUT + 1, used + bytes.length);
          if (used > MAX_OUTPUT) live.reason = 'output_limit';
        } else if (stream === 'stdout') {
          stdoutUsed = Math.min(binaryStdoutLimit + 1, stdoutUsed + bytes.length);
          if (stdoutUsed > binaryStdoutLimit) live.reason = 'output_limit';
        } else {
          stderrUsed = Math.min(MAX_OUTPUT + 1, stderrUsed + bytes.length);
          if (stderrUsed > MAX_OUTPUT) live.reason = 'output_limit';
        }
        if (live.reason) {
          discardBinaryOutput();
          interrupt();
        } else if (bytes.length && !live.discarded &&
                   (stream === 'stdout' || live.stderr !== null)) {
          live[stream].push(Buffer.from(bytes));
        }
      };

      let handle;
      try {
        pin(request.tool);
        handle = launcher({
          token: attempt.token, runId, batchId: request.id,
          executable: request.tool.path, args: [...request.args],
          options: {
            cwd: filmDir, shell: false, windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          },
          text: request.prompt, settings: normalize(request.inputs.settings),
          imagesFile: request.imagesFile || null, onOutput,
        });
        if (!handle || typeof handle.terminate !== 'function' ||
            typeof handle.done?.then !== 'function') throw fail('safety_unavailable');
        live.acknowledged = true;
      } catch {
        discardBinaryOutput();
        attachFinalizer(ticket, attempt, live);
        // A throw can follow a successful launch; only owner proof releases it.
        return failure('uncertain_running');
      }

      attachFinalizer(ticket, attempt, live);
      const completion = Promise.resolve(handle.done).then(
        proof => ({ proof }), () => ({ proof: null }),
      );
      let timer;
      let terminationRequested = false;
      function terminate() {
        if (terminationRequested) return;
        terminationRequested = true;
        try {
          const requested = handle.terminate();
          if (requested?.catch) requested.catch(() => {});
        } catch {
          // Failed termination supplies no proof; the gate remains retained.
        }
      }
      function observeCompletion() {
        completion.then(({ proof }) => ticket.finish(proof)).catch(() => {
          // Failed persistence/disposal retains the ticket for reconciliation.
        });
      }

      try {
        timer = setTimer(() => {
          live.reason ||= 'timeout';
          interrupt();
        }, request.timeoutMs);
        const first = await Promise.race([
          completion.then(value => ({ completed: true, ...value })),
          interrupted.then(() => ({ completed: false })),
        ]);
        if (first.completed && proofValid(first.proof)) {
          const finalized = await ticket.finish(first.proof);
          const response = finalized.ok ? ticket.response : finalized;
          if (binaryStdoutLimit !== null) ticket.response = undefined;
          return response;
        }
        discardBinaryOutput();
        terminate();
        await enqueue(ticket, async () => {
          if (ticket.released || live.reason !== 'output_limit') return;
          const current = await load();
          if (current.state.phase !== 'uncertain' ||
              current.state.pending.token !== attempt.token) return;
          current.state = {
            ...current.state,
            halted: current.state.halted === 'authentication_refused'
              ? current.state.halted : live.reason,
          };
          await persist(current);
        });
        observeCompletion();
        return failure(live.reason === 'output_limit'
          ? 'output_limit' : 'uncertain_running');
      } catch (error) {
        discardBinaryOutput();
        terminate();
        observeCompletion();
        throw error;
      } finally {
        if (timer !== undefined) clearTimer(timer);
      }
    }

    function inputVersions(executable) {
      return { ...versions, runtime: 'watch-runtime-1', tool: executable.version };
    }

    function infrastructureHashes() {
      return pins.map(entry => entry.sha256);
    }

    async function runBatch(batch) {
      try {
        if (!object(batch) || !validId(batch.id) || typeof batch.prompt !== 'string' ||
            Buffer.byteLength(batch.prompt) > MAX_OUTPUT ||
            !Array.isArray(batch.images) || !batch.images.length ||
            batch.images.length > 32 ||
            Object.keys(batch).some(key =>
              !['id', 'prompt', 'images', 'settings', 'timeoutMs'].includes(key))) {
          throw fail('invalid_input');
        }
        const request = {
          id: batch.id, prompt: batch.prompt, images: Array.from(batch.images),
          settings: normalize(batch.settings ?? {}),
          timeoutMs: batch.timeoutMs ?? 25 * 60 * 1000,
        };
        if (!object(request.settings) || !credentialFree(request.settings) ||
            Buffer.byteLength(encode(request.settings)) > 8192 ||
            !Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1 ||
            request.timeoutMs > 25 * 60 * 1000) throw fail('invalid_input');

        return await gated(async ticket => {
          const record = await readyRecord(ticket);
          const blocked = terminal(record.state);
          if (blocked) return blocked;
          const executable = tool('codex');
          const approved = await manifest();
          const images = imageList(request, approved);
          const inputs = {
            mediaHash: approved.mediaHash, manifestHash: approved.manifestHash,
            infrastructureHashes: infrastructureHashes(),
            toolHash: executable.sha256, promptHash: hash(request.prompt),
            settings: { run: settings, batch: request.settings },
            versions: inputVersions(executable),
            images: images.selected.map(({ path: imagePath, sha256, frame }) => ({
              path: imagePath, sha256, frame,
            })),
          };
          const key = hash(encode(inputs));
          const cached = record.state.cache[request.id];
          if (cached?.key === key) {
            try {
              if (validateResult(normalize(cached.value)) === true) {
                return { ok: true, cached: true, value: normalize(cached.value) };
              }
            } catch {
              // A stale or newly rejected value requires a fresh launch.
            }
          }
          if (launchesOfKind(record.state, 'codex') >= MAX_LAUNCHES) {
            return failure('launch_limit');
          }

          let profile;
          try {
            profile = await owner.createToolDisabledProfile({ runId, tool: { ...executable } });
            if (typeof profile?.dispose === 'function') {
              ticket.dispose = () => profile.dispose();
            }
            if (typeof profile?.launch !== 'function' ||
                typeof profile?.dispose !== 'function') throw fail('safety_unavailable');
          } catch {
            throw fail('safety_unavailable');
          }
          const args = ['exec'];
          for (const image of images.selected) args.push('-i', image.absolute);
          args.push('-');
          return execute(record, ticket, {
            ...request, kind: 'codex', inputs, tool: executable,
            args, imagesFile: images.file,
          }, spec => profile.launch(spec));
        });
      } catch (error) {
        return failure(safeCode(error));
      }
    }

    async function runTool(name, args, options = {}) {
      try {
        if (!validId(name) || name === 'codex' || !Array.isArray(args) ||
            args.length > 128 || !object(options) ||
            Object.keys(options).some(key => key !== 'timeoutMs')) {
          throw fail('invalid_input');
        }
        const argumentsCopy = Array.from(args);
        if (argumentsCopy.some(arg => typeof arg !== 'string' ||
            Buffer.byteLength(arg) > 8192 || /[\x00\r\n]/.test(arg))) {
          throw fail('invalid_input');
        }
        const timeoutMs = options.timeoutMs ?? 60 * 1000;
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 ||
            timeoutMs > 25 * 60 * 1000) throw fail('invalid_input');

        return await gated(async ticket => {
          const record = await readyRecord(ticket);
          const blocked = terminal(record.state);
          if (blocked) return blocked;
          const executable = tool(name);
          if (typeof executable.validateArgs !== 'function' ||
              executable.validateArgs([...argumentsCopy]) !== true) {
            throw fail('invalid_input');
          }
          if (typeof owner.launchTool !== 'function') throw fail('safety_unavailable');
          if (launchesOfKind(record.state, 'tool') >= MAX_TOOL_LAUNCHES) {
            return failure('launch_limit');
          }
          const inputs = {
            toolName: name, toolHash: executable.sha256,
            ...(Object.hasOwn(executable, 'binaryStdoutLimit')
              ? { binaryStdoutLimit: executable.binaryStdoutLimit } : {}),
            infrastructureHashes: infrastructureHashes(),
            mediaHash: digestFile(mp4, MAX_MEDIA).sha256,
            promptHash: hash(''), argsHash: hash(encode(argumentsCopy)),
            settings: { run: settings, batch: {} },
            versions: inputVersions(executable),
          };
          return execute(record, ticket, {
            id: `tool-${record.state.launches + 1}`, kind: 'tool', inputs,
            tool: executable, args: argumentsCopy, prompt: '', timeoutMs,
          }, spec => owner.launchTool(spec));
        });
      } catch (error) {
        return failure(safeCode(error));
      }
    }

    async function reconcile() {
      try {
        infrastructure();
        const ticket = held;
        if (ticket) {
          return ticket.finish
            ? await ticket.finish()
            : failure('uncertain_running');
        }
        return await gated(async ticket => {
          const record = await readyRecord(ticket);
          return terminal(record.state) || { ok: true };
        });
      } catch (error) {
        return failure(safeCode(error));
      }
    }

    return {
      root,
      async snapshot() {
        try {
          infrastructure();
          return normalize((await load()).state);
        } catch (error) {
          throw fail(safeCode(error));
        }
      },
      async readLocal(relative, maximum = MAX_OUTPUT) {
        try {
          lexical(relative, false);
          if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > MAX_LOCAL) {
            throw fail('invalid_input');
          }
          return await gated(() => readFile(relativePath(root, relative), maximum));
        } catch (error) {
          throw fail(safeCode(error));
        }
      },
      async writeArtifact(relative, data) {
        try {
          lexical(relative, false);
          const file = relativePath(outDir, relative);
          if (inside(privateDir, file, true)) throw fail('invalid_path');
          if (!Buffer.isBuffer(data) && typeof data !== 'string') {
            throw fail('invalid_input');
          }
          const bytes = Buffer.isBuffer(data) ? Buffer.from(data) : data;
          return await gated(() => atomic(file, bytes));
        } catch (error) {
          throw fail(safeCode(error));
        }
      },
      runBatch, runTool, reconcile,
    };
  } catch (error) {
    throw fail(safeCode(error));
  }
}

module.exports = { openRun, MAX_OUTPUT, MAX_LAUNCHES };

