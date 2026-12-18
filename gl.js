// One Beep — gl.js: the dots (WebGL2). Light adds up in a float buffer, then 1 − exp(−light), gamma 1/2.2.
const SR = 48000, HOP = 2048, TOP = 420;
// quiet, low to high: slate, grey, light grey, white, pale coral, the accent orange
const STOPS = [[40, '#4C5260'], [160, '#7A818E'], [450, '#B3B8C1'], [1400, '#EDEDEF'], [4500, '#F2B6A2'], [14000, '#FF5B2E']];
const BG = [10 / 255, 10 / 255, 11 / 255];
const lin = (v) => v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
const hexLin = (h) => [1, 3, 5].map(i => lin(parseInt(h.slice(i, i + 2), 16) / 255));
export function pitchColorCss(f) {                         // the same colour scale for HTML / 2D canvas
  const l = Math.log2(Math.max(40, Math.min(14000, f)));
  let i = 0; while (i < STOPS.length - 2 && l > Math.log2(STOPS[i + 1][0])) i++;
  const a = Math.log2(STOPS[i][0]), b = Math.log2(STOPS[i + 1][0]), u = Math.max(0, Math.min(1, (l - a) / (b - a)));
  const ca = hexLin(STOPS[i][1]), cb = hexLin(STOPS[i + 1][1]);
  const c = ca.map((v, j) => v + (cb[j] - v) * u).map(v => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

const COLOR_GLSL = `
uniform float u_sf[6]; uniform vec3 u_sc[6];
vec3 pitchColor(float f) {
  float l = log2(clamp(f, 40.0, 14000.0));
  vec3 c = u_sc[0];
  for (int i = 0; i < 5; i++) { if (l >= u_sf[i]) c = mix(u_sc[i], u_sc[i + 1], clamp((l - u_sf[i]) / (u_sf[i + 1] - u_sf[i]), 0.0, 1.0)); }
  return c;
}`;

const VS_PASS = `#version 300 es
precision highp float;
in vec4 a;                                   // time (s), pitch (Hz), level (dB), side (+1 right, -1 left, 0 mono)
uniform vec4 u_rect; uniform vec2 u_view; uniform float u_dur, u_side, u_bright, u_r0, u_r1, u_dpr;
out vec3 v_col; out float v_r;
${COLOR_GLSL}
void main() {
  float h = clamp((a.z + 88.0) / 66.0, 0.0, 1.0);
  float side = a.w == 0.0 ? u_side : a.w;
  float x = u_rect.x + a.x / u_dur * u_rect.z;
  float yn = log(a.y / 60.0) / log(16000.0 / 60.0);
  float y = u_rect.y + u_rect.w * 0.5 - side * yn * u_rect.w * 0.5;
  gl_Position = vec4(x / u_view.x * 2.0 - 1.0, 1.0 - y / u_view.y * 2.0, 0.0, 1.0);
  float r = (u_r0 + u_r1 * h) * u_dpr;
  gl_PointSize = 2.0 * r + 2.0;
  v_r = r; v_col = pitchColor(a.y) * h * h * u_bright;
}`;

const VS_CLOUD = `#version 300 es
precision highp float; precision highp int;
in uvec3 b;                                  // k low byte, (k high | ch << 3 | neg << 4), level byte
uniform float u_tc, u_dpr, u_bright; uniform int u_per; uniform mat4 u_mvp; uniform float u_ys;
out vec3 v_col; out float v_r;
${COLOR_GLSL}
void main() {
  int slice = gl_VertexID / ${TOP}, idx = gl_VertexID - slice * ${TOP};
  if (idx >= u_per || b.z == 0u) { gl_Position = vec4(3.0, 3.0, 3.0, 1.0); gl_PointSize = 0.0; v_col = vec3(0); v_r = 0.0; return; }
  float k = float(b.x | ((b.y & 7u) << 8));
  float f = (k + 0.5) * 11.71875, db = (float(b.z) - 255.0) * 0.5;
  float dt = float(slice) * ${HOP / SR} - u_tc;
  float h = clamp((db + 96.0) / 80.0, 0.0, 1.0);
  float flare = exp(-dt * dt / (2.0 * 0.07 * 0.07));
  float x = dt / 4.0 * 1.75;
  float y = (h * 1.25 - 0.625 + 0.08 * flare * h) * u_ys;
  float z = 0.85 - 1.7 * clamp(log(f / 40.0) / log(400.0), 0.0, 1.0);
  vec4 p = u_mvp * vec4(x, y, z, 1.0);
  gl_Position = p;
  float near = clamp((5.2 - p.w) / 3.4, 0.0, 1.0);
  float r = (0.4 + 0.8 * near) * u_dpr;
  gl_PointSize = 2.0 * r + 2.0;
  float side = 1.0 - smoothstep(2.6, 4.0, abs(dt));
  vec3 c = mix(pitchColor(f), vec3(1.0, 0.86, 0.68), flare * 0.85);
  v_col = c * 0.42 * pow(h, 2.4) * (1.0 + 3.0 * flare) * side * u_bright;
  v_r = r;
}`;

const FS_DOT = `#version 300 es
precision highp float;
in vec3 v_col; in float v_r; out vec4 o;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * (2.0 * v_r + 2.0);
  float d = length(p), a = clamp(v_r + 0.5 - d, 0.0, 1.0);
  o = vec4(v_col * a, 1.0);
}`;

const VS_QUAD = `#version 300 es
in vec2 p; out vec2 uv; void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const FS_PIC = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D u_pic; uniform vec4 u_rect; uniform vec2 u_view; uniform float u_v0, u_v1, u_fill, u_len, u_gain;
${COLOR_GLSL}
void main() {
  vec2 px = vec2(uv.x * u_view.x, (1.0 - uv.y) * u_view.y);
  vec2 q = (px - u_rect.xy) / u_rect.zw;
  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) { o = vec4(0); return; }
  float t = mix(u_v0, u_v1, q.x);
  if (t > u_fill || t > u_len) { o = vec4(0); return; }
  float fr = 1.0 - q.y;
  float f = 40.0 * pow(400.0, fr);
  float lv = texture(u_pic, vec2(fr, t / u_len)).r * 255.0;
  float db = lv < 0.5 ? -200.0 : (lv - 255.0) * 0.5;
  float b = pow(clamp((db + 92.0) / 62.0, 0.0, 1.0), 1.6);
  float edge = smoothstep(0.0, 0.25, u_fill - t);
  o = vec4(pitchColor(f) * b * u_gain * (1.0 + 2.0 * (1.0 - edge)), 1.0);
}`;

const FS_DOWN = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o; uniform sampler2D u_t; uniform vec2 u_px;
void main() { o = 0.25 * (texture(u_t, uv + u_px * vec2(-1, -1)) + texture(u_t, uv + u_px * vec2(1, -1)) + texture(u_t, uv + u_px * vec2(-1, 1)) + texture(u_t, uv + u_px * vec2(1, 1))); }`;

const FS_BLUR = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o; uniform sampler2D u_t; uniform vec2 u_dir;
void main() {
  vec4 s = texture(u_t, uv) * 0.227;
  s += (texture(u_t, uv + u_dir * 1.385) + texture(u_t, uv - u_dir * 1.385)) * 0.316;
  s += (texture(u_t, uv + u_dir * 3.231) + texture(u_t, uv - u_dir * 3.231)) * 0.070;
  o = s;
}`;

const FS_COMP = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D u_light, u_blur; uniform vec3 u_bg; uniform float u_glow, u_mask, u_ph, u_fw, u_dim, u_vw;
void main() {
  vec3 l = texture(u_light, uv).rgb + u_glow * texture(u_blur, uv).rgb;
  if (u_mask > 0.5) {
    float x = uv.x * u_vw;
    float m = x <= u_ph ? 1.0 : u_dim;
    float d = (x - u_ph) / u_fw;
    m *= 1.0 + 0.8 * exp(-d * d);
    l *= m;
  }
  vec3 c = pow(1.0 - exp(-l), vec3(1.0 / 2.2));
  o = vec4(u_bg + c * (1.0 - u_bg), 1.0);
}`;

export class Dots {
  constructor(canvas) {
    this.canvas = canvas; this.ok = false; this.data = {}; this.passCache = new Map(); this.perSlice = TOP;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ok = false; this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.init(); });
    this.init();
  }
  init() {
    const gl = this.canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
    this.gl = gl; this.passCache.clear(); this.fbos = null;
    if (!gl) { this.ok = false; this.why = 'WebGL2 is not available in this browser'; return; }
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.extFloat = !!gl.getExtension('EXT_color_buffer_float');
    this.extHalf = !!gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('EXT_float_blend');
    const mk = (vs, fs) => {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      gl.bindAttribLocation(p, 0, 'a'); gl.bindAttribLocation(p, 0, 'b'); gl.bindAttribLocation(p, 0, 'p');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('program: ' + gl.getProgramInfoLog(p));
      const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i), name = info.name.replace(/\[0\]$/, ''); u[name] = gl.getUniformLocation(p, info.name); }
      return { p, u };
    };
    this.P = { pass: mk(VS_PASS, FS_DOT), cloud: mk(VS_CLOUD, FS_DOT), pic: mk(VS_QUAD, FS_PIC), down: mk(VS_QUAD, FS_DOWN), blur: mk(VS_QUAD, FS_BLUR), comp: mk(VS_QUAD, FS_COMP) };
    this.quad = gl.createVertexArray(); gl.bindVertexArray(this.quad);
    const qb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, qb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.stopF = new Float32Array(STOPS.map(s => Math.log2(s[0]))); this.stopC = new Float32Array(STOPS.flatMap(s => hexLin(s[1])));
    this.ok = true;
    // re-upload whatever we had before a lost context
    const d = this.data; this.data = {};
    if (d.passes) this.setPasses(d.passes.src, d.passes.dur, d.passes.mono);
    if (d.picture) this.setPicture(d.picture.bytes, d.picture.cols, d.picture.rows, d.picture.len);
    if (d.cloud) this.setCloud(d.cloud.bytes, d.cloud.slices);
  }
  colors(prog) { const gl = this.gl; gl.uniform1fv(prog.u.u_sf, this.stopF); gl.uniform3fv(prog.u.u_sc, this.stopC); }

  resize(w, h, dpr) {
    if (!this.ok) return;
    const W = Math.max(1, Math.round(w * dpr)), Hh = Math.max(1, Math.round(h * dpr));
    this.dpr = dpr; this.cssW = w; this.cssH = h;
    if (this.canvas.width === W && this.canvas.height === Hh && this.fbos) return;
    this.canvas.width = W; this.canvas.height = Hh;
    this.makeTargets(); this.passCache.clear();
  }
  makeTarget(w, h) {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const tryFmt = (ifmt, type) => {
      gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, gl.RGBA, type, null);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      if (!ok) gl.deleteFramebuffer(fb);
      return ok ? fb : null;
    };
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    let fb = null;
    if (this.float !== false && (this.extFloat || this.extHalf)) { fb = tryFmt(gl.RGBA16F, gl.HALF_FLOAT); this.float = !!fb; }
    if (!fb) { this.float = false; fb = tryFmt(gl.RGBA8, gl.UNSIGNED_BYTE); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fb, w, h };
  }
  makeTargets() {
    const gl = this.gl, W = this.canvas.width, Hh = this.canvas.height;
    if (this.fbos) for (const t of Object.values(this.fbos)) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    const qw = Math.max(1, Math.round(W / 4)), qh = Math.max(1, Math.round(Hh / 4));
    this.fbos = { light: this.makeTarget(W, Hh), q1: this.makeTarget(qw, qh), q2: this.makeTarget(qw, qh) };
  }

  // ---------- data ----------
  setPasses(src, dur, mono) {                                // src[i] = Float32Array of [t, f, dB, side] per dot
    if (!this.ok) { this.data.passes = { src, dur, mono }; return; }
    const gl = this.gl;
    if (this.passBufs) this.passBufs.forEach(b => gl.deleteBuffer(b.buf));
    this.passBufs = src.map(arr => { const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); return { buf, n: arr.length / 4 }; });
    this.passVao = gl.createVertexArray();
    this.data.passes = { src, dur, mono }; this.passCache.clear();
  }
  setPicture(bytes, cols, rows, len) {
    this.data.picture = { bytes, cols, rows, len };
    if (!this.ok) return;
    const gl = this.gl;
    if (this.picTex) gl.deleteTexture(this.picTex);
    this.picTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.picTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, rows, cols, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  updatePicture(bytes) {                                     // the working screen keeps filling it in
    if (!this.ok || !this.picTex || !this.data.picture) return;
    const gl = this.gl, { cols, rows } = this.data.picture;
    gl.bindTexture(gl.TEXTURE_2D, this.picTex); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, rows, cols, gl.RED, gl.UNSIGNED_BYTE, bytes);
  }
  setCloud(bytes, slices) {
    this.data.cloud = { bytes, slices };
    if (!this.ok) return;
    const gl = this.gl;
    if (this.cloudBuf) gl.deleteBuffer(this.cloudBuf);
    this.cloudVao = gl.createVertexArray(); gl.bindVertexArray(this.cloudVao);
    this.cloudBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.cloudBuf); gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribIPointer(0, 3, gl.UNSIGNED_BYTE, 3, 0);
    gl.bindVertexArray(null);
  }

  // ---------- drawing ----------
  begin(target) {
    const gl = this.gl, t = target || this.fbos.light;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.viewport(0, 0, t.w, t.h);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.blendEquation(gl.FUNC_ADD);
  }
  quadPass(prog, target) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, target ? target.w : this.canvas.width, target ? target.h : this.canvas.height);
    gl.disable(gl.BLEND); gl.useProgram(prog.p); gl.bindVertexArray(this.quad);
  }
  blurFrom(src) {                                            // quarter-size blurred copy of src into q1
    const gl = this.gl, { q1, q2 } = this.fbos, D = this.P.down, B = this.P.blur;
    this.quadPass(D, q1); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.tex); gl.uniform1i(D.u.u_t, 0);
    gl.uniform2f(D.u.u_px, 1 / src.w, 1 / src.h); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.quadPass(B, q2); gl.bindTexture(gl.TEXTURE_2D, q1.tex); gl.uniform1i(B.u.u_t, 0); gl.uniform2f(B.u.u_dir, 1 / q1.w, 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.quadPass(B, q1); gl.bindTexture(gl.TEXTURE_2D, q2.tex); gl.uniform2f(B.u.u_dir, 0, 1 / q1.h); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return q1;
  }
  composite(light, blur, { mask = 0, ph = 0, dim = 0.12, glow = 0.06 } = {}) {
    const gl = this.gl, C = this.P.comp;
    this.quadPass(C, null);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, light.tex); gl.uniform1i(C.u.u_light, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, blur.tex); gl.uniform1i(C.u.u_blur, 1);
    gl.uniform3f(C.u.u_bg, ...BG); gl.uniform1f(C.u.u_glow, glow); gl.uniform1f(C.u.u_mask, mask);
    gl.uniform1f(C.u.u_ph, ph * this.dpr); gl.uniform1f(C.u.u_fw, 5 * this.dpr); gl.uniform1f(C.u.u_dim, dim); gl.uniform1f(C.u.u_vw, this.canvas.width);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE0);
  }
  clear() { if (!this.ok) return; const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height); gl.clearColor(...BG, 1); gl.clear(gl.COLOR_BUFFER_BIT); }

  // passes (scenes 9–12): each pass drawn once into its own texture; per frame only the mask moves
  drawPass(i, rect, phX) {
    if (!this.ok || !this.passBufs || !this.fbos) return;
    const gl = this.gl;
    const key = i + ':' + rect.join(',');
    let cached = this.passCache.get(key);
    if (!cached) {
      if (this.passCache.size >= 2) { const [k0, v0] = this.passCache.entries().next().value; for (const t of [v0.light, v0.blur]) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); } this.passCache.delete(k0); }
      const light = this.makeTarget(this.canvas.width, this.canvas.height), blur = this.makeTarget(this.fbos.q1.w, this.fbos.q1.h);
      this.begin(light);
      const P = this.P.pass, { dur, mono } = this.data.passes, pb = this.passBufs[i], dpr = this.dpr;
      gl.useProgram(P.p); this.colors(P);
      gl.uniform4f(P.u.u_rect, rect[0] * dpr, rect[1] * dpr, rect[2] * dpr, rect[3] * dpr);
      gl.uniform2f(P.u.u_view, this.canvas.width, this.canvas.height); gl.uniform1f(P.u.u_dur, dur);
      const bright = [0.95, 0.95, 0.42, 0.13][i] * (this.float ? 1 : 0.5);
      gl.uniform1f(P.u.u_bright, bright); gl.uniform1f(P.u.u_dpr, dpr);
      gl.uniform1f(P.u.u_r0, i === 3 ? 0.6 : 0.9); gl.uniform1f(P.u.u_r1, i === 3 ? 0.3 : 0.9);
      gl.bindVertexArray(this.passVao); gl.bindBuffer(gl.ARRAY_BUFFER, pb.buf);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
      for (const side of mono ? [1, -1] : [1]) { gl.uniform1f(P.u.u_side, side); gl.drawArrays(gl.POINTS, 0, pb.n); }
      gl.bindVertexArray(null);
      const q = this.blurFrom(light);
      // keep the blurred copy with the pass
      this.quadPass(this.P.blur, blur); gl.bindTexture(gl.TEXTURE_2D, q.tex); gl.uniform1i(this.P.blur.u.u_t, 0); gl.uniform2f(this.P.blur.u.u_dir, 0, 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      cached = { light, blur }; this.passCache.set(key, cached);
    }
    this.composite(cached.light, cached.blur, { mask: 1, ph: phX });
  }

  // whole song picture (scene 13)
  drawPicture(rect, v0, v1, fill) {
    if (!this.ok || !this.picTex || !this.fbos) return;
    const gl = this.gl, P = this.P.pic, { light } = this.fbos, { len } = this.data.picture;
    this.quadPass(P, light);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.picTex); gl.uniform1i(P.u.u_pic, 0); this.colors(P);
    gl.uniform4f(P.u.u_rect, rect[0] * this.dpr, rect[1] * this.dpr, rect[2] * this.dpr, rect[3] * this.dpr);
    gl.uniform2f(P.u.u_view, this.canvas.width, this.canvas.height);
    gl.uniform1f(P.u.u_v0, v0); gl.uniform1f(P.u.u_v1, v1); gl.uniform1f(P.u.u_fill, fill); gl.uniform1f(P.u.u_len, len); gl.uniform1f(P.u.u_gain, this.float ? 1.6 : 1.2);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.composite(light, this.blurFrom(light), { glow: 0.05 });
  }

  // the cloud (scene 14 and the result screen)
  drawCloud(tc, { still = false } = {}) {
    if (!this.ok || !this.cloudBuf || !this.fbos) return;
    const gl = this.gl, P = this.P.cloud, { light } = this.fbos, { slices } = this.data.cloud;
    const W = this.canvas.width, Hh = this.canvas.height, aspect = W / Hh;
    // camera 3.4 away, looking down 12°, horizontal field so that ±1.75 (±4 s) fills the width
    const el = 12 * Math.PI / 180, dist = 3.4, tanH = 1.75 / dist * 1.02, tanV = tanH / aspect;
    const proj = perspective(tanH, tanV, 0.1, 20), view = lookDown(dist, el);
    // portrait: stretch the height so the cloud fills about half the stage
    const ys = Math.max(1, Math.min(3.2, 0.5 / (1.25 / (2 * dist * tanV))));
    const mvp = mul(proj, view);
    this.begin(light);
    gl.useProgram(P.p); this.colors(P);
    gl.uniform1f(P.u.u_tc, tc); gl.uniform1f(P.u.u_dpr, this.dpr); gl.uniform1i(P.u.u_per, this.perSlice);
    gl.uniform1f(P.u.u_bright, this.float ? 1 : 0.5); gl.uniformMatrix4fv(P.u.u_mvp, false, mvp); gl.uniform1f(P.u.u_ys, ys);
    const s0 = Math.max(0, Math.floor((tc - 4.1) * SR / HOP)), s1 = Math.min(slices, Math.ceil((tc + 4.1) * SR / HOP) + 1);
    gl.bindVertexArray(this.cloudVao);
    if (s1 > s0) gl.drawArrays(gl.POINTS, s0 * TOP, (s1 - s0) * TOP);
    gl.bindVertexArray(null);
    this.composite(light, this.blurFrom(light), { glow: 0.06 });
  }
}

function perspective(tanH, tanV, n, f) {
  return new Float32Array([1 / tanH, 0, 0, 0, 0, 1 / tanV, 0, 0, 0, 0, -(f + n) / (f - n), -1, 0, 0, -2 * f * n / (f - n), 0]);
}
function lookDown(dist, el) {                                // camera at (0, d sin el, d cos el) looking at the origin
  const c = Math.cos(el), s = Math.sin(el);
  // rotate the world by +el around x, then push it away by dist
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, -dist, 1]);
}
function mul(a, b) {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; o[i * 4 + j] = s; }
  return o;
}
