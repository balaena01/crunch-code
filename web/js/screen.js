// The arena's monitor. Each frame of the 2D arena canvas passes through this WebGL pass, the way
// light passes through an old screen: the colours it may show depend on the combo's colour stage
// (data-tier on <html>), with ordered (Bayer) dithering for the tones in between.
//   0 one bit · 1 Yaseki Kujira's 4 colours · 2 16 colours · 3 256 colours · 4 full colour · 5 rainbow · 6 rainbow max
// The 2D canvas stays in place on top (invisible) and keeps taking the clicks.
// No WebGL → the 2D canvas is simply shown as it is.
// Sending the 2D canvas to the GPU (texImage2D) is the expensive part, so it is sent only when the arena drew
// a new frame. The monitor itself is drawn again only when that happens or its own look changes (the colour
// stage, the pixel size; the rainbow stages move with time). Otherwise the WebGL canvas keeps its last picture.

const VERT = `attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

const FRAG = `precision mediump float;
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform float u_pix;
uniform float u_stage;
uniform float u_time;
uniform vec3 u_pal[16];
uniform float u_palN;
uniform float u_spread;
float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
vec3 hsl(float h, float s, float l) {
  vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return l + s * (k - 0.5) * (1.0 - abs(2.0 * l - 1.0));
}
void main() {
  vec2 cell = floor(gl_FragCoord.xy / u_pix);
  vec3 c = texture2D(u_tex, gl_FragCoord.xy / u_res).rgb;
  float L = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float th = bayer4(cell) + 1.0 / 32.0;
  vec3 o = c;
  if (u_stage < 0.5) {
    // bright vivid colours (the arena's neon text and lines) count as bright, so they stay solid instead of
    // breaking into dots; dark colours (the deep-sea backdrop) keep their plain lightness and stay sparse
    float V = max(c.r, max(c.g, c.b));
    o = smoothstep(0.08, 0.6, mix(L, V, smoothstep(0.55, 0.85, V))) > th ? vec3(0.945, 0.945, 0.918) : vec3(0.031, 0.035, 0.039);
  } else if (u_stage < 2.5) {
    vec3 q = c + (th - 0.5) * u_spread;
    float best = 1e9;
    vec3 pick = u_pal[0];
    for (int i = 0; i < 16; i++) {
      if (float(i) >= u_palN) break;
      vec3 d = q - u_pal[i];
      float e = dot(d * d, vec3(0.3, 0.59, 0.11));
      if (e < best) { best = e; pick = u_pal[i]; }
    }
    o = pick;
  } else if (u_stage < 3.5) {
    o = floor(clamp(c + (th - 0.5) * 0.2, 0.0, 1.0) * 5.0 + 0.5) / 5.0;
  } else if (u_stage < 4.5) {
    o = c;
  } else if (u_stage < 5.5) {
    if (L > 0.42) o = mix(c, hsl(fract((cell.x * 1.6 + cell.y * 1.1) / 360.0 - u_time * 0.25), 1.0, 0.45 + L * 0.3), 0.6);
  } else if (L > 0.1) {
    o = hsl(fract((L * 260.0 + cell.x * 2.2 + cell.y * 0.8) / 360.0 - u_time * 0.47), 1.0, 0.2 + L * 0.6);
  }
  gl_FragColor = vec4(o, 1.0);
}`;

const hex = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const PALETTES = {
  1: { spread: 90 / 255, colors: ['#050608', '#0d2b4d', '#00e5ff', '#f4f8ff'] },
  2: {
    spread: 70 / 255,
    colors: ['#000000', '#0000aa', '#00aa00', '#00aaaa', '#aa0000', '#aa00aa', '#aa5500', '#aaaaaa', '#555555', '#5555ff', '#55ff55', '#55ffff', '#ff5555', '#ff55ff', '#ffff55', '#ffffff'],
  },
};

export class Screen {
  constructor(src) {
    this.src = src;
    this.ok = false;
    if (typeof document === 'undefined' || !src || !src.parentNode) return; // headless (the simulation): show the 2D canvas as is
    const cv = document.createElement('canvas');
    cv.className = 'arena-screen';
    cv.setAttribute('aria-hidden', 'true');
    let gl = null;
    try {
      gl = cv.getContext('webgl', { antialias: false, premultipliedAlpha: false, alpha: false });
    } catch {
      gl = null;
    }
    if (!gl) return;
    const shader = (type, text) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    try {
      const prog = gl.createProgram();
      gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      gl.useProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'a_pos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      this.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      this.u = {};
      for (const n of ['u_tex', 'u_res', 'u_pix', 'u_stage', 'u_time', 'u_pal', 'u_palN', 'u_spread']) this.u[n] = gl.getUniformLocation(prog, n);
      // uniforms keep their values between draws: render() sets each one again only when it changes
      gl.uniform1i(this.u.u_tex, 0);
      gl.uniform2f(this.u.u_res, cv.width, cv.height);
      this.stage = -1;
      this.pix = 0;
      this.sent = false;
    } catch (e) {
      console.warn('arena screen pass unavailable:', e.message);
      return;
    }
    this.gl = gl;
    this.cv = cv;
    src.parentNode.insertBefore(cv, src);
    src.classList.add('screen-src');
    this.ok = true;
  }

  // stage: the colour stage 0–6; pixel: the size of one screen pixel in CSS px; fresh: the 2D canvas was drawn
  // again since the last call. Returns true when the monitor was drawn.
  render(stage, t, { dpr = 1, pixel = 2, fresh = true } = {}) {
    if (!this.ok) return false;
    const { gl, src, cv, u } = this;
    if (!src.width || !src.height) return false;
    const pix = Math.max(1, Math.round(pixel * dpr));
    const resized = cv.width !== src.width || cv.height !== src.height;
    const moving = stage >= 5; // the rainbow stages shift with u_time
    if (!fresh && !resized && !moving && stage === this.stage && pix === this.pix) return false;
    if (resized) {
      cv.width = src.width;
      cv.height = src.height;
      gl.viewport(0, 0, cv.width, cv.height);
      gl.uniform2f(u.u_res, cv.width, cv.height);
    }
    if (fresh || resized || !this.sent) {
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      this.sent = true;
    }
    if (stage !== this.stage) {
      this.stage = stage;
      const pal = PALETTES[stage] || PALETTES[1];
      const flat = new Float32Array(48);
      pal.colors.forEach((h, i) => flat.set(hex(h), i * 3));
      gl.uniform1f(u.u_stage, stage);
      gl.uniform3fv(u.u_pal, flat);
      gl.uniform1f(u.u_palN, pal.colors.length);
      gl.uniform1f(u.u_spread, pal.spread);
    }
    if (pix !== this.pix) {
      this.pix = pix;
      gl.uniform1f(u.u_pix, pix);
    }
    gl.uniform1f(u.u_time, t);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return true;
  }
}
