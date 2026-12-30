// A small WebGL2 renderer for one scene: a lamp-lit card table. Cards are thin solids with
// analytic soft shadows; all motion runs on the scene's own clock so it can be stepped.

export const CARD_W = 1;
export const CARD_H = 1.45;
export const CARD_T = 0.0075;
const RADIUS = 0.085;
export const LAMP = [-1.4, 11, 1.2];

/* ---------- vectors and matrices (column major) ---------- */

export const M = {
  identity: () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  },
  translate(x, y, z) {
    const m = M.identity();
    m[12] = x;
    m[13] = y;
    m[14] = z;
    return m;
  },
  scale(x, y, z) {
    const m = M.identity();
    m[0] = x;
    m[5] = y;
    m[10] = z;
    return m;
  },
  rotX(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
  },
  rotY(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
  },
  rotZ(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  },
  perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    return new Float32Array([
      f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0,
    ]);
  },
  lookAt(eye, at) {
    const norm = (v) => {
      const l = Math.hypot(...v);
      return v.map((x) => x / l);
    };
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const z = norm([eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]]);
    const x = norm(cross([0, 1, 0], z));
    const y = cross(z, x);
    return new Float32Array([
      x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
    ]);
  },
  point(m, p) {
    const [x, y, z] = p;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return [
      (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
      (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
      (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
      w,
    ];
  },
};

/* ---------- poses and motion ---------- */

const KEYS = ['x', 'y', 'z', 'yaw', 'pitch', 'spin', 'flip', 's'];
const ANGLES = new Set(['yaw', 'pitch', 'spin', 'flip']);

export function pose(p = {}) {
  return { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, spin: 0, flip: 0, s: 1, ...p };
}

export function poseMatrix(p) {
  let m = M.translate(p.x, p.y, p.z);
  m = M.mul(m, M.rotY(p.yaw));
  m = M.mul(m, M.rotX(p.pitch));
  m = M.mul(m, M.rotY(p.spin));
  m = M.mul(m, M.rotZ(p.flip));
  return M.mul(m, M.scale(p.s, p.s, p.s));
}

const shortest = (from, to) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from));
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
// Leaves the hand fast and settles gently.
const easeThrow = (t) => 1 - Math.pow(1 - t, 2.6);
export const EASES = { inOut: easeInOut, throw: easeThrow };

export class Card {
  constructor(face, at) {
    this.face = face;
    this.pose = pose(at);
    this.goal = pose(at);
    this.vel = Object.fromEntries(KEYS.map((k) => [k, 0]));
    this.flight = null;
    this.glow = 0;
    this.glowGoal = 0;
    this.dim = 0;
    this.dimGoal = 0;
    this.order = 0;
    this.contact = 0;
    this.shadow = true;
    this.stiffness = 210;
  }

  place(goal) {
    this.goal = pose(goal);
  }

  jump(goal) {
    this.goal = pose(goal);
    this.pose = pose(goal);
    this.flight = null;
    KEYS.forEach((k) => (this.vel[k] = 0));
  }

  get flying() {
    return this.flight !== null;
  }

  update(now, dt) {
    const f = this.flight;
    if (f) {
      if (now < f.start) return;
      const t = Math.min(1, (now - f.start) / f.dur);
      if (!f.started) {
        f.started = true;
        f.from = { ...this.pose };
        f.onStart?.();
      }
      const e = f.ease(t);
      for (const k of KEYS) {
        const to = ANGLES.has(k) && k !== 'flip' ? shortest(f.from[k], this.goal[k]) : this.goal[k];
        // The flip leads a little so the face reads before the card lands.
        const q = k === 'flip' ? easeInOut(Math.min(1, t * 1.15)) : e;
        this.pose[k] = f.from[k] + (to - f.from[k]) * q;
      }
      this.pose.y += f.arc * Math.sin(Math.PI * Math.min(1, e));
      // A turning card must clear the surface it leaves.
      this.pose.y += Math.abs(Math.sin(this.pose.flip)) * 0.55 * (CARD_W / 1);
      if (t >= 1) {
        this.pose = { ...this.goal };
        KEYS.forEach((k) => (this.vel[k] = 0));
        this.flight = null;
        f.done?.();
      }
    } else {
      let left = dt / 1000;
      const k0 = this.stiffness;
      const damping = 2 * Math.sqrt(k0) * 0.92;
      while (left > 1e-6) {
        const h = Math.min(left, 1 / 120);
        left -= h;
        for (const k of KEYS) {
          const to = ANGLES.has(k) ? shortest(this.pose[k], this.goal[k]) : this.goal[k];
          this.vel[k] += (k0 * (to - this.pose[k]) - damping * this.vel[k]) * h;
          this.pose[k] += this.vel[k] * h;
          // Settle exactly, so a resting table is perfectly still.
          if (Math.abs(to - this.pose[k]) < 4e-4 && Math.abs(this.vel[k]) < 4e-3) {
            this.pose[k] = to;
            this.vel[k] = 0;
          }
        }
      }
    }
    const blend = 1 - Math.exp(-dt / 90);
    this.glow += (this.glowGoal - this.glow) * blend;
    this.dim += (this.dimGoal - this.dim) * blend;
  }

  matrix() {
    return poseMatrix(this.pose);
  }
}

/* ---------- geometry ---------- */

function outline(segments = 7) {
  const pts = [];
  const hw = CARD_W / 2 - RADIUS;
  const hh = CARD_H / 2 - RADIUS;
  const corners = [
    [hw, hh, 0],
    [-hw, hh, Math.PI / 2],
    [-hw, -hh, Math.PI],
    [hw, -hh, Math.PI * 1.5],
  ];
  for (const [cx, cz, a0] of corners) {
    for (let i = 0; i <= segments; i++) {
      const a = a0 + (i / segments) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * RADIUS, cz + Math.sin(a) * RADIUS, Math.cos(a), Math.sin(a)]);
    }
  }
  return pts;
}

function cardMesh() {
  const v = [];
  const put = (x, y, z, nx, ny, nz, kind) => {
    const u = kind === 1 ? 0.5 - x / CARD_W : x / CARD_W + 0.5;
    v.push(x, y, z, nx, ny, nz, u, z / CARD_H + 0.5, kind);
  };
  const pts = outline();
  const t = CARD_T / 2;
  for (let i = 0; i < pts.length; i++) {
    const [ax, az, anx, anz] = pts[i];
    const [bx, bz, bnx, bnz] = pts[(i + 1) % pts.length];
    put(0, t, 0, 0, 1, 0, 0);
    put(ax, t, az, 0, 1, 0, 0);
    put(bx, t, bz, 0, 1, 0, 0);
    put(0, -t, 0, 0, -1, 0, 1);
    put(bx, -t, bz, 0, -1, 0, 1);
    put(ax, -t, az, 0, -1, 0, 1);
    put(ax, t, az, anx, 0, anz, 2);
    put(ax, -t, az, anx, 0, anz, 2);
    put(bx, -t, bz, bnx, 0, bnz, 2);
    put(ax, t, az, anx, 0, anz, 2);
    put(bx, -t, bz, bnx, 0, bnz, 2);
    put(bx, t, bz, bnx, 0, bnz, 2);
  }
  return new Float32Array(v);
}

/* ---------- shaders ---------- */

const COMMON = `#version 300 es
precision highp float;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float sdRoundBox(vec2 p, vec2 half_, float r) { vec2 q = abs(p) - half_ + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
`;

const CARD_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUv;
layout(location=3) in float aKind;
uniform mat4 uViewProj, uModel;
out vec3 vWorld, vNormal, vLocal;
out vec2 vUv;
flat out int vKind;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vNormal = mat3(uModel) * aNormal;
  vLocal = aPos;
  vUv = aUv;
  vKind = int(aKind + 0.5);
  gl_Position = uViewProj * world;
}`;

const CARD_FS = `${COMMON}
in vec3 vWorld, vNormal, vLocal;
in vec2 vUv;
flat in int vKind;
uniform sampler2D uAtlas;
uniform vec4 uFront, uBack;
uniform vec3 uEye, uLamp;
uniform float uGlow, uDim, uTime;
out vec4 color;
void main() {
  vec3 base;
  if (vKind == 0) base = texture(uAtlas, uFront.xy + vUv * uFront.zw, -0.35).rgb;
  else if (vKind == 1) base = texture(uAtlas, uBack.xy + vUv * uBack.zw, -0.35).rgb;
  else base = vec3(0.80, 0.75, 0.64);
  vec3 N = normalize(vNormal), V = normalize(uEye - vWorld);
  if (dot(N, V) < 0.0) N = -N;
  vec3 L = normalize(uLamp - vWorld);
  float diffuse = max(dot(N, L), 0.0);
  float pool = 1.0 - smoothstep(2.0, 14.0, length(vWorld.xz - vec2(0.0, 0.8)));
  vec3 lit = base * (0.50 + 0.38 * diffuse + 0.16 * pool) * vec3(1.035, 1.0, 0.945);
  // Satin varnish: a broad highlight that slides across a card as it turns.
  float spec = pow(max(dot(reflect(-L, N), V), 0.0), 18.0);
  if (vKind != 2) lit += spec * vec3(0.13, 0.12, 0.10);
  float grey = dot(lit, vec3(0.3, 0.5, 0.2));
  lit = mix(lit, mix(vec3(grey), lit, 0.9) * 0.66, uDim);
  if (uGlow > 0.001 && vKind == 0) {
    float d = -sdRoundBox(vLocal.xz, vec2(${CARD_W / 2}, ${CARD_H / 2}), ${RADIUS});
    lit = mix(lit, vec3(1.0, 0.84, 0.32), uGlow * (1.0 - smoothstep(0.034, 0.052, d)));
  }
  color = vec4(lit, 1.0);
}`;

// A soft rounded rectangle: used for shadows, halos and confetti.
const SOFT_VS = `#version 300 es
layout(location=0) in vec2 aPos;
uniform mat4 uViewProj, uModel;
uniform vec2 uHalf;
uniform float uBlur;
out vec2 vP;
void main() {
  vP = aPos * (uHalf + uBlur);
  gl_Position = uViewProj * uModel * vec4(vP.x, 0.0, vP.y, 1.0);
}`;

const SOFT_FS = `${COMMON}
in vec2 vP;
uniform vec2 uHalf;
uniform float uBlur, uRadius;
uniform vec4 uColor;
out vec4 color;
void main() {
  float d = sdRoundBox(vP, uHalf, uRadius);
  float a = uColor.a * (1.0 - smoothstep(-uBlur, uBlur, d));
  color = vec4(uColor.rgb * a, a);
}`;

const TABLE_VS = `#version 300 es
layout(location=0) in vec2 aPos;
uniform mat4 uViewProj;
out vec2 vP;
void main() {
  vP = aPos * vec2(40.0, 30.0);
  gl_Position = uViewProj * vec4(vP.x, -0.002, vP.y, 1.0);
}`;

const TABLE_FS = `${COMMON}
in vec2 vP;
uniform sampler2D uFelt;
uniform vec3 uEye, uLamp;
uniform vec2 uFeltHalf, uCentre, uHalf;
uniform float uCorner;
out vec4 color;
const float LEATHER = 0.62;
const float WOOD = 0.95;
void main() {
  vec2 q = vP - uCentre;
  float d = sdRoundBox(q, uHalf, uCorner);
  vec2 e = vec2(0.02, 0.0);
  vec2 n2 = normalize(vec2(sdRoundBox(q + e.xy, uHalf, uCorner) - sdRoundBox(q - e.xy, uHalf, uCorner),
                           sdRoundBox(q + e.yx, uHalf, uCorner) - sdRoundBox(q - e.yx, uHalf, uCorner)) + 1e-6);
  float aa = fwidth(d) * 1.2;
  vec3 L = normalize(uLamp - vec3(vP.x, 0.0, vP.y));
  vec3 V = normalize(uEye - vec3(vP.x, 0.0, vP.y));
  float dist = length((vP - vec2(0.0, 0.6)) * vec2(0.82, 1.0));
  float pool = 1.0 - smoothstep(0.5, 11.5, dist);

  // Cloth, with a fine weave on top of the painted surface.
  vec3 felt = texture(uFelt, q / (uFeltHalf * 2.0) + 0.5).rgb;
  float grain = noise(vP * 34.0) * 0.6 + noise(vP * 11.0) * 0.4;
  felt *= 0.955 + 0.09 * grain;
  // One warm lamp over the middle of the table.
  felt *= 0.34 + 1.0 * pool;
  felt += vec3(0.075, 0.055, 0.012) * pool * pool * pool;
  // The padded rail throws a little shadow onto the cloth.
  felt *= 1.0 - 0.45 * smoothstep(-0.75, 0.0, d);

  // Leather rail: rounded profile lit from the lamp.
  float t = clamp(d / LEATHER, 0.0, 1.0);
  float slope = (t - 0.5) * 2.4;
  vec3 N = normalize(vec3(n2.x * slope, 1.0, n2.y * slope));
  float pebble = noise(vP * 38.0);
  vec3 leather = vec3(0.155, 0.075, 0.05) * (0.45 + 0.85 * max(dot(N, L), 0.0)) * (0.92 + 0.16 * pebble);
  leather += vec3(0.26, 0.19, 0.13) * pow(max(dot(reflect(-L, N), V), 0.0), 14.0) * (0.5 + 0.5 * pool);
  // A row of stitches along the inner edge of the rail.
  float along = atan(q.y / uHalf.y, q.x / uHalf.x) * (uHalf.x + uHalf.y) * 3.3;
  float thread = (1.0 - smoothstep(0.012, 0.022, abs(d - 0.11))) * smoothstep(0.25, 0.4, abs(fract(along) - 0.5));
  leather = mix(leather, vec3(0.62, 0.48, 0.27) * (0.5 + 0.6 * pool), thread * 0.85);

  // Walnut frame.
  vec2 g = vec2(vP.x * 0.55, vP.y * 4.2);
  float grainWood = noise(g + noise(vP * 0.9) * 3.0) * 0.6 + noise(g * 3.1) * 0.4;
  vec3 wood = mix(vec3(0.115, 0.058, 0.028), vec3(0.245, 0.135, 0.062), grainWood);
  float edgeT = clamp((d - LEATHER) / WOOD, 0.0, 1.0);
  wood *= 0.55 + 0.75 * pool;
  wood += vec3(0.22, 0.15, 0.08) * (1.0 - smoothstep(0.0, 0.07, abs(edgeT - 0.12))) * (0.25 + pool * 0.6);
  wood *= 1.0 - 0.7 * smoothstep(0.82, 1.0, edgeT);

  // The dark room around the table.
  vec3 room = vec3(0.035, 0.028, 0.038) + 0.012 * noise(vP * 0.7);
  float drop = smoothstep(LEATHER + WOOD, LEATHER + WOOD + 1.6, d);
  room *= 0.35 + 0.65 * drop;

  vec3 c = mix(felt, leather, smoothstep(-aa, aa, d));
  c = mix(c, wood, smoothstep(LEATHER - aa, LEATHER + aa, d));
  c = mix(c, room, smoothstep(LEATHER + WOOD - aa, LEATHER + WOOD + aa, d));
  // Seams between the three materials.
  c *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.05, abs(d - LEATHER)));
  c += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  color = vec4(c, 1.0);
}`;

// Marks lying on the cloth: the colour halo and the arrows showing whose way play runs.
const MARK_VS = `#version 300 es
layout(location=0) in vec2 aPos;
uniform mat4 uViewProj;
uniform vec2 uCentre, uSize;
out vec2 vP;
void main() {
  vP = aPos * uSize;
  gl_Position = uViewProj * vec4(uCentre.x + vP.x, 0.001, uCentre.y + vP.y, 1.0);
}`;

const MARK_FS = `${COMMON}
in vec2 vP;
uniform sampler2D uMats;
uniform float uCell;
uniform vec2 uSize;
uniform vec3 uColor;
uniform float uAlpha, uPhase, uDir, uBurst;
uniform vec2 uRadii;
uniform int uMode;
out vec4 color;
void main() {
  float a = 0.0;
  if (uMode == 2) {
    vec2 uv = vP / uSize * 0.5 + 0.5;
    vec4 t = texture(uMats, vec2((uCell + uv.x) / 4.0, uv.y));
    // The canvas upload is not premultiplied.
    color = vec4(t.rgb * t.a, t.a) * uAlpha * 0.96;
    return;
  }
  if (uMode == 0) {
    float r = length(vP / uRadii);
    float burst = uBurst > 0.0 ? exp(-pow((r - 1.0 - uBurst * 1.1) * 7.0, 2.0)) * (1.0 - uBurst) * 1.4 : 0.0;
    a = clamp(burst * uAlpha, 0.0, 1.0);
  } else {
    vec2 p = vP / uRadii;
    float r = length(p);
    float turn = atan(p.y, p.x) / 6.2831853;
    float scale = length(uRadii) * 0.72;
    // Three chevrons in each of four places, pointing the way of play.
    float u = fract(turn * 4.0 + uPhase) - 0.5;
    float across = (r - 1.0) * scale;
    float along = u * uDir * 6.2831853 / 4.0 * scale;
    for (int i = -1; i <= 1; i++) {
      float x = along - float(i) * 0.34 + abs(across) * 0.9;
      // From 'across' only: 'along' jumps where the pattern wraps, which drew a hairline there.
      float aa = fwidth(across) * 1.5 + 0.006;
      float line = (1.0 - smoothstep(0.045, 0.045 + aa, abs(x))) * (1.0 - smoothstep(0.2, 0.23, abs(across)));
      a = max(a, line * (0.55 + 0.22 * float(i)));
    }
    // They fade while passing your side, where the turn banner and your cards are.
    a *= uAlpha * (1.0 - smoothstep(0.72, 0.94, p.y / max(r, 0.001)));
  }
  color = vec4(uColor * a, a);
}`;

function compile(gl, vs, fs) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  const uniforms = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(program, i).name;
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  return { program, u: uniforms };
}

/* ---------- scene ---------- */

export class Scene {
  constructor(canvas, atlas, felt, feltHalf, layout, mats) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.canvas = canvas;
    this.cells = atlas.cells;
    this.feltHalf = feltHalf;
    this.cards = new Set();
    this.particles = [];
    this.timers = [];
    this.tweens = [];
    this.now = 0;
    this.colour = [1, 1, 1];
    this.colourGoal = [1, 1, 1];
    this.colourAlpha = 0;
    this.colourAlphaGoal = 0;
    this.burst = 1;
    this.dir = 1;
    this.dirShown = 1;
    this.dirAlpha = 0;
    this.dirAlphaGoal = 0;
    this.phase = 0;
    this.spinBoost = 0;
    this.markCentre = [0, 0];
    this.mat = 0;
    this.matPrev = 0;
    this.matBlend = 1;
    this.matAt = [1, 0];
    this.matSize = 1.7;
    this.arrows = [3.8, 2.45];
    this.layout = layout;
    this.table = layout.table;

    this.cardProgram = compile(gl, CARD_VS, CARD_FS);
    this.softProgram = compile(gl, SOFT_VS, SOFT_FS);
    this.tableProgram = compile(gl, TABLE_VS, TABLE_FS);
    this.markProgram = compile(gl, MARK_VS, MARK_FS);

    const mesh = cardMesh();
    this.cardCount = mesh.length / 9;
    this.cardVao = gl.createVertexArray();
    gl.bindVertexArray(this.cardVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    [[3, 0], [3, 12], [2, 24], [1, 32]].forEach(([size, offset], i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, 36, offset);
    });

    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.atlasTex = this.texture(atlas.canvas);
    this.feltTex = this.texture(felt);
    this.matTex = this.texture(mats);
  }

  texture(source) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) {
      const max = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
    }
    return tex;
  }

  add(face, at) {
    const card = new Card(face, at);
    this.cards.add(card);
    return card;
  }

  remove(card) {
    this.cards.delete(card);
  }

  /** A different window shape: another table and another view of it. */
  setLayout(layout, felt) {
    this.layout = layout;
    this.table = layout.table;
    this.gl.deleteTexture(this.feltTex);
    this.feltTex = this.texture(felt);
  }

  clear() {
    this.cards.clear();
    this.particles = [];
  }

  /* camera: frames the whole table at any window shape */
  resize(width, height, dpr) {
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    const aspect = width / height;
    const fovy = (30 * Math.PI) / 180;
    const { at, points } = this.layout;
    const elevation = (this.layout.elevation * Math.PI) / 180;
    const build = (dist) => {
      const eye = [0, Math.sin(elevation) * dist, at[2] + Math.cos(elevation) * dist];
      const view = M.lookAt(eye, at);
      const proj = M.perspective(fovy, aspect, 1, 120);
      return { eye, viewProj: M.mul(proj, view), proj };
    };
    let lo = 10;
    let hi = 90;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      const { viewProj } = build(mid);
      const fits = points.every((p) => {
        const [x, y] = M.point(viewProj, p);
        return Math.abs(x) <= 0.99 && y <= 0.99 && y >= -0.99;
      });
      if (fits) hi = mid;
      else lo = mid;
    }
    const cam = build(hi);
    // Share spare vertical room evenly above and below the table.
    const ys = points.map((p) => M.point(cam.viewProj, p)[1]);
    const shift = -(Math.max(...ys) + Math.min(...ys)) / 2;
    cam.proj[9] -= shift;
    cam.viewProj = M.mul(cam.proj, M.lookAt(cam.eye, at));
    this.eye = cam.eye;
    this.viewProj = cam.viewProj;
  }

  project(x, y, z) {
    const [nx, ny] = M.point(this.viewProj, [x, y, z]);
    return [((nx + 1) / 2) * this.width, ((1 - ny) / 2) * this.height];
  }

  // Screen quad of a card at a pose, for hit testing.
  quad(p) {
    const m = poseMatrix(p);
    return [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([u, v]) => {
      const w = M.point(m, [u * CARD_W, 0, v * CARD_H]);
      return this.project(w[0], w[1], w[2]);
    });
  }

  /* time */
  after(ms) {
    return new Promise((resolve) => this.timers.push({ due: this.now + ms, resolve }));
  }

  fly(card, goal, { dur = 420, delay = 0, arc = 0.8, ease = 'inOut', onStart, done } = {}) {
    card.goal = pose(goal);
    // A replaced flight still has someone waiting for it.
    const previous = card.flight?.done;
    return new Promise((resolve) => {
      card.flight = {
        start: this.now + delay,
        dur,
        arc,
        ease: EASES[ease],
        started: false,
        onStart,
        done: () => {
          previous?.();
          done?.();
          resolve();
        },
      };
    });
  }

  step(dt) {
    this.now += dt;
    for (const card of this.cards) card.update(this.now, dt);
    const blend = 1 - Math.exp(-dt / 180);
    for (let i = 0; i < 3; i++) this.colour[i] += (this.colourGoal[i] - this.colour[i]) * blend;
    this.colourAlpha += (this.colourAlphaGoal - this.colourAlpha) * blend;
    this.dirAlpha += (this.dirAlphaGoal - this.dirAlpha) * blend;
    this.dirShown += (this.dir - this.dirShown) * blend;
    this.burst = Math.min(1, this.burst + dt / 700);
    this.matBlend = Math.min(1, this.matBlend + dt / 320);
    this.spinBoost *= Math.exp(-dt / 320);
    this.phase -= this.dir * (dt / 1000) * (0.09 + this.spinBoost);
    const s = dt / 1000;
    for (const p of this.particles) {
      p.life -= s;
      p.vy -= p.gravity * s;
      p.vx *= Math.exp(-s * p.drag);
      p.vz *= Math.exp(-s * p.drag);
      p.vy *= Math.exp(-s * p.drag);
      p.x += p.vx * s;
      p.y += p.vy * s;
      p.z += p.vz * s;
      p.a += p.wa * s;
      p.b += p.wb * s;
      if (p.y < 0.02) {
        p.y = 0.02;
        p.vy = 0;
        p.vx *= 0.8;
        p.vz *= 0.8;
        p.wa = 0;
        p.a = 0;
        p.wb *= 0.8;
      }
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    const due = this.timers.filter((t) => t.due <= this.now);
    if (due.length) {
      this.timers = this.timers.filter((t) => t.due > this.now);
      due.forEach((t) => t.resolve());
    }
  }

  setColour(rgb, burst, mat) {
    this.colourGoal = [...rgb];
    if (mat !== this.mat) {
      this.matPrev = this.mat;
      this.mat = mat;
      // Nothing to cross-fade from while the mat is not on the table yet.
      this.matBlend = this.colourAlpha < 0.05 ? 1 : 0;
    }
    this.colourAlphaGoal = 1;
    if (burst) this.burst = 0;
  }

  confetti(x, z, colours, count) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = 1 + Math.random() * 4.2;
      this.particles.push({
        x, y: 0.6, z,
        vx: Math.cos(a) * v, vy: 3.5 + Math.random() * 6, vz: Math.sin(a) * v * 0.7,
        a: Math.random() * 6, b: Math.random() * 6, wa: (Math.random() - 0.5) * 16, wb: (Math.random() - 0.5) * 12,
        gravity: 9, drag: 1.1, life: 2.6 + Math.random() * 1.4,
        colour: colours[i % colours.length], w: 0.07 + Math.random() * 0.045, h: 0.14 + Math.random() * 0.06, cross: i % 3 !== 0,
      });
    }
  }

  get busy() {
    for (const c of this.cards) if (c.flight) return true;
    return false;
  }

  /* drawing */
  render() {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.03, 0.025, 0.035, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    let p = this.tableProgram;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.quadVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.feltTex);
    gl.uniformMatrix4fv(p.u.uViewProj, false, this.viewProj);
    gl.uniform3fv(p.u.uEye, this.eye);
    gl.uniform3fv(p.u.uLamp, LAMP);
    gl.uniform2fv(p.u.uFeltHalf, this.feltHalf);
    gl.uniform2fv(p.u.uCentre, this.table.centre);
    gl.uniform2fv(p.u.uHalf, this.table.half);
    gl.uniform1f(p.u.uCorner, this.table.corner);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.drawMarks();

    const all = [...this.cards].sort((a, b) => a.order - b.order);
    const still = all.filter((c) => !c.flight?.started);
    const flying = all.filter((c) => c.flight?.started);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    for (const c of still) if (c.shadow) this.drawShadow(c, 0.003);
    for (const c of still) this.drawCard(c);
    for (const c of flying) {
      if (!c.shadow) continue;
      this.drawShadow(c, 0.003);
      // And onto whatever pile it is passing over.
      // Fades out as the card settles, so nothing pops when it lands.
      const under = this.surfaceUnder?.(c.pose.x, c.pose.z) ?? 0;
      const gap = c.pose.y - under;
      if (under > 0.02 && gap > 0) this.drawShadow(c, under + 0.004, Math.min(1, gap / 0.7) * 0.7);
    }
    for (const c of flying) this.drawCard(c);
    this.drawParticles();
    gl.depthMask(true);
  }

  drawMarks() {
    const gl = this.gl;
    const p = this.markProgram;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.quadVao);
    gl.uniformMatrix4fv(p.u.uViewProj, false, this.viewProj);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.matTex);
    gl.uniform1i(p.u.uMats, 0);
    if (this.dirAlpha > 0.005) {
      const [rx, rz] = this.arrows;
      gl.uniform2fv(p.u.uCentre, this.markCentre);
      gl.uniform1i(p.u.uMode, 1);
      gl.uniform2f(p.u.uSize, rx + 0.85, rz + 0.95);
      gl.uniform2f(p.u.uRadii, rx, rz);
      gl.uniform3f(p.u.uColor, 0.93, 0.8, 0.52);
      gl.uniform1f(p.u.uAlpha, this.dirAlpha * (0.5 + Math.min(0.4, this.spinBoost * 0.3)));
      gl.uniform1f(p.u.uPhase, this.phase);
      gl.uniform1f(p.u.uDir, this.dirShown >= 0 ? 1 : -1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    if (this.colourAlpha > 0.005) {
      gl.uniform2fv(p.u.uCentre, this.matAt);
      gl.uniform1i(p.u.uMode, 2);
      gl.uniform2f(p.u.uSize, this.matSize, this.matSize);
      // The old colour's mat stays underneath while the new one comes in.
      for (const [cell, alpha] of [[this.matPrev, 1 - this.matBlend], [this.mat, this.matBlend]]) {
        if (alpha < 0.005) continue;
        gl.uniform1f(p.u.uCell, cell);
        gl.uniform1f(p.u.uAlpha, this.colourAlpha * alpha);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      if (this.burst < 1) {
        const r = this.matSize * 0.85;
        gl.uniform1i(p.u.uMode, 0);
        gl.uniform2f(p.u.uSize, r * 2.6, r * 2.6);
        gl.uniform2f(p.u.uRadii, r, r);
        gl.uniform3fv(p.u.uColor, this.colour);
        gl.uniform1f(p.u.uAlpha, this.colourAlpha);
        gl.uniform1f(p.u.uBurst, this.burst);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }
  }

  soft(model, halfW, halfH, blur, radius, rgba) {
    const gl = this.gl;
    const p = this.softProgram;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.quadVao);
    gl.uniformMatrix4fv(p.u.uViewProj, false, this.viewProj);
    gl.uniformMatrix4fv(p.u.uModel, false, model);
    gl.uniform2f(p.u.uHalf, halfW, halfH);
    gl.uniform1f(p.u.uBlur, blur);
    gl.uniform1f(p.u.uRadius, radius);
    gl.uniform4fv(p.u.uColor, rgba);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // Throws the card's outline along the lamp's rays onto a horizontal surface.
  drawShadow(card, level, strength = 1) {
    const m = card.matrix();
    const centre = [m[12], m[13], m[14]];
    const height = Math.max(0, centre[1] - level);
    const cast = (v) => {
      const t = (LAMP[1] - level) / Math.max(1, LAMP[1] - v[1]);
      return [LAMP[0] + (v[0] - LAMP[0]) * t, LAMP[2] + (v[2] - LAMP[2]) * t];
    };
    const o = cast(centre);
    const ax = cast([centre[0] + m[0], centre[1] + m[1], centre[2] + m[2]]);
    const az = cast([centre[0] + m[8], centre[1] + m[9], centre[2] + m[10]]);
    const model = M.identity();
    model[0] = ax[0] - o[0];
    model[2] = ax[1] - o[1];
    model[8] = az[0] - o[0];
    model[10] = az[1] - o[1];
    model[12] = o[0];
    model[13] = level;
    model[14] = o[1];
    const blur = 0.035 + height * 0.2;
    const alpha = (0.46 * strength) / (1 + height * 0.75);
    this.soft(model, CARD_W / 2, CARD_H / 2, blur, RADIUS + blur * 0.4, [0, 0.015, 0.01, alpha]);
  }

  drawCard(card) {
    const gl = this.gl;
    const model = card.matrix();
    if (card.contact > 0) {
      // Soft edge falling on the card underneath.
      const under = M.mul(model, M.translate(-0.045 * card.contact, -0.006, 0.018));
      this.soft(under, CARD_W / 2, CARD_H / 2, 0.07, RADIUS, [0, 0, 0, 0.34]);
    }
    if (card.glow > 0.01) {
      const halo = M.mul(model, M.translate(0, -0.004, 0));
      gl.blendFunc(gl.ONE, gl.ONE);
      this.soft(halo, CARD_W / 2, CARD_H / 2, 0.11, RADIUS, [1, 0.72, 0.25, card.glow * 0.3]);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    const p = this.cardProgram;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.cardVao);
    gl.depthMask(true);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.uniformMatrix4fv(p.u.uViewProj, false, this.viewProj);
    gl.uniformMatrix4fv(p.u.uModel, false, model);
    gl.uniform3fv(p.u.uEye, this.eye);
    gl.uniform3fv(p.u.uLamp, LAMP);
    gl.uniform4fv(p.u.uFront, this.cells[card.face] ?? this.cells.BACK);
    gl.uniform4fv(p.u.uBack, this.cells.BACK);
    gl.uniform1f(p.u.uGlow, card.glow);
    gl.uniform1f(p.u.uDim, card.dim);
    gl.drawArrays(gl.TRIANGLES, 0, this.cardCount);
    gl.depthMask(false);
  }

  drawParticles() {
    for (const q of this.particles) {
      let m = M.translate(q.x, q.y, q.z);
      m = M.mul(m, M.mul(M.rotY(q.b), M.rotX(q.a)));
      const fade = Math.min(1, q.life / 0.6);
      const shade = 0.75 + 0.25 * Math.abs(Math.cos(q.a));
      const [r, g, b] = q.colour;
      const paint = [r * shade, g * shade, b * shade, fade];
      // Cross stitches and small rhombi, like the rest of the table.
      if (q.cross) {
        for (const turn of [0.785, -0.785]) this.soft(M.mul(m, M.rotY(turn)), q.w * 0.3, q.h, 0.006, q.w * 0.3, paint);
      } else {
        this.soft(M.mul(m, M.rotY(0.785)), q.w, q.w, 0.006, 0.008, paint);
      }
    }
  }
}
