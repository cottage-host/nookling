/*
 * "Aurora": the animated messenger background. Slow, domain-warped noise makes soft bands of
 * light in the messenger colour, gathered toward the top corner, and a halftone screen turns
 * them into dots (bigger where it's brighter). WebGL1, one full-screen triangle, no deps.
 *
 * It stops drawing while off screen or in a hidden tab, and draws a single still frame for
 * people who ask for reduced motion.
 */

const VERT = `
attribute vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }
`;

const FRAG = `
precision mediump float;
uniform vec2 res;      // canvas size in device pixels
uniform float t;       // seconds
uniform float dpr;
uniform vec3 base;     // ground colour
uniform vec3 glow;     // light colour
uniform vec3 hi;       // brightest light
uniform float mirror;  // 1.0 puts the light in the top-left corner
uniform float dots;    // 1.0 = halftone, 0.0 = smooth

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return v;
}

// Brightness of the light field at a point (uv in 0..1, y down).
float field(vec2 uv) {
  float aspect = res.x / res.y;
  vec2 q = vec2(uv.x * aspect, uv.y) * 1.6;
  float s = t * 0.045;
  // Warp the noise by itself so the bands fold and drift instead of scrolling.
  vec2 w = vec2(fbm(q + vec2(0.0, s * 2.0)), fbm(q + vec2(5.2, 1.3) - s));
  vec2 w2 = vec2(fbm(q + 3.0 * w + vec2(1.7, 9.2) + s), fbm(q + 3.0 * w + vec2(8.3, 2.8) - s * 1.3));
  float n = fbm(q + 2.6 * w2);
  // Ridges: bright where the warped noise crosses a level, like folds of light.
  float ridge = 1.0 - abs(n * 2.0 - 1.05);
  ridge = pow(clamp(ridge, 0.0, 1.0), 3.0);
  // Gather the light toward the top corner.
  vec2 c = vec2(mix(0.88, 0.12, mirror), -0.1);
  float d = length((uv - c) * vec2(aspect * 0.62, 1.0));
  float fall = smoothstep(0.95, 0.0, d);
  fall *= fall;
  return clamp(ridge * fall * 1.1 + fall * 0.08, 0.0, 1.0);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, res.y - gl_FragCoord.y);
  vec2 uv = px / res;
  vec3 col;
  if (dots > 0.5) {
    // Halftone: a 45° grid of cells; each cell's dot grows with the light at its centre.
    float cell = 4.0 * dpr;
    mat2 rot = mat2(0.7071, -0.7071, 0.7071, 0.7071);
    vec2 g = rot * px / cell;
    vec2 id = floor(g) + 0.5;
    vec2 centre = (transpose2(rot) * (id * cell)) / res;
    float v = field(centre);
    float r = sqrt(v) * 0.5;
    float dist = length(fract(g) - 0.5);
    float aa = 1.2 / cell;
    float m = 1.0 - smoothstep(r - aa, r + aa, dist);
    vec3 lit = mix(glow, hi, smoothstep(0.6, 1.0, v) * 0.7);
    // A faint smooth glow under the dots keeps it from looking like a screen print.
    col = mix(base, glow, v * 0.22);
    col = mix(col, lit, m * smoothstep(0.02, 0.12, v));
  } else {
    float v = field(uv);
    col = mix(base, mix(glow, hi, smoothstep(0.6, 1.0, v) * 0.6), v * 0.85);
  }
  gl_FragColor = vec4(col, 1.0);
}
`.replace("transpose2(rot)", "mat2(rot[0][0], rot[1][0], rot[0][1], rot[1][1])");

export type Rgb = [number, number, number];

export interface AuroraColors {
  base: Rgb;
  glow: Rgb;
  hi: Rgb;
}

export interface Aurora {
  setColors(c: AuroraColors): void;
  setOptions(o: { mirror?: boolean; dots?: boolean }): void;
  destroy(): void;
}

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
  return s;
}

/** Fills `canvas` with the animation. Returns null when WebGL isn't available (callers fall back to a gradient). */
export function startAurora(canvas: HTMLCanvasElement, colors: AuroraColors, opts: { mirror?: boolean; dots?: boolean } = {}): Aurora | null {
  const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
  if (!gl) return null;
  let prog: WebGLProgram;
  try {
    prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? "link");
  } catch (e) {
    console.warn("[nookling] animated background unavailable", e);
    return null;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (n: string) => gl.getUniformLocation(prog, n);
  const U = { res: u("res"), t: u("t"), dpr: u("dpr"), base: u("base"), glow: u("glow"), hi: u("hi"), mirror: u("mirror"), dots: u("dots") };

  let current = colors;
  let options = { mirror: false, dots: true, ...opts };
  const rgb = (c: Rgb) => c.map((v) => v / 255) as Rgb;
  const applyUniforms = () => {
    gl.uniform3fv(U.base, rgb(current.base));
    gl.uniform3fv(U.glow, rgb(current.glow));
    gl.uniform3fv(U.hi, rgb(current.hi));
    gl.uniform1f(U.mirror, options.mirror ? 1 : 0);
    gl.uniform1f(U.dots, options.dots ? 1 : 0);
  };
  applyUniforms();

  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  // Start part-way in, so the first (or only) frame already has some folds in it.
  const start = performance.now() - 40_000;
  let raf = 0;
  let visible = true;
  let destroyed = false;

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.uniform2f(U.res, w, h);
    gl.uniform1f(U.dpr, dpr);
  };

  const draw = (now: number) => {
    gl.uniform1f(U.t, (now - start) / 1000);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const loop = (now: number) => {
    raf = 0;
    if (destroyed) return;
    resize();
    draw(now);
    if (visible && !document.hidden && !reduced?.matches) raf = requestAnimationFrame(loop);
  };
  const kick = () => {
    if (!raf && !destroyed) raf = requestAnimationFrame(loop);
  };

  const io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; if (visible) kick(); }) : null;
  io?.observe(canvas);
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(kick) : null;
  ro?.observe(canvas);
  const onVis = () => kick();
  document.addEventListener("visibilitychange", onVis);
  reduced?.addEventListener?.("change", onVis);
  kick();

  return {
    setColors(c) {
      current = c;
      applyUniforms();
      kick();
    },
    setOptions(o) {
      options = { ...options, ...o };
      applyUniforms();
      kick();
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      io?.disconnect();
      ro?.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      reduced?.removeEventListener?.("change", onVis);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
