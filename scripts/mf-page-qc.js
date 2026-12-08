#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { intervals, rational, resolutionProfiles } = require('./film-gate');

const FPS = 30;
const FRAME_SECONDS = 1 / FPS;
// Container rounding may slightly shift avg_frame_rate.
const AVG_FRAME_RATE_TOLERANCE = 0.01;
const DEFAULT_FREEZE_WARNING_SECONDS = 2;
const TOOL_TIMEOUT_MS = 240000;
const MAX_BUFFER = 128 * 1024 * 1024;
const THRESHOLDS = Object.freeze({
  width: { expected: 1080, accepted: [1080, 2160], units: 'pixels' },
  height: { expected: 1920, accepted: [1920, 3840], units: 'pixels' },
  resolutionProfiles: { allowed: resolutionProfiles, pairingRequired: true, units: 'pixels' },
  avgFrameRate: { expected: '30/1', tolerance: AVG_FRAME_RATE_TOLERANCE, units: 'frames/second' },
  rFrameRate: { expected: '30/1', units: 'frames/second' },
  frameCount: { expected: 'round(videoDurationSeconds * 30)', units: 'frames' },
  durationTolerance: { maximum: FRAME_SECONDS, units: 'seconds (one frame at 30 fps)' },
  freezedetect: { noise: '-50dB', minimumIntervalSeconds: 0.5, units: 'dB and seconds' },
  freezeWarningSeconds: { default: DEFAULT_FREEZE_WARNING_SECONDS, units: 'seconds; warning only' },
  scdet: { threshold: 10, units: 'scene score (percent); review signal only' },
  frameDifference: { metric: 'mean YDIF', units: 'luma levels (0..255) per decoded frame; mean per second', firstFrame: 'includes the startup zero sample' },
  timestamps: { origin: 'first decoded video frame (setpts=PTS-STARTPTS)', units: 'seconds' }
});

function parseArgs(argv) {
  let file, jsonPath, freezeWarningSeconds = DEFAULT_FREEZE_WARNING_SECONDS;
  const seen = new Set();
  const usage = 'Usage: node scripts/mf-page-qc.js <video.mp4> [--json out.json] [--freeze-warning-seconds seconds]';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json' || argv[i] === '--freeze-warning-seconds') {
      const option = argv[i];
      if (seen.has(option) || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(usage);
      seen.add(option);
      const value = argv[++i];
      if (option === '--json') jsonPath = value;
      else {
        freezeWarningSeconds = Number(value);
        if (!value.trim() || !Number.isFinite(freezeWarningSeconds) || freezeWarningSeconds < 0) throw new Error('Invalid --freeze-warning-seconds');
      }
    } else if (!file && !argv[i].startsWith('-')) file = argv[i];
    else throw new Error(usage);
  }
  if (!file) throw new Error(usage);
  return { file, jsonPath, freezeWarningSeconds };
}

function run(tool, args, env = process.env) {
  const result = spawnSync(tool, args, {
    encoding: 'utf8', shell: false, windowsHide: true,
    timeout: TOOL_TIMEOUT_MS, maxBuffer: MAX_BUFFER, env
  });
  if (result.error) throw new Error(`${tool}: ${result.error.message}`);
  if (result.status !== 0) {
    const tail = String(result.stderr || '').trim().split(/\r?\n/).slice(-5).join(' ');
    throw new Error(`${tool} exited ${result.status}: ${tail || result.signal || 'unknown error'}`);
  }
  return { stdout: String(result.stdout || ''), stderr: String(result.stderr || '') };
}

const FRAME_METRIC_FIELDS = [
  ['pts', /\bpts_time:/gi, /\bpts_time:\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)(?=\s|$)/i],
  ['ydif', /lavfi\.signalstats\.YDIF\s*[=:]/gi, /lavfi\.signalstats\.YDIF\s*[=:]\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)(?=\s|$)/i],
  ['score', /lavfi\.scd\.score\s*[=:]/gi, /lavfi\.scd\.score\s*[=:]\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)(?=\s|$)/i],
  ['sceneTime', /lavfi\.scd\.time\s*[=:]/gi, /lavfi\.scd\.time\s*[=:]\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)(?=\s|$)/i]
];

function parseFrameRecords(log) {
  const records = [];
  let current = null;
  let seen = null;
  for (const line of String(log).split(/\r?\n/)) {
    if (/^\s*\[[^\]]+\]\s/.test(line)) continue;
    if (/^frame\s*:/i.test(line)) {
      const frames = line.match(/\bframe\s*:/gi);
      const frame = frames?.length === 1 ? line.match(/^frame:\s*(\d+)(?=\s|$)/) : null;
      current = { frameIndex: frame ? Number(frame[1]) : NaN, pts: NaN, ydif: NaN, score: NaN, sceneTime: NaN };
      seen = { pts: false, ydif: false, score: false, sceneTime: false };
      records.push(current);
    }
    if (!current) continue;
    for (const [key, keyRe, valRe] of FRAME_METRIC_FIELDS) {
      const keys = line.match(keyRe);
      if (!keys) continue;
      const match = keys.length === 1 && !seen[key] ? line.match(valRe) : null;
      current[key] = match ? Number(match[1]) : NaN;
      seen[key] = true;
    }
  }
  return records;
}

function frameDifferencesPerSecond(records, duration) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Cannot determine video duration for frame differences');
  if (!records.length) throw new Error('Missing frame-difference samples');
  // ffprobe durations are decimal-rounded; do not invent a tail second without a frame.
  const seconds = Math.min(Math.ceil(duration), Math.floor(records[records.length - 1].pts) + 1);
  const bins = Array.from({ length: seconds }, (_, second) => ({
    second, start: second, end: Math.min(second + 1, duration), samples: []
  }));
  for (const record of records) {
    if (!Number.isFinite(record.pts) || !Number.isFinite(record.ydif) || record.pts < 0 || record.pts >= duration) continue;
    bins[Math.floor(record.pts)]?.samples.push(record.ydif);
  }
  return bins.map(bin => {
    if (!bin.samples.length) throw new Error(`Missing frame-difference samples for second ${bin.second}`);
    return {
      second: bin.second, start: bin.start, end: bin.end,
      framesCompared: bin.samples.length,
      meanYdif: bin.samples.reduce((sum, value) => sum + value, 0) / bin.samples.length,
      maxYdif: Math.max(...bin.samples)
    };
  });
}

function sceneCuts(records, duration, threshold = THRESHOLDS.scdet.threshold) {
  const candidates = records.filter(record => Number.isFinite(record.score) && record.score >= threshold)
    .map(record => ({ timestamp: Number.isFinite(record.sceneTime) ? record.sceneTime : record.pts, score: record.score }))
    .filter(cut => Number.isFinite(cut.timestamp) && cut.timestamp > 0 && cut.timestamp < duration)
    .sort((a, b) => a.timestamp - b.timestamp);
  const cuts = [];
  for (const candidate of candidates) {
    const last = cuts[cuts.length - 1];
    if (last && candidate.timestamp - last.timestamp <= 0.000001) {
      if (candidate.score > last.score) last.score = candidate.score;
      continue;
    }
    cuts.push(candidate);
  }
  return cuts;
}

function inspectProbeBase(probe) {
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const video = streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  if (!video) throw new Error('No usable video stream');
  if (!Number.isInteger(video.index) || video.index < 0) throw new Error('Invalid video stream index');
  const duration = Number(video.duration ?? probe.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Cannot determine duration');
  const avgFps = rational(video.avg_frame_rate), nominalFps = rational(video.r_frame_rate);
  const preFrameErrors = [];
  const profile = resolutionProfiles.find(item => item.width === video.width);
  if (!profile) preFrameErrors.push(`width: العرض يجب أن يكون 1080 أو 2160 بكسل (الحالي ${video.width ?? 'غير معروف'})`);
  if (profile ? video.height !== profile.height : !THRESHOLDS.height.accepted.includes(video.height)) {
    preFrameErrors.push(`height: الارتفاع يجب أن يكون ${profile?.height ?? '1920 أو 3840'} بكسل (الحالي ${video.height ?? 'غير معروف'})`);
  }
  if (!(avgFps >= FPS - AVG_FRAME_RATE_TOLERANCE && avgFps <= FPS + AVG_FRAME_RATE_TOLERANCE)) preFrameErrors.push(`avg_frame_rate must be within ${AVG_FRAME_RATE_TOLERANCE} fps of 30/1 (got ${video.avg_frame_rate ?? 'unknown'})`);
  if (nominalFps !== FPS) preFrameErrors.push(`r_frame_rate must equal 30/1 (got ${video.r_frame_rate ?? 'unknown'})`);
  const containerDuration = Number(probe.format?.duration);
  const containerErrors = [];
  if (!Number.isFinite(containerDuration) || containerDuration <= 0 || Math.abs(containerDuration - duration) > FRAME_SECONDS + 0.000001) {
    containerErrors.push(`container duration differs from video duration by more than one frame (${containerDuration}s vs ${duration}s)`);
  }
  return { video, duration, avgFps, nominalFps, preFrameErrors, containerErrors };
}

function finalizeProbeInfo(base, frames, rawCount = frames) {
  const expectedFrames = Math.round(base.duration * FPS);
  const errors = [...base.preFrameErrors];
  if (!Number.isInteger(frames) || frames !== expectedFrames) errors.push(`frame count must equal ${expectedFrames} (got ${rawCount ?? 'unknown'})`);
  const frameDuration = Number.isInteger(frames) ? frames / FPS : NaN;
  if (!Number.isFinite(frameDuration) || Math.abs(base.duration - frameDuration) > FRAME_SECONDS + 0.000001) {
    errors.push(`video duration must be within one 30 fps frame of frame count (${base.duration}s vs ${frameDuration}s)`);
  }
  errors.push(...base.containerErrors);
  return { video: base.video, duration: base.duration, frames, avgFps: base.avgFps, nominalFps: base.nominalFps, errors };
}

function inspectProbe(probe) {
  const base = inspectProbeBase(probe);
  return finalizeProbeInfo(base, Number(base.video.nb_read_frames), base.video.nb_read_frames);
}

function validateFrameRecords(records) {
  if (!Array.isArray(records) || !records.length) throw new Error('Incomplete frame metric coverage');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record || !Number.isInteger(record.frameIndex) || record.frameIndex !== i ||
        !Number.isFinite(record.pts) || Math.abs(record.pts - i / FPS) > 0.001) {
      throw new Error(`Invalid frame metric timestamp at frame ${i}`);
    }
    if (!Number.isFinite(record.ydif) || record.ydif < 0 || record.ydif > 255 ||
        !Number.isFinite(record.score) || record.score < 0 || record.score > 100) {
      throw new Error(`Missing or invalid frame metrics at frame ${i}`);
    }
  }
}

function makeReport(file, probe, videoInfo, records, freezeLog, freezeWarningSeconds) {
  const base = {
    file, status: videoInfo.errors.length ? 'error' : 'ok', errors: [...videoInfo.errors], warnings: [],
    interpretation: 'Technical QC only. Freeze and cut signals need human review; content quality is not assessed.',
    thresholds: { ...THRESHOLDS, freezeWarningSeconds: { value: freezeWarningSeconds, units: 'seconds; warning only' } },
    metadata: { format: probe.format || {}, streams: probe.streams || [] },
    video: {
      streamIndex: videoInfo.video.index, codec: videoInfo.video.codec_name,
      width: videoInfo.video.width, height: videoInfo.video.height,
      avgFrameRate: videoInfo.video.avg_frame_rate, rFrameRate: videoInfo.video.r_frame_rate,
      avgFps: videoInfo.avgFps, rFps: videoInfo.nominalFps,
      frameCount: videoInfo.frames, expectedFrameCount: Math.round(videoInfo.duration * FPS),
      durationSeconds: videoInfo.duration, containerDurationSeconds: Number(probe.format?.duration)
    },
    analysisCompleted: false, frameDifferencesPerSecond: [], freezes: [], cuts: []
  };
  if (videoInfo.errors.length) return base;
  if (!Array.isArray(records) || records.length !== videoInfo.frames) throw new Error('Incomplete frame metric coverage');
  validateFrameRecords(records);
  const freezes = intervals(freezeLog, 'freeze', videoInfo.duration);
  const cuts = sceneCuts(records, videoInfo.duration);
  const warnings = [];
  for (const interval of freezes) {
    const seconds = interval.end - interval.start;
    if (seconds + 0.000001 >= freezeWarningSeconds) warnings.push({
      type: 'freeze', start: interval.start, end: interval.end, duration: seconds,
      message: `Review possible freeze lasting ${seconds.toFixed(3)} seconds`
    });
  }
  for (const cut of cuts) warnings.push({
    type: 'cut', timestamp: cut.timestamp, score: cut.score,
    message: `Review scene-change signal at ${cut.timestamp.toFixed(3)} seconds`
  });
  return {
    ...base, warnings, analysisCompleted: true,
    frameDifferencesPerSecond: frameDifferencesPerSecond(records, videoInfo.duration),
    freezes, cuts
  };
}

function analyzeVideo(inputFile, { env = process.env, freezeWarningSeconds = DEFAULT_FREEZE_WARNING_SECONDS } = {}) {
  if (!Number.isFinite(freezeWarningSeconds) || freezeWarningSeconds < 0) throw new Error('freezeWarningSeconds must be a non-negative number');
  const file = path.resolve(inputFile);
  const probeText = run(env.MF_FFPROBE || 'ffprobe', [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file
  ], env).stdout;
  let probe;
  try { probe = JSON.parse(probeText); } catch { throw new Error('ffprobe returned invalid JSON'); }
  const base = inspectProbeBase(probe);
  const preErrors = [...base.preFrameErrors, ...base.containerErrors];
  if (preErrors.length) {
    return makeReport(file, probe, {
      video: base.video, duration: base.duration, frames: null,
      avgFps: base.avgFps, nominalFps: base.nominalFps, errors: preErrors
    }, [], '', freezeWarningSeconds);
  }
  const analysis = run(env.MF_FFMPEG || 'ffmpeg', [
    '-nostdin', '-hide_banner', '-nostats', '-v', 'info', '-xerror', '-i', file,
    '-map', `0:${base.video.index}`, '-an', '-vf',
    `setpts=PTS-STARTPTS,freezedetect=n=-50dB:d=${THRESHOLDS.freezedetect.minimumIntervalSeconds},scdet=threshold=${THRESHOLDS.scdet.threshold},signalstats,metadata=mode=print:file=-`,
    '-f', 'null', '-'
  ], env);
  const log = `${analysis.stdout}\n${analysis.stderr}`;
  const records = parseFrameRecords(analysis.stdout);
  validateFrameRecords(records);
  const videoInfo = finalizeProbeInfo(base, records.length, records.length);
  return makeReport(file, probe, videoInfo, records, log, freezeWarningSeconds);
}

function writeJson(output, report) {
  const target = path.resolve(output);
  if (target.toLowerCase() === report.file.toLowerCase()) throw new Error('JSON output equals input');
  require('./lib/film-media-checks').writeJsonAtomic(target, report);
  return target;
}

if (require.main === module) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    const report = analyzeVideo(options.file, { freezeWarningSeconds: options.freezeWarningSeconds });
    if (options.jsonPath) writeJson(options.jsonPath, report);
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'ok') process.exitCode = 1;
  } catch (error) {
    const message = `FAIL mf-page-qc: ${error.message}`;
    console.error(message);
    if (options?.jsonPath) {
      try {
        const file = path.resolve(options.file);
        writeJson(options.jsonPath, {
          file, status: 'error', errors: [error.message], warnings: [], analysisCompleted: false,
          thresholds: { ...THRESHOLDS, freezeWarningSeconds: { value: options.freezeWarningSeconds, units: 'seconds; warning only' } },
          metadata: null, video: null, frameDifferencesPerSecond: [], freezes: [], cuts: []
        });
      } catch (writeError) { console.error(`FAIL mf-page-qc report: ${writeError.message}`); }
    }
    process.exitCode = 1;
  }
}

module.exports = {
  FPS, FRAME_SECONDS, DEFAULT_FREEZE_WARNING_SECONDS, THRESHOLDS,
  parseArgs, parseFrameRecords, frameDifferencesPerSecond, sceneCuts,
  inspectProbe, makeReport, analyzeVideo, writeJson
};
