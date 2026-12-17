// One Beep — fx.js: the look. The LED wall behind everything, the scramble of titles, the palette.
// Nothing here is data: it only dresses what app.js and film.js show.

export const PAL = {
  bg: '#05030A', unlit: '#1A1330', ink: '#F7F2FF', label: '#9A8FBA',
  lime: '#D4FF3A', pink: '#FF2E93', cyan: '#29F0FF', orange: '#FF8A1F', violet: '#9B6BFF', yellow: '#FFE23D', blue: '#3D7BFF',
};
const hex = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));

// a looping colour ramp across the wall: violet → blue → cyan → lime → yellow → orange → pink → violet
const RAMP = ['#9B6BFF', '#3D7BFF', '#29F0FF', '#D4FF3A', '#FFE23D', '#FF8A1F', '#FF2E93', '#9B6BFF'].map(hex);
const LUT = new Uint8Array(256 * 3);
for (let i = 0; i < 256; i++) {
  const p = i / 256 * (RAMP.length - 1), k = Math.floor(p), u = p - k, a = RAMP[k], b = RAMP[k + 1];
  for (let j = 0; j < 3; j++) LUT[i * 3 + j] = Math.round(a[j] + (b[j] - a[j]) * u);
}

/* ---------------- the LED wall ----------------
   A tiny canvas, one pixel per LED, scaled up with crisp pixels and cut into round dots by a CSS mask.
   A second copy, smoothly scaled, gives the bloom. Cheap: a few thousand pixels a frame at 30 fps. */
export function ledWall({ getSpectrum, reduced }) {
  const host = document.createElement('div'); host.className = 'wall'; host.setAttribute('aria-hidden', 'true');
  const sharp = document.createElement('canvas'), bloom = document.createElement('canvas');
  sharp.className = 'wall-sharp'; bloom.className = 'wall-bloom';
  host.append(bloom, sharp); document.body.prepend(host);
  const gs = sharp.getContext('2d'), gb = bloom.getContext('2d');
  let cols = 0, rows = 0, cell = 12, img = null, val = null, peak = null, last = 0, running = true;
  const ripples = [], ptr = { x: -1e3, y: -1e3, a: 0 };
  const mood = { dim: 1, progress: -1, film: false };
  const unlit = hex(PAL.unlit);

  function resize() {
    cell = innerWidth < 600 ? 11 : 13;
    cols = Math.ceil(innerWidth / cell) + 1; rows = Math.ceil(innerHeight / cell) + 1;
    for (const c of [sharp, bloom]) { c.width = cols; c.height = rows; c.style.width = `${cols * cell}px`; c.style.height = `${rows * cell}px`; }
    host.style.setProperty('--cell', `${cell}px`);
    img = gs.createImageData(cols, rows); val = new Float32Array(cols * rows); peak = new Float32Array(cols);
  }
  resize(); addEventListener('resize', resize);
  addEventListener('pointerdown', (e) => { if (!reduced) ripples.push({ x: e.clientX / cell, y: e.clientY / cell, t: performance.now() / 1000 }); if (ripples.length > 6) ripples.shift(); }, { passive: true });
  addEventListener('pointermove', (e) => { ptr.x = e.clientX / cell; ptr.y = e.clientY / cell; ptr.a = 1; }, { passive: true });

  const spec = new Uint8Array(256);
  function frame(now) {
    requestAnimationFrame(frame);
    if (!running || document.hidden) return;
    if (now - last < 33) return;                               // 30 fps is plenty for a wall
    last = now;
    const t = reduced ? 12 : now / 1000, d = img.data;
    const got = getSpectrum && getSpectrum(spec);
    const P = mood.progress;
    ptr.a *= 0.94;
    for (let x = 0; x < cols; x++) {
      // the spectrum: columns map to pitches on a log scale, bars rise from the floor, peaks hang a while
      let lvl = 0;
      if (got) { const bin = Math.min(255, Math.floor(1.5 * Math.pow(170, x / cols))); lvl = Math.max(0, (spec[bin] - 60) / 195); }
      peak[x] = Math.max(lvl, peak[x] - 0.012);
      const barTop = rows * (1 - lvl * 0.55), peakRow = Math.floor(rows * (1 - peak[x] * 0.55));
      for (let y = 0; y < rows; y++) {
        // slow plasma
        let v = 0.5 + 0.5 * Math.sin(x * 0.16 + t * 0.7 + Math.sin(y * 0.09 + t * 0.3) * 2.2) * Math.cos(y * 0.13 - t * 0.5);
        v = 0.03 + 0.11 * v * v;
        if (got && y >= barTop) v += 0.38 + 0.25 * (y - barTop) / Math.max(1, rows - barTop);
        if (got && y === peakRow && peak[x] > 0.04) v += 0.6;
        // a progress sweep while working: everything left of it is lit, and a bright edge runs down it
        if (P >= 0) { const px = P * cols; if (x < px) v += 0.12; const e = x - px; v += 0.9 * Math.exp(-e * e / 2) * (0.6 + 0.4 * Math.sin(y * 0.8 - t * 9)); }
        for (const r of ripples) { const age = t - r.t, R = age * 34, dd = Math.hypot(x - r.x, y - r.y) - R; v += 0.8 * Math.exp(-dd * dd / 3) * Math.exp(-age * 1.6); }
        if (ptr.a > 0.01) { const dx = x - ptr.x, dy = y - ptr.y; v += 0.35 * ptr.a * Math.exp(-(dx * dx + dy * dy) / 30); }
        v *= mood.dim;
        const i = y * cols + x; val[i] = v;
        const hue = ((x / cols) * 0.55 + (y / rows) * 0.3 + t * 0.025) % 1, li = Math.floor(hue * 255) * 3;
        const o = i * 4, k = Math.min(1.2, v);
        d[o] = Math.min(255, unlit[0] * 0.55 + LUT[li] * k); d[o + 1] = Math.min(255, unlit[1] * 0.55 + LUT[li + 1] * k); d[o + 2] = Math.min(255, unlit[2] * 0.55 + LUT[li + 2] * k); d[o + 3] = 255;
      }
    }
    while (ripples.length && t - ripples[0].t > 3) ripples.shift();
    gs.putImageData(img, 0, 0); gb.putImageData(img, 0, 0);
  }
  requestAnimationFrame(frame);
  return {
    set(o) { Object.assign(mood, o); host.classList.toggle('filmmode', !!mood.film); },
    pause(p) { running = !p; },
  };
}

/* ---------------- text that decodes itself ---------------- */
const GLYPHS = '▓▒░█▚▞▖▗▘▝#%&@*+=<>/\\01';
const hash = (a, b) => { let h = (a * 374761393 + b * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
// u: 0 → nothing, 1 → the text. In between, each letter flickers through glyphs, left to right.
export function scramble(text, u, seed = 0) {
  if (u >= 1) return text;
  if (u <= 0) return '';
  const n = text.length, tick = Math.floor(u * 40);
  let o = '';
  for (let i = 0; i < n; i++) {
    const ch = text[i], at = (i / Math.max(1, n)) * 0.6;
    if (ch === ' ') { o += ' '; continue; }
    if (u >= at + 0.38) o += ch;
    else if (u >= at) o += GLYPHS[Math.floor(hash(i + seed * 31, tick) * GLYPHS.length)];
    else o += ' ';
  }
  return o;
}
// type it out, with a block cursor while typing
export function typeOut(text, u) {
  if (u >= 1) return text;
  if (u <= 0) return '';
  const k = Math.floor(text.length * u);
  return text.slice(0, k) + '▌';
}

// a seeded wobble for marker strokes: same seed, same hand
export function wobble(seed) { return (k) => (hash(seed, k) - 0.5); }
