// One Beep — film.js: the 60-second film. Every scene is a pure function of time t.
import { copyWave, pitchOf, SR, HOP, LEN, COPY_MS } from './dsp.js';
import { pitchColorCss } from './gl.js';
import { PAL, scramble, typeOut, wobble } from './fx.js';

export const FILM_LEN = 60;
const C = { bg: PAL.bg, hair: '#2A2142', text: PAL.ink, label: PAL.label, mint: PAL.lime, amber: PAL.orange, coral: PAL.pink, peri: PAL.violet, cyan: PAL.cyan, yellow: PAL.yellow };
export const SIX = [PAL.lime, PAL.pink, PAL.yellow, PAL.cyan, PAL.violet, PAL.orange];
// each scene has its own light; the panel's corners, title glow and big number take it
const ACCENT = [PAL.lime, PAL.cyan, PAL.orange, PAL.pink, PAL.violet, PAL.cyan, PAL.lime, PAL.yellow, PAL.cyan, PAL.lime, PAL.orange, PAL.pink, PAL.violet, PAL.lime];
const WIPES = [4, 6, 8, 9, 10, 11, 12, 13];                    // scene starts that get the dot wipe
const WIPE = 0.16;

export const SCENES = [
  [0.00, 'This is your beep.', 'One short sound, faded in and out.'],
  [1.96, 'Higher. Lower.', 'More waves in the same time make a higher note.'],
  [3.60, 'Turn it down.', 'Smaller waves, same note.'],
  [5.32, 'Flip it over.', 'Peaks become dips. It sounds the same.'],
  [7.92, 'Add both: silence.', 'A wave and its mirror image cancel out.'],
  [8.60, 'Slide one along.', 'Half a copy later, the sound is back.'],
  [10.00, 'Six copies, one moment.', 'Same start. Different pitch, level and polarity.'],
  [14.45, 'Stack them.', 'Added up, they are one instant of the song.'],
  [17.00, 'One copy per slice.', 'Every 42.67 ms, only the strongest.'],
  [23.76, 'Six per slice.', 'The same seconds again, with five more each time.'],
  [30.52, 'Thirty-two.', 'The quiet ones bring the detail.'],
  [37.28, 'All 2,048.', 'Every pitch, on both channels.'],
  [44.00, 'Now the whole song.', '{slices} overlapping slices.'],
  [53.00, '{title}', 'Nothing in here but your beep.'],
].map(([t0, title, caption], i, all) => ({ i, t0, t1: i < all.length - 1 ? all[i + 1][0] : FILM_LEN, title, caption }));
export const PASS_START = [17.00, 23.76, 30.52, 37.28];
const PASS_N = [1, 6, 32, 2048];
const T7 = [10.15, 10.83, 11.53, 12.22, 12.90, 13.60], T8 = [14.70, 15.40, 16.10];
const DOTS14 = [0.35, 1.12, 2.10, 2.90, 3.78, 4.60, 5.47, 6.30, 7.20];
const GLIDE = 0.35, LEAD = 0.38, FADE = 0.25, RIDE = 0.5;

const ease = (u) => u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const minus = (s) => s.replace(/-/g, '−');
export const fmtInt = (n) => {                                // 2,268,181 (plain, fast; toLocaleString is slow)
  const v = Math.round(n), a = String(Math.abs(v)); let o = '';
  for (let i = 0; i < a.length; i++) { if (i && (a.length - i) % 3 === 0) o += ','; o += a[i]; }
  return v < 0 ? '−' + o : o;
};
export const fmtTime = (s, d = 2) => { s = Math.max(0, s); const m = Math.floor(s / 60), r = s - m * 60; return `${m}:${r < 10 ? '0' : ''}${r.toFixed(d)}`; };
export const fmtHz = (f) => f < 1000 ? `${f.toFixed(1)} Hz` : `${(f / 1000).toFixed(2)} kHz`;
export const fmtDb = (db) => Number.isFinite(db) ? minus(`${db.toFixed(1)} dB`) : '∞ dB';
export const sceneAt = (t) => { let i = 0; while (i < SCENES.length - 1 && t >= SCENES[i + 1].t0) i++; return i; };

// value that glides (350 ms, ease in and out) at each step; `prev` is the value before the latest step (the ghost)
function track(t, v0, steps, log, reduced) {
  let v = v0, prev = v0, at = -Infinity;
  for (const [s, to] of steps) {
    if (t < s) break;
    const u = reduced ? (t >= s + GLIDE ? 1 : 0) : ease((t - s) / GLIDE);
    prev = v; at = s;
    v = log ? Math.exp(Math.log(v) + (Math.log(to) - Math.log(v)) * u) : v + (to - v) * u;
  }
  return { v, prev, at };
}

export function createFilm(ui, dots) {
  const ctx = ui.c2d.getContext('2d');
  let fd = null, W = 1, H = 1, dpr = 1, glVisible = false;
  const waveCache = new Map();
  const labelPool = [], textCache = new WeakMap();

  function setData(d) {
    fd = d; waveCache.clear();
    const s1 = d.six[0];
    d.c1 = Math.abs(s1.c); d.f1 = s1.f; d.up7 = d.c1 * Math.pow(10, 7 / 20);
    d.shapePeak = peakOf(wave(d.f0, 1)); d.shapePeak1 = peakOf(wave(d.f1, 1));
    const sum = new Float32Array(LEN); for (const s of d.six) { const w = wave(s.f, s.c); for (let i = 0; i < LEN; i++) sum[i] += w[i]; }
    d.sixSum = sum; d.sixSumPeak = peakOf(sum);
    d.passCum = d.passCounts.map(c => { const cum = new Float64Array(c.length + 1); for (let j = 0; j < c.length; j++) cum[j + 1] = cum[j] + c[j]; return cum; });
  }
  const peakOf = (a) => { let m = 0; for (const v of a) m = Math.max(m, Math.abs(v)); return m || 1; };
  function wave(f, c) {
    const key = f.toFixed(5) + '|' + c;
    let w = waveCache.get(key);
    if (!w) { if (waveCache.size > 48) waveCache.clear(); w = copyWave(f, c, fd.overtones); waveCache.set(key, w); }
    return w;
  }

  // the LED grid: every lit thing in scenes 1–8 sits on it
  let g = 6, gd = 6, unlitPat = null;
  function layout() {
    const r = ui.stage.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    const cw = Math.round(W * dpr), ch = Math.round(H * dpr);
    if (ui.c2d.width !== cw || ui.c2d.height !== ch) { ui.c2d.width = cw; ui.c2d.height = ch; }
    gd = Math.max(4, Math.round(clamp(Math.min(W, H * 1.3) / 66, 4, 10) * dpr)); g = gd / dpr;
    const pc = document.createElement('canvas'); pc.width = pc.height = gd;
    const pg = pc.getContext('2d'); pg.fillStyle = '#1A1330'; pg.beginPath(); pg.arc(gd / 2, gd / 2, gd * 0.3, 0, 7); pg.fill();
    unlitPat = ctx.createPattern(pc, 'repeat');
    dots.resize(W, H, dpr);
  }
  if (document.fonts && document.fonts.load) document.fonts.load('24px "Permanent Marker"').catch(() => {});

  // ---------- text, big number, dials, labels ----------
  function setText(el, s) { if (textCache.get(el) !== s) { el.textContent = s; textCache.set(el, s); } }
  function setOp(el, o) { const s = o.toFixed(3); if (el.style.opacity !== s) el.style.opacity = s; }
  function fill(s) {
    return s.replace('{slices}', fmtInt(fd.S)).replace('{title}', fd.title || 'Your song');
  }
  function captionOf(sc) {
    if (sc.i === 11 && fd.mono) return 'Every pitch, in the one channel.';
    if (sc.i === 13 && fd.mode === 'keep') return 'Your beep, playing the song.';
    return fill(sc.caption);
  }
  // titles decode from LED noise, captions type themselves out; both from t alone
  function sceneText(t, idle) {
    const i = sceneAt(Math.min(t, FILM_LEN - 1e-6)), sc = SCENES[i];
    const still = idle || fd.reduced;
    setText(ui.titleA, scramble(fill(sc.title), still ? 1 : (t - sc.t0) / 0.55, i)); setOp(ui.titleA, 1);
    setText(ui.capA, typeOut(captionOf(sc), still ? 1 : (t - sc.t0 - 0.12) / 0.8)); setOp(ui.capA, 1);
    setText(ui.titleB, ''); setText(ui.capB, '');
  }
  function setDials(list) {
    list.forEach((d, i) => {
      const el = ui.dials[i];
      setText(el.label, d.label); setText(el.value, d.value);
      const frac = clamp(d.frac || 0, 0, 1), n = Math.round(frac * el.leds.length);
      if (el._n !== n) { el.leds.forEach((l, k) => l.classList.toggle('on', k < n)); el._n = n; }
      const col = d.color || C.mint;
      if (el._c !== col) { el.root.style.setProperty('--c', col); el._c = col; }
      const on = d.active ? '1' : '0';
      if (el.root.dataset.active !== on) { el.root.dataset.active = on; }
    });
  }
  let labelsUsed = 0;
  function label(text, x, y, opt = {}) {
    let el = labelPool[labelsUsed];
    if (!el) { el = document.createElement('div'); el.className = 'lbl'; ui.overlay.appendChild(el); labelPool.push(el); }
    labelsUsed++;
    const html = opt.html ? text : null;
    if (html !== null) { if (el._html !== html) { el.innerHTML = html; el._html = html; el._text = null; } }
    else if (el._text !== text) { el.textContent = text; el._text = text; el._html = null; }
    const cls = 'lbl ' + (opt.cls || '');
    if (el.className !== cls) el.className = cls;
    const tr = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)${opt.right ? ' translateX(-100%)' : ''}${opt.mid ? ' translateY(-50%)' : ''}`;
    if (el._tr !== tr) { el.style.transform = tr; el._tr = tr; }
    const op = String(opt.op ?? 1); if (el.style.opacity !== op) el.style.opacity = op;
    const col = opt.color || ''; if (el.style.color !== col) el.style.color = col;
    if (el.hidden) el.hidden = false;
  }
  function endLabels() { for (let i = labelsUsed; i < labelPool.length; i++) if (!labelPool[i].hidden) labelPool[i].hidden = true; labelsUsed = 0; }

  // ---------- 2D waves: an LED oscilloscope ----------
  function unlit(y0 = 0, y1 = H) { ctx.fillStyle = unlitPat; ctx.fillRect(0, y0 * dpr, W * dpr, (y1 - y0) * dpr); }
  // draw samples a[i0..i1) between x0 and x1 around yc. scale: pixels per unit. f: lowest pitch, decides line or band
  function drawWave(a, i0, i1, x0, x1, yc, scale, color, f, { width = 1, alpha = 1, glow = true, band = null, led = true } = {}) {
    const n = i1 - i0, px = (x1 - x0) * dpr, spp = n / px, X0 = x0 * dpr, Y = yc * dpr, S = scale * dpr;
    const cyclePx = (SR / Math.max(1, f)) / spp / dpr;
    const useBand = band ?? (cyclePx < 3);
    const at = (i) => (i >= 0 && i < a.length) ? a[i] : 0;
    if (led) ledTrace(a, i0, i1, x0, x1, yc, scale, color, alpha, glow);
    ctx.globalAlpha = alpha * (led ? 0.55 : 1);
    if (useBand) {
      const cols = Math.ceil(px); ctx.beginPath();
      const lo = new Float32Array(cols), hi = new Float32Array(cols);
      for (let c = 0; c < cols; c++) {
        const s0 = i0 + Math.floor(c * spp), s1 = Math.max(s0 + 1, i0 + Math.floor((c + 1) * spp));
        let mn = Infinity, mx = -Infinity; for (let i = s0; i < s1; i++) { const v = at(i); if (v < mn) mn = v; if (v > mx) mx = v; }
        lo[c] = mn; hi[c] = mx;
      }
      ctx.moveTo(X0, Y - hi[0] * S);
      for (let c = 1; c < cols; c++) ctx.lineTo(X0 + c, Y - hi[c] * S);
      for (let c = cols - 1; c >= 0; c--) ctx.lineTo(X0 + c, Y - lo[c] * S - 0.6 * dpr);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.globalAlpha = alpha * (led ? 0.25 : 0.9); ctx.fill();
    } else {
      ctx.beginPath();
      const step = Math.max(1, spp / 2);
      for (let p = 0, k = 0; p <= n; p += step, k++) {
        const s0 = i0 + Math.floor(p), s1 = Math.max(s0 + 1, i0 + Math.floor(p + step)); let v = 0;
        for (let i = s0; i < s1; i++) v += at(i); v /= (s1 - s0);
        const x = X0 + p / spp, y = Y - v * S;
        if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = color; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (glow && !led) {
        ctx.globalAlpha = alpha * 0.07; ctx.lineWidth = 7 * dpr * width; ctx.stroke();
        ctx.globalAlpha = alpha * 0.22; ctx.lineWidth = 3.2 * dpr * width; ctx.stroke();
      }
      ctx.globalAlpha = alpha * (led ? 0.85 : 1); ctx.lineWidth = (led ? 1.1 : 1.3) * dpr * width; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  // light the LEDs the wave passes through: crisp at its edges, a softer fill where it sweeps fast
  const bucket = [[], [], []];
  function ledTrace(a, i0, i1, x0, x1, yc, scale, color, alpha, glow) {
    const n = i1 - i0, c0 = Math.ceil(x0 / g - 0.5), c1 = Math.floor(x1 / g - 0.5);
    const at = (i) => (i >= 0 && i < a.length) ? a[i] : 0;
    bucket[0].length = bucket[1].length = bucket[2].length = 0;
    let prev = null;
    for (let c = c0; c <= c1; c++) {
      const cx = (c + 0.5) * g, u0 = (cx - g / 2 - x0) / (x1 - x0), u1 = (cx + g / 2 - x0) / (x1 - x0);
      const s0 = i0 + Math.max(0, Math.floor(u0 * n)), s1 = Math.max(s0 + 1, i0 + Math.min(n, Math.ceil(u1 * n)));
      let mn = Infinity, mx = -Infinity; const st = Math.max(1, (s1 - s0) >> 6);
      for (let i = s0; i < s1; i += st) { const v = at(i); if (v < mn) mn = v; if (v > mx) mx = v; }
      let yT = yc - mx * scale, yB = yc - mn * scale;
      const mid = (yT + yB) / 2;
      if (prev !== null) { yT = Math.min(yT, (prev + mid) / 2); yB = Math.max(yB, (prev + mid) / 2); }
      prev = mid;
      const wide = yB - yT > 2.5 * g;
      const r0 = Math.floor(yT / g - 0.5) - 1, r1 = Math.ceil(yB / g - 0.5) + 1;
      for (let r = r0; r <= r1; r++) {
        const ry = (r + 0.5) * g;
        let k;
        if (ry >= yT && ry <= yB) k = wide && ry > yT + g && ry < yB - g ? 1 : 0;
        else { const d = ry < yT ? yT - ry : ry - yB; k = d < 0.55 * g ? 1 : d < 1.1 * g ? 2 : -1; }
        if (k >= 0) bucket[k].push(cx, ry);
      }
    }
    ctx.fillStyle = color;
    const R = g * 0.34 * dpr, levels = [1, 0.42, 0.18];
    if (glow) {                                                   // the bloom of the brightest LEDs
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = alpha * 0.16; ctx.beginPath();
      const b = bucket[0]; for (let k = 0; k < b.length; k += 2) { ctx.moveTo(b[k] * dpr + R * 2.4, b[k + 1] * dpr); ctx.arc(b[k] * dpr, b[k + 1] * dpr, R * 2.4, 0, 6.2832); }
      ctx.fill(); ctx.globalCompositeOperation = 'source-over';
    }
    for (let L = 0; L < 3; L++) {
      const b = bucket[L]; if (!b.length) continue;
      ctx.globalAlpha = alpha * levels[L]; ctx.beginPath();
      for (let k = 0; k < b.length; k += 2) { ctx.moveTo(b[k] * dpr + R, b[k + 1] * dpr); ctx.arc(b[k] * dpr, b[k + 1] * dpr, R, 0, 6.2832); }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  function hline(y, x0, x1, color = C.hair) { ctx.fillStyle = color; ctx.fillRect(x0 * dpr, Math.round(y * dpr), (x1 - x0) * dpr, Math.max(1, dpr * 0.75)); }
  function vline(x, y0, y1, color = C.hair, w = 0.75) { ctx.fillStyle = color; ctx.fillRect(Math.round(x * dpr), y0 * dpr, Math.max(1, dpr * w), (y1 - y0) * dpr); }
  function dot(x, y, r = 3.2, col = '#FFFFFF', a = 1) {
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.15 * a; ctx.beginPath(); ctx.arc(x * dpr, y * dpr, r * 2.6 * dpr, 0, 7); ctx.fill();
    ctx.globalAlpha = 0.35 * a; ctx.beginPath(); ctx.arc(x * dpr, y * dpr, r * 1.6 * dpr, 0, 7); ctx.fill();
    ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(x * dpr, y * dpr, r * dpr, 0, 7); ctx.fill();
    ctx.globalAlpha = 1;
  }
  // the white dot that rides along a wave while a copy sounds, with a comet tail and a ring of LEDs as it starts
  function ride(t, times, a, i0, i1, x0, x1, yc, scale) {
    if (fd.reduced) return;
    const acc = ACCENT[sceneAt(t)];
    for (const s of times) {
      if (t < s || t > s + RIDE) continue;
      const u = (t - s) / RIDE, w = Math.max(1, Math.floor((i1 - i0) / ((x1 - x0) * 2)));
      const yAt = (uu) => { const i = i0 + Math.floor(uu * (i1 - i0)); let v = 0; for (let j = i; j < i + w; j++) v += (j >= 0 && j < a.length ? a[j] : 0); return yc - v / w * scale; };
      for (let k = 12; k >= 1; k--) { const uu = u - k * 0.012; if (uu < 0) continue; dot(x0 + uu * (x1 - x0), yAt(uu), 2.6 * (1 - k / 14), acc, 0.7 * (1 - k / 13)); }
      dot(x0 + u * (x1 - x0), yAt(u));
      const age = t - s;
      if (age < 0.45) {                                         // the ring
        const R = 30 + age * 520, n = Math.max(12, Math.floor(R * 2 * Math.PI / (g * 2.2)));
        ctx.fillStyle = acc; ctx.globalAlpha = (1 - age / 0.45) * 0.8; ctx.beginPath();
        const cx = x0 + u * (x1 - x0), cy = yc;
        for (let k = 0; k < n; k++) { const th = k / n * 6.2832, px = (cx + Math.cos(th) * R) * dpr, py = (cy + Math.sin(th) * R * 0.6) * dpr; ctx.moveTo(px + g * 0.3 * dpr, py); ctx.arc(px, py, g * 0.3 * dpr, 0, 6.2832); }
        ctx.fill(); ctx.globalAlpha = 1;
      }
    }
  }

  // ---------- marker notes, scribbled on the stage ----------
  const inkOf = (t, t0, dur = 0.5) => fd.reduced ? (t >= t0 ? 1 : 0) : ease((t - t0) / dur);
  function noteFade(t, until) { return clamp((until - t) / 0.15, 0, 1); }
  function mtext(str, x, y, u, { size = 19, color = C.yellow, rot = -0.06, align = 'left', a = 1 } = {}) {
    if (u <= 0 || a <= 0) return;
    ctx.save(); ctx.translate(x * dpr, y * dpr); ctx.rotate(rot);
    ctx.font = `${size * dpr}px "Permanent Marker", cursive`; ctx.textBaseline = 'middle';
    const w = ctx.measureText(str).width, ox = align === 'right' ? -w : align === 'center' ? -w / 2 : 0;
    ctx.beginPath(); ctx.rect(ox - 4 * dpr, -size * dpr, (w + 8 * dpr) * u, size * 2 * dpr); ctx.clip();
    ctx.globalAlpha = a; ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(5,3,10,0.85)'; ctx.lineWidth = 5 * dpr; ctx.strokeText(str, ox, 0);
    ctx.shadowColor = color; ctx.shadowBlur = 0; ctx.fillStyle = color; ctx.fillText(str, ox, 0);
    ctx.restore();
  }
  function mpath(pts, u, color, { width = 2.6, a = 1, seed = 1 } = {}) {
    if (u <= 0 || a <= 0 || pts.length < 4) return;
    const wb = wobble(seed), q = [];
    for (let k = 0; k < pts.length; k += 2) q.push(pts[k] + wb(k) * 2.2, pts[k + 1] + wb(k + 1) * 2.2);
    let total = 0; const segs = [];
    for (let k = 2; k < q.length; k += 2) { const l = Math.hypot(q[k] - q[k - 2], q[k + 1] - q[k - 1]); segs.push(l); total += l; }
    let left = total * u;
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = color;
    for (const [lw, al] of [[width * 2.6, 0.18], [width, 1]]) {
      ctx.globalAlpha = a * al; ctx.lineWidth = lw * dpr; ctx.beginPath(); ctx.moveTo(q[0] * dpr, q[1] * dpr);
      let rem = left;
      for (let k = 2, s = 0; k < q.length && rem > 0; k += 2, s++) {
        const l = segs[s], f = Math.min(1, rem / l);
        ctx.lineTo((q[k - 2] + (q[k] - q[k - 2]) * f) * dpr, (q[k - 1] + (q[k + 1] - q[k - 1]) * f) * dpr); rem -= l;
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  function mcurve(x0, y0, x1, y1, bend, steps = 18) {                // a gently bent stroke, as a list of points
    const mx = (x0 + x1) / 2 - (y1 - y0) * bend, my = (y0 + y1) / 2 + (x1 - x0) * bend, o = [];
    for (let k = 0; k <= steps; k++) { const s = k / steps, a = (1 - s) * (1 - s), b = 2 * s * (1 - s), c = s * s; o.push(a * x0 + b * mx + c * x1, a * y0 + b * my + c * y1); }
    return o;
  }
  function marrow(x0, y0, x1, y1, u, color, { bend = 0.18, a = 1, seed = 3 } = {}) {
    const pts = mcurve(x0, y0, x1, y1, bend);
    mpath(pts, u, color, { a, seed });
    if (u > 0.82) {
      const n = pts.length, ex = pts[n - 2], ey = pts[n - 1], px = pts[n - 6], py = pts[n - 5], th = Math.atan2(ey - py, ex - px), L = 12;
      const v = (u - 0.82) / 0.18;
      mpath([ex - Math.cos(th - 0.5) * L, ey - Math.sin(th - 0.5) * L, ex, ey, ex - Math.cos(th + 0.5) * L, ey - Math.sin(th + 0.5) * L], v, color, { a, seed: seed + 9 });
    }
  }
  function mloop(cx, cy, rx, ry, u, color, { a = 1, seed = 5 } = {}) {
    const pts = [], wb = wobble(seed);
    for (let k = 0; k <= 64; k++) { const th = -2.2 + k / 64 * 7.0, rr = 1 + wb(k) * 0.05 + k / 64 * 0.06; pts.push(cx + Math.cos(th) * rx * rr, cy + Math.sin(th) * ry * rr); }
    mpath(pts, u, color, { a, seed, width: 2.4 });
  }
  function munder(x0, x1, y, u, color, { a = 1, seed = 7 } = {}) {
    const pts = []; for (let k = 0; k <= 16; k++) { const s = k / 16; pts.push(x0 + (x1 - x0) * s, y + Math.sin(s * 9 + seed) * 1.6 + s * 2); }
    mpath(pts, u, color, { a, seed, width: 3 });
  }

  // ---------- the dot wipe between chapters ----------
  function wipe(t) {
    if (fd.reduced) return;
    for (const k of WIPES) {
      const b = SCENES[k].t0, p = (t - b) / WIPE;
      if (p < -1 || p > 1) continue;
      const s = (p + 1) / 2, cell = 16, R = cell * 0.62, front = s * 1.7 - 0.35;
      ctx.globalCompositeOperation = 'lighter';
      for (let L = 0; L < 6; L++) {                               // six colour bands across the sweep
        ctx.fillStyle = [PAL.violet, PAL.blue, PAL.cyan, PAL.lime, PAL.yellow, PAL.pink][L]; ctx.globalAlpha = 0.95; ctx.beginPath();
        for (let y = cell / 2; y < H; y += cell) for (let x = cell / 2; x < W; x += cell) {
          const d = (x / W) * 0.65 + (y / H) * 0.35, v = d - front, band = Math.min(5, Math.max(0, Math.floor((v + 0.35) / 0.7 * 6)));
          if (band !== L) continue;
          const r = R * clamp(1 - Math.abs(v) / 0.35, 0, 1);
          if (r < 0.4) continue;
          ctx.moveTo((x + r) * dpr, y * dpr); ctx.arc(x * dpr, y * dpr, r * dpr, 0, 6.2832);
        }
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    }
  }

  // ---------- the parameters of scenes 1–6 ----------
  function params(t) {
    const R = fd.reduced;
    const pitch = track(t, fd.f0, [[2.10 - LEAD, fd.f0 * Math.SQRT2], [2.90 - LEAD, fd.f1]], true, R);
    const level = track(t, fd.up7, [[4.60 - LEAD, fd.c1]], true, R);
    const pol = track(t, 1, [[6.30 - LEAD, -1], [7.20 - LEAD, 1]], false, R);
    const off = track(t, 0, [[8.75 - LEAD, HOP]], false, R);
    return { pitch, level, pol, off };
  }
  const levelDb = (c) => 20 * Math.log10(Math.abs(c));
  function copyDials(f, c, pol, offMs, active) {
    return [
      { label: 'PITCH', value: fmtHz(f), frac: Math.log(f / 40) / Math.log(400), color: C.mint, active: active === 0 },
      { label: 'LEVEL', value: fmtDb(levelDb(c)), frac: (levelDb(c) + 96) / 96, color: C.amber, active: active === 1 },
      { label: 'POLARITY', value: pol >= 0 ? '+' : '−', frac: (1 - pol) / 2, color: C.coral, active: active === 2 },
      { label: 'OFFSET', value: `${offMs.toFixed(2)} ms`, frac: offMs / COPY_MS, color: C.cyan, active: active === 3 },
    ];
  }
  const mixColor = (a, b, u) => { const p = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); const x = p(a), y = p(b); return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * u)).join(',')})`; };

  // ---------- scenes ----------
  function sceneWave(t, i) {                                  // 1–4
    const P = params(t), mx = W * 0.05, x0 = mx, x1 = W - mx, yc = H * 0.5, scale = (H * 0.38) / (fd.up7 * fd.shapePeak);
    unlit();
    hline(yc, x0, x1);
    const lastStep = Math.max(P.pitch.at, P.level.at, P.pol.at);
    if (lastStep > -Infinity && t < 7.92) {
      const G = params(lastStep - 1e-4);
      const gw = wave(G.pitch.v, G.level.v * G.pol.v);
      drawWave(gw, 0, LEN, x0, x1, yc, scale, C.label, G.pitch.v, { glow: false, alpha: 0.4, width: 0.75, led: false });
    }
    const p = P.pol.v, w = wave(P.pitch.v, P.level.v * p);
    const col = mixColor(C.mint, C.coral, clamp((1 - p) / 2, 0, 1));
    drawWave(w, 0, LEN, x0, x1, yc, scale, col, P.pitch.v);
    ride(t, DOTS14, w, 0, LEN, x0, x1, yc, scale);
    label('0 ms', x0, yc + H * 0.42, { cls: 'tick' }); label(`${COPY_MS.toFixed(2)} ms`, x1, yc + H * 0.42, { cls: 'tick', right: true });
    const active = i === 1 ? 0 : i === 2 ? 1 : i === 3 ? 2 : -1;
    setDials(copyDials(P.pitch.v, P.level.v, p, 0, active));
    // the notes
    const sc = SCENES[i], fa = noteFade(t, sc.t1);
    if (i === 0) {
      mloop(W * 0.5, yc, W * 0.47, H * 0.41, inkOf(t, 0.45, 0.8), C.yellow, { a: fa });
      mtext('that\u2019s your beep!', W * 0.07, H * 0.08, inkOf(t, 0.9, 0.45), { color: PAL.pink, size: 21, a: fa });
    } else if (i === 1) {
      const up = 2.90 - LEAD;
      if (t < up + 0.05) {
        const a = clamp((up + 0.05 - t) / 0.12, 0, 1);
        mtext('half an octave up!', W * 0.06, H * 0.08, inkOf(t, 2.10 - LEAD, 0.4), { color: PAL.cyan, a });
        marrow(W * 0.9, H * 0.36, W * 0.9, H * 0.1, inkOf(t, 2.10 - LEAD + 0.1, 0.35), PAL.cyan, { a, bend: 0.12 });
      } else {
        mtext(`down to ${fmtHz(fd.f1)}`, W * 0.06, H * 0.9, inkOf(t, up + 0.05, 0.45), { color: PAL.cyan, rot: 0.04, a: fa });
        marrow(W * 0.9, H * 0.64, W * 0.9, H * 0.9, inkOf(t, up + 0.15, 0.35), PAL.cyan, { a: fa, bend: -0.12 });
      }
    } else if (i === 2) {
      mtext('\u22127 dB', W * 0.66, H * 0.09, inkOf(t, 4.60 - LEAD + 0.05, 0.35), { color: PAL.orange, size: 30, a: fa });
      marrow(W * 0.6, H * 0.08, W * 0.52, H * 0.24, inkOf(t, 4.60 - LEAD + 0.25, 0.3), PAL.orange, { a: fa, bend: -0.25 });
      mtext('same note.', W * 0.08, H * 0.9, inkOf(t, 4.75, 0.45), { color: PAL.yellow, rot: 0.03, a: fa });
    } else if (i === 3) {
      marrow(W * 0.04, H * 0.3, W * 0.04, H * 0.7, inkOf(t, 6.30 - LEAD, 0.4), PAL.pink, { a: fa, bend: -0.22 });
      mtext('upside down!', W * 0.5, H * 0.08, inkOf(t, 6.30 - LEAD + 0.1, 0.45), { color: PAL.pink, a: fa, align: 'center' });
      mtext('\u2026and back', W * 0.5, H * 0.92, inkOf(t, 7.20 - LEAD + 0.1, 0.45), { color: PAL.lime, a: fa, align: 'center', rot: 0.04 });
    }
  }
  function sceneLanes(t, i) {                                 // 5–6: A, B, A + B over 128 ms
    const P = params(t), N = LEN + HOP, mx = W * 0.05, x0 = mx, x1 = W - mx, lh = H / 3;
    const scale = (lh * 0.36) / (fd.c1 * fd.shapePeak1), off = Math.round(P.off.v);
    const A = wave(fd.f1, fd.c1), B = wave(fd.f1, -fd.c1);
    const Bs = new Float32Array(N), sum = new Float32Array(N);
    for (let n = 0; n < LEN; n++) { Bs[n + off] = B[n]; sum[n] += A[n]; sum[n + off] += B[n]; }
    unlit();
    const lanes = [['A', A, C.mint], ['B · flipped', Bs, C.coral], ['A + B', sum, C.text]];
    lanes.forEach(([name, a, col], k) => {
      const yc = lh * (k + 0.5);
      hline(yc, x0, x1);
      if (k === 1 && P.off.at > -Infinity && off > 0) drawWave(B, 0, N, x0, x1, yc, scale, C.label, fd.f1, { glow: false, alpha: 0.4, width: 0.75, led: false });
      drawWave(a, 0, N, x0, x1, yc, scale, col, fd.f1, { band: null });
      label(name, x0, lh * k + 6, { cls: 'tick' });
    });
    ride(t, [8.75, 9.50], sum, 0, N, x0, x1, lh * 2.5, scale);
    label('0 ms', x0, H - 16, { cls: 'tick' }); label('128 ms', x1, H - 16, { cls: 'tick', right: true });
    setDials(copyDials(fd.f1, fd.c1, -1, off / SR * 1000, i === 4 ? 2 : 3));
    const fa = noteFade(t, SCENES[i].t1);
    if (i === 4) {
      mtext('= silence', W * 0.56, lh * 2.5 - lh * 0.28, inkOf(t, 7.98, 0.3), { color: PAL.yellow, size: 24, a: fa });
      munder(W * 0.56, W * 0.86, lh * 2.5 - lh * 0.1, inkOf(t, 8.2, 0.25), PAL.yellow, { a: fa });
    } else {
      const xo = x0 + (x1 - x0) * off / N, yA = lh * 1.5 - lh * 0.42;
      if (off > 4) {
        marrow(x0, yA, xo, yA, inkOf(t, 8.75, 0.3), PAL.cyan, { a: fa, bend: 0.05 });
        mtext(`+${(off / SR * 1000).toFixed(2)} ms`, xo + 8, yA - 2, inkOf(t, 8.85, 0.35), { color: PAL.cyan, a: fa, size: 18 });
      }
      mtext('the sound is back!', W * 0.5, H - 30, inkOf(t, 9.0, 0.45), { color: PAL.lime, a: fa, align: 'center', rot: -0.03 });
    }
  }
  function sceneRows(t, i) {                                  // 7–8
    const rowsH = H * 0.7, rh = rowsH / 6, textW = Math.min(W * 0.5, 210), x0 = textW, x1 = W - W * 0.03;
    const scale = (rh * 0.42) / (fd.c1 * fd.shapePeak1);
    const lit = T7.map(s => t >= s - 0.02), dim8 = i === 7 ? clamp((t - 14.45) / 0.35, 0, 1) : 0;
    unlit();
    let last = -1;
    fd.six.forEach((s, k) => {
      const yc = rh * (k + 0.5), on = lit[k];
      const alpha = on ? 1 - 0.75 * dim8 : 0.16;
      drawWave(wave(s.f, s.c), 0, LEN, x0, x1, yc, scale, SIX[k], s.f, { alpha, glow: on && dim8 < 1, led: on });
      const html = `<b>${k + 1}</b><span>${fmtHz(s.f)}</span><span>${fmtDb(levelDb(s.c))}</span><span>${s.c < 0 ? '−' : '+'}</span>`;
      label(html, 4, yc, { html: true, cls: 'row', mid: true, op: on ? 1 - 0.6 * dim8 : 0.3, color: on ? SIX[k] : C.label });
      if (on) last = k;
    });
    // running sum
    const sum = new Float32Array(LEN);
    fd.six.forEach((s, k) => { if (lit[k]) { const w = wave(s.f, s.c); for (let n = 0; n < LEN; n++) sum[n] += w[n]; } });
    const sy = rowsH + (H - rowsH) * 0.55, sscale = ((H - rowsH) * 0.4) / fd.sixSumPeak;
    hline(sy, x0, x1);
    const sumCol = i === 7 ? mixColor('#B9AEDB', '#FFFFFF', dim8) : '#B9AEDB';
    drawWave(sum, 0, LEN, x0, x1, sy, sscale, sumCol, fd.f1, { width: i === 7 ? 1 + 0.4 * dim8 : 1 });
    label('SUM', 4, sy, { cls: 'tick', mid: true });
    T7.forEach((s, k) => ride(t, [s], wave(fd.six[k].f, fd.six[k].c), 0, LEN, x0, x1, rh * (k + 0.5), scale));
    ride(t, T8, sum, 0, LEN, x0, x1, sy, sscale);
    const s = fd.six[Math.max(0, last)];
    setDials(copyDials(s.f, Math.abs(s.c), s.c < 0 ? -1 : 1, 0, -1).map((d, k) => ({ ...d, color: last >= 0 ? SIX[last] : C.label, frac: k === 2 ? (s.c < 0 ? 1 : 0) : d.frac })));
    const fa = noteFade(t, SCENES[i].t1);
    if (i === 6) mtext('the 6 loudest, right now', W * 0.04, rowsH + 10, inkOf(t, 10.4, 0.5), { color: PAL.lime, size: 16, a: fa, rot: -0.03 });
    else {
      mtext(`= the song at ${fmtTime(fd.momentTime)}`, W * 0.04, rowsH + 10, inkOf(t, 14.9, 0.5), { color: PAL.yellow, size: 17, a: fa, rot: -0.03 });
      marrow(W * 0.3, rowsH + 24, x0 + (x1 - x0) * 0.18, sy - 4, inkOf(t, 15.3, 0.3), PAL.yellow, { a: fa, bend: 0.25 });
    }
  }
  function passRect() { const strip = Math.max(44, H * 0.13); const x = Math.max(36, W * 0.1); return [x, 8, W * 0.96 - x, H - strip - 18]; }
  function scenePasses(t, p) {                                // 9–12
    const r = passRect(), dur = fd.passDur, tau = clamp(t - PASS_START[p], 0, dur), phX = r[0] + tau / dur * r[2];
    dots.drawPass(p, r, phX);
    hline(r[1] + r[3] / 2, r[0], r[0] + r[2]);
    vline(phX, r[1], r[1] + r[3], 'rgba(255,255,255,0.55)', 1.2);
    // the 85 ms being heard, below the plot
    const sy = H - Math.max(44, H * 0.13) / 2 - 4, half = HOP, at = Math.round(t * SR);
    const seg = new Float32Array(2 * half); for (let i = 0; i < 2 * half; i++) { const j = at - half + i; seg[i] = j >= 0 && j < fd.filmL.length ? (fd.filmL[j] + fd.filmR[j]) / 2 : 0; }
    hline(sy, r[0], r[0] + r[2]);
    drawWave(seg, 0, 2 * half, r[0], r[0] + r[2], sy, Math.max(44, H * 0.13) * 0.4, ACCENT[8 + p], 80, { alpha: 0.95 });
    // labels
    const top = r[1], mid = r[1] + r[3] / 2, bot = r[1] + r[3];
    const wide = r[0] > 64;
    label(fd.mono ? 'MONO' : 'RIGHT', r[0] + 6, top + 2, { cls: 'tick' }); label(fd.mono ? 'MONO' : 'LEFT', r[0] + 6, bot - 16, { cls: 'tick' });
    label(wide ? '16 kHz' : '16k', r[0] - 4, top, { cls: 'tick', right: true }); label(wide ? '60 Hz' : '60', r[0] - 4, mid, { cls: 'tick', right: true, mid: true }); label(wide ? '16 kHz' : '16k', r[0] - 4, bot - 14, { cls: 'tick', right: true });
    label('0 s', r[0], bot + 2, { cls: 'tick' }); label(`${dur.toFixed(2)} s`, r[0] + r[2], bot + 2, { cls: 'tick', right: true });
    label(wide ? '85 ms NOW' : 'NOW', r[0] - 4, sy, { cls: 'tick', mid: true, right: true });
    const j = clamp(Math.floor(tau * SR / HOP + 0.5), 0, fd.n - 1) + 1, played = fd.passCum[p][Math.min(fd.n, j)];
    setDials([
      { label: 'PER SLICE', value: fmtInt(PASS_N[p]), frac: Math.log2(PASS_N[p]) / 11, color: C.mint, active: true },
      { label: 'SLICES', value: `${fmtInt(fd.n)} × ${fd.mono ? 1 : 2}`, frac: tau / dur, color: C.peri },
      { label: 'PHRASE AT', value: fmtTime(fd.phraseStart, 1), frac: fd.phraseStart / fd.songSec, color: C.amber },
      { label: 'MATCH', value: fmtDb(fd.passMatch[p]), frac: fd.passMatch[p] / 90, color: C.coral },
    ]);
    const sc = SCENES[8 + p], fa = noteFade(t, sc.t1), right = phX > r[0] + r[2] * 0.62;
    mtext('you hear this', phX + (right ? -10 : 10), r[1] + 18, inkOf(t, sc.t0 + 0.3, 0.4), { color: '#FFFFFF', size: 15, a: fa, align: right ? 'right' : 'left', rot: -0.04 });
    mtext(`${fmtInt(PASS_N[p])} per slice \u2192 ${fmtDb(fd.passMatch[p])}`, r[0] + r[2] - 6, bot - 34, inkOf(t, sc.t0 + 0.7, 0.5), { color: ACCENT[8 + p], size: 18, a: fa, align: 'right', rot: -0.05 });
    return played;
  }
  function picRect() { const x = Math.max(36, W * 0.1); return [x, 8, W * 0.97 - x, H - 34]; }
  function scenePicture(t) {                                  // 13
    const tau = clamp(t - 44, 0, 9), L = fd.songSec, r = picRect();
    const v1 = L <= 27 ? L : 27 + (L - 27) * (fd.reduced ? (tau > 0 ? 1 : 0) : ease(tau / 1.5));
    const fill = L * clamp(tau / 8.6, 0, 1);
    dots.drawPicture(r, 0, v1, fill);
    vline(r[0] + clamp(fill / v1, 0, 1) * r[2], r[1], r[1] + r[3], 'rgba(255,255,255,0.6)', 1.2);
    const wide = r[0] > 64;
    label(wide ? '16 kHz' : '16k', r[0] - 4, r[1], { cls: 'tick', right: true }); label(wide ? '1 kHz' : '1k', r[0] - 4, r[1] + r[3] * (1 - Math.log(25) / Math.log(400)), { cls: 'tick', right: true, mid: true }); label(wide ? '40 Hz' : '40', r[0] - 4, r[1] + r[3] - 14, { cls: 'tick', right: true });
    label('0:00', r[0], r[1] + r[3] + 4, { cls: 'tick' }); label(fmtTime(v1, 0), r[0] + r[2], r[1] + r[3] + 4, { cls: 'tick', right: true });
    const j = clamp(Math.floor(fill * SR / HOP), 0, fd.S), drawn = fd.songCum[j];
    setDials(songDials(fill));
    const fa = noteFade(t, 53);
    mtext('nothing but copies', r[0] + r[2] - 4, r[1] + r[3] - 26, inkOf(t, 46, 0.6), { color: PAL.yellow, size: 20, align: 'right', a: fa, rot: -0.07 });
    return drawn;
  }
  function songDials(at) {
    if (fd.mode === 'keep') return [
      { label: 'VOICES', value: `${fd.keep.voices}`, frac: 1, color: C.mint, active: true },
      { label: 'PER SLICE', value: `${fd.keep.N}`, frac: fd.keep.N / 32, color: C.peri },
      { label: 'NOTES', value: fmtInt(fd.keep.notes), frac: 1, color: C.amber },
      { label: 'AT', value: fmtTime(at, 1), frac: at / fd.songSec, color: C.coral },
    ];
    return [
      { label: 'PER SLICE', value: fmtInt(fd.keepN || 2048), frac: Math.log2(fd.keepN || 2048) / 11, color: C.mint, active: true },
      { label: 'SLICES', value: `${fmtInt(fd.S)} × ${fd.mono ? 1 : 2}`, frac: at / fd.songSec, color: C.peri },
      { label: 'ROUNDS', value: `${fd.rounds}`, frac: fd.rounds / 13, color: C.amber },
      { label: 'MATCH', value: fmtDb(fd.match), frac: fd.match / 90, color: C.coral },
    ];
  }
  function sceneCloud(tc, t, result) {                         // 14 and the result screen
    dots.drawCloud(tc);
    setDials(songDials(tc));
    if (result) return;
    const txt = fd.mode === 'keep' && fd.keep ? `${fmtInt(fd.keep.notes)} notes` : `${fmtDb(fd.match)} match`;
    mtext(txt, W * 0.07, H * 0.1, inkOf(t, 53.6, 0.5), { color: PAL.lime, size: 22, rot: -0.08 });
    mloop(W * 0.07 + 70, H * 0.1, 92, 24, inkOf(t, 54.1, 0.6), PAL.pink, { seed: 11 });
  }

  // ---------- one frame ----------
  let lastScene = -1;
  function draw(t, opt = {}) {
    if (!fd) return;
    t = clamp(t, 0, opt.result ? 1e9 : FILM_LEN);
    const i = sceneAt(Math.min(t, FILM_LEN - 1e-6));
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ui.c2d.width, ui.c2d.height);
    const wantGl = i >= 8;
    if (wantGl !== glVisible) { glVisible = wantGl; ui.gl.style.visibility = wantGl ? 'visible' : 'hidden'; }
    const sceneKey = opt.result ? 99 : i;
    if (sceneKey !== lastScene) {
      lastScene = sceneKey;
      if (ui.panel) ui.panel.style.setProperty('--accent', opt.result ? PAL.lime : ACCENT[i]);
      
    }
    let big = '', bigLabel = '';
    if (i <= 5) { big = `${COPY_MS.toFixed(2)} ms`; bigLabel = 'ONE COPY'; }
    if (i <= 3) sceneWave(t, i);
    else if (i <= 5) sceneLanes(t, i);
    else if (i <= 7) { sceneRows(t, i); big = fmtTime(fd.momentTime); bigLabel = 'IN THE SONG AT'; }
    else if (i <= 11) { big = fmtInt(scenePasses(t, i - 8)); bigLabel = 'COPIES PLAYED'; }
    else if (i === 12) { big = fmtInt(scenePicture(t)); bigLabel = 'COPIES DRAWN'; }
    else {
      const tc = opt.result ? opt.songPos : fd.reduced ? fd.climaxStart + 3.5 : fd.climaxStart + (t - 53);
      sceneCloud(fd.reduced && opt.result ? Math.floor(opt.songPos / 8) * 8 + 4 : tc, t, opt.result);
      big = fmtInt(fd.copiesTotal); bigLabel = 'COPIES IN THE SONG';
    }
    if (!opt.result) wipe(t);
    endLabels();
    if (opt.result) { setText(ui.titleA, fd.title || 'Your song'); setOp(ui.titleA, 1); setText(ui.titleB, ''); setText(ui.capA, captionOf(SCENES[13])); setOp(ui.capA, 1); setText(ui.capB, ''); }
    else sceneText(t, !!opt.idle);
    setText(ui.big, big); setText(ui.bigLabel, bigLabel);
    setText(ui.scene, opt.result ? 'RESULT' : `${String(i + 1).padStart(2, '0')} / 14`);
    return i;
  }
  return { setData, draw, layout, get data() { return fd; } };
}
