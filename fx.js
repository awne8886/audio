// One Beep — fx.js: the look. A holographic horizon behind everything, text that decodes itself, the palette.
// Nothing here is data: it only dresses what app.js and film.js show.

export const PAL = {
  bg: '#02040A', ink: '#EAF6FF', label: '#7F95B8', line: '#15243C',
  cyan: '#00E5FF', blue: '#2F7BFF', magenta: '#FF2BD6', mint: '#3DFFB0', amber: '#FFB547', violet: '#8A5CFF', red: '#FF4D6D',
};
const hash = (a, b) => { let h = (a * 374761393 + b * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

/* ---------------- the horizon ----------------
   One canvas fixed behind every screen: a field of stars, a perspective grid floor running toward you,
   a skyline that is the live spectrum of whatever is playing, and a HUD ring that turns slowly
   (and fills with progress while a song is rebuilt). A few hundred lines a frame. */
export function holo({ getSpectrum, reduced }) {
  const cv = document.createElement('canvas'); cv.className = 'holo'; cv.setAttribute('aria-hidden', 'true');
  document.body.prepend(cv);
  const g = cv.getContext('2d');
  let W = 1, H = 1, dpr = 1, running = true, vGrad = null;
  const mood = { progress: -1, film: false };
  const ripples = [], ptr = { x: -1e4, y: -1e4, a: 0 };
  const STARS = Array.from({ length: 110 }, (_, i) => ({ x: hash(i, 1), y: hash(i, 2), z: 0.25 + 0.75 * hash(i, 3), p: hash(i, 4) * 6.28 }));
  const spec = new Uint8Array(256), BANDS = 128, lvl = new Float32Array(BANDS), pk = new Float32Array(BANDS);

  function resize() {
    W = innerWidth; H = innerHeight; dpr = Math.max(0.6, Math.min(1.5, devicePixelRatio || 1, Math.sqrt(1.0e6 / (W * H))));
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const hy = horizon();
    vGrad = g.createLinearGradient(0, hy, 0, H);
    vGrad.addColorStop(0, 'rgba(0,229,255,0)'); vGrad.addColorStop(0.25, 'rgba(0,229,255,0.16)'); vGrad.addColorStop(1, 'rgba(0,229,255,0.42)');
    if (reduced) draw(20);
  }
  let bgKey = '', bgCache = null;
  function barGrad(hy, maxH) {
    const k = hy + '|' + maxH; if (k === bgKey) return bgCache;
    const gr = g.createLinearGradient(0, hy - maxH, 0, hy);
    gr.addColorStop(0, 'rgba(255,43,214,0.35)'); gr.addColorStop(0.45, 'rgba(138,92,255,0.3)'); gr.addColorStop(1, 'rgba(0,229,255,0.6)');
    bgKey = k; bgCache = gr; return gr;
  }
  const horizon = () => Math.round(H * (W < 700 ? 0.7 : 0.66));
  addEventListener('resize', resize);
  addEventListener('pointerdown', (e) => { if (!reduced) { ripples.push({ x: e.clientX, y: e.clientY, t: performance.now() / 1000 }); if (ripples.length > 5) ripples.shift(); } }, { passive: true });
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { ptr.x = e.clientX; ptr.y = e.clientY; ptr.a = 1; } }, { passive: true });

  function draw(t) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const hy = horizon(), cx = W / 2, film = mood.film;
    // the spectrum, smoothed, with peaks that hang a moment
    const got = getSpectrum && getSpectrum(spec);
    for (let b = 0; b < BANDS; b++) {
      const u = Math.abs(b - (BANDS - 1) / 2) / ((BANDS - 1) / 2);   // mirrored: low notes in the middle
      const bin = Math.min(255, Math.floor(1.5 * Math.pow(160, u)));
      const target = got ? Math.max(0, (spec[bin] - 50) / 205) : 0.025 + 0.022 * Math.sin(t * 1.3 + b * 0.3) * Math.sin(t * 0.7 - b * 0.13);
      lvl[b] += (target - lvl[b]) * 0.35; pk[b] = Math.max(lvl[b], pk[b] - 0.006);
    }
    // stars (the sky glow and the floor's tint are CSS, behind this canvas)
    g.fillStyle = '#CFEFFF';
    for (const s of STARS) {
      const x = ((s.x + t * 0.003 * s.z) % 1) * W, y = s.y * hy * 0.96;
      g.globalAlpha = (0.15 + 0.55 * s.z) * (0.6 + 0.4 * Math.sin(t * (0.8 + s.z) + s.p));
      const r = 0.6 + s.z * 1.1; g.fillRect(x, y, r, r);
    }
    g.globalAlpha = 1;
    // the skyline: the live spectrum standing on the horizon
    const bw = W / BANDS, maxH = H * (film ? 0.16 : 0.26);
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = barGrad(hy, maxH);
    for (let b = 0; b < BANDS; b++) {
      const h = lvl[b] * maxH; if (h > 0.5) g.fillRect(b * bw + bw * 0.25, hy - h, Math.max(1, bw * 0.5), h);
    }
    g.fillStyle = 'rgba(0,229,255,0.09)';                         // their reflection on the floor
    for (let b = 0; b < BANDS; b++) { const h = lvl[b] * maxH; if (h > 0.5) g.fillRect(b * bw + bw * 0.25, hy, Math.max(1, bw * 0.5), h * 0.35); }
    g.fillStyle = 'rgba(234,246,255,0.7)';
    for (let b = 0; b < BANDS; b++) { const p = pk[b] * maxH; if (p > 2) g.fillRect(b * bw + bw * 0.25, hy - p - 2, Math.max(1, bw * 0.5), 1.5); }
    g.globalCompositeOperation = 'source-over';
    // the floor: a perspective grid running toward you
    g.strokeStyle = vGrad; g.lineWidth = 1; g.beginPath();
    const sp = Math.max(70, W / 12), n = Math.ceil(W / sp * 3);
    for (let k = -n; k <= n; k++) { g.moveTo(cx + k * sp * 0.06, hy); g.lineTo(cx + k * sp * 1.6, H + 40); }
    g.stroke();
    const ph = reduced ? 0 : (t * 0.55) % 1;
    for (let k = 0; k < 26; k++) {
      const z = k + 1 - ph, y = hy + (H - hy) * 0.9 / z; if (y > H) continue;
      const u = (y - hy) / (H - hy);
      g.fillStyle = `rgba(0,229,255,${(0.05 + 0.4 * u * u).toFixed(3)})`; g.fillRect(0, y, W, u > 0.5 ? 1.5 : 1);
    }
    // the horizon line
    const hg = g.createLinearGradient(0, 0, W, 0);
    hg.addColorStop(0, 'rgba(255,43,214,0)'); hg.addColorStop(0.2, 'rgba(255,43,214,0.8)'); hg.addColorStop(0.5, 'rgba(160,250,255,1)'); hg.addColorStop(0.8, 'rgba(255,43,214,0.8)'); hg.addColorStop(1, 'rgba(255,43,214,0)');
    g.fillStyle = hg; g.globalAlpha = 0.18; g.fillRect(0, hy - 4, W, 9); g.globalAlpha = 1; g.fillRect(0, hy - 0.5, W, 1.2);
    // the HUD ring, top right
    if (!film) ring(t);
    // pointer light and tap ripples
    if (ptr.a > 0.01) {
      const rg = g.createRadialGradient(ptr.x, ptr.y, 0, ptr.x, ptr.y, 180);
      rg.addColorStop(0, `rgba(0,229,255,${(0.10 * ptr.a).toFixed(3)})`); rg.addColorStop(1, 'rgba(0,229,255,0)');
      g.fillStyle = rg; g.fillRect(ptr.x - 180, ptr.y - 180, 360, 360);
    }
    for (const r of ripples) {
      const age = t - r.t; if (age > 1.2) continue;
      for (const [d, c] of [[0, '0,229,255'], [0.12, '255,43,214']]) {
        const a = age - d; if (a < 0) continue;
        g.strokeStyle = `rgba(${c},${(0.7 * (1 - a / 1.2)).toFixed(3)})`; g.lineWidth = 1.2;
        g.beginPath(); g.arc(r.x, r.y, 8 + a * 260, 0, 6.2832); g.stroke();
      }
    }
    while (ripples.length && t - ripples[0].t > 1.5) ripples.shift();
  }

  function ring(t) {
    const m = Math.min(W, H), R = m * 0.34;
    const cx = W < 700 ? W * 0.92 : W * 0.84, cy = W < 700 ? H * 0.12 : H * 0.3;
    const rot = reduced ? 0 : t * 0.08;
    g.save(); g.translate(cx, cy);
    g.strokeStyle = 'rgba(0,229,255,0.22)'; g.lineWidth = 1;
    g.beginPath(); g.arc(0, 0, R, 0, 6.2832); g.stroke();
    // ticks
    g.beginPath();
    for (let k = 0; k < 144; k++) {
      const th = rot + k / 144 * 6.2832, L = k % 12 === 0 ? 14 : k % 4 === 0 ? 7 : 3.5, c = Math.cos(th), s = Math.sin(th);
      g.moveTo(c * (R - 4), s * (R - 4)); g.lineTo(c * (R - 4 - L), s * (R - 4 - L));
    }
    g.strokeStyle = 'rgba(0,229,255,0.35)'; g.stroke();
    // three bright segments turning the other way
    g.lineCap = 'butt';
    for (const [a0, len, col, rr, lw] of [[0, 1.1, 'rgba(0,229,255,0.75)', 0.84, 3], [2.4, 0.5, 'rgba(255,43,214,0.8)', 0.84, 3], [4.1, 1.5, 'rgba(47,123,255,0.6)', 0.84, 3], [1, 2.6, 'rgba(234,246,255,0.18)', 0.76, 1]]) {
      g.strokeStyle = col; g.lineWidth = lw; g.beginPath(); g.arc(0, 0, R * rr, a0 - rot * 1.7, a0 - rot * 1.7 + len); g.stroke();
    }
    // a dashed inner orbit
    g.setLineDash([2, 7]); g.strokeStyle = 'rgba(0,229,255,0.3)'; g.lineWidth = 1;
    g.beginPath(); g.arc(0, 0, R * 0.5, rot * 2.3, rot * 2.3 + 6.2832); g.stroke(); g.setLineDash([]);
    // the spectrum, around the inside
    g.globalCompositeOperation = 'lighter'; g.strokeStyle = 'rgba(0,229,255,0.5)'; g.lineWidth = 1.5; g.beginPath();
    for (let b = 0; b < BANDS; b += 2) {
      const th = -Math.PI / 2 + b / BANDS * 6.2832 + rot * 0.5, c = Math.cos(th), s = Math.sin(th), r0 = R * 0.56, r1 = r0 + 2 + lvl[b] * R * 0.36;
      g.moveTo(c * r0, s * r0); g.lineTo(c * r1, s * r1);
    }
    g.stroke(); g.globalCompositeOperation = 'source-over';
    // progress while rebuilding
    if (mood.progress >= 0) {
      const p = Math.max(0, Math.min(1, mood.progress)), a0 = -Math.PI / 2, a1 = a0 + p * 6.2832;
      g.strokeStyle = 'rgba(0,229,255,0.12)'; g.lineWidth = 10; g.beginPath(); g.arc(0, 0, R * 0.68, 0, 6.2832); g.stroke();
      g.shadowColor = '#00E5FF'; g.shadowBlur = 18; g.strokeStyle = '#7FF4FF'; g.lineWidth = 4;
      g.beginPath(); g.arc(0, 0, R * 0.68, a0, a1); g.stroke(); g.shadowBlur = 0;
      g.fillStyle = '#FFFFFF'; g.beginPath(); g.arc(Math.cos(a1) * R * 0.68, Math.sin(a1) * R * 0.68, 4, 0, 6.2832); g.fill();
    }
    g.restore();
  }

  // if frames arrive slowly (a weak GPU, a huge screen), the horizon moves at half rate and leaves the rest more room
  let prev = 0, slow = 0, half = false, odd = false;
  function frame(now) {
    requestAnimationFrame(frame);
    if (!running || document.hidden) { prev = 0; return; }
    if (prev) { const dt = now - prev; slow = slow * 0.95 + (dt > (half ? 40 : 22) ? 0.05 : 0); if (!half && slow > 0.6) half = true; }
    prev = now;
    odd = !odd; if (half && odd) return;
    ptr.a *= half ? 0.94 : 0.97;
    draw(now / 1000);
  }
  resize();
  if (!reduced) requestAnimationFrame(frame);
  return {
    set(o) { Object.assign(mood, o); cv.classList.toggle('filmmode', !!mood.film); if (reduced) draw(20); },
    pause(p) { running = !p; },
  };
}

/* ---------------- text that decodes itself ---------------- */
const GLYPHS = 'ABCDEFHKLMNPRSTUVXYZ0123456789#<>/+=';
// u: 0 → nothing, 1 → the text. In between, each letter cycles through glyphs, then locks, left to right.
export function scramble(text, u, seed = 0) {
  if (u >= 1) return text;
  if (u <= 0) return '';
  const n = text.length, tick = Math.floor(u * 36);
  let o = '';
  for (let i = 0; i < n; i++) {
    const ch = text[i], at = (i / Math.max(1, n)) * 0.55;
    if (ch === ' ') { o += ' '; continue; }
    if (u >= at + 0.4) o += ch;
    else if (u >= at) o += GLYPHS[Math.floor(hash(i + seed * 31, tick) * GLYPHS.length)];
    else o += '\u2007';
  }
  return o;
}
// type it out, with a thin cursor while typing
export function typeOut(text, u) {
  if (u >= 1) return text;
  if (u <= 0) return '';
  const k = Math.floor(text.length * u);
  return text.slice(0, k) + '\u2502';
}
