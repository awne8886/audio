// One Beep — selftest.js
// Runs in Node (`node selftest.js`) and in the page (index.html?selftest, inside a module worker).
import * as D from './dsp.js';
const { SR, HOP, LEN, NK } = D;

let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const fmt = (v, d = 1) => v === Infinity ? '∞' : Number.isFinite(v) ? v.toFixed(d) : String(v);

// one beep with overtones at given amplitudes (phases random), Σ A_h (h ≥ 2) scaled to `limit`
function beepWith(amps, limit = null) {
  const a = amps.slice(); let s = 0; for (let h = 1; h < a.length; h++) s += a[h];
  if (limit !== null && s > 0) for (let h = 1; h < a.length; h++) a[h] *= limit / s;
  return a.map((v, i) => { const th = i === 0 ? 0 : rnd() * 2 * Math.PI; return [v * Math.cos(th), v * Math.sin(th)]; });
}

export async function runSelfTests(report = (r) => console.log(r)) {
  const results = [], t00 = now();
  const test = async (id, name, fn) => {
    const t0 = now(); let r;
    try { r = await fn(); } catch (e) { r = { pass: false, value: 'error: ' + (e && e.message || e) }; }
    r = { id, name, ...r, ms: Math.round(now() - t0) };
    results.push(r); report(r);
    await new Promise(res => setTimeout(res, 0));
  };
  const demo = D.demoSong();
  const piece = (sec, from = 4) => [demo.L.slice(from * SR, (from + sec) * SR), demo.R.slice(from * SR, (from + sec) * SR)];
  const built = D.prepareBeep([D.builtInBeep()], SR);

  await test(1, 'Pitch k = 29 is 345.70 Hz; one copy is 85.33 ms', () => {
    const f = D.pitchOf(29), ms = D.COPY_MS;
    return { pass: f.toFixed(2) === '345.70' && ms.toFixed(2) === '85.33', value: `${f.toFixed(2)} Hz, ${ms.toFixed(2)} ms` };
  });

  await test(2, 'Fast analysis equals the formula (random input)', () => {
    const x = Float64Array.from({ length: LEN }, () => rnd() * 2 - 1), c = new Float64Array(NK);
    D.analyseSlice(x, 0, c, 0);
    let worst = 0;
    for (let k = 0; k < NK; k++) {
      let s = 0; for (let n = 0; n < LEN; n++) s += D.win[n] * x[n] * Math.cos(Math.PI / 2048 * (n + 1024.5) * (k + 0.5));
      worst = Math.max(worst, Math.abs(s / 1024 - c[k]));
    }
    return { pass: worst < 1e-6, value: `max diff ${worst.toExponential(2)}` };
  });

  await test(3, 'Fast sum equals adding each copy one by one', () => {
    const ot = beepWith([1, 0.3, 0.2, 0.1, 0.05]), c = Float64Array.from({ length: NK }, () => (rnd() * 2 - 1) * 0.01);
    const fast = new Float64Array(LEN), slow = new Float64Array(LEN), one = new Float32Array(LEN);
    D.addCopies(c, 0, ot, fast, 0);
    const one64 = new Float64Array(LEN);
    for (let k = 0; k < NK; k++) {
      // copyWave in double precision
      const f = D.pitchOf(k);
      for (let n = 0; n < LEN; n++) {
        const ph = 2 * Math.PI * f * (n + 1024.5) / SR; let v = 0;
        for (let h = 1; h <= ot.length && h * f < SR / 2; h++) v += ot[h - 1][0] * Math.cos(h * ph) - ot[h - 1][1] * Math.sin(h * ph);
        slow[n] += c[k] * D.win[n] * v;
      }
    }
    let worst = 0; for (let n = 0; n < LEN; n++) worst = Math.max(worst, Math.abs(fast[n] - slow[n]));
    // and the float32 helper used by the film agrees with the formula for one copy
    D.copyWave(D.pitchOf(29), 0.5, ot, one);
    const c1 = new Float64Array(NK); c1[29] = 0.5; D.addCopies(c1, 0, ot, one64, 0);
    let w1 = 0; for (let n = 0; n < LEN; n++) w1 = Math.max(w1, Math.abs(one[n] - one64[n]));
    return { pass: worst < 1e-6 && w1 < 1e-6, value: `max diff ${worst.toExponential(2)} (film copy ${w1.toExponential(2)})` };
  });

  await test(4, 'A copy plus its flipped copy is exactly 0', () => {
    const ot = beepWith([1, 0.4, 0.2]), c = new Float64Array(NK), m = new Float64Array(NK);
    for (let i = 0; i < 40; i++) { const k = Math.floor(rnd() * NK), v = rnd() * 2 - 1; c[k] = v; m[k] = -v; }
    const a = new Float64Array(LEN), b = new Float64Array(LEN); D.addCopies(c, 0, ot, a, 0); D.addCopies(m, 0, ot, b, 0);
    const p = D.copyWave(345.7, 0.3, ot), q = D.copyWave(345.7, -0.3, ot);
    let nz = 0; for (let n = 0; n < LEN; n++) { if (a[n] + b[n] !== 0) nz++; if (p[n] + q[n] !== 0) nz++; }
    return { pass: nz === 0, value: nz === 0 ? 'exactly 0' : `${nz} samples not 0` };
  });

  await test(5, 'Sine beep: match of 100 dB or better', () => {
    const x = piece(4)[0], r = D.rebuild(x, [[1, 0]], 200, 0);
    const m = r.match[r.match.length - 1];
    return { pass: m >= 100, value: `${fmt(m)} dB` };
  });

  await test(6, 'Beeps at the 0.7 limit reach 60 dB within 12 rounds', () => {
    const x = piece(3)[0], beeps = {
      '2nd overtone only': [[1, 0], [0.7, 0]],
      '2nd overtone, 90°': [[1, 0], [0, 0.7]],
      '3rd only': [[1, 0], [0, 0], [-0.7, 0]],
      'many overtones': beepWith(Array.from({ length: 40 }, (_, i) => 1 / (i + 1)), 0.7),
      'bright (even)': beepWith(Array.from({ length: 16 }, (_, i) => i === 0 ? 1 : i % 2 ? 1 : 0.2), 0.7),
      'built-in beep': built.overtones,
    };
    const out = []; let ok = true;
    for (const [name, ot] of Object.entries(beeps)) {
      const r = D.rebuild(x, ot, 60, 12), m = r.match[r.match.length - 1];
      out.push(`${name} ${fmt(m)} dB/${r.match.length - 1} rounds`); if (!(m >= 60)) ok = false;
    }
    return { pass: ok, value: out.join('; ') };
  });

  await test(7, 'Rebuilding in chunks also reaches 60 dB', () => {
    const chs = [demo.L, demo.R], out = []; let ok = true;
    const beeps = { 'many overtones': beepWith(Array.from({ length: 24 }, (_, i) => 1 / (i + 1)), 0.7), '2nd only': [[1, 0], [0.7, 0]], '4th only': [[1, 0], [0, 0], [0, 0], [0.7, 0]], 'built-in': built.overtones };
    for (const [name, ot] of Object.entries(beeps)) {
      const r = D.exactWhole(chs, ot, { chunk: 128 });
      out.push(`${name} ${fmt(r.match)} dB (margin ${D.marginFor(ot)})`); if (!(r.match >= 60)) ok = false;
    }
    return { pass: ok, value: out.join('; ') + '; 24 s stereo in chunks of 128 slices' };
  });

  await test(8, 'The match rises at every step: 1, 6, 32, 128, 512, 2,048', () => {
    const x = piece(6.75, 2)[1], len = x.length, S = D.sliceCount(len), seg = new Float32Array((S + 1) * HOP); seg.set(x, HOP);
    const ot = built.overtones, r = D.solveSegment(seg, ot, { judgeFrom: HOP, judgeTo: HOP + len });
    const ms = [];
    for (const n of [1, 6, 32, 128, 512, 2048]) {
      const c = D.pruneTopN(r.c, S, n), y = new Float32Array(seg.length); D.synthSlices(c, 0, S, ot, y, 0);
      ms.push(D.matchDb([x], [y.subarray(HOP, HOP + len)]));
    }
    const rising = ms.every((m, i) => i === 0 || m > ms[i - 1]);
    return { pass: rising && ms[5] >= 60, value: ms.map(m => fmt(m)).join(' < ') + ' dB' };
  });

  await test(9, 'Keep my sound, demo song, 12 copies: chroma ≥ 0.85', () => {
    const prep = D.keepPrepare(built), r = D.keepWhole(demo.L, demo.R, prep, 12);
    const sim = D.chromaSimilarity([demo.L, demo.R], [r.L, r.R]);
    return { pass: sim >= 0.85, value: `chroma ${sim.toFixed(3)} (${r.notes} notes)` };
  });

  await test(10, 'Silence, a 1,000-sample song, a mono file, a 44.1 kHz file', () => {
    const notes = [];
    const sil = D.exactWhole([new Float32Array(SR), new Float32Array(SR)], built.overtones);
    const silOk = sil.match === Infinity && sil.out[0].every(v => v === 0);
    notes.push(`silence ${silOk ? 'ok' : 'FAIL'}`);
    const short = piece(1000 / SR, 5), rs = D.exactWhole(short, built.overtones);
    notes.push(`1,000 samples ${fmt(rs.match)} dB`);
    const prep = D.keepPrepare(built), ks = D.keepWhole(short[0], short[1], prep, 12), kz = D.keepWhole(new Float32Array(SR), new Float32Array(SR), prep, 12);
    const kOk = ks.L.length === 1000 && ks.L.every(Number.isFinite) && kz.L.every(v => v === 0);
    notes.push(`keep short/silent ${kOk ? 'ok' : 'FAIL'}`);
    const monoWav = D.encodeWav([piece(1.5)[0]], SR), mono = D.decodeWav(monoWav), rm = D.exactWhole(mono.channels, built.overtones);
    notes.push(`mono ${mono.channels.length} ch ${fmt(rm.match)} dB`);
    const src441 = D.resample(piece(1.5)[0], SR, 44100), wav441 = D.decodeWav(D.encodeWav([src441, src441], 44100));
    const up = wav441.channels.map(c => D.resample(c, wav441.sampleRate, SR)), r441 = D.exactWhole(up, built.overtones);
    notes.push(`44.1 kHz → ${up[0].length} samples ${fmt(r441.match)} dB`);
    const short2 = D.cleanBeep([new Float32Array(500).map((_, i) => Math.sin(i / 5))], SR), silentBeep = D.cleanBeep([new Float32Array(SR)], SR);
    notes.push(`beep too short → "${short2.error}", silent → "${silentBeep.error}"`);
    const pass = silOk && rs.match >= 60 && kOk && mono.channels.length === 1 && rm.match >= 60 && wav441.sampleRate === 44100 && r441.match >= 60 && short2.error === 'short' && silentBeep.error === 'silent';
    return { pass, value: notes.join('; ') };
  });

  await test(11, 'Beep analysis: built-in 440 Hz, and a gliding "meow" gets straightened', () => {
    const f = built.f0;
    const n = Math.round(0.6 * SR), meow = new Float32Array(n); let ph = 0;
    for (let i = 0; i < n; i++) { const t = i / SR, f0 = 520 + 160 * Math.sin(Math.PI * t / 0.6); ph += 2 * Math.PI * f0 / SR; meow[i] = Math.sin(t * Math.PI / 0.6) * (Math.sin(ph) + 0.4 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph)); }
    const mb = D.prepareBeep([meow], SR), kp = D.keepPrepare(mb);
    const clap = new Float32Array(4000).map((_, i) => (rnd() * 2 - 1) * Math.exp(-i / 600)), cb = D.prepareBeep([clap], SR);
    const pass = Math.abs(f / 440 - 1) < 0.002 && kp.straightened && cb.f0 > 80 && cb.f0 < 5000;
    return { pass, value: `built-in ${f.toFixed(2)} Hz (kept ${(built.kept * 100).toFixed(0)}%); meow ${mb.f0.toFixed(0)} Hz, wander ${kp.wander.toFixed(0)} cents, straightened ${kp.straightened}; clap → ${cb.f0.toFixed(0)} Hz (${cb.method})` };
  });

  await test(12, 'Speed: 30 s stereo, many-overtone beep, one thread', () => {
    const chs = [demo.L.slice(0, 24 * SR), demo.R.slice(0, 24 * SR)], ot = beepWith(Array.from({ length: 40 }, (_, i) => 1 / (i + 1)), 0.7);
    const t0 = now(), r = D.exactWhole(chs, ot), dt = (now() - t0) / 1000;
    return { pass: r.match >= 60, value: `${dt.toFixed(1)} s for 24 s of stereo (${(dt / 24 * 240).toFixed(0)} s per 4 min on one thread), ${fmt(r.match)} dB` };
  });

  const passed = results.filter(r => r.pass).length;
  const summary = { done: true, passed, total: results.length, seconds: ((now() - t00) / 1000).toFixed(1) };
  report(summary);
  return { results, summary };
}

// entry points
const isNode = typeof process !== 'undefined' && process.versions && process.versions.node && typeof window === 'undefined' && typeof WorkerGlobalScope === 'undefined';
if (isNode) {
  runSelfTests((r) => {
    if (r.done) { console.log(`\n${r.passed}/${r.total} passed in ${r.seconds} s`); if (r.passed !== r.total) process.exitCode = 1; }
    else console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${String(r.id).padStart(2)}  ${r.name}\n          ${r.value}  (${r.ms} ms)`);
  });
} else if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = (e) => { if (e.data === 'run') runSelfTests((r) => self.postMessage(r)); };
}
