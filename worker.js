// One Beep — worker.js: runs the heavy jobs from dsp.js off the main thread.
import * as D from './dsp.js';
const { SR, HOP, NK } = D;

const PASSES = [1, 6, 32, 2048], LEVELS = [1, 6, 32, 128, 512, 2048];
// film timeline for the sounds of scenes 1–8 (seconds) — must agree with film.js
export const FILM = {
  len: 44, passStarts: [17.0, 23.76, 30.52, 37.28],
};

let cancelled = new Set();

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'cancel') { cancelled.add(m.job); return; }
  try {
    const out = jobs[m.type](m, (p) => self.postMessage({ id: m.id, progress: p }));
    if (out && out.__transfer) { const t = out.__transfer; delete out.__transfer; self.postMessage({ id: m.id, done: out }, t); }
    else self.postMessage({ id: m.id, done: out });
  } catch (err) {
    self.postMessage({ id: m.id, error: (err && (err.stack || err.message)) || String(err) });
  }
};

const buffersOf = (...arrs) => arrs.flat().filter(a => a && a.buffer).map(a => a.buffer).filter((b, i, all) => all.indexOf(b) === i);

const jobs = {
  demo() { const { L, R } = D.demoSong(); return { L, R, __transfer: [L.buffer, R.buffer] }; },
  builtInBeep() { const x = D.builtInBeep(); return { channels: [x], sr: SR, __transfer: [x.buffer] }; },

  prepBeep({ channels, sr }) {
    const r = D.prepareBeep(channels, sr);
    if (r.error) return r;
    return { ...r, __transfer: [r.samples.buffer] };
  },
  analyseBeep({ samples }) { return D.analyseBeep(samples); },

  resample({ channels, srIn }) { const out = channels.map(c => D.resample(c, srIn, SR)); return { channels: out, __transfer: buffersOf(out) }; },

  // one chunk of the whole song, Exact mode (or a single analysis for Keep mode's picture)
  exactChunk(m, progress) {
    const r = D.exactChunk({ ...m, onRound: (ch, round, match) => progress({ ch, round, match }) });
    return { ...r, __transfer: buffersOf(r.outs, r.picture, r.top, r.counts, r.E, r.S6, r.Ech) };
  },

  // the phrase: full coefficients, the passes, the moment and the film's sound for scenes 1–12
  phrase(m, progress) {
    const { segs, P, n, a, b, len, overtones, f0, mono, phraseLen, rows } = m;
    const r = D.exactChunk({ segs, s0: P, s1: P + n, a, b, len, overtones, rows, keepC: true, onRound: (ch, round, match) => progress({ ch, round, match }) });
    const cs = r.cs, nch = cs.length;
    // original phrase, phrase-relative sample 0 = song sample P*HOP
    const segFrom = (a - 1) * HOP, orig = segs.map(s => s.subarray(P * HOP - segFrom, P * HOP - segFrom + phraseLen));
    const above = cs.map(c => { const ab = new Uint16Array(n); for (let j = 0; j < n; j++) for (let k = 0; k < NK; k++) if (Math.abs(c[j * HOP + k]) > D.SILENT) ab[j]++; return ab; });
    const levels = {};
    for (const N of LEVELS) {
      const outs = cs.map(c => { const cp = D.pruneTopN(c, n, N), y = new Float32Array((n + 1) * HOP); D.synthSlices(cp, 0, n, overtones, y, 0); return y; });
      let e = 0, d = 0;
      for (let ch = 0; ch < nch; ch++) for (let i = 0; i < phraseLen; i++) { const x = orig[ch][i], y = outs[ch][i + HOP]; e += x * x; d += (x - y) ** 2; }
      const counts = new Uint32Array(n);                     // copies louder than −120 dBFS, per slice
      for (let j = 0; j < n; j++) for (const ab of above) counts[j] += Math.min(ab[j], N);
      levels[N] = { L: outs[0], R: outs[1] || outs[0], match: e > 0 ? 10 * Math.log10(e / d) : Infinity, counts };
    }
    // dots for the four passes: [time (s), pitch (Hz), level (dB), side (+1 right, −1 left)]
    const dots = {};
    for (const N of PASSES) {
      const list = [];
      for (let ch = 0; ch < nch; ch++) {
        const c = N >= NK ? cs[ch] : D.pruneTopN(cs[ch], n, N);
        for (let j = 0; j < n; j++) for (let k = 0; k < NK; k++) {
          const v = c[j * HOP + k]; if (!v) continue;
          const db = D.dbOf(v), f = D.pitchOf(k);
          if (db < -88 || f < 60 || f > 16000) continue;
          const side = mono ? 0 : (ch === 1 ? 1 : -1);
          list.push(j * HOP / SR, f, db, side);
        }
      }
      dots[N] = Float32Array.from(list);
    }
    // the moment: loudest slice of the phrase in its louder channel, its six largest copies
    let best = -1, bj = 0, bch = 0;
    for (let ch = 0; ch < nch; ch++) for (let j = 0; j < n; j++) { let e = 0; for (let k = 0; k < NK; k++) e += cs[ch][j * HOP + k] ** 2; if (e > best) { best = e; bj = j; bch = ch; } }
    const idx = Array.from({ length: NK }, (_, k) => k).sort((x, y) => Math.abs(cs[bch][bj * HOP + y]) - Math.abs(cs[bch][bj * HOP + x]));
    const six = idx.slice(0, 6).map(k => ({ k, c: cs[bch][bj * HOP + k], f: D.pitchOf(k) })).filter(s => s.c !== 0);
    while (six.length < 6) six.push({ k: 29 + six.length, c: 1e-6, f: D.pitchOf(29 + six.length) });   // only for silent songs
    const moment = { slice: bj, ch: mono ? -1 : bch, time: (P + bj) * HOP / SR, six };
    const film = filmSound({ overtones, f0, six, levels, phraseLen });
    const transfer = buffersOf(Object.values(levels).flatMap(l => [l.L, l.R, l.counts]), Object.values(dots), film.L, film.R);
    return { levels, dots, moment, film, pictureRows: r.picture, n, P, __transfer: transfer };
  },

  keepPrepare({ beep }) {
    const p = D.keepPrepare(beep);
    return { prep: p, __transfer: [] };
  },
  keepChunk(m) {
    const r = D.keepChunk(m);
    return { ...r, __transfer: [r.gains.buffer, r.blockE.buffer] };
  },
  keepRender({ prep, gains, S, len, blockE }) {
    const r = D.keepRender(prep, gains, S, len, blockE);
    let copies = 0; for (let i = 0; i < gains.length; i++) if (gains[i] > D.SILENT) copies++;
    return { L: r.L, R: r.R, notes: r.notes, copies, __transfer: [r.L.buffer, r.R.buffer] };
  },
  keepPhrase({ L, R, prep, N, phraseLen }) {
    const r = D.keepWhole(L, R, prep, N);
    const n = Math.min(phraseLen, L.length), chroma = D.chromaSimilarity([L.subarray(0, n), (R || L).subarray(0, n)], [r.L.subarray(0, n), r.R.subarray(0, n)]);
    let copies = 0; for (let i = 0; i < r.gains.length; i++) if (r.gains[i] > D.SILENT) copies++;
    return { L: r.L, R: r.R, chroma, copies, __transfer: [r.L.buffer, r.R.buffer] };
  },
};

// Sound of scenes 1–12, one 44-second stereo buffer (see film.js for the same times)
function filmSound({ overtones, f0, six, levels, phraseLen }) {
  const n = FILM.len * SR, L = new Float32Array(n), R = new Float32Array(n), A = new Float32Array(n);
  const c1 = Math.abs(six[0].c), f1 = six[0].f, up7 = c1 * Math.pow(10, 7 / 20);
  const put = (t, wave, gain = 1) => { const at = Math.round(t * SR); for (let i = 0; i < wave.length && at + i < n; i++) A[at + i] += wave[i] * gain; };
  const cw = (f, c) => D.copyWave(f, c, overtones);
  put(0.35, cw(f0, up7)); put(1.12, cw(f0, up7));                                   // 1
  put(2.10, cw(f0 * Math.pow(2, 0.5), up7)); put(2.90, cw(f1, up7));                // 2
  put(3.78, cw(f1, up7)); put(4.60, cw(f1, c1));                                    // 3
  put(5.47, cw(f1, c1)); put(6.30, cw(f1, -c1)); put(7.20, cw(f1, c1));             // 4
  for (const t of [8.75, 9.50]) { put(t, cw(f1, c1)); put(t + HOP / SR, cw(f1, -c1)); }   // 6
  const times7 = [10.15, 10.83, 11.53, 12.22, 12.90, 13.60];
  six.forEach((s, i) => put(times7[i], cw(s.f, s.c)));                              // 7
  const sum = new Float32Array(D.LEN); for (const s of six) { const w = cw(s.f, s.c); for (let i = 0; i < D.LEN; i++) sum[i] += w[i]; }
  for (const t of [14.70, 15.40, 16.10]) put(t, sum);                               // 8
  let pk = 0; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(A[i]));
  const g1 = pk > 0 ? Math.pow(10, -3 / 20) / pk : 1;
  for (let i = 0; i < n; i++) { L[i] = A[i] * g1; R[i] = A[i] * g1; }
  // passes 9–12, one shared gain: the song's own level, raised by up to 6 dB if the peak stays below −3 dBFS
  let pp = 0; for (const N of PASSES) for (const ch of [levels[N].L, levels[N].R]) for (let i = 0; i < ch.length; i++) pp = Math.max(pp, Math.abs(ch[i]));
  const gp = pp > 0 ? Math.min(2, Math.max(1, Math.pow(10, -3 / 20) / pp)) : 1;
  PASSES.forEach((N, p) => {
    const at = Math.round((FILM.passStarts[p]) * SR) - HOP, lv = levels[N];
    const end = Math.min(lv.L.length, HOP + phraseLen + HOP);
    for (let i = 0; i < end; i++) {
      const j = at + i; if (j < 0 || j >= n) continue;
      let f = 1; const tail = end - i; if (p === 3 && j > n - 2400) f = Math.max(0, (n - j) / 2400);   // fade into scene 13
      if (tail < 240) f *= tail / 240;
      L[j] += lv.L[i] * gp * f; R[j] += lv.R[i] * gp * f;
    }
  });
  return { L, R, g1, gp, peak1: pk };
}
