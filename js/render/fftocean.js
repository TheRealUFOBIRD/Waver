// GPU FFT ocean (Tessendorf) with 3 cascades.
//
// ============================== PUBLIC API ==============================
//   import { FFTOcean } from './render/fftocean.js';
//   const fft = new FFTOcean(renderer, { size: 256, cascades: [250, 37, 6] });
//   fft.update(dt, { wind, windAngle, scale, choppiness });   // once per frame, before rendering the ocean
//   fft.time                         seconds simulated
//   fft.cascades[i] = { L, displacement, derivatives, kLo, kHi }
//       displacement : RGBA HalfFloat, Repeat, Linear (mipmapped only with opts.mipmapDisplacement:true -
//                      it is meant for vertex-shader fetch at LOD 0; costs ~0.1 ms). rgb = (dx, dy, dz) meters at world uv = xz / L
//                      (dx, dz already multiplied by choppiness). a = 1.
//       derivatives  : RGBA HalfFloat, Repeat, mipmapped. r,g = dh/dx, dh/dz (corrected for horizontal
//                      displacement), b = foam 0..1 (Jacobian, temporal persistence), a = Jacobian det.
//       Texture objects are STABLE (never swapped) - safe to store in your own uniforms.
//   fft.heightAt(x, z)               CPU height (m) of the displaced surface (cascades 0..cpuCascades-1, default 2),
//                                    from async GPU probe windows around fft.focus (auto = mean of last frame's
//                                    queries): near 128^2 @ 0.4 m, far 128^2 @ 4 m (~510 m); 0 outside / before first readback.
//   fft.slopeAt(x, z, out)           out.x = dh/dx, out.y = dh/dz, out.foam (same source)
//   fft.cpuReady                     true once the first readback arrived
//   fft.bindUniforms(uniforms)       adds uFFTDisp0..2, uFFTDer0..2 (sampler2D), uFFTL (vec3 patch lengths)
//   fft.bind(material)               = bindUniforms(material.uniforms)
//   fft.dispose()
//   FFTOcean.GLSL                    paste into vertex/fragment shader (after precision), provides:
//       vec3 fftDisplace(vec2 xz)                 sum of cascade displacements (meters)
//       vec3 fftDisplaceW(vec2 xz, vec3 w)        per-cascade weights (use to fade small cascades w/ distance)
//       vec4 fftDerivs(vec2 xz)                   xy = summed slopes (dh/dx, dh/dz), z = foam 0..1, w = min Jacobian
//       vec4 fftDerivsW(vec2 xz, vec3 w)
//       vec3 fftNormal(vec2 xz)                   normalize(vec3(-sx, 1, -sz))
//   xz is the world XZ position of the UNDISPLACED grid vertex (vertex shader) or of the surface point
//   (fragment shader - small error, standard practice).
// =======================================================================

import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const G = 9.81;
const TIME_PERIOD = 600;            // s, omega quantised to multiples of 2pi/T -> exact periodic phase, no float drift
const TAU = Math.PI * 2;

// ---------------------------------------------------------------- shaders
const HDR = /* glsl */`
precision highp float; precision highp int; precision highp sampler2D;
#define PI 3.14159265358979
#define G 9.81
`;
const VERT = /* glsl */`
precision highp float;
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const SPECTRUM_FRAG = HDR + /* glsl */`
uniform int uN;
uniform vec4 uL, uKLo, uKHi;
uniform uint uSeed;
uniform float uWindAngle, uWp, uWindGamma, uWindNorm, uSp;
uniform float uSwellAngle, uSwp, uSwellGamma, uSwellNorm, uSwellS;
uniform float uDepth, uCut;
out vec4 oColor;

uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec2 gauss2(ivec2 id, int c) {
  uvec3 h = pcg3d(uvec3(uint(id.x), uint(id.y), uint(c) * 7919u + uSeed));
  vec2 u = (vec2(h.xy >> 8u) + 0.5) / 16777216.0;
  float r = sqrt(-2.0 * log(u.x));
  return r * vec2(cos(2.0 * PI * u.y), sin(2.0 * PI * u.y));
}
float lgam(float x) { return (x - 0.5) * log(x) - x + 0.9189385 + 1.0 / (12.0 * x) - 1.0 / (360.0 * x * x * x); }
float spreadQ(float s) { return exp((2.0 * s - 1.0) * 0.6931472 - 1.1447299 + 2.0 * lgam(s + 1.0) - lgam(2.0 * s + 1.0)); }
float wrapA(float a) { return a - 2.0 * PI * floor((a + PI) / (2.0 * PI)); }
float jonswap(float w, float wp, float gamma) {
  float sig = w <= wp ? 0.07 : 0.09;
  float d = (w - wp) / (sig * wp);
  float q = wp / w; q *= q;
  return G * G / pow(w, 5.0) * exp(-1.25 * q * q) * pow(gamma, exp(-0.5 * d * d));
}
float specK(vec2 k) {
  float km = length(k);
  float th = tanh(min(km * uDepth, 20.0));
  float w = sqrt(G * km * th);
  float dwdk = G * (th + km * uDepth * (1.0 - th * th)) / (2.0 * w);
  float ang = atan(k.y, k.x);
  float r = w / uWp;
  float s = r < 1.0 ? uSp * pow(r, 5.0) : uSp * pow(r, -2.5);
  s = clamp(s, 0.6, 30.0);
  float Dw = spreadQ(s) * pow(abs(cos(0.5 * wrapA(ang - uWindAngle))), 2.0 * s);
  float Ds = spreadQ(uSwellS) * pow(abs(cos(0.5 * wrapA(ang - uSwellAngle))), 2.0 * uSwellS);
  float S = uWindNorm * jonswap(w, uWp, uWindGamma) * Dw + uSwellNorm * jonswap(w, uSwp, uSwellGamma) * Ds;
  return S * dwdk / km * exp(-km * km * uCut * uCut);
}
void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  int c = fc.y / uN;
  ivec2 id = ivec2(fc.x, fc.y - c * uN);
  float L = uL[c], dk = 2.0 * PI / L;
  vec2 n = vec2(id.x < uN / 2 ? id.x : id.x - uN, id.y < uN / 2 ? id.y : id.y - uN);
  vec2 k = n * dk;
  float km = length(k);
  vec4 o = vec4(0.0);
  if (km > 1e-6 && km >= uKLo[c] && km < uKHi[c]) {
    ivec2 idm = ivec2((uN - id.x) % uN, (uN - id.y) % uN);
    vec2 g = gauss2(id, c), gm = gauss2(idm, c);
    // few coarse low-k bins dominate the energy: random phase only (no Rayleigh amplitude) -> stable Hs
    if (c == 0 && max(abs(n.x), abs(n.y)) <= 12.0) { g = normalize(g + 1e-9) * 1.4142136; gm = normalize(gm + 1e-9) * 1.4142136; }
    vec2 h0 = g * sqrt(specK(k) * dk * dk * 0.25);      // xi=(g1+ig2)/sqrt2, <|h0|^2> = S dk^2 / 2
    vec2 hm = gm * sqrt(specK(-k) * dk * dk * 0.25);
    o = vec4(h0, hm.x, -hm.y);                                       // h0(k), conj(h0(-k))
  }
  oColor = o;
}
`;

const EVOLVE_FRAG = HDR + /* glsl */`
uniform sampler2D uSpec;
uniform int uN;
uniform vec4 uL;
uniform float uTimeFrac, uW0, uAmp, uDepth;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
vec2 mulI(vec2 a) { return vec2(-a.y, a.x); }
void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  int c = fc.y / uN;
  ivec2 id = ivec2(fc.x, fc.y - c * uN);
  vec2 n = vec2(id.x < uN / 2 ? id.x : id.x - uN, id.y < uN / 2 ? id.y : id.y - uN);
  vec2 k = n * (2.0 * PI / uL[c]);
  float km = length(k);
  if (km < 1e-6) { o0 = vec4(0.0); o1 = vec4(0.0); return; }
  float w = sqrt(G * km * tanh(min(km * uDepth, 20.0)));
  float ph = 2.0 * PI * fract(floor(w / uW0) * uTimeFrac);
  vec2 e = vec2(cos(ph), sin(ph));
  vec4 s = texelFetch(uSpec, fc, 0) * uAmp;
  vec2 h = cmul(s.xy, vec2(e.x, -e.y)) + cmul(s.zw, e);  // h0 e^{-iwt} + conj(h0(-k)) e^{iwt}
  vec2 ih = mulI(h);
  vec2 kn = k / km;
  vec2 Dx = ih * kn.x, Dz = ih * kn.y;
  vec2 dYdx = ih * k.x, dYdz = ih * k.y;
  vec2 dXdx = -h * (k.x * kn.x), dZdz = -h * (k.y * kn.y), dXdz = -h * (k.x * kn.y);
  // pack pairs of real fields A + iB
  o0 = vec4(h + mulI(Dx), Dz + mulI(dYdx));
  o1 = vec4(dYdz + mulI(dXdx), dZdz + mulI(dXdz));
}
`;

// Stockham radix-2 inverse FFT stage (natural order in/out, no normalisation)
const FFT_FRAG = HDR + /* glsl */`
uniform sampler2D uIn0, uIn1;
uniform int uN, uP, uDir;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  int o = uDir == 0 ? fc.x : fc.y % uN;
  int k = o & (uP - 1);
  bool hi = (o & uP) != 0;
  int o0i = hi ? o - uP : o;
  int j = ((o0i - k) >> 1) + k;
  ivec2 pa, pb;
  if (uDir == 0) { pa = ivec2(j, fc.y); pb = ivec2(j + uN / 2, fc.y); }
  else { int base = fc.y - o; pa = ivec2(fc.x, base + j); pb = ivec2(fc.x, base + j + uN / 2); }
  float ang = PI * float(k) / float(uP);
  vec2 w = vec2(cos(ang), sin(ang));
  if (hi) w = -w;
  vec4 a0 = texelFetch(uIn0, pa, 0), b0 = texelFetch(uIn0, pb, 0);
  vec4 a1 = texelFetch(uIn1, pa, 0), b1 = texelFetch(uIn1, pb, 0);
  o0 = vec4(a0.xy + cmul(w, b0.xy), a0.zw + cmul(w, b0.zw));
  o1 = vec4(a1.xy + cmul(w, b1.xy), a1.zw + cmul(w, b1.zw));
}
`;

const ASSEMBLE_FRAG = HDR + /* glsl */`
uniform sampler2D uIn0, uIn1, uFoamPrev;
uniform int uN, uC;
uniform float uLambda, uDt, uFoamDecay, uFoamBias, uFoamGain;
layout(location = 0) out vec4 oDisp;
layout(location = 1) out vec4 oDer;
void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  ivec2 p = ivec2(fc.x, fc.y + uC * uN);
  vec4 a = texelFetch(uIn0, p, 0), b = texelFetch(uIn1, p, 0);
  float Dy = a.x, Dx = a.y, Dz = a.z, dYdx = a.w;
  float dYdz = b.x, dXdx = b.y, dZdz = b.z, dXdz = b.w;
  float jxx = 1.0 + uLambda * dXdx, jzz = 1.0 + uLambda * dZdz, jxz = uLambda * dXdz;
  float J = jxx * jzz - jxz * jxz;
  float inj = clamp((uFoamBias - J) * uFoamGain, 0.0, 1.0);
  float prev = texelFetch(uFoamPrev, fc, 0).r;
  float foam = clamp(max(prev * exp(-uDt * uFoamDecay), inj) + inj * uDt * 0.5, 0.0, 1.0);
  oDisp = vec4(uLambda * Dx, Dy, uLambda * Dz, 1.0);
  oDer = vec4(dYdx / max(jxx, 0.25), dYdz / max(jzz, 0.25), foam, J);
}
`;

const FOAMCOPY_FRAG = HDR + /* glsl */`
uniform sampler2D uSrc;
out vec4 oColor;
void main() { oColor = vec4(texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0).b, 0.0, 0.0, 1.0); }
`;

// world-aligned probe window: invert horizontal displacement on the GPU -> height of the displaced surface
const PROBE_FRAG = HDR + /* glsl */`
uniform sampler2D uD0, uD1, uD2, uR0, uR1, uR2;
uniform vec3 uL, uW;
uniform vec2 uOrigin;
uniform float uSpacing;
out vec4 oColor;
vec3 disp(vec2 p) {
  return textureLod(uD0, p / uL.x, 0.0).rgb * uW.x + textureLod(uD1, p / uL.y, 0.0).rgb * uW.y + textureLod(uD2, p / uL.z, 0.0).rgb * uW.z;
}
void main() {
  vec2 q = uOrigin + floor(gl_FragCoord.xy) * uSpacing;
  vec2 p = q;
  for (int i = 0; i < 4; i++) p = q - disp(p).xz;
  float h = disp(p).y;
  vec4 a = textureLod(uR0, p / uL.x, 0.0), b = textureLod(uR1, p / uL.y, 0.0), c = textureLod(uR2, p / uL.z, 0.0);
  vec2 s = a.xy * uW.x + b.xy * uW.y + c.xy * uW.z;
  oColor = vec4(h, s, clamp(a.z + b.z * uW.y, 0.0, 1.0));
}
`;

const DEBUG_FRAG = HDR + /* glsl */`
uniform sampler2D uTex; uniform vec4 uScale; uniform vec4 uBias;
out vec4 oColor;
void main() { vec2 uv = gl_FragCoord.xy / vec2(textureSize(uTex, 0)); oColor = texture(uTex, uv) * uScale + uBias; }
`;

// ---------------------------------------------------------------- CPU spectrum replica (normalisation)
function lgam(x) { return (x - 0.5) * Math.log(x) - x + 0.9189385 + 1 / (12 * x) - 1 / (360 * x * x * x); }
function spreadQ(s) { return Math.exp((2 * s - 1) * 0.6931472 - 1.1447299 + 2 * lgam(s + 1) - lgam(2 * s + 1)); }
function wrapA(a) { return a - TAU * Math.floor((a + Math.PI) / TAU); }
function jonswap(w, wp, gamma) {
  const sig = w <= wp ? 0.07 : 0.09, d = (w - wp) / (sig * wp);
  let q = wp / w; q *= q;
  return G * G / Math.pow(w, 5) * Math.exp(-1.25 * q * q) * Math.pow(gamma, Math.exp(-0.5 * d * d));
}
function omega(k, depth) { return Math.sqrt(G * k * Math.tanh(Math.min(k * depth, 20))); }

let HALF_TABLE = null;
function halfTable() {
  if (HALF_TABLE) return HALF_TABLE;
  const t = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
    t[h] = e === 0 ? s * Math.pow(2, -14) * (m / 1024) : e === 31 ? (m ? NaN : s * Infinity) : s * Math.pow(2, e - 15) * (1 + m / 1024);
  }
  return (HALF_TABLE = t);
}

// ---------------------------------------------------------------- class
import { FFTCpu } from './fftcpu.js';

export class FFTOcean {
  constructor(renderer, opts = {}) {
    this.renderer = renderer;
    const N = this.size = opts.size || 256;
    if ((N & (N - 1)) !== 0) throw new Error('FFTOcean: size must be a power of two');
    const Ls = (opts.cascades || [250, 37, 6]).slice(0, 4);
    const C = this.cascadeCount = Ls.length;
    this.depth = opts.depth ?? 500;
    this.fetch = opts.fetch ?? 150000;          // m, wind fetch for JONSWAP peak
    this.swellOffset = opts.swellOffset ?? 0.45; // rad, swell direction relative to wind
    this.swellAmount = opts.swellAmount ?? 1;    // multiplier on the swell share
    this.seed = opts.seed ?? 1337;
    this.cutoff = opts.cutoff ?? 0.008;          // m, capillary damping length
    this.foamDecay = opts.foamDecay ?? 1.1;     // 1/s
    this.foamGain = opts.foamGain ?? 1.0;
    this.foamBias = null;                        // null = derived from wind
    this.cpuCascades = Math.min(C, opts.cpuCascades ?? 2);
    this.time = 0;
    this.supported = true;

    const gl = this.gl = renderer.getContext();
    const ext = renderer.extensions;
    const isGL2 = renderer.capabilities.isWebGL2;
    const hasFloat = isGL2 && ext.has('EXT_color_buffer_float');
    const hasHalf = hasFloat || ext.has('EXT_color_buffer_half_float');
    if (!isGL2 || !hasHalf) { this.supported = false; console.warn('FFTOcean: float render targets unavailable'); }
    const simType = hasFloat && opts.precision !== 'half' ? THREE.FloatType : THREE.HalfFloatType;

    // band split: cascade i covers [kLo_i, kHi_i)
    this.cascades = [];
    for (let i = 0; i < C; i++) {
      this.cascades.push({ L: Ls[i], kLo: 0, kHi: Infinity, displacement: null, derivatives: null });
    }
    for (let i = 0; i < C - 1; i++) {
      const b = (TAU / Ls[i + 1]) * 6.0;   // next cascade resolves >= 6 cycles per patch
      this.cascades[i].kHi = b; this.cascades[i + 1].kLo = b;
    }
    this.kMax = Math.PI * N / Ls[C - 1] * Math.SQRT2;

    const simOpts = { type: simType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false };
    this._spec = new THREE.WebGLRenderTarget(N, N * C, simOpts);
    this._pp = [new THREE.WebGLMultipleRenderTargets(N, N * C, 2, simOpts), new THREE.WebGLMultipleRenderTargets(N, N * C, 2, simOpts)];
    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const outOpts = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: aniso, depthBuffer: false, stencilBuffer: false };
    this._out = []; this._foam = [];
    for (let i = 0; i < C; i++) {
      const mrt = new THREE.WebGLMultipleRenderTargets(N, N, 2, outOpts);
      for (const t of mrt.texture) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = aniso; t.type = THREE.HalfFloatType; }
      if (!opts.mipmapDisplacement) { mrt.texture[0].generateMipmaps = false; mrt.texture[0].minFilter = THREE.LinearFilter; }
      mrt.texture[0].name = `fftDisp${i}`; mrt.texture[1].name = `fftDer${i}`;
      this._out.push(mrt);
      this.cascades[i].displacement = mrt.texture[0];
      this.cascades[i].derivatives = mrt.texture[1];
      this._foam.push([0, 1].map(() => new THREE.WebGLRenderTarget(N, N, { type: THREE.HalfFloatType, format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false })));
    }
    this._foamIdx = 0;

    const mk = (frag, uniforms) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false });
    const v4 = (a, f = 0) => new THREE.Vector4(a[0] ?? f, a[1] ?? f, a[2] ?? f, a[3] ?? f);
    this._mSpec = mk(SPECTRUM_FRAG, {
      uN: { value: N }, uL: { value: v4(Ls, 1) },
      uKLo: { value: v4(this.cascades.map(c => c.kLo)) }, uKHi: { value: v4(this.cascades.map(c => Math.min(c.kHi, 1e9))) },
      uSeed: { value: this.seed >>> 0 },
      uWindAngle: { value: 0 }, uWp: { value: 1 }, uWindGamma: { value: 3.3 }, uWindNorm: { value: 0 }, uSp: { value: 10 },
      uSwellAngle: { value: 0 }, uSwp: { value: 1 }, uSwellGamma: { value: 6 }, uSwellNorm: { value: 0 }, uSwellS: { value: 24 },
      uDepth: { value: this.depth }, uCut: { value: this.cutoff },
    });
    this._mEvolve = mk(EVOLVE_FRAG, { uSpec: { value: this._spec.texture }, uN: { value: N }, uL: { value: v4(Ls, 1) },
      uTimeFrac: { value: 0 }, uW0: { value: TAU / TIME_PERIOD }, uAmp: { value: 1 }, uDepth: { value: this.depth } });
    this._mFFT = mk(FFT_FRAG, { uIn0: { value: null }, uIn1: { value: null }, uN: { value: N }, uP: { value: 1 }, uDir: { value: 0 } });
    this._mAsm = mk(ASSEMBLE_FRAG, { uIn0: { value: null }, uIn1: { value: null }, uFoamPrev: { value: null }, uN: { value: N }, uC: { value: 0 },
      uLambda: { value: 1.3 }, uDt: { value: 0 }, uFoamDecay: { value: this.foamDecay }, uFoamBias: { value: 0.5 }, uFoamGain: { value: this.foamGain } });
    this._mCopy = mk(FOAMCOPY_FRAG, { uSrc: { value: null } });
    this._quad = new FullScreenQuad(null);
    this._specKey = null;
    this._lastSpecTime = -1e9;
    this._wind = 6; this._windAngle = 0;

    this._bound = [];
    this._initReadback(opts);
    // CPU height queries come from a replica of the dominant modes (GPU readbacks stall in some browsers)
    this.cpu = new FFTCpu(this, { maxModes: opts.cpuModes ?? 500 });
    this._cpuBuilt = false; this._cpuRebuildT = -1e9;
  }

  // ------------------------------------------------------------ spectrum parameters
  _spectrumParams(wind, windAngle) {
    const U = Math.max(0.5, wind), L0 = this.cascades[0].L;
    const wpMin = Math.sqrt(G * TAU / (0.7 * L0));
    const wp = Math.max(wpMin, 22 * Math.cbrt(G * G / (U * this.fetch)));
    const sp = 11.5 * Math.pow(wp * U / G, -2.5);
    const lamS = Math.min(0.6 * L0, 80 + 60 * Math.min(1, U / 25));
    const swp = Math.sqrt(G * TAU / lamS);
    const Hs = 0.41 * Math.pow(U, 0.43);                      // at scale 1 (weather scale multiplies)
    const sf = Math.min(0.95, (0.65 - 0.35 * Math.min(1, Math.max(0, (U - 3) / 15))) * this.swellAmount);
    const HsSwell = Hs * sf, HsWind = Hs * Math.sqrt(1 - sf * sf);
    const p = { U, wp, sp, swp, windGamma: 3.3, swellGamma: 6, swellS: 24, windAngle, swellAngle: windAngle + this.swellOffset };
    const m0w = this._m0(p, 0), m0s = this._m0(p, 1);
    p.windNorm = m0w > 0 ? (HsWind / 4) ** 2 / m0w : 0;
    p.swellNorm = m0s > 0 ? (HsSwell / 4) ** 2 / m0s : 0;
    p.Hs = Hs;
    return p;
  }
  // variance of one spectral component (alpha = 1): exact discrete sum over the coarse low-k bins of cascade 0
  // + continuous integral for the rest (directional spreading integrates to 1)
  _m0(p, which) {
    const depth = this.depth, c0 = this.cascades[0], dk = TAU / c0.L;
    const R = 8, kSplit = Math.min((R + 0.5) * dk, c0.kHi);
    const wp = which ? p.swp : p.wp, gam = which ? p.swellGamma : p.windGamma, ang0 = which ? p.swellAngle : p.windAngle;
    const cut = this.cutoff;
    let sum = 0;
    for (let nz = -R; nz <= R; nz++) for (let nx = -R; nx <= R; nx++) {
      const kx = nx * dk, kz = nz * dk, km = Math.hypot(kx, kz);
      if (km < 1e-6 || km >= kSplit) continue;
      const th = Math.tanh(Math.min(km * depth, 20)), w = Math.sqrt(G * km * th);
      const dwdk = G * (th + km * depth * (1 - th * th)) / (2 * w);
      let s;
      if (which) s = p.swellS;
      else { const r = w / p.wp; s = Math.min(30, Math.max(0.6, r < 1 ? p.sp * r ** 5 : p.sp * r ** -2.5)); }
      const D = spreadQ(s) * Math.pow(Math.abs(Math.cos(0.5 * wrapA(Math.atan2(kz, kx) - ang0))), 2 * s);
      sum += jonswap(w, wp, gam) * D * dwdk / km * Math.exp(-km * km * cut * cut) * dk * dk;
    }
    // continuous part, integrate in log k
    const k1 = kSplit, k2 = this.kMax, steps = 256, lr = Math.log(k2 / k1) / steps;
    for (let i = 0; i < steps; i++) {
      const km = k1 * Math.exp((i + 0.5) * lr), dkk = km * lr;
      const th = Math.tanh(Math.min(km * depth, 20)), w = Math.sqrt(G * km * th);
      const dwdk = G * (th + km * depth * (1 - th * th)) / (2 * w);
      sum += jonswap(w, wp, gam) * dwdk * Math.exp(-km * km * cut * cut) * dkk;
    }
    return sum;
  }

  // ------------------------------------------------------------ update
  update(dt, { wind = 6, windAngle = 0, scale = 1, choppiness = 1.3 } = {}) {
    this.time += dt;
    if (!this.supported) return;
    const r = this.renderer, N = this.size, C = this.cascadeCount;
    const prevRT = r.getRenderTarget(), prevAuto = r.autoClear, prevXR = r.xr.enabled;
    r.autoClear = false; r.xr.enabled = false;

    // spectrum (only when wind changed; throttled while it drifts)
    const changed = this._specKey === null || Math.abs(wind - this._wind) > 0.02 || Math.abs(wrapA(windAngle - this._windAngle)) > 0.002;
    const big = this._specKey === null || Math.abs(wind - this._wind) > 1.0 || Math.abs(wrapA(windAngle - this._windAngle)) > 0.1;
    if (changed && (big || this.time - this._lastSpecTime > 0.2)) {
      const p = this._params = this._spectrumParams(wind, windAngle);
      const u = this._mSpec.uniforms;
      u.uWindAngle.value = p.windAngle; u.uWp.value = p.wp; u.uWindGamma.value = p.windGamma; u.uWindNorm.value = p.windNorm; u.uSp.value = p.sp;
      u.uSwellAngle.value = p.swellAngle; u.uSwp.value = p.swp; u.uSwellGamma.value = p.swellGamma; u.uSwellNorm.value = p.swellNorm; u.uSwellS.value = p.swellS;
      u.uDepth.value = this.depth; u.uCut.value = this.cutoff; u.uSeed.value = this.seed >>> 0;
      this._pass(this._mSpec, this._spec);
      this._wind = wind; this._windAngle = windAngle; this._specKey = 1; this._lastSpecTime = this.time;
      // CPU replica: immediately on big changes, otherwise at most once per second while the wind drifts
      if (big || this.time - this._cpuRebuildT > 1.0) { this.cpu.rebuild(p); this._cpuBuilt = true; this._cpuRebuildT = this.time; }
    }

    // time evolution -> pp[0]
    const ue = this._mEvolve.uniforms;
    ue.uTimeFrac.value = (this.time % TIME_PERIOD) / TIME_PERIOD;
    ue.uAmp.value = scale;
    if (this._cpuBuilt) this.cpu.evolve(ue.uTimeFrac.value, ue.uW0.value, scale, choppiness);
    ue.uDepth.value = this.depth;
    this._pass(this._mEvolve, this._pp[0]);

    // iFFT: log2N horizontal + log2N vertical Stockham stages
    let src = 0;
    const uf = this._mFFT.uniforms, stages = Math.log2(N);
    for (let dir = 0; dir < 2; dir++) {
      uf.uDir.value = dir;
      for (let s = 0; s < stages; s++) {
        uf.uP.value = 1 << s;
        uf.uIn0.value = this._pp[src].texture[0]; uf.uIn1.value = this._pp[src].texture[1];
        this._pass(this._mFFT, this._pp[1 - src]);
        src = 1 - src;
      }
    }

    // assemble per cascade + foam history
    const ua = this._mAsm.uniforms, fi = this._foamIdx;
    ua.uIn0.value = this._pp[src].texture[0]; ua.uIn1.value = this._pp[src].texture[1];
    ua.uLambda.value = choppiness; ua.uDt.value = Math.min(dt, 0.1);
    ua.uFoamDecay.value = this.foamDecay; ua.uFoamGain.value = this.foamGain;
    ua.uFoamBias.value = this.foamBias ?? Math.min(0.62, Math.max(0.3, 0.3 + wind * 0.012));
    for (let c = 0; c < C; c++) {
      ua.uC.value = c; ua.uFoamPrev.value = this._foam[c][fi].texture;
      this._pass(this._mAsm, this._out[c]);
      this._mCopy.uniforms.uSrc.value = this._out[c].texture[1];
      this._pass(this._mCopy, this._foam[c][1 - fi]);
    }
    this._foamIdx = 1 - fi;

    // async CPU readback (probe windows around the focus)
    // readbacks are issued every 3rd frame and consumed >= 2 frames later (no GPU stalls / micro-stutter)
    this._frameNo = (this._frameNo || 0) + 1;   // (GPU readback path disabled: see FFTCpu)

    r.setRenderTarget(prevRT); r.autoClear = prevAuto; r.xr.enabled = prevXR;
  }

  _pass(mat, target) {
    mat.uniformsNeedUpdate = true;
    this._quad.material = mat;
    this.renderer.setRenderTarget(target);
    this._quad.render(this.renderer);
  }

  // ------------------------------------------------------------ readback
  // CPU heights come from small world-aligned "probe" windows rendered on the GPU: for each grid node q the
  // displacement inversion p = q - D(p) is done in the shader, output (h, dh/dx, dh/dz, foam). Two windows:
  // near (128^2 @ 0.4 m, ~51 m) around the focus, far (128^2 @ 4 m, ~510 m). Async PBO readback, 1 frame latency,
  // linear time extrapolation from the last two snapshots. focus = mean of last frame's heightAt queries
  // (or set fft.autoFocus = false and fft.focus.x/z yourself).
  _initReadback(opts) {
    const gl = this.gl;
    this._rbFrame = 0;
    this._rb = [];
    this.focus = { x: 0, z: 0 };
    this.autoFocus = true;
    this._qx = 0; this._qz = 0; this._qn = 0;
    if (!this.supported || !this.cpuCascades) return;
    const wins = [
      { n: opts.probeSize ?? 64, sp: opts.probeSpacing ?? 0.5, snap: 8 },
      { n: 48, sp: opts.farSpacing ?? 10, snap: 40 },
    ];
    const rtOpts = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false };
    for (const w of wins) { w.rt = new THREE.WebGLRenderTarget(w.n, w.n, rtOpts); this.renderer.setRenderTarget(w.rt); }
    const fmt = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT), typ = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE);
    this.renderer.setRenderTarget(null);
    this._rbHalf = fmt === gl.RGBA && typ === gl.HALF_FLOAT;
    this._rbType = this._rbHalf ? gl.HALF_FLOAT : gl.FLOAT;
    if (this._rbHalf) this._half = halfTable();
    for (const w of wins) {
      const len = w.n * w.n * 4, bytes = len * (this._rbHalf ? 2 : 4);
      w.mkArr = () => this._rbHalf ? new Uint16Array(len) : new Float32Array(len);
      w.slots = [];
      for (let i = 0; i < 3; i++) {
        const pbo = gl.createBuffer();
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
        w.slots.push({ pbo, sync: null, t: 0, ox: 0, oz: 0, order: 0 });
      }
      w.next = 0; w.snaps = []; w.pool = [w.mkArr(), w.mkArr(), w.mkArr()];
      this._rb.push(w);
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const C = this.cascades, L = i => C[Math.min(i, C.length - 1)].L;
    this._mProbe = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: PROBE_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        uD0: { value: C[0].displacement }, uD1: { value: C[Math.min(1, C.length - 1)].displacement }, uD2: { value: C[Math.min(2, C.length - 1)].displacement },
        uR0: { value: C[0].derivatives }, uR1: { value: C[Math.min(1, C.length - 1)].derivatives }, uR2: { value: C[Math.min(2, C.length - 1)].derivatives },
        uL: { value: new THREE.Vector3(L(0), L(1), L(2)) },
        uW: { value: new THREE.Vector3(1, this.cpuCascades > 1 && C.length > 1 ? 1 : 0, this.cpuCascades > 2 && C.length > 2 ? 1 : 0) },
        uOrigin: { value: new THREE.Vector2() }, uSpacing: { value: 1 },
      } });
  }
  _issueReadback() {
    if (this.autoFocus && this._qn > 0) { this.focus.x = this._qx / this._qn; this.focus.z = this._qz / this._qn; }
    this._qx = this._qz = this._qn = 0;
    // near window every frame except every 4th (far)
    const w = this._rb[(this._rbFrame++ & 3) === 3 || !this._rb[1].snaps.length ? 1 : 0];
    const gl = this.gl, slot = w.slots[w.next];
    if (slot.sync) return;                 // GPU still busy with that slot; skip this frame
    w.next = (w.next + 1) % w.slots.length;
    const half = (w.n - 1) * w.sp * 0.5, step = w.snap;
    slot.ox = Math.round((this.focus.x - half) / step) * step;
    slot.oz = Math.round((this.focus.z - half) / step) * step;
    const u = this._mProbe.uniforms;
    u.uOrigin.value.set(slot.ox, slot.oz); u.uSpacing.value = w.sp;
    this._pass(this._mProbe, w.rt);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
    gl.readPixels(0, 0, w.n, w.n, gl.RGBA, this._rbType, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    slot.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    slot.t = this.time;
    slot.order = this._rbFrame;
    slot.frame = this._frameNo;
  }
  _pollReadbacks() {
    const gl = this.gl;
    let reads = 0;
    for (const w of this._rb) {
      for (;;) {
        if (reads >= 1) break;                          // at most one buffer read per frame
        let s = null;
        for (const c of w.slots) if (c.sync && (!s || c.order < s.order)) s = c;
        if (!s || (this._frameNo || 0) - (s.frame || 0) < 2) break;
        // Chrome only takes the async (non-stalling) path if the fence was seen signaled in an EARLIER task
        if (!s.seen) { if (gl.getSyncParameter(s.sync, gl.SYNC_STATUS) === gl.SIGNALED) s.seen = true; break; }
        reads++;
        gl.deleteSync(s.sync); s.sync = null; s.seen = false;
        const arr = w.pool.pop() || w.mkArr();
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, s.pbo);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, arr);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        w.snaps.push({ t: s.t, ox: s.ox, oz: s.oz, data: arr });
        while (w.snaps.length > 2) w.pool.push(w.snaps.shift().data);
      }
    }
  }

  // ------------------------------------------------------------ CPU queries
  get cpuReady() { return this._cpuBuilt; }

  // samples channel-block of the probe windows at world (x,z): out[0..3] = h, dh/dx, dh/dz, foam. false if outside.
  _probe(x, z, out) {
    const h = this._half, T = this.time;
    for (const w of this._rb) {
      const n = w.snaps.length;
      if (!n) continue;
      const s1 = w.snaps[n - 1];
      const fx = (x - s1.ox) / w.sp, fz = (z - s1.oz) / w.sp, M = w.n - 1;
      if (!(fx >= 0 && fz >= 0 && fx < M && fz < M)) continue;
      const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz;
      const i00 = (iz * w.n + ix) * 4, i10 = i00 + 4, i01 = i00 + w.n * 4, i11 = i01 + 4;
      const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
      const s0 = n > 1 ? w.snaps[n - 2] : null;
      let f = 0;
      if (s0 && s0.ox === s1.ox && s0.oz === s1.oz && s1.t > s0.t + 1e-6) f = Math.min(4, Math.max(0, (T - s1.t) / (s1.t - s0.t)));
      const d = s1.data, e = f > 0 ? s0.data : null;
      for (let k = 0; k < 4; k++) {
        let v = h ? w00 * h[d[i00 + k]] + w10 * h[d[i10 + k]] + w01 * h[d[i01 + k]] + w11 * h[d[i11 + k]]
                  : w00 * d[i00 + k] + w10 * d[i10 + k] + w01 * d[i01 + k] + w11 * d[i11 + k];
        if (e && k < 3) {
          const v0 = h ? w00 * h[e[i00 + k]] + w10 * h[e[i10 + k]] + w01 * h[e[i01 + k]] + w11 * h[e[i11 + k]]
                       : w00 * e[i00 + k] + w10 * e[i10 + k] + w01 * e[i01 + k] + w11 * e[i11 + k];
          v += (v - v0) * f;
        }
        out[k] = v;
      }
      return true;
    }
    return false;
  }

  heightAt(x, z) {
    return this._cpuBuilt ? this.cpu.heightAt(x, z) : 0;
  }

  // out.x = dh/dx, out.y = dh/dz, out.foam = foam 0..1 (all on the displaced surface)
  slopeAt(x, z, out = { x: 0, y: 0 }) {
    if (this._cpuBuilt) return this.cpu.slopeAt(x, z, out);
    out.x = out.y = 0; out.foam = 0;
    return out;
  }

  // ------------------------------------------------------------ shader binding
  bindUniforms(u) {
    const C = this.cascades;
    for (let i = 0; i < 3; i++) {
      const c = C[Math.min(i, C.length - 1)];
      u['uFFTDisp' + i] = { value: c.displacement };
      u['uFFTDer' + i] = { value: c.derivatives };
    }
    u.uFFTL = { value: new THREE.Vector3(C[0].L, C[Math.min(1, C.length - 1)].L, C[Math.min(2, C.length - 1)].L) };
    return u;
  }
  bind(material) { material.uniforms = material.uniforms || {}; this.bindUniforms(material.uniforms); material.needsUpdate = true; return material; }

  // debug: draw a cascade texture to the screen (or a target)
  debugDraw(tex, scale = [0.5, 0.5, 0.5, 0], bias = [0.5, 0.5, 0.5, 1], target = null) {
    if (!this._mDbg) this._mDbg = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: DEBUG_FRAG,
      uniforms: { uTex: { value: null }, uScale: { value: new THREE.Vector4() }, uBias: { value: new THREE.Vector4() } }, depthTest: false });
    this._mDbg.uniforms.uTex.value = tex; this._mDbg.uniforms.uScale.value.fromArray(scale); this._mDbg.uniforms.uBias.value.fromArray(bias);
    this._pass(this._mDbg, target);
  }

  dispose() {
    const gl = this.gl;
    this._spec.dispose(); this._pp.forEach(t => t.dispose());
    this._out.forEach(t => t.dispose()); this._foam.forEach(p => p.forEach(t => t.dispose()));
    [this._mSpec, this._mEvolve, this._mFFT, this._mAsm, this._mCopy, this._mDbg, this._mProbe].forEach(m => m && m.dispose());
    this._quad.dispose();
    for (const w of this._rb) { w.rt.dispose(); for (const s of w.slots) { if (s.sync) gl.deleteSync(s.sync); gl.deleteBuffer(s.pbo); } }
    this._rb = [];
  }
}

FFTOcean.GLSL = /* glsl */`
// ---- FFTOcean (js/render/fftocean.js) ----
uniform sampler2D uFFTDisp0;
uniform sampler2D uFFTDisp1;
uniform sampler2D uFFTDisp2;
uniform sampler2D uFFTDer0;
uniform sampler2D uFFTDer1;
uniform sampler2D uFFTDer2;
uniform vec3 uFFTL;
vec3 fftDisplaceW(vec2 xz, vec3 w) {
  return texture(uFFTDisp0, xz / uFFTL.x).rgb * w.x
       + texture(uFFTDisp1, xz / uFFTL.y).rgb * w.y
       + texture(uFFTDisp2, xz / uFFTL.z).rgb * w.z;
}
vec3 fftDisplace(vec2 xz) { return fftDisplaceW(xz, vec3(1.0)); }
vec4 fftDerivsW(vec2 xz, vec3 w) {
  vec4 a = texture(uFFTDer0, xz / uFFTL.x);
  vec4 b = texture(uFFTDer1, xz / uFFTL.y);
  vec4 c = texture(uFFTDer2, xz / uFFTL.z);
  vec2 s = a.xy * w.x + b.xy * w.y + c.xy * w.z;
  float foam = clamp(a.z * w.x + b.z * w.y + c.z * w.z * 0.6, 0.0, 1.0);
  float j = min(a.w, min(mix(1.0, b.w, w.y), mix(1.0, c.w, w.z)));
  return vec4(s, foam, j);
}
vec4 fftDerivs(vec2 xz) { return fftDerivsW(xz, vec3(1.0)); }
vec3 fftNormal(vec2 xz) { vec2 s = fftDerivs(xz).xy; return normalize(vec3(-s.x, 1.0, -s.y)); }
// ---- end FFTOcean ----
`;
