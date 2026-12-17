// One Beep — app.js: the screens, the workers, the sound.
import * as D from './dsp.js';
import { Dots, pitchColorCss } from './gl.js';
import { createFilm, SCENES, FILM_LEN, fmtInt, fmtTime, fmtHz, fmtDb } from './film.js';
import { ledWall, PAL } from './fx.js';

const { SR, HOP, NK, TOP } = D;
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const yieldNow = () => new Promise(r => setTimeout(r, 0));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const isPhone = (navigator.userAgentData && navigator.userAgentData.mobile) || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820);
const LIMIT_MIN = isPhone ? 6 : 10;
const ROWS = 512;
const EXACT_STOPS = [1, 6, 32, 128, 512, 2048];

/* ---------------- the look: the LED wall behind every screen, and film grain ---------------- */
const wall = ledWall({ reduced, getSpectrum: (buf) => { const a = audio.an; if (!a || !audio.ctx || audio.ctx.state !== 'running') return false; a.getByteFrequencyData(buf); return true; } });
(() => {                                             // a small noise tile, made here, for the grain
  const c = document.createElement('canvas'); c.width = c.height = 160; const g = c.getContext('2d'), im = g.createImageData(160, 160);
  for (let i = 0; i < im.data.length; i += 4) { const v = Math.random() * 255; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
  g.putImageData(im, 0, 0); document.documentElement.style.setProperty('--grain', `url(${c.toDataURL()})`);
})();

/* ---------------- uncaught errors: a small panel with a Copy button ---------------- */
const errors = [];
function showError(msg) {
  errors.push(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
  $('errText').textContent = errors.slice(-8).join('\n\n');
  $('errors').hidden = false;
}
addEventListener('error', (e) => showError(`${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`));
addEventListener('unhandledrejection', (e) => showError(`Unhandled: ${e.reason && (e.reason.stack || e.reason.message) || e.reason}`));
$('errClose').onclick = () => { $('errors').hidden = true; };
$('errCopy').onclick = () => copyText(errors.join('\n\n') + '\n\n' + navigator.userAgent);
async function copyText(s) {
  try { await navigator.clipboard.writeText(s); return true; }
  catch { const ta = document.createElement('textarea'); ta.value = s; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch {} ta.remove(); return false; }
}

/* ---------------- workers: 1 to 4 module workers, buffers are transferred ---------------- */
const cores = navigator.hardwareConcurrency || 2;
const POOL = Math.max(1, Math.min(4, cores - 1));
class Pool {
  constructor(n) { this.n = n; this.start(); }
  start() {
    this.ws = Array.from({ length: this.n }, () => { const w = new Worker('worker.js', { type: 'module' }); const s = { w, busy: false }; w.onmessage = (e) => this.msg(s, e.data); w.onerror = (e) => { e.preventDefault(); this.fail(s, e.message || 'worker error'); }; return s; });
    this.queue = []; this.jobs = new Map(); this.id = 1;
  }
  run(type, make, onProgress) {                     // make() builds the payload lazily: [payload, transfer]
    return new Promise((resolve, reject) => { this.queue.push({ type, make, onProgress, resolve, reject }); this.pump(); });
  }
  pump() {
    for (const s of this.ws) {
      if (s.busy || !this.queue.length) continue;
      const job = this.queue.shift(), id = this.id++;
      let payload, transfer;
      try { [payload, transfer] = typeof job.make === 'function' ? job.make() : [job.make || {}, []]; } catch (e) { job.reject(e); continue; }
      s.busy = true; s.job = id; this.jobs.set(id, job);
      s.w.postMessage({ ...payload, type: job.type, id }, transfer || []);
    }
  }
  msg(s, m) {
    const job = this.jobs.get(m.id); if (!job) return;
    if (m.progress) { job.onProgress && job.onProgress(m.progress); return; }
    this.jobs.delete(m.id); s.busy = false;
    if (m.error) job.reject(new Error(m.error)); else job.resolve(m.done);
    this.pump();
  }
  fail(s, msg) { const job = this.jobs.get(s.job); if (job) { this.jobs.delete(s.job); job.reject(new Error(msg)); } s.busy = false; this.pump(); }
  cancel() {                                         // stop everything at once: end the workers and start fresh ones
    for (const s of this.ws) s.w.terminate();
    const err = new Error('cancelled'); err.cancelled = true;
    for (const j of this.jobs.values()) j.reject(err); for (const j of this.queue) j.reject(err);
    this.start();
  }
}
const pool = new Pool(POOL);

/* ---------------- sound: one AudioContext for everything that plays ---------------- */
const audio = { ctx: null };
function ensureCtx() {
  if (!audio.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    let ctx; try { ctx = new AC({ sampleRate: SR }); } catch { ctx = new AC(); }
    audio.ctx = ctx;
    audio.master = ctx.createGain(); audio.master.connect(ctx.destination);
    audio.gSong = ctx.createGain(); audio.gSong.connect(audio.master);
    audio.gOrig = ctx.createGain(); audio.gOrig.gain.value = 0; audio.gOrig.connect(audio.gSong);
    audio.gReb = ctx.createGain(); audio.gReb.connect(audio.gSong);
    audio.gPreview = ctx.createGain(); audio.gPreview.connect(audio.master);
    audio.an = ctx.createAnalyser(); audio.an.fftSize = 512; audio.an.smoothingTimeConstant = 0.72; audio.master.connect(audio.an);
  }
  setSession('playback');
  if (audio.ctx.state !== 'running') audio.ctx.resume().catch(() => {});
  return audio.ctx;
}
function setSession(type) { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {} }
// film time is the audio clock minus the output latency, smoothed between the clock's steps
let clk = { ct: -1, perf: 0, last: 0 };
function ctxNow() {
  const ctx = audio.ctx; if (!ctx) return 0;
  const ct = ctx.currentTime, p = performance.now();
  if (ct !== clk.ct) { clk.ct = ct; clk.perf = p; }
  const t = ct + (ctx.state === 'running' ? Math.min(0.08, (p - clk.perf) / 1000) : 0) - (ctx.outputLatency || 0);
  if (t < clk.last && clk.last - t < 0.05) return clk.last;
  clk.last = t; return t;
}
async function makeBufferInPieces(chs) {             // the same, without holding the page for long
  const b = new AudioBuffer({ length: Math.max(1, chs[0].length), numberOfChannels: chs.length, sampleRate: SR });
  for (let c = 0; c < chs.length; c++) { const x = b.getChannelData(c), src = chs[c]; for (let a = 0; a < src.length; a += 1 << 19) { x.set(src.subarray(a, Math.min(src.length, a + (1 << 19))), a); await yieldNow(); } }
  return b;
}
function makeBuffer(chs, sr = SR) {
  const b = new AudioBuffer({ length: Math.max(1, chs[0].length), numberOfChannels: chs.length, sampleRate: sr });
  chs.forEach((c, i) => b.copyToChannel(c, i));
  return b;
}
const srcs = new Set();
function source(buf, dest, when, offset = 0, loop = null) {
  const ctx = audio.ctx, s = ctx.createBufferSource(); s.buffer = buf;
  if (loop) { s.loop = true; s.loopStart = loop[0]; s.loopEnd = loop[1]; }
  s.connect(dest); s.start(Math.max(ctx.currentTime, when), Math.max(0, offset));
  srcs.add(s); s.onended = () => srcs.delete(s);
  return s;
}
function stopAll() { for (const s of srcs) { try { s.stop(); } catch {} s.disconnect(); } srcs.clear(); }
let previewSrc = null;
function preview(chs) {                              // Play buttons on the start screen
  const ctx = ensureCtx();
  if (previewSrc) { try { previewSrc.stop(); } catch {} previewSrc = null; return false; }
  const b = chs instanceof AudioBuffer ? chs : makeBuffer(chs);
  previewSrc = ctx.createBufferSource(); previewSrc.buffer = b; previewSrc.connect(audio.gPreview); previewSrc.start();
  const me = previewSrc; previewSrc.onended = () => { if (previewSrc === me) { previewSrc = null; updatePlayLabels(); } };
  return true;
}

/* ---------------- screen awake, tab hidden ---------------- */
let wake = null, wantWake = false;
async function keepAwake(on) {
  wantWake = on;
  try {
    if (on && !wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
    if (!on && wake) { const w = wake; wake = null; await w.release(); }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (screen_ === 'film' && audio.ctx && audio.ctx.state === 'running' && !film_.paused) pauseFilm(true); }
  else if (wantWake) keepAwake(true);
});

/* ---------------- screens ---------------- */
let screen_ = 'start';
function show(name) {
  for (const s of ['start', 'working', 'film', 'selftest']) $(s).classList.toggle('on', s === name);
  screen_ = name; scrollTo(0, 0);
  wall.set({ film: name === 'film', progress: name === 'working' ? 0 : -1, dim: name === 'film' ? 0.8 : 1 });
  if (name !== 'film') document.documentElement.style.setProperty('--accent', name === 'working' ? PAL.cyan : PAL.lime);
  if (name === 'film') requestAnimationFrame(() => { film.layout(); });
}

/* ---------------- state ---------------- */
const state = {
  song: null,          // { buffer, chs, mono, len, title, full? }
  beep: null,          // { raw (cleaned 48 kHz), a, b, info, name }
  mode: 'exact',
  res: {},             // per mode: rebuilt result
  common: null,        // picture, cloud, slice stats (from the first run)
  phrase: null,        // phrase result
  climax: 0,
};

/* ---------------- decoding ---------------- */
function decodeAudio(buf) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const oc = new OAC(2, 1, SR);
  return new Promise((res, rej) => { const p = oc.decodeAudioData(buf, res, rej); if (p && p.then) p.then(res, rej); });
}
async function decodeFile(file) {
  const buf = await file.arrayBuffer();
  try { return await decodeAudio(buf.slice(0)); }
  catch (e) {
    const w = D.decodeWav(buf);
    if (!w || !w.channels[0].length) throw new Error('decode');
    const chs = w.sampleRate === SR ? w.channels : (await pool.run('resample', () => [{ channels: w.channels, srIn: w.sampleRate }, w.channels.map(c => c.buffer)])).channels;
    return makeBuffer(chs);
  }
}
const baseName = (n) => n.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Untitled';

/* ---------------- start screen: song ---------------- */
// a waveform as a dot-matrix bar meter: columns of LEDs, coloured across like the wall
const WAVE_RAMP = [PAL.violet, PAL.blue, PAL.cyan, PAL.lime, PAL.yellow, PAL.orange, PAL.pink];
function rampAt(u) { const p = Math.max(0, Math.min(1, u)) * (WAVE_RAMP.length - 1), k = Math.min(WAVE_RAMP.length - 2, Math.floor(p)); return mixHex(WAVE_RAMP[k], WAVE_RAMP[k + 1], p - k); }
function mixHex(a, b, u) { const A = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16)), B = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16)); return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * u)).join(',')})`; }
function drawWave(canvas, chs, sel = null, opt = {}) {
  const r = canvas.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const g = canvas.getContext('2d'); g.clearRect(0, 0, w, h);
  const cell = Math.max(3, Math.round(4 * dpr)), cols = Math.floor(w / cell), rows = Math.floor(h / cell), mid = Math.floor(rows / 2);
  // the unlit LEDs
  g.fillStyle = '#1A1330';
  for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) g.fillRect(x * cell + cell * 0.2, y * cell + cell * 0.2, cell * 0.6, cell * 0.6);
  if (!chs) return;
  const n = chs[0].length, step = n / cols;
  let peak = 1e-9; const lo = new Float32Array(cols), hi = new Float32Array(cols);
  for (let x = 0; x < cols; x++) {
    const a = Math.floor(x * step), b = Math.max(a + 1, Math.floor((x + 1) * step)), st = Math.max(1, Math.floor((b - a) / 96));
    let mn = 0, mx = 0;
    for (const c of chs) for (let i = a; i < b && i < n; i += st) { const v = c[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    lo[x] = mn; hi[x] = mx; peak = Math.max(peak, -mn, mx);
  }
  const s = (rows / 2 - 0.5) / (opt.norm ? peak : 1);
  for (let x = 0; x < cols; x++) {
    const inSel = !sel || (x / cols >= sel[0] && x / cols <= sel[1]);
    const col = opt.color || rampAt(x / cols);
    const top = Math.round(hi[x] * s), bot = Math.round(-lo[x] * s);
    g.fillStyle = inSel ? col : '#3A2E5C';
    g.globalAlpha = inSel ? 1 : 0.6;
    for (let y = mid - top; y <= mid + Math.max(0, bot); y++) {
      if (y < 0 || y >= rows) continue;
      const edge = (y === mid - top || y === mid + bot);
      g.globalAlpha = (inSel ? 1 : 0.55) * (edge ? 1 : 0.78);
      g.fillRect(x * cell + cell * 0.12, y * cell + cell * 0.12, cell * 0.76, cell * 0.76);
    }
  }
  g.globalAlpha = 1;
}
function setSong(buffer, title, note = '') {
  const mono = buffer.numberOfChannels === 1 || sameChannels(buffer);
  const chs = mono ? [buffer.getChannelData(0)] : [buffer.getChannelData(0), buffer.getChannelData(1)];
  state.song = { ...(state.song && state.song.full && state.song.fullBuffer === buffer ? {} : {}), buffer, chs, mono, len: buffer.length, title };
  $('songTitle').value = title;
  $('songLen').textContent = `${fmtTime(buffer.length / SR, 1)} · ${mono ? 'MONO' : 'STEREO'}`;
  drawWave($('songWave'), chs, null, { norm: true });
  $('songNote').hidden = !note; $('songNote').textContent = note;
  invalidate();
}
function sameChannels(b) {
  if (b.numberOfChannels < 2) return true;
  const L = b.getChannelData(0), R = b.getChannelData(1);
  for (let i = 0; i < L.length; i += 7) if (L[i] !== R[i]) return false;
  return true;
}
function invalidate() { state.res = {}; state.common = null; state.phrase = null; }
async function chooseSong(file) {
  $('songNote').hidden = false; $('songNote').textContent = 'Decoding…';
  let buf;
  try { buf = await decodeFile(file); }
  catch { $('songNote').textContent = 'This file can\u2019t be decoded in this browser. Try an MP3 or WAV file.'; return; }
  const limit = LIMIT_MIN * 60 * SR;
  if (buf.length > limit) {
    state.full = { buffer: buf, title: baseName(file.name) };
    $('songPart').hidden = false; $('partLimit').textContent = LIMIT_MIN;
    const max = (buf.length - limit) / SR; $('partStart').max = max.toFixed(1); $('partStart').value = 0;
    applyPart();
  } else { state.full = null; $('songPart').hidden = true; setSong(buf, baseName(file.name)); }
}
function applyPart() {
  const f = state.full; if (!f) return;
  const limit = LIMIT_MIN * 60 * SR, start = Math.round(parseFloat($('partStart').value) * SR);
  const chs = []; for (let c = 0; c < f.buffer.numberOfChannels; c++) chs.push(f.buffer.getChannelData(c).slice(start, start + limit));
  $('partText').textContent = `${fmtTime(start / SR, 0)}–${fmtTime((start + limit) / SR, 0)}`;
  setSong(makeBuffer(chs), f.title, '');
}
$('partStart').addEventListener('change', applyPart);
$('partStart').addEventListener('input', () => { const s = parseFloat($('partStart').value); $('partText').textContent = `${fmtTime(s, 0)}–${fmtTime(s + LIMIT_MIN * 60, 0)}`; });
$('songFile').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) chooseSong(f); e.target.value = ''; });
$('songTitle').addEventListener('input', () => { if (state.song) state.song.title = $('songTitle').value; });
$('songPlay').onclick = () => { if (state.song) { const on = preview(state.song.buffer); $('songPlay').textContent = on ? 'Stop' : 'Play'; } };
function updatePlayLabels() { $('songPlay').textContent = 'Play'; $('beepPlay').textContent = 'Play'; }

/* ---------------- start screen: beep ---------------- */
async function setBeepRaw(channels, sr, name) {
  $('beepNote').hidden = true; $('beepInfo').textContent = 'Analysing…';
  const r = await pool.run('prepBeep', () => [{ channels, sr }, channels.map(c => c.buffer)]);
  if (r.error) {
    $('beepNote').hidden = false;
    $('beepNote').textContent = r.error === 'silent' ? 'That recording is silent. Record again, a little closer, or attach a file.' : 'That sound is shorter than 20 ms. Record again, or attach a longer file.';
    $('beepInfo').textContent = state.beep ? beepInfoText(state.beep.info) : '–';
    return;
  }
  const { samples, ...info } = r;
  state.beep = { raw: samples, a: 0, b: samples.length, info, name };
  $('beepName').textContent = name;
  showBeep(); invalidate();
}
function beepInfoText(i) {
  const how = i.method === 'pitch' ? `clarity ${i.clarity.toFixed(2)}` : 'no clear pitch: strongest frequency';
  const up = i.promoted > 1 ? ` · fundamental weak, used overtone ${i.promoted}` : '';
  return `${fmtHz(i.f0)} · ${how} · overtones kept ${Math.round(i.kept * 100)}%${up}`;
}
function showBeep() {
  const b = state.beep, n = b.raw.length;
  $('beepLen').textContent = `${((b.b - b.a) / SR * 1000).toFixed(0)} ms`;
  $('beepInfo').textContent = beepInfoText(b.info);
  drawWave($('beepWave'), [b.raw], [b.a / n, b.b / n], { color: PAL.lime });
  $('hA').style.left = `${(b.a / n) * 100}%`; $('hB').style.left = `${(b.b / n) * 100}%`;
}
function beepSel() { const b = state.beep; return b.raw.slice(b.a, b.b); }
// drag the start and end of the beep
for (const [id, which] of [['hA', 'a'], ['hB', 'b']]) {
  const h = $(id);
  h.addEventListener('pointerdown', (e) => {
    if (!state.beep) return;
    h.setPointerCapture(e.pointerId);
    const box = $('beepWaveBox').getBoundingClientRect();
    const move = (ev) => {
      const b = state.beep, n = b.raw.length, x = Math.max(0, Math.min(1, (ev.clientX - box.left) / box.width)), s = Math.round(x * n), min = Math.round(0.02 * SR);
      if (which === 'a') b.a = Math.max(0, Math.min(s, b.b - min)); else b.b = Math.min(n, Math.max(s, b.a + min));
      showBeep();
    };
    const up = async () => {
      h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
      const sel = beepSel(); $('beepInfo').textContent = 'Analysing…';
      state.beep.info = await pool.run('analyseBeep', () => [{ samples: sel }, [sel.buffer]]);
      showBeep(); invalidate();
    };
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
  });
}
$('beepPlay').onclick = () => { if (state.beep) { const on = preview([beepSel()]); $('beepPlay').textContent = on ? 'Stop' : 'Play'; } };
$('beepFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const b = await decodeFile(f); const chs = []; for (let c = 0; c < b.numberOfChannels; c++) chs.push(b.getChannelData(c).slice()); await setBeepRaw(chs, SR, baseName(f.name)); }
  catch { $('beepNote').hidden = false; $('beepNote').textContent = 'This file can\u2019t be decoded in this browser. Try an MP3 or WAV file.'; }
});

// recording: AudioWorklet in its own AudioContext at the microphone's rate
let rec = null;
$('beepRec').onclick = () => rec ? rec.stop() : startRecording();
async function startRecording() {
  $('beepNote').hidden = true;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('beepNote').hidden = false; $('beepNote').textContent = 'This browser can\u2019t record here (recording needs https). Attach a sound file instead.'; return; }
  setSession('play-and-record');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } }); }
  catch (err) {
    setSession('playback');
    $('beepNote').hidden = false;
    $('beepNote').textContent = err && err.name === 'NotAllowedError' ? 'Microphone access was denied. You can allow it in the browser\u2019s site settings, or attach a sound file instead.' : `The microphone could not be opened (${err && err.name || err}). Attach a sound file instead.`;
    return;
  }
  const AC = window.AudioContext || window.webkitAudioContext, rctx = new AC();
  const chunks = []; let total = 0, peak = 0, stopped = false;
  const finish = async () => {
    if (stopped) return; stopped = true;
    try { node && node.disconnect(); srcNode && srcNode.disconnect(); } catch {}
    stream.getTracks().forEach(t => t.stop());
    const rate = rctx.sampleRate; rctx.close().catch(() => {}); setSession('playback');
    rec = null; $('beepRec').textContent = 'Record'; $('beepRec').classList.remove('rec'); $('meter').hidden = true;
    const x = new Float32Array(total); let o = 0; for (const c of chunks) { x.set(c, o); o += c.length; }
    await setBeepRaw([x], rate, 'Your recording');
  };
  let node = null, srcNode = null;
  try {
    await rctx.audioWorklet.addModule('mic-worklet.js');
    srcNode = rctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(rctx, 'one-beep-recorder');
    const mute = rctx.createGain(); mute.gain.value = 0;
    srcNode.connect(node); node.connect(mute); mute.connect(rctx.destination);
    if (rctx.state !== 'running') await rctx.resume();
  } catch (err) { stream.getTracks().forEach(t => t.stop()); rctx.close().catch(() => {}); setSession('playback'); $('beepNote').hidden = false; $('beepNote').textContent = `Recording isn\u2019t available here (${err.message}). Attach a sound file instead.`; return; }
  const max = 3 * rctx.sampleRate;
  rec = { stop: finish };
  $('beepRec').textContent = 'Stop'; $('beepRec').classList.add('rec'); $('meter').hidden = false;
  node.port.onmessage = (e) => {
    if (stopped) return;
    const c = e.data; chunks.push(c); total += c.length;
    let m = 0; for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i])); peak = Math.max(peak * 0.97, m);
    const db = 20 * Math.log10(peak + 1e-9);
    $('meterFill').style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`;
    $('meterText').textContent = `${(total / rctx.sampleRate).toFixed(1)} s · ${db.toFixed(0).replace('-', '−')} dBFS · tap Stop`;
    if (total >= max) finish();
  };
}

/* ---------------- mode ---------------- */
document.querySelectorAll('input[name=mode]').forEach(r => r.addEventListener('change', () => { state.mode = document.querySelector('input[name=mode]:checked').value; }));

/* ---------------- the rebuild ---------------- */
let run = null;                                      // { cancelled }
$('rebuild').onclick = async () => {
  if (!state.song || !state.beep) return;
  if (previewSrc) { try { previewSrc.stop(); } catch {} previewSrc = null; updatePlayLabels(); }
  state.song.title = $('songTitle').value.trim() || 'Untitled';
  state.full = null;                                  // only the chosen part is kept
  ensureCtx();
  await rebuildAll();
};
$('cancel').onclick = () => { if (run) { run.cancelled = true; pool.cancel(); } };

function beepForRun() {
  const b = state.beep, sel = beepSel();
  return { samples: sel, f0: b.info.f0, method: b.info.method, overtones: b.info.overtones, kept: b.info.kept, clarity: b.info.clarity };
}

async function rebuildAll() {
  run = { cancelled: false, t0: performance.now() };
  keepAwake(true); show('working');
  await yieldNow();
  const mode = state.mode;
  $('workMode').textContent = mode === 'exact' ? 'EXACT' : 'KEEP MY SOUND';
  try {
    invalidate();
    const beep = beepForRun();
    const r = mode === 'exact' ? await computeExact(beep, NK, workUI()) : await computeKeep(beep, 12, workUI());
    state.res[mode] = r; state.beepRun = beep;
    choose(r);
    $('workWhat').textContent = 'The film: the phrase, the moment, the four passes…';
    await computePhrase();
    await yieldNow();
    buildFilm();
    await film_.glReady;
    keepAwake(false);
    openFilm();
  } catch (e) {
    keepAwake(false);
    if (e && e.cancelled) { show('start'); return; }
    show('start'); $('songNote').hidden = false; $('songNote').textContent = `Something went wrong: ${e && e.message || e}`; throw e;
  }
}

// the working screen: real numbers only
function workUI() {
  const pic = $('workPic'), g = pic.getContext('2d');
  let img = null, cols = 0, S = 0;
  const colors = Array.from({ length: 128 }, (_, r) => { const f = D.PIC_LO * Math.pow(D.PIC_HI / D.PIC_LO, (r + 0.5) / 128); const m = pitchColorCss(f).match(/\d+/g).map(Number); return m; });
  const flat = new Float32Array(colors.flat());
  const bright = new Float32Array(256); for (let q = 1; q < 256; q++) bright[q] = Math.pow(Math.max(0, Math.min(1, ((q - 255) / 2 + 92) / 62)), 1.6);
  return {
    start(nSlices, what) {
      S = nSlices; cols = Math.min(S, 1024);
      const r = pic.getBoundingClientRect(); pic.width = cols; pic.height = 128;
      img = g.createImageData(cols, 128); for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
      for (let i = 0; i < img.data.length; i += 4) { img.data[i] = 7; img.data[i + 1] = 4; img.data[i + 2] = 15; }
      g.putImageData(img, 0, 0);
      $('workWhat').textContent = what; $('wSlices').textContent = `0 / ${fmtInt(S)}`; $('wBar').style.width = '0%'; $('wPct').firstChild.nodeValue = '0';
    },
    chunk(s0, rowsData, count) {                     // paint the picture as chunks finish
      const d = img.data;
      for (let j = 0; j < count; j++) {
        const c = Math.min(cols - 1, Math.floor((s0 + j) * cols / S)), base = j * ROWS;
        for (let r = 0; r < 128; r++) {
          const o = base + r * 4, q = Math.max(rowsData[o], rowsData[o + 1], rowsData[o + 2], rowsData[o + 3]);
          if (!q) continue;
          const b = bright[q], p = ((127 - r) * cols + c) * 4, k3 = r * 3;
          const v0 = 7 + flat[k3] * b, v1 = 4 + flat[k3 + 1] * b, v2 = 15 + flat[k3 + 2] * b;
          if (v0 > d[p]) d[p] = v0; if (v1 > d[p + 1]) d[p + 1] = v1; if (v2 > d[p + 2]) d[p + 2] = v2;
        }
      }
      g.putImageData(img, 0, 0);
    },
    progress({ done, total, round, match, what }) {
      const el = (performance.now() - run.t0) / 1000, frac = total ? done / total : 0;
      $('wSlices').textContent = `${fmtInt(done)} / ${fmtInt(total)}`;
      $('wPct').firstChild.nodeValue = String(Math.floor(frac * 100)); wall.set({ progress: frac });
      if (round !== undefined) $('wRound').textContent = round;
      if (match !== undefined) $('wMatch').textContent = match;
      $('wLeft').textContent = frac > 0.02 ? `${Math.max(0, el / frac - el).toFixed(0)} s` : '…';
      $('wBar').style.width = `${(frac * 100).toFixed(1)}%`;
      if (what) $('workWhat').textContent = what;
      $('wDetail').textContent = `${POOL} worker${POOL > 1 ? 's' : ''} · ${cores} cores · ${el.toFixed(1)} s`;
    },
  };
}

// Exact mode over the whole song, in chunks of 256 slices (+ margins thrown away)
async function computeExact(beep, keepN, ui) {
  const song = state.song, len = song.len, S = D.sliceCount(len), chunks = D.planChunks(S), margin = D.marginFor(beep.overtones);
  const outBuf = new AudioBuffer({ length: Math.max(1, len), numberOfChannels: song.chs.length, sampleRate: SR });
  const out = song.chs.map((_, ch) => outBuf.getChannelData(ch));     // chunks land straight in the playable buffer
  await yieldNow();
  const sum = makeSummary(S);
  let done = 0, eSum = 0, errSum = 0, maxRounds = 0, lastRound = '–';
  ui && ui.start(S, `Exact: ${fmtInt(S)} slices × ${song.mono ? 1 : 2} channel${song.mono ? '' : 's'}, up to 12 rounds each`);
  const t0 = performance.now();
  await Promise.all(chunks.map(([s0, s1]) => pool.run('exactChunk', () => {
    const sp = D.chunkSpan(s0, s1, S, margin), segs = song.chs.map(c => D.cutSegment(c, sp.from, sp.to));
    return [{ segs, s0, s1, a: sp.a, b: sp.b, len, overtones: beep.overtones, keepN, rows: ROWS }, segs.map(s => s.buffer)];
  }, (p) => { lastRound = `${p.round + 1} (chunk ${Math.floor(s0 / D.CHUNK) + 1}, ${p.match.toFixed(1)} dB)`; ui && ui.progress({ done, total: S, round: lastRound }); }).then((r) => {
    r.outs.forEach((o, ch) => D.placeChunk(out[ch], o, (s0 - 1) * HOP));
    addSummary(sum, r);
    done += s1 - s0; eSum += r.energy; errSum += r.error; maxRounds = Math.max(maxRounds, r.rounds);
    ui && ui.chunk(s0, r.picture, s1 - s0);
    ui && ui.progress({ done, total: S, round: lastRound, match: errSum > 0 ? `${(10 * Math.log10(eSum / errSum)).toFixed(1)} dB` : '∞' });
  })));
  if (run && run.cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true });
  // the true figure, over the whole song (energies added first)
  let e = 0, d = 0;
  for (let ch = 0; ch < out.length; ch++) {
    const x = song.chs[ch], y = out[ch];
    for (let a = 0; a < len; a += 1 << 18) { for (let i = a; i < Math.min(len, a + (1 << 18)); i++) { e += x[i] * x[i]; const m = x[i] - y[i]; d += m * m; } await yieldNow(); }
  }
  const match = e === 0 ? Infinity : 10 * Math.log10(e / d);
  ui && ui.progress({ done: S, total: S, match: fmtDb(match) });
  out.length = 0;
  return { mode: 'exact', buffer: outBuf, match, rounds: maxRounds, keepN, S, summary: sum, copies: sum.total, seconds: (performance.now() - t0) / 1000 };
}

function makeSummary(S) {
  const cols = Math.min(S, 4096, dots.maxTex || 4096);
  return { S, cols, picture: new Uint8Array(cols * ROWS), top: new Uint8Array(S * TOP * 3), counts: new Uint32Array(S), E: new Float32Array(S), S6: new Float32Array(S), total: 0 };
}
function addSummary(sum, r) {
  const { s0, s1 } = r, n = s1 - s0, { cols, S } = sum;
  for (let j = 0; j < n; j++) {
    const c = Math.min(cols - 1, Math.floor((s0 + j) * cols / S)), o = c * ROWS, p = j * ROWS;
    for (let k = 0; k < ROWS; k++) if (r.picture[p + k] > sum.picture[o + k]) sum.picture[o + k] = r.picture[p + k];
  }
  sum.top.set(r.top, s0 * TOP * 3); sum.counts.set(r.counts, s0); sum.E.set(r.E, s0); sum.S6.set(r.S6, s0);
  for (let j = 0; j < n; j++) sum.total += r.counts[j];
}

// Keep my sound over the whole song
async function computeKeep(beep, N, ui, needSummary = true) {
  const song = state.song, len = song.len, S = D.sliceCount(len), chunks = D.planChunks(S);
  ui && ui.start(S, 'Keep my sound: straightening and looping your beep…');
  const t0 = performance.now();
  const prep = (await pool.run('keepPrepare', () => [{ beep: { samples: beep.samples.slice(), f0: beep.f0, method: beep.method } }, []])).prep;
  const solveOnly = { cStart: prep.cStart, cIdx: prep.cIdx, cVal: prep.cVal, colSum: prep.colSum };
  const gains = new Float32Array(S * D.NV * 2), blockE = new Float32Array(2 * S);
  const sum = needSummary ? makeSummary(S) : null;
  let done = 0; const total = needSummary ? 2 * S : S;
  ui && ui.progress({ done, total, round: 'solving gains', match: '–', what: `Keep my sound: ${D.NV} voices, ${N} per slice, ${fmtInt(S)} slices` });
  const jobs = chunks.map(([s0, s1]) => pool.run('keepChunk', () => {
    const sp = D.keepSpan(s0, s1), L = D.cutSegment(song.chs[0], sp.from, sp.to), R = song.mono ? null : D.cutSegment(song.chs[1], sp.from, sp.to);
    return [{ L, R, s0, s1, prep: solveOnly, N }, [L.buffer].concat(R ? [R.buffer] : [])];
  }).then((r) => { gains.set(r.gains, s0 * D.NV * 2); blockE.set(r.blockE, 2 * s0); done += s1 - s0; ui && ui.progress({ done, total, round: 'solving gains' }); }));
  if (needSummary) for (const [s0, s1] of chunks) jobs.push(pool.run('exactChunk', () => {
    const sp = D.chunkSpan(s0, s1, S, 0), segs = song.chs.map(c => D.cutSegment(c, sp.from, sp.to));
    return [{ segs, s0, s1, a: sp.a, b: sp.b, len, overtones: beep.overtones, analyseOnly: true, rows: ROWS }, segs.map(s => s.buffer)];
  }).then((r) => { addSummary(sum, r); done += s1 - s0; ui && ui.chunk(s0, r.picture, s1 - s0); ui && ui.progress({ done, total, round: 'one analysis for the picture' }); }));
  await Promise.all(jobs);
  if (run && run.cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true });
  if (song.mono) for (let i = 0; i < blockE.length; i++) blockE[i] *= 2;   // the mono song counts on both sides, like the output
  ui && ui.progress({ done: total, total, round: 'playing the voices', what: 'Keep my sound: playing every voice in one pass…' });
  const r = await pool.run('keepRender', () => [{ prep, gains, S, len, blockE }, [gains.buffer, blockE.buffer]]);
  const buffer = await makeBufferInPieces(song.mono ? [r.L] : [r.L, r.R]);
  return { mode: 'keep', buffer, N, notes: r.notes, copies: song.mono ? Math.round(r.copies / 2) : r.copies, S, summary: sum, prep, seconds: (performance.now() - t0) / 1000 };
}

// phrase, moment and climax come from the per-slice numbers
function choose(r) {
  if (r.summary) state.common = r.summary;
  const sum = state.common, len = state.song.len;
  state.P = D.choosePhrase(sum.E, sum.S6, len);
  state.climax = D.chooseClimax(sum.E, len);
}
async function computePhrase() {
  const song = state.song, len = song.len, S = D.sliceCount(len), beep = state.beepRun, P = state.P;
  const n = Math.min(D.phraseSlices(len), S - P), phraseLen = Math.min(D.PHRASE_SAMPLES, len - P * HOP), m = D.marginFor(beep.overtones);
  const a = Math.max(0, P - m), b = Math.min(S, P + n + m);
  const r = await pool.run('phrase', () => {
    const segs = song.chs.map(c => D.cutSegment(c, (a - 1) * HOP, b * HOP));
    return [{ segs, P, n, a, b, len, overtones: beep.overtones, f0: beep.f0, mono: song.mono, phraseLen, rows: ROWS }, segs.map(s => s.buffer)];
  });
  state.phrase = { ...r, phraseLen, P, n, loops: {}, keepLoops: {} };
}

/* ---------------- film ---------------- */
const ui = {
  stage: $('stage'), c2d: $('c2d'), gl: $('gl'), overlay: $('overlay'),
  titleA: $('fTitleA'), titleB: $('fTitleB'), capA: $('fCapA'), capB: $('fCapB'), big: $('fBig'), bigLabel: $('fBigLabel'), scene: $('fScene'),
  dials: [...document.querySelectorAll('.dial')].map(root => ({ root, label: root.querySelector('.dlabel'), value: root.querySelector('.dvalue'), leds: [...root.querySelectorAll('.leds i')], bar: root.querySelector('.bar') })),
  panel: $('panel'),
};
const dots = new Dots($('gl'));
if (!dots.ok) { $('glNote').hidden = false; $('glNote').textContent = dots.why || 'WebGL2 unavailable: the dots can\u2019t be drawn here.'; }
const film = createFilm(ui, dots);
const film_ = { t0: 0, paused: true, started: false, result: false, filmBuf: null, loop: null, ab: 'reb' };

function buildFilm() {
  const ph = state.phrase, song = state.song, sum = state.common, r = state.res[state.mode], beep = state.beepRun;
  const songCum = new Float64Array(sum.S + 1); for (let j = 0; j < sum.S; j++) songCum[j + 1] = songCum[j] + sum.counts[j];
  const passDur = Math.max(ph.phraseLen / SR, (ph.n - 1) * HOP / SR);
  const fd = {
    mode: state.mode, mono: song.mono, title: song.title, S: sum.S, songSec: song.len / SR,
    phraseStart: ph.P * HOP / SR, n: ph.n, passDur, phraseLen: ph.phraseLen, climaxStart: state.climax,
    f0: beep.f0, overtones: beep.overtones, kept: beep.kept,
    six: ph.moment.six, momentTime: ph.moment.time,
    passCounts: [1, 6, 32, 2048].map(N => ph.levels[N].counts), passMatch: [1, 6, 32, 2048].map(N => ph.levels[N].match),
    filmL: ph.film.L, filmR: ph.film.R, songCum,
    copiesTotal: state.mode === 'exact' ? r.copies : r.copies, match: state.res.exact ? state.res.exact.match : NaN,
    rounds: state.res.exact ? state.res.exact.rounds : 0, keepN: state.res.exact ? state.res.exact.keepN : NK,
    keep: state.res.keep ? { voices: D.NV, N: state.res.keep.N, notes: state.res.keep.notes } : null,
    reduced,
  };
  film.setData(fd);
  film_.glReady = new Promise((done) => setTimeout(() => {     // the uploads in a task of their own
    dots.setPasses([ph.dots[1], ph.dots[6], ph.dots[32], ph.dots[2048]], passDur, song.mono);
    dots.setPicture(sum.picture, sum.cols, ROWS, song.len / SR);
    dots.setCloud(sum.top, sum.S);
    done();
  }, 0));
  film_.filmBuf = null; film_.abComp = 1;
  setTimeout(() => { if (!film_.filmBuf) film_.filmBuf = makeBuffer([ph.film.L, ph.film.R]); }, 0);   // in their own tasks
  setTimeout(() => { film_.abComp = rmsRatio(r.buffer, song.buffer); if (film_.ab === 'orig' && audio.ctx) setAB('orig', true); }, 0);
  $('fTop').textContent = `${state.mode === 'exact' ? 'EXACT' : 'KEEP MY SOUND'} · ${fmtHz(beep.f0)} BEEP`;
  // scene marks on the scrub bar
  $('scrubMarks').innerHTML = SCENES.map(s => `<i style="left:${(s.t0 / FILM_LEN * 100).toFixed(2)}%"></i>`).join('');
}
function rmsRatio(a, b) {
  const e = (buf) => { let s = 0, n = 0; for (let c = 0; c < buf.numberOfChannels; c++) { const x = buf.getChannelData(c); for (let i = 0; i < x.length; i += 61) { s += x[i] * x[i]; n++; } } return s / Math.max(1, n); };
  const ea = e(a), eb = e(b); return eb > 0 ? Math.min(4, Math.sqrt(ea / eb)) : 1;
}

function openFilm() {
  show('film');
  $('film').classList.remove('result'); $('result').hidden = true;
  $('playBig').hidden = false; $('playBig').textContent = 'Play';
  film_.started = false; film_.paused = true; film_.result = false; film_.loop = null;
  stopAll();
  requestAnimationFrame(() => { film.layout(); film.draw(0, { idle: true }); });
}
$('playBig').onclick = (e) => { e.stopPropagation(); startFilm(film_.started ? filmTime() : 0); };
function filmTime() { return film_.started ? ctxNow() - film_.t0 : 0; }

// schedule everything for film time ft on the one clock
function startFilm(ft) {
  const ctx = ensureCtx(); stopAll();
  const when = ctx.currentTime + 0.06; film_.t0 = when - ft; clk.last = 0;
  if (!film_.filmBuf) film_.filmBuf = makeBuffer([state.phrase.film.L, state.phrase.film.R]);
  if (ft < 44) source(film_.filmBuf, audio.master, when, ft);
  const sp0 = state.climax - 9, songAtFilm = film_.t0 + 44 - sp0;   // ctx time at which song position 0 plays
  film_.songT0 = songAtFilm;
  const startAt = Math.max(when, film_.t0 + 44 + Math.max(0, -sp0)), offset = Math.max(0, startAt - songAtFilm);
  const r = state.res[state.mode];
  setAB('reb', true);
  source(state.song.buffer, audio.gOrig, startAt, offset); source(r.buffer, audio.gReb, startAt, offset);
  // scene 13 a little quieter, full volume from the climax on
  const g = audio.gSong.gain; g.cancelScheduledValues(0);
  const a = film_.t0 + 44, b = film_.t0 + 53;
  if (ctx.currentTime < b) { g.setValueAtTime(0.6, Math.max(ctx.currentTime, a)); g.linearRampToValueAtTime(1, b); } else g.setValueAtTime(1, ctx.currentTime);
  film_.started = true; film_.paused = false; film_.loop = null;
  if (ctx.state !== 'running') ctx.resume();
  $('playBig').hidden = true; $('fPause').textContent = 'Pause';
  keepAwake(true);
  if (ft >= FILM_LEN) enterResult();
}
function pauseFilm(force) {
  const ctx = audio.ctx; if (!ctx || !film_.started) return;
  if (!film_.paused || force) { ctx.suspend(); film_.paused = true; $('fPause').textContent = 'Play'; $('rPlay').textContent = 'Play'; if (!film_.result) { $('playBig').hidden = false; $('playBig').textContent = 'Play'; } keepAwake(false); }
}
function resumeFilm() {
  const ctx = ensureCtx(); film_.paused = false; ctx.resume(); $('fPause').textContent = 'Pause'; $('rPlay').textContent = 'Pause'; $('playBig').hidden = true; keepAwake(!film_.result);
}
$('fPause').onclick = () => { if (!film_.started) startFilm(0); else if (film_.paused) resumeFilm(); else pauseFilm(); };
$('stage').addEventListener('click', () => { if (!film_.started) return; if (film_.paused) resumeFilm(); else pauseFilm(); });
$('fSkip').onclick = () => { startFilm(FILM_LEN); };
// scrubbing
(() => {
  const el = $('scrub');
  const at = (e) => { const r = el.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * FILM_LEN; };
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    const wasPaused = film_.paused && film_.started;
    const go = (ev) => { const ft = Math.min(FILM_LEN - 0.05, at(ev)); startFilm(ft); if (wasPaused) pauseFilm(true); };
    go(e);
    const mv = (ev) => go(ev), up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  });
})();

/* ---------------- result ---------------- */
function songPos() {
  const r = state.res[state.mode], dur = r.buffer.length / SR;
  if (film_.loop) { const L = film_.loop.len; return state.phrase.P * HOP / SR + (((ctxNow() - film_.loop.t0) % L) + L) % L; }
  return Math.max(0, Math.min(dur, ctxNow() - film_.songT0));
}
function enterResult() {
  film_.result = true; $('film').classList.add('result'); $('result').hidden = false; $('playBig').hidden = true;
  keepAwake(false);
  $('rTitle').value = state.song.title;
  updateResultUI();
  requestAnimationFrame(() => { film.layout(); drawSongMap(); });
}
function startSong(pos) {
  const ctx = ensureCtx(); stopAll(); film_.loop = null;
  const when = ctx.currentTime + 0.03; film_.songT0 = when - pos;
  audio.gSong.gain.cancelScheduledValues(0); audio.gSong.gain.setValueAtTime(1, ctx.currentTime);
  source(state.song.buffer, audio.gOrig, when, pos); source(state.res[state.mode].buffer, audio.gReb, when, pos);
  setAB(film_.ab, true);
  if (ctx.state !== 'running') ctx.resume();
  film_.paused = false; $('rPlay').textContent = 'Pause'; $('loopOff').hidden = true;
}
function setAB(which, now) {
  film_.ab = which;
  const ctx = audio.ctx, t = ctx.currentTime, comp = film_.abComp || 1;
  for (const [g, v] of [[audio.gOrig.gain, which === 'orig' ? comp : 0], [audio.gReb.gain, which === 'reb' ? 1 : 0]]) {
    g.cancelScheduledValues(0);
    if (now) g.setValueAtTime(v, t); else { g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(v, t + 0.03); }
  }
  $('abOrig').classList.toggle('on', which === 'orig'); $('abReb').classList.toggle('on', which === 'reb');
}
$('abOrig').onclick = () => setAB('orig'); $('abReb').onclick = () => setAB('reb');
$('rPlay').onclick = () => {
  const ctx = ensureCtx(), dur = state.res[state.mode].buffer.length / SR;
  if (!film_.paused && ctx.state === 'running') { pauseFilm(true); return; }
  if (!film_.loop && songPos() >= dur - 0.05) { startSong(0); return; }
  resumeFilm(); keepAwake(false);
};
// the song map: waveform, playhead, the phrase box
function drawSongMap() {
  const c = $('rWave'); drawWave(c, state.song.chs, null, { norm: true });
  const dur = state.song.len / SR, box = $('phraseBox'), ph = state.phrase;
  box.style.left = `${ph.P * HOP / SR / dur * 100}%`; box.style.width = `${ph.phraseLen / SR / dur * 100}%`;
}
(() => {
  const map = document.querySelector('.songmap'), box = $('phraseBox');
  map.addEventListener('pointerdown', (e) => {
    if (e.target === box || !state.phrase) return;
    const r = map.getBoundingClientRect(), pos = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * state.song.len / SR;
    startSong(pos);
  });
  box.addEventListener('pointerdown', (e) => {
    e.stopPropagation(); box.setPointerCapture(e.pointerId);
    const r = map.getBoundingClientRect(), dur = state.song.len / SR, startX = e.clientX, startP = state.phrase.P;
    const S = D.sliceCount(state.song.len), n = state.phrase.n; let P = startP;
    const mv = (ev) => { P = Math.max(0, Math.min(S - n, Math.round(startP + (ev.clientX - startX) / r.width * dur * SR / HOP))); box.style.left = `${P * HOP / SR / dur * 100}%`; };
    const up = async () => {
      box.removeEventListener('pointermove', mv); box.removeEventListener('pointerup', up); box.removeEventListener('pointercancel', up);
      if (P === startP) return;
      state.P = P; $('loopNote').textContent = 'Moving the phrase: solving it again…';
      await computePhrase(); buildFilm(); drawSongMap();
      $('loopNote').textContent = `The film now uses ${fmtTime(P * HOP / SR, 1)}–${fmtTime((P * HOP + state.phrase.phraseLen) / SR, 1)}.`;
      if (film_.loop) startLoop(film_.loop.N);
    };
    box.addEventListener('pointermove', mv); box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
  });
})();

// copies per slice: loops the phrase and reacts at once
function sliderN() { const v = +$('nSlider').value; return state.mode === 'exact' ? EXACT_STOPS[v] : v; }
function setupSlider() {
  const s = $('nSlider');
  if (state.mode === 'exact') { s.min = 0; s.max = 5; s.step = 1; const n = state.res.exact.keepN; s.value = Math.max(0, EXACT_STOPS.indexOf(n)); }
  else { s.min = 4; s.max = 32; s.step = 1; s.value = state.res.keep.N; }
  $('nText').textContent = fmtInt(sliderN());
}
function loopBuffer(chs, head, len, X = 480) {       // a phrase that loops without a click: its tail fades into its head
  return chs.map(src => { const out = new Float32Array(len); for (let i = 0; i < len; i++) { const v = src[head + i] || 0; out[i] = i < X ? v * (i / X) + (src[head + len + i] || 0) * (1 - i / X) : v; } return out; });
}
async function phraseLoop(N) {
  const ph = state.phrase, song = state.song, head = ph.P * HOP;
  if (!ph.origLoop) ph.origLoop = makeBuffer(loopBuffer(song.chs, head, ph.phraseLen));
  if (state.mode === 'exact') {
    if (!ph.loops[N]) { const lv = ph.levels[N]; ph.loops[N] = { buf: makeBuffer(loopBuffer(song.mono ? [lv.L] : [lv.L, lv.R], HOP, ph.phraseLen)), note: `match ${fmtDb(lv.match)} · ${fmtInt(lv.counts.reduce((a, b) => a + b, 0))} copies` }; }
    return ph.loops[N];
  }
  if (!ph.keepLoops[N]) {
    $('loopNote').textContent = `Keep my sound, ${N} per slice: solving the phrase…`;
    const extra = Math.round(0.05 * SR), prep = state.res.keep.prep;
    const r = await pool.run('keepPhrase', () => {
      const L = song.chs[0].slice(head, head + ph.phraseLen + extra), R = song.mono ? null : song.chs[1].slice(head, head + ph.phraseLen + extra);
      return [{ L, R, prep, N, phraseLen: ph.phraseLen }, [L.buffer].concat(R ? [R.buffer] : [])];
    });
    ph.keepLoops[N] = { buf: makeBuffer(loopBuffer(song.mono ? [r.L] : [r.L, r.R], 0, Math.min(ph.phraseLen, r.L.length - 480))), note: `chroma ${r.chroma.toFixed(3)} · ${fmtInt(song.mono ? r.copies / 2 : r.copies)} copies` };
  }
  return ph.keepLoops[N];
}
let loopReq = 0;
async function startLoop(N) {
  const id = ++loopReq, lp = await phraseLoop(N); if (id !== loopReq) return;
  const ctx = ensureCtx(), ph = state.phrase, L = ph.phraseLen / SR;
  const pos = film_.loop ? ((((ctxNow() - film_.loop.t0) % L) + L) % L) : 0;
  stopAll();
  const when = ctx.currentTime + 0.02;
  audio.gSong.gain.cancelScheduledValues(0); audio.gSong.gain.setValueAtTime(1, ctx.currentTime);
  source(ph.origLoop, audio.gOrig, when, pos, [0, L]); source(lp.buf, audio.gReb, when, pos, [0, L]);
  film_.loop = { N, t0: when - pos, len: L }; setAB(film_.ab, true);
  if (ctx.state !== 'running') ctx.resume();
  film_.paused = false; $('rPlay').textContent = 'Pause'; $('loopOff').hidden = false;
  $('loopNote').textContent = `Looping the phrase at ${fmtInt(N)} per slice · ${lp.note}`;
}
$('nSlider').addEventListener('input', () => { $('nText').textContent = fmtInt(sliderN()); startLoop(sliderN()); });
$('loopOff').onclick = () => { startSong(state.phrase.P * HOP / SR); $('loopNote').textContent = ''; };
$('applyN').onclick = async () => {
  const N = sliderN(), mode = state.mode; $('applyN').disabled = true;
  const note = $('modeNote');
  try {
    const ui2 = inlineUI(note);
    const r = mode === 'exact' ? await computeExact(state.beepRun, N, ui2) : await computeKeep(state.beepRun, N, ui2, false);
    if (mode === 'keep') r.summary = state.res.keep.summary;
    state.res[mode] = r; if (mode === 'exact') { state.common = r.summary; }
    buildFilm(); note.textContent = `Whole song now at ${fmtInt(N)} per slice (${r.seconds.toFixed(1)} s).`;
    startSong(film_.loop ? state.phrase.P * HOP / SR : songPos());
    updateResultUI();
  } catch (e) { if (!e.cancelled) note.textContent = `Failed: ${e.message}`; }
  $('applyN').disabled = false;
};
function inlineUI(el) {
  return { start() {}, chunk() {}, progress({ done, total }) { el.textContent = `Working: ${fmtInt(done)} / ${fmtInt(total)} slices…`; } };
}
// mode switch: compute the other mode the first time it is chosen
let switching = false;
async function switchMode(mode) {
  if (mode === state.mode || switching) return;
  switching = true;
  try { await switchModeNow(mode); } finally { switching = false; }
}
async function switchModeNow(mode) {
  const note = $('modeNote');
  if (!state.res[mode]) {
    run = run || { cancelled: false, t0: performance.now() };
    $('mExact').disabled = $('mKeep').disabled = true;
    try {
      const r = mode === 'exact' ? await computeExact(state.beepRun, NK, inlineUI(note)) : await computeKeep(state.beepRun, 12, inlineUI(note), false);
      if (!r.summary) r.summary = state.common;
      state.res[mode] = r;
    } catch (e) { $('mExact').disabled = $('mKeep').disabled = false; if (!e.cancelled) note.textContent = `Failed: ${e.message}`; return; }
    $('mExact').disabled = $('mKeep').disabled = false;
  }
  const pos = songPos(), wasLoop = film_.loop;
  // keep at most the original and one rebuilt version decoded; the other one as 16-bit data
  const cur = state.res[mode]; if (!cur.buffer) { cur.buffer = await fromInt16(cur.pcm); cur.pcm = null; }
  const other = state.res[state.mode]; if (other && other.buffer) { other.pcm = await toInt16(other.buffer); other.buffer = null; }
  state.mode = mode; buildFilm(); setupSlider(); updateResultUI();
  note.textContent = mode === 'exact' ? 'Exact: sounds like the song.' : 'Keep my sound: your beep playing the song.';
  if (wasLoop) startLoop(sliderN()); else startSong(pos);
}
// in pieces, so a ten-minute song never holds the page for long
async function toInt16(buf) {
  const out = [];
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const x = buf.getChannelData(c), o = new Int16Array(x.length);
    for (let a = 0; a < x.length; a += 1 << 19) { const b = Math.min(x.length, a + (1 << 19)); for (let i = a; i < b; i++) o[i] = Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))); await yieldNow(); }
    out.push(o);
  }
  return out;
}
async function fromInt16(pcm) {
  const b = new AudioBuffer({ length: pcm[0].length, numberOfChannels: pcm.length, sampleRate: SR });
  for (let c = 0; c < pcm.length; c++) {
    const p = pcm[c], x = b.getChannelData(c);
    for (let a = 0; a < p.length; a += 1 << 19) { const e = Math.min(p.length, a + (1 << 19)); for (let i = a; i < e; i++) x[i] = p[i] / 32767; await yieldNow(); }
  }
  return b;
}
$('mExact').onclick = () => switchMode('exact'); $('mKeep').onclick = () => switchMode('keep');
function updateResultUI() {
  const r = state.res[state.mode];
  $('mExact').classList.toggle('on', state.mode === 'exact'); $('mKeep').classList.toggle('on', state.mode === 'keep');
  $('sMatch').textContent = state.mode === 'exact' ? fmtDb(r.match) : 'not the aim';
  $('sKept').textContent = `${Math.round(state.beepRun.kept * 100)}%`;
  $('sCopies').textContent = fmtInt(r.copies);
  setupSlider();
}
$('rTitle').addEventListener('input', () => { state.song.title = $('rTitle').value; if (film.data) film.data.title = state.song.title; });
$('replay').onclick = () => { $('film').classList.remove('result'); $('result').hidden = true; film_.result = false; startFilm(0); requestAnimationFrame(() => film.layout()); };
$('again').onclick = () => { stopAll(); if (audio.ctx && audio.ctx.state !== 'running') audio.ctx.resume(); film_.started = false; keepAwake(false); show('start'); requestAnimationFrame(() => { if (state.song) drawWave($('songWave'), state.song.chs, null, { norm: true }); if (state.beep) showBeep(); }); };
// save as 16-bit WAV, built in small pieces so the page never stalls; the share sheet when it takes files
$('save').onclick = async () => {
  const buf = state.res[state.mode].buffer, nc = buf.numberOfChannels, n = buf.length, chs = Array.from({ length: nc }, (_, c) => buf.getChannelData(c));
  $('save').disabled = true;
  const head = D.encodeWav(chs.map(c => c.subarray(0, 0))), hv = new DataView(head);
  hv.setUint32(4, 36 + n * nc * 2, true); hv.setUint32(40, n * nc * 2, true);
  const parts = [head], step = 1 << 16;
  for (let a = 0; a < n; a += step) {
    const m = Math.min(step, n - a), pcm = new Int16Array(m * nc);
    for (let i = 0; i < m; i++) for (let c = 0; c < nc; c++) { const v = Math.max(-1, Math.min(1, chs[c][a + i])); pcm[i * nc + c] = v < 0 ? v * 32768 : v * 32767; }
    parts.push(pcm); if ((a / step) % 8 === 7) await yieldNow();
  }
  const name = `${(state.song.title || 'one-beep').replace(/[\\/:*?"<>|]+/g, ' ').trim()} (one beep, ${state.mode === 'exact' ? 'exact' : 'keep my sound'}).wav`;
  const blob = new Blob(parts, { type: 'audio/wav' });
  let shared = false;
  try { const file = new File([blob], name, { type: 'audio/wav' }); if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: state.song.title }); shared = true; } } catch (e) { if (e && e.name === 'AbortError') shared = true; }
  if (!shared) { const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
  $('save').disabled = false;
};

/* ---------------- frame loop ---------------- */
let fps = { n: 0, t: performance.now(), reduced: false };
function frame() {
  requestAnimationFrame(frame);
  if (screen_ !== 'film' || !film.data) return;
  const now = performance.now();
  if (film_.result) {
    film.draw(FILM_LEN, { result: true, songPos: songPos() });
    const r = state.res[state.mode], dur = r.buffer ? r.buffer.length / SR : 0, pos = songPos();
    $('rTime').textContent = `${fmtTime(pos, 1)} / ${fmtTime(dur, 1)}`;
    const ph = $('rWave'); const pr = ph.getBoundingClientRect();
    drawPlayhead(pos / (state.song.len / SR));
    if (!film_.loop && pos >= dur - 0.02 && !film_.paused) { film_.paused = true; $('rPlay').textContent = 'Play'; }
  } else {
    const t = film_.started ? filmTime() : 0;
    film.draw(t, { idle: !film_.started });
    $('scrubFill').style.width = `${(Math.min(t, FILM_LEN) / FILM_LEN * 100).toFixed(2)}%`;
    $('scrubKnob').style.left = `${(Math.min(t, FILM_LEN) / FILM_LEN * 100).toFixed(2)}%`;
    $('fTime').textContent = `${fmtTime(t, 0)} / 1:00`;
    if (film_.started && t >= FILM_LEN) enterResult();
  }
  // a third fewer cloud dots if a second of frames averages below 45 fps
  fps.n++;
  if (now - fps.t >= 1000) {
    const rate = fps.n * 1000 / (now - fps.t); fps.n = 0; fps.t = now;
    const cloud = film_.result || (film_.started && filmTime() >= 53);
    if (cloud && !film_.paused && rate < 45 && !fps.reduced) { fps.reduced = true; dots.perSlice = Math.round(TOP * 2 / 3); }
  }
}
let lastPh = -1;
function drawPlayhead(frac) {
  const c = $('rWave'); let el = c._ph;
  if (!el) { el = document.createElement('div'); el.style.cssText = 'position:absolute;top:-4px;bottom:-4px;width:2px;margin-left:-1px;background:#fff;box-shadow:0 0 10px #fff,0 0 18px #29F0FF;pointer-events:none'; c.parentNode.appendChild(el); c._ph = el; }
  const v = `${(Math.max(0, Math.min(1, frac)) * 100).toFixed(2)}%`; if (v !== lastPh) { el.style.left = v; lastPh = v; }
}
requestAnimationFrame(frame);
let rz = 0;
addEventListener('resize', () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { if (screen_ === 'film') { film.layout(); if (film_.result) drawSongMap(); } if (screen_ === 'start') { if (state.song) drawWave($('songWave'), state.song.chs, null, { norm: true }); if (state.beep) showBeep(); } }); });

/* ---------------- self-tests page ---------------- */
async function selfTestPage() {
  show('selftest');
  const gl = document.createElement('canvas').getContext('webgl2');
  const env = [
    `Browser: ${navigator.userAgent}`,
    `Cores: ${cores} · workers: ${POOL} · device pixel ratio: ${devicePixelRatio}`,
    gl ? `WebGL2: yes · MAX_TEXTURE_SIZE ${gl.getParameter(gl.MAX_TEXTURE_SIZE)} · points up to ${gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]} px · float buffers ${gl.getExtension('EXT_color_buffer_float') ? 'yes' : 'no'} · half-float ${gl.getExtension('EXT_color_buffer_half_float') ? 'yes' : 'no'}` : 'WebGL2: no',
    `AudioWorklet: ${'AudioWorkletNode' in window ? 'yes' : 'no'} · Wake Lock: ${'wakeLock' in navigator ? 'yes' : 'no'} · audioSession: ${'audioSession' in navigator ? 'yes' : 'no'} · share files: ${navigator.canShare ? 'yes' : 'no'}`,
  ];
  $('envInfo').textContent = env.join('\n');
  const lines = [];
  const add = (r) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="${r.pass ? 'pass' : 'fail'}">${r.pass ? 'PASS' : 'FAIL'}</span> ${r.id}. ${r.name}<span class="v">${r.value} · ${r.ms} ms</span>`;
    $('testList').appendChild(li); lines.push(`${r.pass ? 'PASS' : 'FAIL'} ${r.id}. ${r.name}: ${r.value} (${r.ms} ms)`);
  };
  // in the page: decoding a mono 44.1 kHz WAV through the browser
  try {
    const t0 = performance.now(), x = new Float32Array(44100).map((_, i) => 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100));
    const b = await decodeAudio(D.encodeWav([x], 44100));
    add({ id: 'B1', name: 'Browser decodes a mono 44.1 kHz WAV to 48 kHz', pass: b.sampleRate === SR && Math.abs(b.length - SR) <= 2, value: `${b.numberOfChannels} ch, ${b.sampleRate} Hz, ${b.length} samples`, ms: Math.round(performance.now() - t0) });
  } catch (e) { add({ id: 'B1', name: 'Browser decodes a mono 44.1 kHz WAV to 48 kHz', pass: false, value: String(e), ms: 0 }); }
  const w = new Worker('selftest.js', { type: 'module' });
  w.onmessage = (e) => {
    const r = e.data;
    if (r.done) { $('testSummary').textContent = `${r.passed} / ${r.total} passed in ${r.seconds} s (one worker)`; lines.push(`${r.passed}/${r.total} passed in ${r.seconds} s`); w.terminate(); return; }
    add(r);
  };
  w.onerror = (e) => { $('testSummary').textContent = `Could not start the tests: ${e.message}`; };
  w.postMessage('run');
  $('copyReport').onclick = async () => { const ok = await copyText(['One Beep self-tests', ...env, '', ...lines].join('\n')); $('copyReport').textContent = ok ? 'Copied' : 'Copy report'; };
}

/* ---------------- start ---------------- */
async function init() {
  $('startInfo').textContent = `${cores} cores · ${POOL} worker${POOL > 1 ? 's' : ''}`;
  if (new URLSearchParams(location.search).has('selftest')) { selfTestPage(); return; }
  show('start');
  setSession('playback');
  const [demo, bb] = await Promise.all([pool.run('demo'), pool.run('builtInBeep')]);
  if (!state.song) setSong(makeBuffer([demo.L, demo.R]), 'Demo song');
  if (!state.beep) await setBeepRaw(bb.channels, bb.sr, 'Built-in beep · 440 Hz');
  window.__oneBeep = { state, film, dots, startFilm, filmTime, enterResult, pool };   // for testing
}
init();
