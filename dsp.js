// One Beep — dsp.js
// Pure signal processing, shared by the page, the workers and the self-tests.
// No browser APIs in here: everything takes and returns typed arrays.

export const SR = 48000, HOP = 2048, LEN = 4096, BIG = 8192, NK = 2048;
export const COPY_MS = LEN / SR * 1000;                     // 85.33 ms
export const pitchOf = (k) => (k + 0.5) * SR / LEN;         // (k + 0.5) × 11.71875 Hz
export const TOP = 420;                                     // loudest copies kept per slice for the cloud
export const PIC_LO = 40, PIC_HI = 16000;                   // whole-song picture range
export const dbOf = (c) => 20 * Math.log10(Math.abs(c));
// one byte per level: 255 = 0 dBFS, 0.5 dB steps, 0 = nothing (below −127 dBFS)
export const qOf = (c) => { const a = Math.abs(c); if (!(a > 0)) return 0; const q = Math.round(255 + 40 * Math.log10(a)); return q < 0 ? 0 : q > 255 ? 255 : q; };
export const dbOfQ = (q) => (q - 255) / 2;
export const SILENT = 1e-6;                                 // −120 dBFS: copies quieter than this are not counted

/* ================================================================
   Section 1 — the reference code from the appendix (unchanged maths)
   ================================================================ */

export const win = Float64Array.from({ length: LEN }, (_, n) => Math.sin(Math.PI * (n + 0.5) / LEN));

export function makeFFT(n) {                                // in-place complex FFT, unscaled, sign = -1 or +1
  const bits = Math.log2(n), rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  return (re, im, sign) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = sign * sin[k * step];
        for (let i = k; i < n; i += size) {
          const j = i + half, a = re[j] * wr - im[j] * wi, b = re[j] * wi + im[j] * wr;
          re[j] = re[i] - a; im[j] = im[i] - b; re[i] += a; im[i] += b;
        }
      }
    }
  };
}
const fftCache = new Map();
export const fftOf = (n) => { if (!fftCache.has(n)) fftCache.set(n, makeFFT(n)); return fftCache.get(n); };
const fft1k = fftOf(1024), fft4k = fftOf(4096);

// analyse one slice: x[at .. at+4096) -> out[to .. to+2048); out[k] = signed peak level of the copy at pitch k
const tw = Array.from({ length: 1024 }, (_, i) => -Math.PI * (i + 0.125) / HOP);
const tc = Float64Array.from(tw, Math.cos), ts = Float64Array.from(tw, Math.sin);
const fold = new Float64Array(HOP), ar = new Float64Array(1024), ai = new Float64Array(1024);
export function analyseSlice(x, at, out, to) {
  for (let n = 0; n < 1024; n++) {
    fold[n] = -win[3072 + n] * x[at + 3072 + n] - win[3071 - n] * x[at + 3071 - n];
    fold[1024 + n] = win[n] * x[at + n] - win[2047 - n] * x[at + 2047 - n];
  }
  for (let i = 0; i < 1024; i++) { const a = fold[2 * i], b = fold[2047 - 2 * i]; ar[i] = a * tc[i] - b * ts[i]; ai[i] = a * ts[i] + b * tc[i]; }
  fft1k(ar, ai, -1);
  for (let i = 0; i < 1024; i++) {
    out[to + 2 * i] = (ar[i] * tc[i] - ai[i] * ts[i]) / 1024;
    out[to + 2047 - 2 * i] = -(ar[i] * ts[i] + ai[i] * tc[i]) / 1024;
  }
}

// add one slice of beep copies to y. c[from + k] = signed level at pitch k. overtones[h-1] = [re, im] of A_h * e^(i*theta_h)
const H = BIG / 2, gr = new Float64Array(H + 1), gi = new Float64Array(H + 1), zr = new Float64Array(H), zi = new Float64Array(H);
const angle = (f) => Float64Array.from({ length: H }, (_, q) => f(2 * Math.PI * q / BIG));
const pr = angle(a => Math.cos(a * 1024.5)), pi = angle(a => Math.sin(a * 1024.5)), wr = angle(Math.cos), wi = angle(Math.sin);
export function addCopies(c, from, overtones, y, at) {
  gr.fill(0); gi.fill(0);
  for (let h = 1; h <= overtones.length; h++) {
    const [re, im] = overtones[h - 1]; if (re * re + im * im < 1e-10) continue;
    for (let k = 0, q = h; k < HOP && q < H; k++, q += 2 * h) { gr[q] += c[from + k] * re; gi[q] += c[from + k] * im; }
  }
  for (let q = 0; q < H; q++) { const a = gr[q], b = gi[q]; gr[q] = a * pr[q] - b * pi[q]; gi[q] = a * pi[q] + b * pr[q]; }
  for (let q = 0; q < H; q++) {
    const a = gr[q], b = gi[q], d = gr[H - q], e = -gi[H - q], sr = a - d, si = b - e;
    zr[q] = (a + d - (sr * wi[q] + si * wr[q])) / 2; zi[q] = (b + e + (sr * wr[q] - si * wi[q])) / 2;
  }
  fft4k(zr, zi, 1);
  for (let n = 0; n < LEN / 2; n++) { y[at + 2 * n] += zr[n] * win[2 * n]; y[at + 2 * n + 1] += zi[n] * win[2 * n + 1]; }
}

// rebuild one mono chunk; returns { y, c, slices, match } where match[i] = dB after round i
export function rebuild(x, overtones, target = 60, maxRounds = 12) {
  const slices = Math.ceil(x.length / HOP) + 1, size = (slices + 1) * HOP, song = new Float32Array(size);
  song.set(x, HOP);
  const r = solveSegment(song, overtones, { judgeFrom: HOP, judgeTo: HOP + x.length, target, maxRounds });
  return { y: r.y.subarray(HOP, HOP + x.length), c: r.c, slices, match: r.match };
}

/* ================================================================
   Exact mode, generalised for chunks
   seg: one channel, slice j starts at seg[j * HOP]; seg.length = (slices + 1) * HOP.
   Only seg[judgeFrom .. judgeTo) counts for the match.
   ================================================================ */
export function solveSegment(seg, overtones, opts = {}) {
  return opts.plain ? solvePlain(seg, overtones, opts) : solveFast(seg, overtones, opts);
}

// Same rounds as the plain loop (rebuild, subtract from the song, analyse what's missing), but every
// round's correction is combined with all earlier ones so that the error left over is as small as it can be
// (GMRES with the analysis as preconditioner). It never does worse than the plain loop at any round, and its
// memory is one time-domain vector per round. The error is fitted where two slices overlap.
// The lowest pitches are special: their overtones land on other low pitches (and on themselves, through
// leakage), which makes the rounds slow for songs with deep bass. Copies look the same in every slice, so the
// effect of low copies on the analysis of low pitches in the same and neighbouring slices is three fixed
// K0 × K0 matrices. Each round inverts that small block-tridiagonal system exactly (block Thomas algorithm).
export const K0 = 32;
const lowCache = new WeakMap();
function lowBlocks(overtones) {
  if (lowCache.has(overtones)) return lowCache.get(overtones);
  const M = [new Float64Array(K0 * K0), new Float64Array(K0 * K0), new Float64Array(K0 * K0)];  // U (t+1 -> t), D, L (t-1 -> t)
  const c = new Float64Array(3 * HOP), y = new Float64Array(4 * HOP), d = new Float64Array(HOP);
  for (let k = 0; k < K0; k++) {
    c.fill(0); y.fill(0); c[HOP + k] = 1;
    for (let t = 0; t < 3; t++) addCopies(c, t * HOP, overtones, y, t * HOP);
    for (let t = 0; t < 3; t++) { analyseSlice(y, t * HOP, d, 0); for (let r = 0; r < K0; r++) M[t][r * K0 + k] = d[r]; }
  }
  const b = { U: M[0], D: M[1], L: M[2], fact: new Map() };
  lowCache.set(overtones, b); return b;
}
const mm = (A, B, n) => { const C = new Float64Array(n * n); for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) { const a = A[i * n + k]; if (a) for (let j = 0; j < n; j++) C[i * n + j] += a * B[k * n + j]; } return C; };
function inv(A, n) {
  const a = Float64Array.from(A), I = new Float64Array(n * n); for (let i = 0; i < n; i++) I[i * n + i] = 1;
  for (let col = 0; col < n; col++) {
    let p = col; for (let r = col + 1; r < n; r++) if (Math.abs(a[r * n + col]) > Math.abs(a[p * n + col])) p = r;
    if (p !== col) for (let j = 0; j < n; j++) { let t = a[col * n + j]; a[col * n + j] = a[p * n + j]; a[p * n + j] = t; t = I[col * n + j]; I[col * n + j] = I[p * n + j]; I[p * n + j] = t; }
    const piv = a[col * n + col]; for (let j = 0; j < n; j++) { a[col * n + j] /= piv; I[col * n + j] /= piv; }
    for (let r = 0; r < n; r++) if (r !== col) { const f = a[r * n + col]; if (f) for (let j = 0; j < n; j++) { a[r * n + j] -= f * a[col * n + j]; I[r * n + j] -= f * I[col * n + j]; } }
  }
  return I;
}
function lowFactor(b, T) {
  if (b.fact.has(T)) return b.fact.get(T);
  const n = K0, Ci = [], Di = [];                            // Di[t] = (D - L C[t-1])^-1, Ci[t] = Di[t] U
  for (let t = 0; t < T; t++) {
    const den = Float64Array.from(b.D);
    if (t > 0) { const LC = mm(b.L, Ci[t - 1], n); for (let i = 0; i < n * n; i++) den[i] -= LC[i]; }
    const di = inv(den, n); Di.push(di); Ci.push(mm(di, b.U, n));
  }
  const f = { Ci, Di }; if (b.fact.size > 4) b.fact.clear(); b.fact.set(T, f); return f;
}
function lowSolve(z, T, b) {                                 // replace the low pitches of z by (I + O_low)^-1 applied to them
  const n = K0, { Ci, Di } = lowFactor(b, T), g = new Float64Array(T * n), tmp = new Float64Array(n);
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < n; i++) { let s = z[t * HOP + i]; if (t > 0) for (let j = 0; j < n; j++) s -= b.L[i * n + j] * g[(t - 1) * n + j]; tmp[i] = s; }
    const di = Di[t]; for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < n; j++) s += di[i * n + j] * tmp[j]; g[t * n + i] = s; }
  }
  for (let t = T - 2; t >= 0; t--) { const ci = Ci[t]; for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < n; j++) s += ci[i * n + j] * g[(t + 1) * n + j]; g[t * n + i] -= s; } }
  for (let t = 0; t < T; t++) for (let i = 0; i < n; i++) z[t * HOP + i] = g[t * n + i];
}

function solveFast(seg, overtones, { target = 60, maxRounds = 12, onRound, low = true } = {}) {
  const lb = low ? lowBlocks(overtones) : null;
  const size = seg.length, slices = size / HOP - 1, n = slices * HOP, lo = HOP, hi = size - HOP;
  const c = new Float32Array(n), match = [];
  let energy = 0; for (let i = lo; i < hi; i++) energy += seg[i] * seg[i];
  if (energy === 0) return { y: new Float32Array(size), c, slices, match: [Infinity], energy: 0, error: 0, rounds: 0 };
  const beta = Math.sqrt(energy), V = [], Hm = [], cs = [], sn = [], g = [beta];
  const v0 = new Float32Array(size); for (let i = lo; i < hi; i++) v0[i] = seg[i] / beta; V.push(v0);
  const z = new Float32Array(n);
  let j = 0, resid = beta;
  for (; ; j++) {
    // w = P S A v_j
    const w = new Float64Array(size), vj = V[j];
    for (let t = 0; t < slices; t++) analyseSlice(vj, t * HOP, z, t * HOP);
    if (lb) lowSolve(z, slices, lb);
    const wy = new Float32Array(size); for (let t = 0; t < slices; t++) addCopies(z, t * HOP, overtones, wy, t * HOP);
    for (let i = lo; i < hi; i++) w[i] = wy[i];
    const h = new Float64Array(j + 2);
    for (let i = 0; i <= j; i++) {                           // modified Gram–Schmidt
      const vi = V[i]; let s = 0; for (let k = lo; k < hi; k++) s += w[k] * vi[k];
      h[i] = s; for (let k = lo; k < hi; k++) w[k] -= s * vi[k];
    }
    let nw = 0; for (let k = lo; k < hi; k++) nw += w[k] * w[k]; nw = Math.sqrt(nw); h[j + 1] = nw;
    for (let i = 0; i < j; i++) { const a = h[i], b = h[i + 1]; h[i] = cs[i] * a + sn[i] * b; h[i + 1] = -sn[i] * a + cs[i] * b; }
    const r = Math.hypot(h[j], h[j + 1]); cs[j] = r ? h[j] / r : 1; sn[j] = r ? h[j + 1] / r : 0;
    h[j] = r; h[j + 1] = 0; g[j + 1] = -sn[j] * g[j]; g[j] = cs[j] * g[j];
    Hm.push(h); resid = Math.abs(g[j + 1]);
    match.push(10 * Math.log10(energy / (resid * resid)));
    if (onRound) onRound(j, match[j]);
    const done = match[j] >= target || j >= maxRounds || !(nw > beta * 1e-12);
    if (done) break;
    const vn = new Float32Array(size); for (let k = lo; k < hi; k++) vn[k] = w[k] / nw; V.push(vn);
  }
  // solution: u = Σ y_i v_i, c = A u
  const m = j + 1, y = new Float64Array(m);
  for (let i = m - 1; i >= 0; i--) { let s = g[i]; for (let k = i + 1; k < m; k++) s -= Hm[k][i] * y[k]; y[i] = s / Hm[i][i]; }
  const u = new Float64Array(size); for (let i = 0; i < m; i++) { const vi = V[i], yi = y[i]; for (let k = lo; k < hi; k++) u[k] += yi * vi[k]; }
  for (let t = 0; t < slices; t++) analyseSlice(u, t * HOP, c, t * HOP);
  if (lb) lowSolve(c, slices, lb);
  const out = new Float32Array(size); for (let t = 0; t < slices; t++) addCopies(c, t * HOP, overtones, out, t * HOP);
  let error = 0; for (let i = lo; i < hi; i++) { const d = seg[i] - out[i]; error += d * d; }
  match[match.length - 1] = 10 * Math.log10(energy / error);  // the true figure for the last round
  return { y: out, c, slices, match, energy, error, rounds: m };
}

function solvePlain(seg, overtones, { judgeFrom = HOP, judgeTo = seg.length - HOP, target = 60, maxRounds = 12, onRound } = {}) {
  const size = seg.length, slices = size / HOP - 1;
  const c = new Float32Array(slices * HOP), d = new Float32Array(HOP), match = [];
  let energy = 0; for (let i = judgeFrom; i < judgeTo; i++) energy += seg[i] * seg[i];
  if (energy === 0) return { y: new Float32Array(size), c, slices, match: [Infinity], energy: 0, error: 0, rounds: 0 };
  let missing = seg, y = new Float32Array(size), next = new Float32Array(size), error = 0;
  for (let round = 0; ; round++) {
    for (let t = 0; t < slices; t++) { analyseSlice(missing, t * HOP, d, 0); const o = t * HOP; for (let k = 0; k < HOP; k++) c[o + k] += d[k]; }
    y.fill(0); for (let t = 0; t < slices; t++) addCopies(c, t * HOP, overtones, y, t * HOP);
    error = 0;
    for (let i = 0; i < size; i++) { const m = seg[i] - y[i]; next[i] = m; if (i >= judgeFrom && i < judgeTo) error += m * m; }
    match.push(10 * Math.log10(energy / error));
    if (onRound) onRound(round, match[round]);
    if (match[round] >= target || round >= maxRounds) return { y, c, slices, match, energy, error, rounds: round + 1 };
    if (missing === seg) missing = new Float32Array(size);
    const t = missing; missing = next; next = t;
  }
}

// keep the N largest |c| in each slice (solve once with all 2,048, then prune)
export function pruneTopN(c, slices, n) {
  if (n >= HOP) return c;
  const out = new Float32Array(c.length), mag = new Float32Array(HOP);
  for (let t = 0; t < slices; t++) {
    const o = t * HOP;
    for (let k = 0; k < HOP; k++) mag[k] = Math.abs(c[o + k]);
    const sorted = mag.slice().sort();                       // ascending
    const thr = sorted[HOP - n];
    let left = 0; for (let k = HOP - n; k < HOP; k++) if (sorted[k] > thr) left++;
    let ties = n - left;                                     // how many copies exactly at the threshold may stay
    for (let k = 0; k < HOP; k++) {
      const m = mag[k];
      if (m > thr || (m === thr && ties-- > 0)) out[o + k] = c[o + k];
    }
  }
  return out;
}

// synthesise slices [from, from+count) of c (slice j at c[j*HOP]) into y, slice j landing at y[at + (j-from)*HOP]
export function synthSlices(c, from, count, overtones, y, at = 0) {
  for (let j = 0; j < count; j++) addCopies(c, (from + j) * HOP, overtones, y, at + j * HOP);
  return y;
}

// one copy, drawn directly from the formula: c · w[n] · beep(φ), φ = 2π f (n + 1024.5) / SR
export function copyWave(f, c, overtones, out = new Float32Array(LEN)) {
  const H2 = overtones.length;
  for (let n = 0; n < LEN; n++) {
    const ph = 2 * Math.PI * f * (n + 1024.5) / SR, c1 = Math.cos(ph), s1 = Math.sin(ph);
    let cr = c1, ci = s1, v = 0;                            // e^(i h φ), h = 1
    for (let h = 1; h <= H2; h++) {
      if (h * f >= SR / 2) break;
      const [re, im] = overtones[h - 1];
      v += re * cr - im * ci;                               // Re(A e^{iθ} e^{ihφ}) = A cos(hφ + θ)
      const t = cr * c1 - ci * s1; ci = cr * s1 + ci * c1; cr = t;
    }
    out[n] = c * win[n] * v;
  }
  return out;
}

/* ================================================================
   Summaries the page keeps for the whole song (memory-light)
   ================================================================ */
export function pictureRowMap(rows, lo = PIC_LO, hi = PIC_HI) {
  const k0 = new Int16Array(rows), k1 = new Int16Array(rows), ratio = Math.log(hi / lo);
  for (let r = 0; r < rows; r++) {
    const fa = lo * Math.exp(ratio * r / rows), fb = lo * Math.exp(ratio * (r + 1) / rows);
    let a = Math.ceil(fa / (SR / LEN) - 0.5), b = Math.ceil(fb / (SR / LEN) - 0.5) - 1;
    if (b < a) a = b = Math.round(Math.sqrt(fa * fb) / (SR / LEN) - 0.5);
    k0[r] = Math.max(0, Math.min(NK - 1, a)); k1[r] = Math.max(0, Math.min(NK - 1, b));
  }
  return { k0, k1 };
}

// cs = [cL, cR] (cR null for mono). Summaries for slices [from, from+count) of those arrays.
export function summarize(cs, from, count, rows = 512) {
  const mono = !cs[1], map = pictureRowMap(rows);
  const picture = new Uint8Array(count * rows), top = new Uint8Array(count * TOP * 3);
  const counts = new Uint32Array(count), E = new Float32Array(count), S6 = new Float32Array(count), Ech = new Float32Array(count * 2);
  const qk = new Uint8Array(NK), chk = new Uint8Array(NK), negk = new Uint8Array(NK), hist = new Uint32Array(256), top6 = new Float64Array(6);
  for (let j = 0; j < count; j++) {
    const o = (from + j) * HOP; let n = 0;
    for (let ch = 0; ch < (mono ? 1 : 2); ch++) {
      const c = cs[ch]; let e = 0; top6.fill(0);
      for (let k = 0; k < NK; k++) {
        const v = c[o + k], s = v * v; e += s; if (Math.abs(v) > SILENT) n++;
        if (s > top6[5]) { let i = 5; while (i > 0 && top6[i - 1] < s) { top6[i] = top6[i - 1]; i--; } top6[i] = s; }
      }
      Ech[j * 2 + ch] = e; E[j] += e; for (let i = 0; i < 6; i++) S6[j] += top6[i];
    }
    if (mono) Ech[j * 2 + 1] = Ech[j * 2];
    counts[j] = n;
    hist.fill(0);
    for (let k = 0; k < NK; k++) {
      const a = cs[0][o + k], b = mono ? a : cs[1][o + k], useR = Math.abs(b) > Math.abs(a), v = useR ? b : a;
      const q = qOf(v); qk[k] = q; chk[k] = useR ? 1 : 0; negk[k] = v < 0 ? 1 : 0; hist[q]++;
    }
    const pp = j * rows;
    for (let r = 0; r < rows; r++) { let m = 0; for (let k = map.k0[r]; k <= map.k1[r]; k++) if (qk[k] > m) m = qk[k]; picture[pp + r] = m; }
    // 420 loudest, sorted loudest first (counting sort on the level byte)
    let tp = j * TOP * 3, taken = 0;
    for (let q = 255; q >= 1 && taken < TOP; q--) {
      if (!hist[q]) continue;
      for (let k = 0; k < NK && taken < TOP; k++) if (qk[k] === q) {
        top[tp++] = k & 255; top[tp++] = (k >> 8) | (chk[k] << 3) | (negk[k] << 4); top[tp++] = q; taken++;
      }
    }
  }
  return { picture, top, counts, E, S6, Ech, rows };
}

/* ================================================================
   Section 2 — preparing the beep
   ================================================================ */
// windowed-sinc resampler (Blackman, 24 zero crossings), table-driven
export function resample(x, srIn, srOut) {
  if (srIn === srOut) return Float32Array.from(x);
  const ratio = srOut / srIn, n = Math.max(1, Math.floor(x.length * ratio));
  const cut = Math.min(1, ratio) * 0.96, Z = 24, half = Math.ceil(Z / cut), RES = 512;
  const table = new Float32Array(half * RES + 2);
  for (let i = 0; i < table.length; i++) {
    const u = i / RES, a = Math.PI * cut * u;
    const s = u === 0 ? 1 : Math.sin(a) / a, wv = u >= half ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * u / half) + 0.08 * Math.cos(2 * Math.PI * u / half);
    table[i] = cut * s * wv;
  }
  const y = new Float32Array(n), L = x.length;
  for (let i = 0; i < n; i++) {
    const pos = i / ratio, j0 = Math.floor(pos); let s = 0;
    for (let j = j0 - half + 1; j <= j0 + half; j++) {
      if (j < 0 || j >= L) continue;
      const u = Math.abs(j - pos) * RES, iu = u | 0;
      if (iu >= table.length - 1) continue;
      s += x[j] * (table[iu] + (table[iu + 1] - table[iu]) * (u - iu));
    }
    y[i] = s;
  }
  return y;
}

export function biquadHighpass(x, fc, sr = SR) {
  const w0 = 2 * Math.PI * fc / sr, alpha = Math.sin(w0) / (2 * Math.SQRT1_2), cw = Math.cos(w0);
  const a0 = 1 + alpha, b0 = (1 + cw) / 2 / a0, b1 = -(1 + cw) / a0, b2 = b0, a1 = -2 * cw / a0, a2 = (1 - alpha) / a0;
  const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = x[i], o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = o; y[i] = o; }
  return y;
}

// McLeod pitch method on x[a .. a+W): returns { f, clarity, rms }
const nsdfBufs = new Map();
export function mpm(x, a, W, fmin = 55, fmax = 4000) {
  let N = 1; while (N < 2 * W) N *= 2;
  if (!nsdfBufs.has(N)) nsdfBufs.set(N, { re: new Float64Array(N), im: new Float64Array(N), P: new Float64Array(N + 1), n: new Float64Array(N) });
  const { re, im, P, n } = nsdfBufs.get(N), fft = fftOf(N);
  re.fill(0); im.fill(0);
  let e = 0;
  for (let i = 0; i < W; i++) { const v = a + i < x.length ? x[a + i] : 0; re[i] = v; P[i + 1] = P[i] + v * v; e += v * v; }
  const rms = Math.sqrt(e / W);
  if (e <= 1e-12) return { f: 0, clarity: 0, rms };
  fft(re, im, -1);
  for (let i = 0; i < N; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
  fft(re, im, 1);
  const tMin = Math.max(2, Math.floor(SR / fmax)), tMax = Math.min(W - 2, Math.ceil(SR / fmin));
  for (let t = 0; t <= tMax + 1; t++) { const m = P[W - t] + P[W] - P[t]; n[t] = m > 0 ? 2 * (re[t] / N) / m : 0; }
  // key maxima: one per positive region, after the first dip below zero
  let t = 1; while (t <= tMax && n[t] > 0) t++;
  const peaks = [];
  while (t <= tMax) {
    while (t <= tMax && n[t] <= 0) t++;
    let best = -1, bt = -1;
    while (t <= tMax && n[t] > 0) { if (n[t] > best && t >= tMin) { best = n[t]; bt = t; } t++; }
    if (bt > 0) peaks.push(bt);
  }
  if (!peaks.length) return { f: 0, clarity: 0, rms };
  let hi = 0; for (const p of peaks) hi = Math.max(hi, n[p]);
  let pick = peaks[0]; for (const p of peaks) if (n[p] >= 0.9 * hi) { pick = p; break; }
  const y0 = n[pick - 1], y1 = n[pick], y2 = n[pick + 1], den = y0 - 2 * y1 + y2;
  const dt = den !== 0 ? 0.5 * (y0 - y2) / den : 0, tau = pick + Math.max(-0.5, Math.min(0.5, dt));
  const clarity = Math.min(1, y1 - 0.25 * (y0 - y2) * dt);
  return { f: SR / tau, clarity, rms };
}

function hannOf(W) { return Float64Array.from({ length: W }, (_, n) => 0.5 - 0.5 * Math.cos(2 * Math.PI * (n + 0.5) / W)); }
// Hann-windowed DFT of x[a..a+W) at exactly f Hz -> [re, im]
function dftAt(x, a, W, hann, f) {
  const w = 2 * Math.PI * f / SR, dr = Math.cos(w), di = -Math.sin(w);
  let cr = 1, ci = 0, sr = 0, si = 0;
  for (let n = 0; n < W; n++) {
    const v = (a + n < x.length ? x[a + n] : 0) * hann[n]; sr += v * cr; si += v * ci;
    const t = cr * dr - ci * di; ci = cr * di + ci * dr; cr = t;
  }
  return [sr, si];
}

// Step 1: clean up a recording. channels: array of Float32Array at rate sr.
export function cleanBeep(channels, sr) {
  const len = channels[0].length, mono = new Float32Array(len);
  for (const ch of channels) for (let i = 0; i < len; i++) mono[i] += ch[i] / channels.length;
  let x = resample(mono, sr, SR);
  let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
  if (!(peak > 1e-5)) return { error: 'silent' };
  // trim silence (40 dB below the peak), using a 1 ms envelope so single zero crossings don't count
  const thr = peak * 0.01; let a = 0, b = x.length;
  while (a < b && Math.abs(x[a]) < thr) a++;
  while (b > a && Math.abs(x[b - 1]) < thr) b--;
  a = Math.max(0, a - 48); b = Math.min(x.length, b + 48);
  x = x.slice(a, Math.min(b, a + 3 * SR));
  if (x.length < 0.02 * SR) return { error: 'short' };
  x = biquadHighpass(x, 40);
  peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
  if (!(peak > 1e-5)) return { error: 'silent' };
  const g = Math.pow(10, -1 / 20) / peak; for (let i = 0; i < x.length; i++) x[i] *= g;
  return { samples: x };
}

// Steps 3–7: pitch, overtones, the 0.7 limit
export function analyseBeep(x) {
  const W = Math.min(4096, x.length);
  let best = null, loud = null;
  for (let a = 0; a + W <= x.length; a += 512) {
    const r = mpm(x, a, W); r.a = a;
    if (!loud || r.rms > loud.rms) loud = r;
    if (r.clarity > 0 && (!best || r.clarity * r.rms > best.clarity * best.rms)) best = r;
  }
  const hann = hannOf(W);
  let f, clarity = best ? best.clarity : 0, at, method;
  if (best && best.clarity >= 0.6) { f = best.f; at = best.a; method = 'pitch'; }
  else {                                                     // no clear pitch: strongest spectral peak 80–5000 Hz
    at = loud.a; method = 'peak';
    const N = 16384, re = new Float64Array(N), im = new Float64Array(N);
    for (let n = 0; n < W; n++) re[n] = x[at + n] * hann[n];
    fftOf(N)(re, im, -1);
    let bk = 0, bm = -1;
    for (let k = Math.ceil(80 * N / SR); k <= Math.floor(5000 * N / SR); k++) { const m = re[k] * re[k] + im[k] * im[k]; if (m > bm) { bm = m; bk = k; } }
    const m0 = Math.log(re[bk - 1] ** 2 + im[bk - 1] ** 2 + 1e-30), m1 = Math.log(bm + 1e-30), m2 = Math.log(re[bk + 1] ** 2 + im[bk + 1] ** 2 + 1e-30);
    const den = m0 - 2 * m1 + m2, d = den !== 0 ? 0.5 * (m0 - m2) / den : 0;
    f = (bk + Math.max(-0.5, Math.min(0.5, d))) * SR / N;
  }
  // refine within ±1.5% so that the first 8 overtones hold the most energy
  const score = (ff) => { let s = 0; for (let h = 1; h <= 8 && h * ff < 20000; h++) { const [a, b] = dftAt(x, at, W, hann, h * ff); s += a * a + b * b; } return s; };
  let bestF = f, bestS = -1;
  for (let i = -30; i <= 30; i++) { const ff = f * (1 + 0.015 * i / 30), s = score(ff); if (s > bestS) { bestS = s; bestF = ff; } }
  for (let step = f * 0.0005 / 2; step > f * 1e-6; step /= 2) {
    const sl = score(bestF - step), sh = score(bestF + step);
    if (sl > bestS) { bestS = sl; bestF -= step; } else if (sh > bestS) { bestS = sh; bestF += step; }
  }
  f = bestF;
  const measure = (ff) => { const A = [], T = []; for (let h = 1; h <= 64 && h * ff < 20000; h++) { const [a, b] = dftAt(x, at, W, hann, h * ff); A.push(Math.hypot(a, b)); T.push(Math.atan2(b, a)); } return { A, T }; };
  let { A, T } = measure(f), promoted = 1;
  const strongest = A.indexOf(Math.max(...A));
  if (A[0] < 0.25 * A[strongest]) { promoted = strongest + 1; f *= promoted; ({ A, T } = measure(f)); }
  const amps = A.map(a => a / A[0]), phases = T.map((t, i) => t - (i + 1) * T[0]);
  amps[0] = 1; phases[0] = 0;
  let sum = 0; for (let h = 1; h < amps.length; h++) sum += amps[h];
  const kept = sum > 0.7 ? 0.7 / sum : 1;
  for (let h = 1; h < amps.length; h++) amps[h] *= kept;
  const overtones = amps.map((a, i) => [a * Math.cos(phases[i]), a * Math.sin(phases[i])]);
  return { f0: f, clarity, method, at, overtones, amps, phases, kept, overtoneSum: sum, promoted };
}

export function prepareBeep(channels, sr) {
  const c = cleanBeep(channels, sr);
  if (c.error) return c;
  return { samples: c.samples, ...analyseBeep(c.samples) };
}

export function builtInBeep() {                             // 440 Hz electronic beep, 0.3 s
  const n = Math.round(0.3 * SR), x = new Float32Array(n), parts = [[1, 1, 0], [2, 0.1, 0.6], [3, 0.24, 1.1], [5, 0.07, 2.0]];
  for (let i = 0; i < n; i++) {
    const t = i / SR, env = Math.min(1, t / 0.004) * Math.min(1, (n - i) / (0.03 * SR)) * Math.exp(-t / 0.5);
    let v = 0; for (const [h, a, p] of parts) v += a * Math.sin(2 * Math.PI * 440 * h * t + p);
    x[i] = 0.6 * env * v;
  }
  return x;
}

/* ================================================================
   Section 3 — Keep my sound
   ================================================================ */
export const NB = 293, KEEP_MIDI0 = 33, KEEP_MIDI1 = 100, NV = KEEP_MIDI1 - KEEP_MIDI0 + 1;
export const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const FFT8 = 8192, hann8 = Float64Array.from({ length: FFT8 }, (_, n) => 0.5 - 0.5 * Math.cos(2 * Math.PI * n / FFT8));
// triangular bands, 36 per octave from 50 Hz to 14 kHz, at least one FFT bin wide
export const bands = (() => {
  const binHz = SR / FFT8, start = new Int32Array(NB + 1), bins = [], wts = [], centre = new Float64Array(NB);
  for (let i = 0; i < NB; i++) {
    const fc = 50 * Math.pow(2, i / 36), hw = Math.max(fc * (Math.pow(2, 1 / 36) - 1), binHz);
    centre[i] = fc; start[i] = bins.length;
    for (let j = Math.ceil((fc - hw) / binHz); j <= Math.floor((fc + hw) / binHz); j++) {
      const w = 1 - Math.abs(j * binHz - fc) / hw; if (w > 0 && j > 0 && j < FFT8 / 2) { bins.push(j); wts.push(w); }
    }
  }
  start[NB] = bins.length;
  return { start, bins: Int32Array.from(bins), w: Float64Array.from(wts), centre };
})();
function toBands(p, out, o) {                               // p = power spectrum (FFT8/2+1)
  const { start, bins, w } = bands;
  for (let i = 0; i < NB; i++) { let s = 0; for (let j = start[i]; j < start[i + 1]; j++) s += w[j] * p[bins[j]]; out[o + i] = Math.sqrt(s); }
}

// pitch track every 5 ms
export function pitchTrack(x, hop = 240, W = 2048) {
  const out = [];
  for (let a = 0; a + W <= Math.max(x.length, W); a += hop) out.push({ t: a + W / 2, ...mpm(x, a, W) });
  return out;
}

export function lowpassFIR(x, cut, taps = 127) {            // cut = cutoff / SR
  const h = new Float64Array(taps), m = (taps - 1) / 2; let s = 0;
  for (let i = 0; i < taps; i++) { const u = i - m, a = 2 * Math.PI * cut * u; h[i] = (u === 0 ? 2 * cut : Math.sin(a) / (Math.PI * u)) * (0.42 - 0.5 * Math.cos(2 * Math.PI * i / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (taps - 1))); s += h[i]; }
  for (let i = 0; i < taps; i++) h[i] /= s;
  const y = new Float32Array(x.length);
  for (let n = 0; n < x.length; n++) { let v = 0; const lo = Math.max(0, n - m), hi = Math.min(x.length - 1, n + m); for (let j = lo; j <= hi; j++) v += h[j - n + m] * x[j]; y[n] = v; }
  return y;
}

// 4-point cubic Hermite read from a looped source
function readLoop(src, p, loopStart, loopEnd) {
  const L = loopEnd - loopStart, i = Math.floor(p), f = p - i;
  const at = (j) => { if (j < 0) return 0; while (j >= loopEnd) j -= L; return src[j]; };
  const xm = at(i - 1), x0 = at(i), x1 = at(i + 1), x2 = at(i + 2);
  const c1 = 0.5 * (x1 - xm), c2 = xm - 2.5 * x0 + 2 * x1 - 0.5 * x2, c3 = 0.5 * (x2 - xm) + 1.5 * (x0 - x1);
  return ((c3 * f + c2) * f + c1) * f + x0;
}

function readLin(x, p) { const i = Math.floor(p), f = p - i; return (x[i] || 0) + ((x[i + 1] || 0) - (x[i] || 0)) * f; }

// group of the anti-aliasing filter for a playback speed r (half-octaves)
export const groupOf = (r) => r <= 1 ? 0 : Math.ceil(2 * Math.log2(r) - 1e-9);

// Steps 1–4: straighten, loop, voices, templates
export function keepPrepare(beep) {
  let x = beep.samples, fRef = beep.f0;
  const track = pitchTrack(x), peakRms = Math.max(...track.map(t => t.rms));
  const good = track.filter(t => t.clarity >= 0.8 && t.rms > peakRms * 0.0316 && t.f > 50);
  let wander = 0, straightened = false;
  const pitched = beep.method === 'pitch' && good.length >= 3;
  if (pitched) {
    const cents = good.map(t => 1200 * Math.log2(t.f)).sort((a, b) => a - b);
    const pct = (p) => cents[Math.min(cents.length - 1, Math.floor(p * (cents.length - 1) + 0.5))];
    wander = pct(0.9) - pct(0.1);
    fRef = Math.pow(2, pct(0.5) / 1200);
    if (wander > 30) {
      // pitch curve at every frame (holding neighbours where unclear), 3-frame median
      const T = track.map(t => t.t), F = track.map(t => (t.clarity >= 0.8 && t.rms > peakRms * 0.0316 && t.f > 50) ? t.f : 0);
      let last = 0; for (let i = 0; i < F.length; i++) { if (F[i]) last = F[i]; else F[i] = last; }
      last = 0; for (let i = F.length - 1; i >= 0; i--) { if (track[i].clarity >= 0.8 && F[i]) last = F[i]; else if (!F[i]) F[i] = last || fRef; }
      const Fm = F.map((v, i) => [F[Math.max(0, i - 1)], v, F[Math.min(F.length - 1, i + 1)]].sort((a, b) => a - b)[1]);
      const fAt = (p) => { if (p <= T[0]) return Fm[0]; if (p >= T[T.length - 1]) return Fm[Fm.length - 1]; const i = Math.floor((p - T[0]) / (T[1] - T[0])), u = (p - T[i]) / (T[1] - T[0]); return Fm[i] + (Fm[Math.min(i + 1, Fm.length - 1)] - Fm[i]) * u; };
      const out = []; let p = 0;
      while (p < x.length - 2) { out.push(readLin(x, p)); p += fRef / fAt(p); }
      x = Float32Array.from(out); straightened = true;
    }
  }
  // loop: loudest steady ~80 ms (or two cycles of the strongest frequency for unpitched sounds)
  let cycles = beep.method === 'pitch' ? Math.max(4, Math.round(0.08 * fRef)) : 2;
  const period = SR / fRef;
  while (cycles > 1 && Math.round(cycles * period) * 1.25 + 8 > x.length) cycles--;
  let loopLen = Math.max(8, Math.round(cycles * period));
  if (loopLen * 1.25 + 8 > x.length) loopLen = Math.max(8, Math.floor((x.length - 8) / 1.25));
  const xfade = Math.max(2, Math.floor(loopLen / 4)), span = Math.max(loopLen, Math.round(0.08 * SR)), step = 240;
  let bestS = 0, bestScore = -1;
  for (let s = 0; s + Math.max(span, loopLen + xfade) <= x.length; s += step) {
    const half = Math.floor(span / 2); let e1 = 0, e2 = 0;
    for (let i = 0; i < half; i++) { e1 += x[s + i] ** 2; e2 += x[s + half + i] ** 2; }
    const r1 = Math.sqrt(e1 / half), r2 = Math.sqrt(e2 / half), rms = (r1 + r2) / 2;
    const sc = rms / (1 + 4 * Math.abs(r1 - r2) / (rms + 1e-12));
    if (sc > bestScore) { bestScore = sc; bestS = s; }
  }
  const loopStart = bestS, loopEnd = loopStart + loopLen;
  const src = new Float32Array(loopEnd);
  src.set(x.subarray(0, loopEnd));
  for (let i = 0; i < xfade; i++) {                          // the end fades into the start (equal power)
    const a = Math.sin(Math.PI / 2 * i / xfade), b = Math.cos(Math.PI / 2 * i / xfade);
    src[loopStart + i] = x[loopStart + i] * a + (loopEnd + i < x.length ? x[loopEnd + i] : 0) * b;
  }
  // voices and their templates
  const voices = [];
  for (let m = KEEP_MIDI0; m <= KEEP_MIDI1; m++) voices.push({ midi: m, f: midiHz(m), r: midiHz(m) / fRef });
  const filtered = new Map(), srcFor = (r) => {
    const g = groupOf(r); if (g === 0) return src;
    if (!filtered.has(g)) filtered.set(g, filterSource(src, loopStart, loopEnd, g));
    return filtered.get(g);
  };
  const W = new Float32Array(NB * NV), re = new Float64Array(FFT8), im = new Float64Array(FFT8), p = new Float64Array(FFT8 / 2 + 1), col = new Float32Array(NB);
  const cols = [];
  for (let v = 0; v < NV; v++) {
    const s = srcFor(voices[v].r); let pos = loopStart;
    for (let n = 0; n < FFT8; n++) { re[n] = readLoop(s, pos, loopStart, loopEnd) * hann8[n]; im[n] = 0; pos += voices[v].r; while (pos >= loopEnd) pos -= loopLen; }
    fftOf(FFT8)(re, im, -1);
    for (let j = 0; j <= FFT8 / 2; j++) p[j] = re[j] * re[j] + im[j] * im[j];
    toBands(p, col, 0);
    let mx = 0; for (let b = 0; b < NB; b++) mx = Math.max(mx, col[b]);
    const idx = [], val = [];
    for (let b = 0; b < NB; b++) { W[b * NV + v] = col[b]; if (col[b] > mx * 1e-3) { idx.push(b); val.push(col[b]); } }
    cols.push({ idx: Int16Array.from(idx), val: Float32Array.from(val) });
  }
  // flatten the sparse columns
  const cStart = new Int32Array(NV + 1); let nnz = 0; cols.forEach((c, v) => { cStart[v] = nnz; nnz += c.idx.length; }); cStart[NV] = nnz;
  const cIdx = new Int16Array(nnz), cVal = new Float32Array(nnz), colSum = new Float64Array(NV);
  cols.forEach((c, v) => { cIdx.set(c.idx, cStart[v]); cVal.set(c.val, cStart[v]); for (const q of c.val) colSum[v] += q; });
  return { src, loopStart, loopEnd, loopLen, fRef, voices, W, cStart, cIdx, cVal, colSum, straightened, wander, pitched };
}

function filterSource(src, loopStart, loopEnd, g) {
  const ext = new Float32Array(src.length + 128);
  ext.set(src); for (let i = 0; i < 128; i++) ext[src.length + i] = src[loopStart + (i % (loopEnd - loopStart))];
  return lowpassFIR(ext, 0.45 / Math.pow(2, g / 2)).subarray(0, src.length);
}

// song spectra for slices: slice t uses an 8192 Hann window centred on sample t*HOP
// seg holds both channels; seg sample 0 is song sample segStart. Returns Float32Array(count * 3 * NB): mono, left, right
export function songSpectra(L, R, segStart, t0, count) {
  const out = new Float32Array(count * 3 * NB), re = new Float64Array(FFT8), im = new Float64Array(FFT8);
  const pm = new Float64Array(FFT8 / 2 + 1), pl = new Float64Array(FFT8 / 2 + 1), pr2 = new Float64Array(FFT8 / 2 + 1), fft = fftOf(FFT8);
  for (let j = 0; j < count; j++) {
    const a = (t0 + j) * HOP - FFT8 / 2 - segStart;
    for (let n = 0; n < FFT8; n++) { const i = a + n, ok = i >= 0 && i < L.length; re[n] = ok ? L[i] * hann8[n] : 0; im[n] = ok ? R[i] * hann8[n] : 0; }
    fft(re, im, -1);
    for (let k = 0; k <= FFT8 / 2; k++) {
      const k2 = (FFT8 - k) % FFT8, ar = re[k], ai = im[k], br = re[k2], bi = -im[k2];
      const lr = (ar + br) / 2, li = (ai + bi) / 2, rr = (ai - bi) / 2, ri = -(ar - br) / 2;   // X_L, X_R
      pl[k] = lr * lr + li * li; pr2[k] = rr * rr + ri * ri;
      const mr = (lr + rr) / 2, mi = (li + ri) / 2; pm[k] = mr * mr + mi * mi;
    }
    const o = j * 3 * NB; toBands(pm, out, o); toBands(pl, out, o + NB); toBands(pr2, out, o + 2 * NB);
  }
  return out;
}

// Step 5: gains. spec from songSpectra; returns Float32Array(count * NV * 2) [slice][voice][L,R]
export function keepSolve(spec, count, prep, N, prev = null) {
  const { cStart, cIdx, cVal, colSum } = prep;
  const gains = new Float32Array(count * NV * 2), g = new Float64Array(NV), Wg = new Float64Array(NB), ratio = new Float64Array(NB), on = new Uint8Array(NV), was = new Uint8Array(NV);
  if (prev) was.set(prev);
  let Wtot = 0; for (let v = 0; v < NV; v++) Wtot += colSum[v];
  const round = (active) => {
    Wg.fill(0);
    for (let v = 0; v < NV; v++) { if (!active[v] || g[v] === 0) continue; const gv = g[v]; for (let j = cStart[v]; j < cStart[v + 1]; j++) Wg[cIdx[j]] += cVal[j] * gv; }
    for (let b = 0; b < NB; b++) ratio[b] = vv[b] / (Wg[b] + eps);
    for (let v = 0; v < NV; v++) { if (!active[v] || g[v] === 0) continue; let s = 0; for (let j = cStart[v]; j < cStart[v + 1]; j++) s += cVal[j] * ratio[cIdx[j]]; g[v] *= s / colSum[v]; }
  };
  let vv = null, eps = 0; const all = new Uint8Array(NV).fill(1), score = new Float64Array(NV), order = Array.from({ length: NV }, (_, i) => i);
  for (let t = 0; t < count; t++) {
    const o = t * 3 * NB; vv = spec.subarray(o, o + NB);
    let sv = 0, mx = 0; for (let b = 0; b < NB; b++) { sv += vv[b]; mx = Math.max(mx, vv[b]); }
    if (!(sv > 1e-7)) { was.fill(0); continue; }
    eps = mx * 1e-9;
    g.fill(sv / Wtot);
    for (let r = 0; r < 40; r++) round(all);
    for (let v = 0; v < NV; v++) score[v] = g[v] * colSum[v] * (was[v] ? 2 : 1);
    order.sort((a, b) => score[b] - score[a]);
    on.fill(0); for (let i = 0; i < N; i++) if (score[order[i]] > 0) on[order[i]] = 1;
    for (let v = 0; v < NV; v++) if (!on[v]) g[v] = 0;
    for (let r = 0; r < 15; r++) round(on);
    // split each voice between left and right by each channel's share in that voice's bands
    const Lb = spec.subarray(o + NB, o + 2 * NB), Rb = spec.subarray(o + 2 * NB, o + 3 * NB);
    was.fill(0);
    for (let v = 0; v < NV; v++) {
      if (!(g[v] > 1e-9)) continue;
      let sl = 0, st = 0; for (let j = cStart[v]; j < cStart[v + 1]; j++) { const b = cIdx[j]; sl += cVal[j] * Lb[b]; st += cVal[j] * (Lb[b] + Rb[b]); }
      const share = st > 0 ? sl / st : 0.5;
      gains[(t * NV + v) * 2] = 2 * share * g[v]; gains[(t * NV + v) * 2 + 1] = 2 * (1 - share) * g[v]; was[v] = 1;
    }
  }
  return { gains, last: was };
}

// Step 6: play every voice in one pass. blockE: energy of the song per 1024-sample block (both channels added)
export function keepRender(prep, gains, S, len, blockE) {
  const { src, loopStart, loopEnd, voices } = prep, loopLen = loopEnd - loopStart;
  const L = new Float32Array(len), R = new Float32Array(len);
  const filtered = new Map(), srcFor = (r) => { const g = groupOf(r); if (g === 0) return src; if (!filtered.has(g)) filtered.set(g, filterSource(src, loopStart, loopEnd, g)); return filtered.get(g); };
  const gAt = (t, v, ch) => (t >= 0 && t < S) ? gains[(t * NV + v) * 2 + ch] : 0;
  const fastIn = 240;                                        // 5 ms onset so the attack stays crisp
  let notes = 0;
  for (let v = 0; v < NV; v++) {
    const r = voices[v].r, s = srcFor(r);
    let t = 0;
    while (t < S) {
      if (!(gAt(t, v, 0) > 0 || gAt(t, v, 1) > 0)) { t++; continue; }
      // a note starts at slice t; find its end (a gap of up to 2 slices doesn't end it)
      let end = t, gap = 0;
      for (let u = t + 1; u < S; u++) { if (gAt(u, v, 0) > 0 || gAt(u, v, 1) > 0) { end = u; gap = 0; } else if (++gap > 2) break; }
      notes++;
      const n0 = t * HOP - HOP / 2, n1 = Math.min(len, (end + 1) * HOP);
      let pos = n0 < 0 ? -n0 * r : 0; while (pos >= loopEnd) pos -= loopLen;
      for (let n = Math.max(0, n0); n < n1; n++) {
        // gain: fast rise to slice t, then raised-cosine ramps between slice centres, down to 0 after the last slice
        let gl, grt;
        if (n < t * HOP) { const u = Math.min(1, (n - n0) / fastIn), e = 0.5 - 0.5 * Math.cos(Math.PI * u); gl = gAt(t, v, 0) * e; grt = gAt(t, v, 1) * e; }
        else {
          const ti = Math.floor(n / HOP), u = (n - ti * HOP) / HOP, e = 0.5 - 0.5 * Math.cos(Math.PI * u);
          const ga = ti <= end ? gAt(ti, v, 0) : 0, gb = ti + 1 <= end ? gAt(ti + 1, v, 0) : 0;
          const ha = ti <= end ? gAt(ti, v, 1) : 0, hb = ti + 1 <= end ? gAt(ti + 1, v, 1) : 0;
          gl = ga + (gb - ga) * e; grt = ha + (hb - ha) * e;
        }
        const val = readLoop(s, pos, loopStart, loopEnd);
        L[n] += gl * val; R[n] += grt * val;
        pos += r; if (pos >= loopEnd) pos -= loopLen;
      }
      t = end + 1;
    }
  }
  // follow the song's loudness (85 ms window, at most 4×)
  const nb = Math.ceil(len / 1024), oE = new Float64Array(nb);
  for (let b = 0; b < nb; b++) { let e = 0; for (let i = b * 1024; i < Math.min(len, b * 1024 + 1024); i++) e += L[i] * L[i] + R[i] * R[i]; oE[b] = e; }
  const pts = new Float64Array(nb + 1);
  for (let b = 0; b <= nb; b++) {
    let es = 0, eo = 0; for (let j = b - 2; j < b + 2; j++) if (j >= 0 && j < nb) { es += blockE[j] || 0; eo += oE[j]; }
    pts[b] = eo > 1e-12 ? Math.min(4, Math.sqrt(es / eo)) : (es > 1e-12 ? 4 : 1);
  }
  for (let n = 0; n < len; n++) { const b = Math.floor(n / 1024), u = (n - b * 1024) / 1024, gg = pts[b] + (pts[b + 1] - pts[b]) * u; L[n] *= gg; R[n] *= gg; }
  limitPeak([L, R], Math.pow(10, -1 / 20));
  return { L, R, notes };
}

// peak limiter: gain = sliding minimum (±5 ms) of the needed gain, then a 2.5 ms box average. Never exceeds the ceiling.
export function limitPeak(chs, ceil) {
  const len = chs[0].length, need = new Float32Array(len); let any = false;
  for (let i = 0; i < len; i++) { let m = 0; for (const c of chs) m = Math.max(m, Math.abs(c[i])); need[i] = m > ceil ? ceil / m : 1; if (m > ceil) any = true; }
  if (!any) return;
  const Wd = 240, mn = slidingMin(need, Wd), B = 120, g = new Float32Array(len);
  let s = 0; const at = (i) => mn[Math.max(0, Math.min(len - 1, i))];
  for (let i = -B; i <= B; i++) s += at(i);
  for (let i = 0; i < len; i++) { g[i] = s / (2 * B + 1); s += at(i + B + 1) - at(i - B); }
  for (const c of chs) for (let i = 0; i < len; i++) c[i] *= Math.min(g[i], need[i]);
}
function slidingMin(a, w) {                                 // min over [i-w, i+w]
  const n = a.length, out = new Float32Array(n), dq = new Int32Array(n); let h = 0, t = 0;
  for (let i = 0; i < n + w; i++) {
    if (i < n) { while (t > h && a[dq[t - 1]] >= a[i]) t--; dq[t++] = i; }
    const c = i - w; if (c < 0) continue;
    while (dq[h] < c - w) h++;
    out[c] = a[dq[h]];
  }
  return out;
}

/* ================================================================
   Choosing what the film shows
   ================================================================ */
export const PHRASE_SEC = 6.75, PHRASE_SAMPLES = Math.round(PHRASE_SEC * SR);
export const sliceCount = (len) => Math.ceil(len / HOP) + 1;
export const phraseSlices = (len) => sliceCount(Math.min(len, PHRASE_SAMPLES));   // 160 for a full phrase

// phrase start slice P: window of n slices in the first 60%, biggest share of energy in the 6 largest copies per slice
export function choosePhrase(E, S6, len) {
  const S = E.length, n = Math.min(S, phraseSlices(len));
  const lastEnd = Math.max(n, Math.round(0.6 * S)), maxStart = Math.max(0, Math.min(S - n, lastEnd - n));
  let best = 0, bestShare = -1, maxE = 0; const wE = [], wS = [];
  for (let w = 0; w <= maxStart; w++) { let e = 0, s = 0; for (let j = w; j < w + n; j++) { e += E[j]; s += S6[j]; } wE.push(e); wS.push(s); maxE = Math.max(maxE, e); }
  for (let w = 0; w <= maxStart; w++) { if (wE[w] < maxE * 0.01) continue; const share = wS[w] / wE[w]; if (share > bestShare) { bestShare = share; best = w; } }
  return best;
}
// climax: loudest 7 s with at least 9 s before (seconds)
export function chooseClimax(E, len) {
  const S = E.length, n = Math.round(7 * SR / HOP), first = Math.ceil(9 * SR / HOP), dur = len / SR;
  if (dur < 16) return Math.max(0, dur - 7);
  let best = first, bestE = -1;
  for (let w = first; w + n <= S; w++) { let e = 0; for (let j = w; j < w + n; j++) e += E[j]; if (e > bestE) { bestE = e; best = w; } }
  return Math.min(best * HOP / SR, dur - 7);
}

/* ================================================================
   Chroma similarity (self-test 9)
   ================================================================ */
export function chroma(L, R) {
  const fft = fftOf(FFT8), re = new Float64Array(FFT8), im = new Float64Array(FFT8), frames = [], energies = [];
  const pc = new Int8Array(FFT8 / 2);
  for (let k = 1; k < FFT8 / 2; k++) { const f = k * SR / FFT8; pc[k] = (f >= 80 && f <= 2500) ? ((Math.round(12 * Math.log2(f / 440)) % 12) + 12) % 12 : -1; }
  for (let a = 0; a + FFT8 <= L.length; a += HOP) {
    for (let n = 0; n < FFT8; n++) { re[n] = (L[a + n] + (R ? R[a + n] : L[a + n])) * 0.5 * hann8[n]; im[n] = 0; }
    fft(re, im, -1);
    const c = new Float64Array(12); let e = 0;
    for (let k = 1; k < FFT8 / 2; k++) { const p = re[k] * re[k] + im[k] * im[k]; e += p; if (pc[k] >= 0) c[pc[k]] += p; }
    frames.push(c); energies.push(e);
  }
  return { frames, energies };
}
export function chromaSimilarity(a, b) {
  const A = chroma(a[0], a[1]), B = chroma(b[0], b[1]), top = Math.max(...A.energies);
  let s = 0, n = 0;
  for (let i = 0; i < Math.min(A.frames.length, B.frames.length); i++) {
    if (A.energies[i] < top * 1e-3) continue;
    const x = A.frames[i], y = B.frames[i]; let xy = 0, xx = 0, yy = 0;
    for (let j = 0; j < 12; j++) { xy += x[j] * y[j]; xx += x[j] * x[j]; yy += y[j] * y[j]; }
    s += xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : 0; n++;
  }
  return n ? s / n : 0;
}

/* ================================================================
   Match, WAV, demo song
   ================================================================ */
export function matchDb(orig, rebuilt) {                    // arrays of channels; energies added before the dB
  let e = 0, d = 0;
  for (let c = 0; c < orig.length; c++) { const x = orig[c], y = rebuilt[c]; for (let i = 0; i < x.length; i++) { e += x[i] * x[i]; const m = x[i] - y[i]; d += m * m; } }
  return e === 0 ? Infinity : 10 * Math.log10(e / d);
}

export function encodeWav(chs, sr = SR) {
  const n = chs[0].length, nc = chs.length, buf = new ArrayBuffer(44 + n * nc * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * nc * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * nc * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) { const s = Math.max(-1, Math.min(1, chs[c][i])); v.setInt16(o, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true); o += 2; }
  return buf;
}
export function decodeWav(buf) {                            // fallback for PCM / float WAV files
  const v = new DataView(buf), tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (buf.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let o = 12, fmt = null;
  while (o + 8 <= buf.byteLength) {
    const id = tag(o), size = v.getUint32(o + 4, true), body = o + 8;
    if (id === 'fmt ') fmt = { format: v.getUint16(body, true), nc: v.getUint16(body + 2, true), sr: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true) };
    if (id === 'data' && fmt) {
      const bps = fmt.bits / 8, n = Math.floor(Math.min(size, buf.byteLength - body) / (bps * fmt.nc)), chs = Array.from({ length: fmt.nc }, () => new Float32Array(n));
      const fmtCode = fmt.format === 0xFFFE ? (fmt.bits === 32 ? 3 : 1) : fmt.format;
      for (let i = 0; i < n; i++) for (let c = 0; c < fmt.nc; c++) {
        const p = body + (i * fmt.nc + c) * bps; let s;
        if (fmtCode === 3 && bps === 4) s = v.getFloat32(p, true);
        else if (bps === 2) s = v.getInt16(p, true) / 32768;
        else if (bps === 3) { let x = v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16); s = x / 8388608; }
        else if (bps === 4) s = v.getInt32(p, true) / 2147483648;
        else if (bps === 1) s = (v.getUint8(p) - 128) / 128;
        else return null;
        chs[c][i] = s;
      }
      return { channels: chs, sampleRate: fmt.sr };
    }
    o = body + size + (size & 1);
  }
  return null;
}

// ~24 s of original stereo music: chords, bass, melody, soft drums (A minor, 100 BPM)
export function demoSong() {
  const bpm = 100, beat = 60 / bpm, bars = 10, dur = bars * 4 * beat, n = Math.round(dur * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  let seed = 12345; const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const hz = midiHz;
  const chords = [[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62], [57, 60, 64], [53, 57, 60], [50, 53, 57], [52, 56, 59], [57, 60, 64], [57, 60, 64]];
  const roots = [45, 41, 48, 43, 45, 41, 38, 40, 45, 45];
  const mel = [[76, 1], [72, .5], [74, .5], [76, 1], [69, 1], [77, 1.5], [76, .5], [72, 1], [69, 1], [67, 1], [72, 1], [76, 1], [79, 1],
    [74, 1.5], [71, .5], [67, 2], [76, 1], [81, 1], [79, .5], [76, .5], [72, 1], [69, 1], [72, 1], [77, 1], [76, 1],
    [74, 1], [77, 1], [81, 1], [77, 1], [80, 1.5], [76, .5], [71, 1], [76, 1], [81, 2], [76, 1], [72, 1], [69, 3], [0, 1]];
  const polyblep = (t, dt) => { if (t < dt) { t /= dt; return t + t - t * t - 1; } if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; } return 0; };
  // pads: two detuned band-limited saws per note, one each side, low-passed
  for (let b = 0; b < bars; b++) {
    const t0 = b * 4 * beat, i0 = Math.round(t0 * SR), i1 = Math.min(n, Math.round((t0 + 4 * beat + 0.3) * SR));
    for (const m of chords[b]) for (const [det, panL] of [[-0.06, 0.75], [0.06, 0.25]]) {
      const f = hz(m + det), dt = f / SR; let ph = rnd(), lp = 0;
      for (let i = i0; i < i1; i++) {
        const t = (i - i0) / SR, env = Math.min(1, t / 0.12) * (t > 4 * beat ? Math.max(0, 1 - (t - 4 * beat) / 0.3) : 1) * (0.8 + 0.2 * Math.exp(-t / 0.5));
        let s = 2 * ph - 1 - polyblep(ph, dt); ph += dt; if (ph >= 1) ph -= 1;
        lp += 0.12 * (s - lp);
        const v = 0.035 * env * lp; L[i] += v * panL; R[i] += v * (1 - panL);
      }
    }
    // bass: eighth notes, root and octave
    for (let e = 0; e < 8; e++) {
      const m = roots[b] - 12 + (e % 4 === 3 ? 12 : 0), f = hz(m), s0 = Math.round((t0 + e * beat / 2) * SR), s1 = Math.min(n, s0 + Math.round(beat / 2 * SR));
      for (let i = s0; i < s1; i++) {
        const t = (i - s0) / SR, env = Math.min(1, t / 0.005) * Math.exp(-t / 0.25) * Math.min(1, (s1 - i) / 240);
        const v = 0.16 * env * (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t)); L[i] += v; R[i] += v;
      }
    }
    // drums: kick on 1 and 3, snare on 2 and 4, hats on eighths
    for (let q = 0; q < 4; q++) {
      const s0 = Math.round((t0 + q * beat) * SR);
      if (q % 2 === 0) for (let i = s0; i < Math.min(n, s0 + 0.3 * SR); i++) { const t = (i - s0) / SR, ph = 2 * Math.PI * (45 * t + 75 * 0.04 * (1 - Math.exp(-t / 0.04))); const v = 0.22 * Math.exp(-t / 0.16) * Math.sin(ph); L[i] += v; R[i] += v; }
      else { let bp = 0, bp2 = 0; for (let i = s0; i < Math.min(n, s0 + 0.22 * SR); i++) { const t = (i - s0) / SR, w = rnd() * 2 - 1; bp += 0.35 * (w - bp); bp2 += 0.35 * (bp - bp2); const v = 0.05 * Math.exp(-t / 0.06) * (bp - bp2) * 3 + 0.03 * Math.exp(-t / 0.04) * Math.sin(2 * Math.PI * 185 * t); L[i] += v * 0.9; R[i] += v; } }
      for (let h = 0; h < 2; h++) { const s1 = s0 + Math.round(h * beat / 2 * SR); let last = 0; for (let i = s1; i < Math.min(n, s1 + 0.05 * SR); i++) { const t = (i - s1) / SR, w = rnd() * 2 - 1, hp = w - last; last = w; const v = 0.012 * Math.exp(-t / 0.015) * hp; L[i] += v * 0.6; R[i] += v; } }
    }
  }
  // melody: soft mallet, right of centre, with a quiet echo on the left
  let at = 0;
  for (const [m, d] of mel) {
    const s0 = Math.round(at * beat * SR), s1 = Math.min(n, s0 + Math.round((d * beat + 0.4) * SR)), len = d * beat; at += d;
    if (!m) continue;
    const f = hz(m);
    for (let i = s0; i < s1; i++) {
      const t = (i - s0) / SR, rel = t > len ? Math.max(0, 1 - (t - len) / 0.4) : 1, env = Math.min(1, t / 0.006) * (0.55 + 0.45 * Math.exp(-t / 0.35)) * rel;
      const v = 0.11 * env * (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.exp(-t / 0.15) * Math.sin(4 * Math.PI * f * t) + 0.12 * Math.exp(-t / 0.08) * Math.sin(6 * Math.PI * f * t));
      L[i] += v * 0.55; R[i] += v;
      const e = i + Math.round(0.75 * beat * SR); if (e < n) L[e] += v * 0.22;
    }
  }
  let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const g = Math.pow(10, -2 / 20) / peak; for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
  const fade = Math.round(0.05 * SR); for (let i = 0; i < fade; i++) { const u = i / fade; L[n - 1 - i] *= u; R[n - 1 - i] *= u; }
  return { L, R };
}

/* ================================================================
   Chunk jobs (run inside workers, and directly by the self-tests)
   ================================================================ */
export const CHUNK = 256, MARGIN = 4;
// plan chunks over S slices
export function planChunks(S, size = CHUNK) { const out = []; for (let s0 = 0; s0 < S; s0 += size) out.push([s0, Math.min(S, s0 + size)]); return out; }
// the original samples a chunk needs: slices [a, b) cover [(a-1)*HOP, b*HOP)
// slices thrown away on each side of a chunk. 4 is enough for most beeps; a single strong low overtone
// (2nd or 4th) carries the influence of each copy further along in time, so those beeps get 8 or 12.
export function marginFor(overtones) {
  const amp = (h) => overtones[h - 1] ? Math.hypot(overtones[h - 1][0], overtones[h - 1][1]) : 0;
  const a = Math.max(amp(2), amp(4));
  return a >= 0.55 ? 12 : a >= 0.3 ? 8 : MARGIN;
}
export function chunkSpan(s0, s1, S, margin = MARGIN) { const a = Math.max(0, s0 - margin), b = Math.min(S, s1 + margin); return { a, b, from: (a - 1) * HOP, to: b * HOP }; }
export function cutSegment(x, from, to) {                   // copy x[from..to) with zeros outside
  const seg = new Float32Array(to - from), lo = Math.max(0, from), hi = Math.min(x.length, to);
  if (hi > lo) seg.set(x.subarray(lo, hi), lo - from);
  return seg;
}

// solve one chunk of the song (one or two channels). segs[ch] = cutSegment(channel, span.from, span.to)
export function exactChunk({ segs, s0, s1, a, b, len, overtones, target = 60.5, maxRounds = 12, keepN = NK, rows = 512, analyseOnly = false, keepC = false, onRound, low = true }) {
  const from = (a - 1) * HOP, nS = b - a;
  const judgeFrom = Math.max((s0 - a) * HOP, -from), judgeTo = Math.min((s1 - a + 1) * HOP, len - from);
  const cs = [], outs = []; let energy = 0, error = 0, rounds = 0;
  segs.forEach((seg, ch) => {
    const r = solveSegment(seg, overtones, { judgeFrom, judgeTo, target, plain: analyseOnly, low: low && !analyseOnly, maxRounds: analyseOnly ? 0 : maxRounds, onRound: onRound && ((round, m) => onRound(ch, round, m)) });
    energy += r.energy; error += r.error; rounds = Math.max(rounds, r.rounds);
    let c = r.c; if (keepN < NK) c = pruneTopN(c, nS, keepN);
    cs.push(c);
    if (!analyseOnly) {                                      // only this chunk's own slices, overlap-added by the page
      const out = new Float32Array((s1 - s0 + 1) * HOP);
      synthSlices(c, s0 - a, s1 - s0, overtones, out, 0);
      outs.push(out);
    }
  });
  const sum = summarize([cs[0], cs[1] || null], s0 - a, s1 - s0, rows);
  const res = { s0, s1, outs, ...sum, energy, error, rounds };
  if (keepC) res.cs = cs.map(c => c.slice((s0 - a) * HOP, (s1 - a) * HOP));
  return res;
}

export function overlapAdd(dst, src, at) {                  // dst[at + i] += src[i], clipped to dst
  const lo = Math.max(0, -at), hi = Math.min(src.length, dst.length - at);
  for (let i = lo; i < hi; i++) dst[at + i] += src[i];
}
// a chunk's own sound, (s1 − s0 + 1)·HOP long from (s0 − 1)·HOP: only its first and last HOP are shared
// with the neighbouring chunks, so those are added and the middle is copied (fast, whatever the order)
export function placeChunk(dst, src, at) {
  const n = src.length;
  if (n <= 2 * HOP) { overlapAdd(dst, src, at); return; }
  overlapAdd(dst, src.subarray(0, HOP), at);
  overlapAdd(dst, src.subarray(n - HOP), at + n - HOP);
  const lo = Math.max(0, -(at + HOP)), hi = Math.min(n - 2 * HOP, dst.length - (at + HOP));
  if (hi > lo) dst.set(src.subarray(HOP + lo, HOP + hi), at + HOP + lo);
}

// Keep my sound, one chunk: spectra and gains for slices [s0, s1), starting 4 slices early.
// L, R: cutSegment(channel, span.from, span.to) with span = keepSpan(s0, s1)
export const keepSpan = (s0, s1) => ({ from: Math.max(0, s0 - MARGIN) * HOP - FFT8 / 2, to: (s1 - 1) * HOP + FFT8 / 2 + HOP });
export function keepChunk({ L, R, s0, s1, prep, N }) {
  R = R || L;
  const t0 = Math.max(0, s0 - MARGIN), segStart = t0 * HOP - FFT8 / 2;
  const spec = songSpectra(L, R, segStart, t0, s1 - t0);
  const { gains } = keepSolve(spec, s1 - t0, prep, N);
  const nb = 2 * (s1 - s0), blockE = new Float32Array(nb);
  for (let b = 0; b < nb; b++) {
    const st = (2 * s0 + b) * 1024 - segStart; let e = 0;
    for (let i = st; i < st + 1024; i++) if (i >= 0 && i < L.length) e += L[i] * L[i] + R[i] * R[i];
    blockE[b] = e;
  }
  return { s0, s1, gains: gains.slice((s0 - t0) * NV * 2), blockE };
}

// Keep my sound for a whole (short) piece in one call: used by the self-tests and the phrase loop
export function keepWhole(L, R, prep, N, chunk = CHUNK) {
  R = R || L;
  const len = L.length, S = sliceCount(len), gains = new Float32Array(S * NV * 2), blockE = new Float32Array(2 * S);
  for (const [s0, s1] of planChunks(S, chunk)) {
    const sp = keepSpan(s0, s1), r = keepChunk({ L: cutSegment(L, sp.from, sp.to), R: cutSegment(R, sp.from, sp.to), s0, s1, prep, N });
    gains.set(r.gains, s0 * NV * 2); blockE.set(r.blockE, 2 * s0);
  }
  return { gains, blockE, S, ...keepRender(prep, gains, S, len, blockE) };
}

// Exact mode for a whole (short) piece through the chunk path: used by the self-tests
export function exactWhole(chs, overtones, { chunk = CHUNK, keepN = NK, target = 60.5, maxRounds = 12 } = {}) {
  const len = chs[0].length, S = sliceCount(len), out = chs.map(() => new Float32Array(len)); let rounds = 0;
  for (const [s0, s1] of planChunks(S, chunk)) {
    const sp = chunkSpan(s0, s1, S, marginFor(overtones));
    const r = exactChunk({ segs: chs.map(x => cutSegment(x, sp.from, sp.to)), s0, s1, a: sp.a, b: sp.b, len, overtones, keepN, target, maxRounds });
    r.outs.forEach((o, ch) => overlapAdd(out[ch], o, (s0 - 1) * HOP));
    rounds = Math.max(rounds, r.rounds);
  }
  return { out, match: matchDb(chs, out), rounds };
}
