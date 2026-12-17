// One Beep — film.js: the 60-second film. Every scene is a pure function of time t.
import { copyWave, pitchOf, SR, HOP, LEN, COPY_MS } from './dsp.js';
import { pitchColorCss } from './gl.js';

export const FILM_LEN = 60;
const C = { bg: '#03090F', hair: '#14212B', text: '#F2F6F8', label: '#7C8894', mint: '#7FE3C4', amber: '#F2B65A', coral: '#FF7A59', peri: '#8FA8FF' };
export const SIX = ['#7FE3C4', '#FF7A59', '#F5D67A', '#6FA8FF', '#B08CFF', '#F59AC8'];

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

  function layout() {
    const r = ui.stage.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    const cw = Math.round(W * dpr), ch = Math.round(H * dpr);
    if (ui.c2d.width !== cw || ui.c2d.height !== ch) { ui.c2d.width = cw; ui.c2d.height = ch; }
    dots.resize(W, H, dpr);
  }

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
  function crossText(t, A, B, get) {                        // titles and captions cross-fade in 250 ms
    for (let k = 1; k < SCENES.length; k++) {
      const b = SCENES[k].t0;
      if (Math.abs(t - b) < FADE / 2) {
        const u = (t - (b - FADE / 2)) / FADE;
        setText(A, get(SCENES[k - 1])); setOp(A, 1 - u); setText(B, get(SCENES[k])); setOp(B, u); return;
      }
    }
    setText(A, get(SCENES[sceneAt(t)])); setOp(A, 1); setText(B, ''); setOp(B, 0);
  }
  function setDials(list) {
    list.forEach((d, i) => {
      const el = ui.dials[i];
      setText(el.label, d.label); setText(el.value, d.value);
      const frac = clamp(d.frac || 0, 0, 1), dash = `${(frac * 100).toFixed(2)} 100`;
      if (el._dash !== dash) { el.arc.style.strokeDasharray = dash; el._dash = dash; }
      const col = d.color || C.mint;
      if (el.arc.style.stroke !== col) el.arc.style.stroke = col;
      const on = d.active ? '1' : '0';
      if (el.root.dataset.active !== on) { el.root.dataset.active = on; }
      if (el.bar.style.background !== col) el.bar.style.background = col;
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

  // ---------- 2D waves ----------
  // draw samples a[i0..i1) between x0 and x1 around yc. scale: pixels per unit. f: lowest pitch, decides line or band
  function drawWave(a, i0, i1, x0, x1, yc, scale, color, f, { width = 1, alpha = 1, glow = true, band = null } = {}) {
    const n = i1 - i0, px = (x1 - x0) * dpr, spp = n / px, X0 = x0 * dpr, Y = yc * dpr, S = scale * dpr;
    const cyclePx = (SR / Math.max(1, f)) / spp / dpr;
    const useBand = band ?? (cyclePx < 3);
    const at = (i) => (i >= 0 && i < a.length) ? a[i] : 0;
    ctx.globalAlpha = alpha;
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
      if (glow) { ctx.globalAlpha = alpha * 0.18; ctx.lineWidth = 5 * dpr; ctx.strokeStyle = color; ctx.lineJoin = 'round'; ctx.stroke(); }
      ctx.globalAlpha = alpha * 0.9; ctx.fill();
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
      if (glow) {
        ctx.globalAlpha = alpha * 0.07; ctx.lineWidth = 7 * dpr * width; ctx.stroke();
        ctx.globalAlpha = alpha * 0.22; ctx.lineWidth = 3.2 * dpr * width; ctx.stroke();
      }
      ctx.globalAlpha = alpha; ctx.lineWidth = 1.3 * dpr * width; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  function hline(y, x0, x1, color = C.hair) { ctx.fillStyle = color; ctx.fillRect(x0 * dpr, Math.round(y * dpr), (x1 - x0) * dpr, Math.max(1, dpr * 0.75)); }
  function vline(x, y0, y1, color = C.hair, w = 0.75) { ctx.fillStyle = color; ctx.fillRect(Math.round(x * dpr), y0 * dpr, Math.max(1, dpr * w), (y1 - y0) * dpr); }
  function dot(x, y, r = 3.2) {
    ctx.fillStyle = '#FFFFFF';
    ctx.globalAlpha = 0.15; ctx.beginPath(); ctx.arc(x * dpr, y * dpr, r * 2.6 * dpr, 0, 7); ctx.fill();
    ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.arc(x * dpr, y * dpr, r * 1.6 * dpr, 0, 7); ctx.fill();
    ctx.globalAlpha = 1; ctx.beginPath(); ctx.arc(x * dpr, y * dpr, r * dpr, 0, 7); ctx.fill();
  }
  // the white dot that rides along a wave while a copy sounds
  function ride(t, times, a, i0, i1, x0, x1, yc, scale) {
    if (fd.reduced) return;
    for (const s of times) {
      if (t < s || t > s + RIDE) continue;
      const u = (t - s) / RIDE, i = i0 + Math.floor(u * (i1 - i0)), w = Math.max(1, Math.floor((i1 - i0) / ((x1 - x0) * 2)));
      let v = 0; for (let j = i; j < i + w; j++) v += (j >= 0 && j < a.length ? a[j] : 0); v /= w;
      dot(x0 + u * (x1 - x0), yc - v * scale);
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
      { label: 'OFFSET', value: `${offMs.toFixed(2)} ms`, frac: offMs / COPY_MS, color: C.peri, active: active === 3 },
    ];
  }
  const mixColor = (a, b, u) => { const p = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); const x = p(a), y = p(b); return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * u)).join(',')})`; };

  // ---------- scenes ----------
  function sceneWave(t, i) {                                  // 1–4
    const P = params(t), mx = W * 0.05, x0 = mx, x1 = W - mx, yc = H * 0.5, scale = (H * 0.38) / (fd.up7 * fd.shapePeak);
    hline(yc, x0, x1);
    const lastStep = Math.max(P.pitch.at, P.level.at, P.pol.at);
    if (lastStep > -Infinity && t < 7.92) {
      const G = params(lastStep - 1e-4);
      const gw = wave(G.pitch.v, G.level.v * G.pol.v);
      drawWave(gw, 0, LEN, x0, x1, yc, scale, C.label, G.pitch.v, { glow: false, alpha: 0.45, width: 0.75 });
    }
    const p = P.pol.v, w = wave(P.pitch.v, P.level.v * p);
    const col = mixColor(C.mint, C.coral, clamp((1 - p) / 2, 0, 1));
    drawWave(w, 0, LEN, x0, x1, yc, scale, col, P.pitch.v);
    ride(t, DOTS14, w, 0, LEN, x0, x1, yc, scale);
    label('0 ms', x0, yc + H * 0.42, { cls: 'tick' }); label(`${COPY_MS.toFixed(2)} ms`, x1, yc + H * 0.42, { cls: 'tick', right: true });
    const active = i === 1 ? 0 : i === 2 ? 1 : i === 3 ? 2 : -1;
    setDials(copyDials(P.pitch.v, P.level.v, p, 0, active));
  }
  function sceneLanes(t, i) {                                 // 5–6: A, B, A + B over 128 ms
    const P = params(t), N = LEN + HOP, mx = W * 0.05, x0 = mx, x1 = W - mx, lh = H / 3;
    const scale = (lh * 0.36) / (fd.c1 * fd.shapePeak1), off = Math.round(P.off.v);
    const A = wave(fd.f1, fd.c1), B = wave(fd.f1, -fd.c1);
    const Bs = new Float32Array(N), sum = new Float32Array(N);
    for (let n = 0; n < LEN; n++) { Bs[n + off] = B[n]; sum[n] += A[n]; sum[n + off] += B[n]; }
    const lanes = [['A', A, C.mint], ['B · flipped', Bs, C.coral], ['A + B', sum, C.text]];
    lanes.forEach(([name, a, col], k) => {
      const yc = lh * (k + 0.5);
      hline(yc, x0, x1);
      if (k === 1 && P.off.at > -Infinity && off > 0) drawWave(B, 0, N, x0, x1, yc, scale, C.label, fd.f1, { glow: false, alpha: 0.4, width: 0.75 });
      drawWave(a, 0, N, x0, x1, yc, scale, col, fd.f1, { band: null });
      label(name, x0, lh * k + 6, { cls: 'tick' });
    });
    ride(t, [8.75, 9.50], sum, 0, N, x0, x1, lh * 2.5, scale);
    label('0 ms', x0, H - 16, { cls: 'tick' }); label('128 ms', x1, H - 16, { cls: 'tick', right: true });
    setDials(copyDials(fd.f1, fd.c1, -1, off / SR * 1000, i === 4 ? 2 : 3));
  }
  function sceneRows(t, i) {                                  // 7–8
    const rowsH = H * 0.7, rh = rowsH / 6, textW = Math.min(W * 0.5, 210), x0 = textW, x1 = W - W * 0.03;
    const scale = (rh * 0.42) / (fd.c1 * fd.shapePeak1);
    const lit = T7.map(s => t >= s - 0.02), dim8 = i === 7 ? clamp((t - 14.45) / 0.35, 0, 1) : 0;
    let last = -1;
    fd.six.forEach((s, k) => {
      const yc = rh * (k + 0.5), on = lit[k];
      const alpha = on ? 1 - 0.75 * dim8 : 0.16;
      drawWave(wave(s.f, s.c), 0, LEN, x0, x1, yc, scale, SIX[k], s.f, { alpha, glow: on && dim8 < 1 });
      const html = `<b>${k + 1}</b><span>${fmtHz(s.f)}</span><span>${fmtDb(levelDb(s.c))}</span><span>${s.c < 0 ? '−' : '+'}</span>`;
      label(html, 4, yc, { html: true, cls: 'row', mid: true, op: on ? 1 - 0.6 * dim8 : 0.3, color: on ? SIX[k] : C.label });
      if (on) last = k;
    });
    // running sum
    const sum = new Float32Array(LEN);
    fd.six.forEach((s, k) => { if (lit[k]) { const w = wave(s.f, s.c); for (let n = 0; n < LEN; n++) sum[n] += w[n]; } });
    const sy = rowsH + (H - rowsH) * 0.55, sscale = ((H - rowsH) * 0.4) / fd.sixSumPeak;
    hline(sy, x0, x1);
    const sumCol = i === 7 ? mixColor('#9AA6B1', '#FFFFFF', dim8) : '#9AA6B1';
    drawWave(sum, 0, LEN, x0, x1, sy, sscale, sumCol, fd.f1, { width: i === 7 ? 1 + 0.4 * dim8 : 1 });
    label('SUM', 4, sy, { cls: 'tick', mid: true });
    T7.forEach((s, k) => ride(t, [s], wave(fd.six[k].f, fd.six[k].c), 0, LEN, x0, x1, rh * (k + 0.5), scale));
    ride(t, T8, sum, 0, LEN, x0, x1, sy, sscale);
    const s = fd.six[Math.max(0, last)];
    setDials(copyDials(s.f, Math.abs(s.c), s.c < 0 ? -1 : 1, 0, -1).map((d, k) => ({ ...d, color: last >= 0 ? SIX[last] : C.label, frac: k === 2 ? (s.c < 0 ? 1 : 0) : d.frac })));
  }
  function passRect() { const strip = Math.max(44, H * 0.13); const x = Math.max(36, W * 0.1); return [x, 8, W * 0.96 - x, H - strip - 18]; }
  function scenePasses(t, p) {                                // 9–12
    const r = passRect(), dur = fd.passDur, tau = clamp(t - PASS_START[p], 0, dur), phX = r[0] + tau / dur * r[2];
    dots.drawPass(p, r, phX);
    hline(r[1] + r[3] / 2, r[0], r[0] + r[2]);
    vline(phX, r[1], r[1] + r[3], 'rgba(242,246,248,0.35)');
    // the 85 ms being heard, below the plot
    const sy = H - Math.max(44, H * 0.13) / 2 - 4, half = HOP, at = Math.round(t * SR);
    const seg = new Float32Array(2 * half); for (let i = 0; i < 2 * half; i++) { const j = at - half + i; seg[i] = j >= 0 && j < fd.filmL.length ? (fd.filmL[j] + fd.filmR[j]) / 2 : 0; }
    hline(sy, r[0], r[0] + r[2]);
    drawWave(seg, 0, 2 * half, r[0], r[0] + r[2], sy, Math.max(44, H * 0.13) * 0.4, C.text, 80, { alpha: 0.85 });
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
    return played;
  }
  function picRect() { const x = Math.max(36, W * 0.1); return [x, 8, W * 0.97 - x, H - 34]; }
  function scenePicture(t) {                                  // 13
    const tau = clamp(t - 44, 0, 9), L = fd.songSec, r = picRect();
    const v1 = L <= 27 ? L : 27 + (L - 27) * (fd.reduced ? (tau > 0 ? 1 : 0) : ease(tau / 1.5));
    const fill = L * clamp(tau / 8.6, 0, 1);
    dots.drawPicture(r, 0, v1, fill);
    vline(r[0] + clamp(fill / v1, 0, 1) * r[2], r[1], r[1] + r[3], 'rgba(242,246,248,0.3)');
    const wide = r[0] > 64;
    label(wide ? '16 kHz' : '16k', r[0] - 4, r[1], { cls: 'tick', right: true }); label(wide ? '1 kHz' : '1k', r[0] - 4, r[1] + r[3] * (1 - Math.log(25) / Math.log(400)), { cls: 'tick', right: true, mid: true }); label(wide ? '40 Hz' : '40', r[0] - 4, r[1] + r[3] - 14, { cls: 'tick', right: true });
    label('0:00', r[0], r[1] + r[3] + 4, { cls: 'tick' }); label(fmtTime(v1, 0), r[0] + r[2], r[1] + r[3] + 4, { cls: 'tick', right: true });
    const j = clamp(Math.floor(fill * SR / HOP), 0, fd.S), drawn = fd.songCum[j];
    setDials(songDials(fill));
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
  function sceneCloud(tc) {                                   // 14 and the result screen
    dots.drawCloud(tc);
    setDials(songDials(tc));
  }

  // ---------- one frame ----------
  function draw(t, opt = {}) {
    if (!fd) return;
    t = clamp(t, 0, opt.result ? 1e9 : FILM_LEN);
    const i = sceneAt(Math.min(t, FILM_LEN - 1e-6)), sc = SCENES[i];
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ui.c2d.width, ui.c2d.height);
    const wantGl = i >= 8;
    if (wantGl !== glVisible) { glVisible = wantGl; ui.gl.style.visibility = wantGl ? 'visible' : 'hidden'; }
    let big = '', bigLabel = '';
    if (i <= 5) { big = `${COPY_MS.toFixed(2)} ms`; bigLabel = 'ONE COPY'; }
    if (i <= 3) sceneWave(t, i);
    else if (i <= 5) sceneLanes(t, i);
    else if (i <= 7) { sceneRows(t, i); big = fmtTime(fd.momentTime); bigLabel = 'IN THE SONG AT'; }
    else if (i <= 11) { big = fmtInt(scenePasses(t, i - 8)); bigLabel = 'COPIES PLAYED'; }
    else if (i === 12) { big = fmtInt(scenePicture(t)); bigLabel = 'COPIES DRAWN'; }
    else {
      const tc = opt.result ? opt.songPos : fd.reduced ? fd.climaxStart + 3.5 : fd.climaxStart + (t - 53);
      sceneCloud(fd.reduced && opt.result ? Math.floor(opt.songPos / 8) * 8 + 4 : tc);
      big = fmtInt(fd.copiesTotal); bigLabel = 'COPIES IN THE SONG';
    }
    endLabels();
    if (opt.result) { setText(ui.titleA, fd.title || 'Your song'); setOp(ui.titleA, 1); setText(ui.titleB, ''); setText(ui.capA, captionOf(SCENES[13])); setOp(ui.capA, 1); setText(ui.capB, ''); }
    else { crossText(t, ui.titleA, ui.titleB, (s) => fill(s.title)); crossText(t, ui.capA, ui.capB, captionOf); }
    setText(ui.big, big); setText(ui.bigLabel, bigLabel);
    setText(ui.scene, opt.result ? 'RESULT' : `${String(i + 1).padStart(2, '0')} / 14`);
    return i;
  }
  return { setData, draw, layout, get data() { return fd; } };
}
