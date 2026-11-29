// Waver — texture loading helpers (PBR sets from Poly Haven, CC0) + procedural canvas textures
import * as THREE from 'three';

const BASE = 'assets/textures/'; // relative: works on GitHub Pages sub-path
const ANISO = 8;
const loader = new THREE.TextureLoader();
const cache = new Map();
const pending = [];

function setup(t, srgb) {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = ANISO;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

/** Cached texture from assets/textures/<file>. Returns immediately; image arrives asynchronously. */
export function tex(file, srgb = false) {
  const key = file + (srgb ? '|s' : '|l');
  if (cache.has(key)) return cache.get(key);
  let t;
  const p = new Promise((res) => {
    t = loader.load(BASE + file, () => res(), undefined, () => { console.warn('[textures] failed', file); res(); });
  });
  setup(t, srgb);
  pending.push(p);
  cache.set(key, t);
  return t;
}

/** PBR set: { map, normalMap, roughnessMap } (only those requested). */
export function pbr(name, { diff = true, nor = true, rough = true } = {}) {
  const o = {};
  if (diff) o.map = tex(`${name}_diff.jpg`, true);
  if (nor) o.normalMap = tex(`${name}_nor.jpg`);
  if (rough) o.roughnessMap = tex(`${name}_rough.jpg`);
  return o;
}

/* ---------- texture arrays (terrain splat) ---------- */
async function loadPixels(file, size) {
  const res = await fetch(BASE + file);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + file);
  const blob = await res.blob();
  let src;
  try { src = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); }
  catch (e) { src = await createImageBitmap(blob); }
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(src, 0, 0, size, size);
  return cx.getImageData(0, 0, size, size).data;
}

function arrayTex(data, size, layers, srgb) {
  const t = new THREE.DataArrayTexture(data, size, size, layers);
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
  setup(t, srgb);
  t.needsUpdate = true;
  return t;
}

/**
 * Builds two DataArrayTextures from PBR sets:
 *   albedo: RGB = diffuse (sRGB), A = roughness (linear)
 *   normal: RGB = GL normal map
 * Returns { albedo: {value}, normal: {value} } uniforms holding 1x1 placeholders until loaded.
 * `fallback` = array of [r,g,b] (0..255) placeholder colors per layer.
 */
export function textureArrayUniforms(names, fallback, size = 1024) {
  const L = names.length;
  const a0 = new Uint8Array(4 * L), n0 = new Uint8Array(4 * L);
  for (let i = 0; i < L; i++) {
    const c = fallback[i] || [128, 128, 128];
    a0.set([c[0], c[1], c[2], 220], i * 4); n0.set([128, 128, 255, 255], i * 4);
  }
  const u = { albedo: { value: arrayTex(a0, 1, L, true) }, normal: { value: arrayTex(n0, 1, L, false) } };
  const p = (async () => {
    const A = new Uint8Array(size * size * 4 * L), N = new Uint8Array(size * size * 4 * L);
    await Promise.all(names.map(async (nm, i) => {
      const [d, r, n] = await Promise.all([loadPixels(`${nm}_diff.jpg`, size), loadPixels(`${nm}_rough.jpg`, size), loadPixels(`${nm}_nor.jpg`, size)]);
      const off = i * size * size * 4;
      for (let k = 0; k < size * size * 4; k += 4) {
        A[off + k] = d[k]; A[off + k + 1] = d[k + 1]; A[off + k + 2] = d[k + 2]; A[off + k + 3] = r[k];
        N[off + k] = n[k]; N[off + k + 1] = n[k + 1]; N[off + k + 2] = n[k + 2]; N[off + k + 3] = 255;
      }
    }));
    const oa = u.albedo.value, on = u.normal.value;
    u.albedo.value = arrayTex(A, size, L, true);
    u.normal.value = arrayTex(N, size, L, false);
    oa.dispose(); on.dispose();
  })().catch((e) => console.warn('[textures] array load failed', e));
  pending.push(p);
  return u;
}

/* ---------- procedural canvas textures ---------- */
// Canvas pixels are copied into a DataTexture after "bleeding" colour into transparent texels,
// so mip-mapped alpha-tested foliage has no dark fringes.
function canvasToTexture(cv, { srgb = true, bleed = true } = {}) {
  const cx = cv.getContext('2d');
  const img = cx.getImageData(0, 0, cv.width, cv.height), d = img.data;
  if (bleed) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    if (n) { r /= n; g /= n; b /= n; }
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 128) {
      const k = d[i + 3] / 128; // keep partial edge colour, blend to average
      d[i] = d[i] * k + r * (1 - k); d[i + 1] = d[i + 1] * k + g * (1 - k); d[i + 2] = d[i + 2] * k + b * (1 - k);
    }
  }
  // flip rows so canvas top = texture top (DataTexture is not flipped on upload)
  const w = cv.width, h = cv.height, out = new Uint8Array(d.length), row = w * 4;
  for (let y = 0; y < h; y++) out.set(d.subarray(y * row, y * row + row), (h - 1 - y) * row);
  const t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = ANISO; t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

function prng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const hsl = (h, s, l, a = 1) => `hsla(${h},${s}%,${l}%,${a})`;
const procCache = {};

/** Conifer needle spray: branch axis along +U (left→right), card centred on V. */
export function needleTexture() {
  if (procCache.needle) return procCache.needle;
  const W = 512, H = 256, cv = canvas(W, H), cx = cv.getContext('2d'), R = prng(11);
  cx.lineCap = 'round';
  const twig = (x0, y0, x1, y1, w) => { cx.strokeStyle = hsl(25, 30, 18); cx.lineWidth = w; cx.beginPath(); cx.moveTo(x0, y0); cx.lineTo(x1, y1); cx.stroke(); };
  const needles = (x0, y0, x1, y1, len, dens) => {
    const L = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / L, uy = (y1 - y0) / L;
    for (let s = 0; s < L; s += 1.6 / dens) {
      const t = s / L, px = x0 + (x1 - x0) * t, py = y0 + (y1 - y0) * t, taper = 1 - t * 0.55;
      for (const side of [-1, 1]) {
        const ang = (0.55 + R() * 0.5) * side, l = len * taper * (0.7 + R() * 0.5);
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const dx = ux * ca - uy * sa, dy = ux * sa + uy * ca;
        cx.strokeStyle = hsl(95 + R() * 25, 25 + R() * 20, 14 + R() * 16);
        cx.lineWidth = 1.3 + R() * 0.9;
        cx.beginPath(); cx.moveTo(px, py); cx.quadraticCurveTo(px + dx * l * 0.6, py + dy * l * 0.6 + (R() - 0.5) * 3, px + dx * l, py + dy * l + 2); cx.stroke();
      }
    }
  };
  const cy = H / 2;
  twig(4, cy, W - 20, cy + (R() - 0.5) * 10, 5);
  for (let i = 0; i < 9; i++) {
    const x = 40 + i * 50 + R() * 20, side = i % 2 ? -1 : 1, len = (W - x) * 0.35 + 30;
    const ex = x + len * 0.8, ey = cy + side * (40 + R() * 40) * (1 - x / W * 0.4);
    twig(x, cy, ex, ey, 2.5);
    needles(x, cy, ex, ey, 26, 1.2);
  }
  needles(4, cy, W - 20, cy, 34, 1.4);
  return (procCache.needle = canvasToTexture(cv));
}

/** Broadleaf cluster: many leaves on twigs, fills the square with soft edges. */
export function leafTexture() {
  if (procCache.leaf) return procCache.leaf;
  const S = 512, cv = canvas(S, S), cx = cv.getContext('2d'), R = prng(23);
  const leaf = (x, y, a, l, w, h, s, li) => {
    cx.save(); cx.translate(x, y); cx.rotate(a);
    const g = cx.createLinearGradient(0, -w, 0, w);
    g.addColorStop(0, hsl(h, s, li + 6)); g.addColorStop(1, hsl(h, s, li - 4));
    cx.fillStyle = g; cx.beginPath(); cx.moveTo(0, 0);
    cx.bezierCurveTo(l * 0.3, -w, l * 0.75, -w * 0.8, l, 0);
    cx.bezierCurveTo(l * 0.75, w * 0.8, l * 0.3, w, 0, 0); cx.fill();
    cx.strokeStyle = hsl(h, s - 10, li + 10, 0.5); cx.lineWidth = 1; cx.beginPath(); cx.moveTo(0, 0); cx.lineTo(l * 0.95, 0); cx.stroke();
    cx.restore();
  };
  cx.lineCap = 'round';
  // twigs from centre-bottom
  const tips = [];
  for (let i = 0; i < 7; i++) {
    const a = -Math.PI / 2 + (R() - 0.5) * 2.4, len = 140 + R() * 120;
    const x0 = S / 2 + (R() - 0.5) * 40, y0 = S - 10, x1 = x0 + Math.cos(a) * len, y1 = y0 + Math.sin(a) * len * 1.3;
    cx.strokeStyle = hsl(28, 25, 22); cx.lineWidth = 3; cx.beginPath(); cx.moveTo(x0, y0); cx.lineTo(x1, y1); cx.stroke();
    for (let k = 0; k < 8; k++) { const t = 0.3 + k / 8 * 0.7; tips.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, a]); }
  }
  for (let i = 0; i < 150; i++) {
    let x, y, a;
    if (i < tips.length * 1.5) { const t = tips[i % tips.length]; x = t[0] + (R() - 0.5) * 10; y = t[1] + (R() - 0.5) * 10; a = t[2] + (R() - 0.5) * 2.6; }
    else { x = 60 + R() * (S - 120); y = 50 + R() * (S - 120); a = R() * 6.28; }
    leaf(x, y, a, 38 + R() * 30, 12 + R() * 8, 85 + R() * 30, 30 + R() * 25, 18 + R() * 18);
  }
  return (procCache.leaf = canvasToTexture(cv));
}

/** Grass clump: blades rising from the bottom edge. */
export function grassTexture() {
  if (procCache.grass) return procCache.grass;
  const W = 512, H = 256, cv = canvas(W, H), cx = cv.getContext('2d'), R = prng(37);
  for (let i = 0; i < 260; i++) {
    const x = 6 + R() * (W - 12), h = H * (0.35 + R() * 0.62), bend = (R() - 0.5) * 70, w = 2.5 + R() * 4;
    const dry = R() < 0.18;
    cx.fillStyle = dry ? hsl(45 + R() * 10, 30 + R() * 15, 40 + R() * 15) : hsl(70 + R() * 30, 30 + R() * 25, 18 + R() * 20);
    cx.beginPath(); cx.moveTo(x - w, H);
    cx.quadraticCurveTo(x - w * 0.5 + bend * 0.3, H - h * 0.55, x + bend, H - h);
    cx.quadraticCurveTo(x + w * 0.5 + bend * 0.3, H - h * 0.55, x + w, H); cx.fill();
  }
  return (procCache.grass = canvasToTexture(cv));
}

/** Fishing net: knotted diamond mesh with transparent holes. */
export function netTexture() {
  if (procCache.net) return procCache.net;
  const S = 256, cv = canvas(S, S), cx = cv.getContext('2d'), n = 8, step = S / n;
  cx.strokeStyle = '#3d4a3a'; cx.lineWidth = 3;
  for (let i = -n; i <= 2 * n; i++) {
    cx.beginPath(); cx.moveTo(i * step, 0); cx.lineTo(i * step + S, S); cx.stroke();
    cx.beginPath(); cx.moveTo(i * step, 0); cx.lineTo(i * step - S, S); cx.stroke();
  }
  cx.fillStyle = '#2f3a2c';
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) { cx.beginPath(); cx.arc(i * step, j * step, 3.2, 0, 7); cx.fill(); cx.beginPath(); cx.arc(i * step + step / 2, j * step + step / 2, 3.2, 0, 7); cx.fill(); }
  return (procCache.net = canvasToTexture(cv));
}

/** Twisted hemp rope (U along rope, V around it). */
export function ropeTexture() {
  if (procCache.rope) return procCache.rope;
  const W = 256, H = 64, cv = canvas(W, H), cx = cv.getContext('2d'), R = prng(5);
  cx.fillStyle = '#7a6544'; cx.fillRect(0, 0, W, H);
  for (let i = -8; i < 24; i++) {
    const x = i * 16;
    const g = cx.createLinearGradient(x, 0, x + 16, 0);
    g.addColorStop(0, '#4a3a24'); g.addColorStop(0.5, '#a08860'); g.addColorStop(1, '#4a3a24');
    cx.fillStyle = g; cx.beginPath(); cx.moveTo(x, 0); cx.lineTo(x + 16, 0); cx.lineTo(x + 16 + H * 0.6, H); cx.lineTo(x + H * 0.6, H); cx.fill();
  }
  for (let i = 0; i < 400; i++) { cx.fillStyle = `rgba(${R() < 0.5 ? '40,30,20' : '200,180,140'},0.25)`; cx.fillRect(R() * W, R() * H, 6, 1); }
  return (procCache.rope = canvasToTexture(cv, { bleed: false }));
}

/** Registers an extra async load (e.g. glTF geometry) so preloadTextures() waits for it too. */
export function trackLoad(p) { pending.push(p.catch(() => {})); return p; }

/** Resolves when every texture requested so far has loaded (or failed). Call after creating models. */
export function preloadTextures() {
  return Promise.all(pending.slice());
}

/* ---------- parallax occlusion mapping ---------- */
// Adds POM (height map) + optional AO map to a MeshStandard/Physical material.
// Works without tangent attributes (screen-space TBN). Chains existing onBeforeCompile.
const POM_FN = /* glsl */`
uniform sampler2D tPomHeight;
uniform float uPomScale;
vec2 pomUV(vec2 uv) {
  vec3 Vv = normalize(vViewPosition);
  vec3 Nv = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 p = -vViewPosition;
  vec3 dp1 = dFdx(p), dp2 = dFdy(p);
  vec2 duv1 = dFdx(uv), duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, Nv), dp1perp = cross(Nv, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float im = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
  vec3 Vt = vec3(dot(Vv, T * im), dot(Vv, B * im), dot(Vv, Nv));
  float fade = smoothstep(0.08, 0.3, Vt.z) * (1.0 - smoothstep(18.0, 40.0, length(p)));
  if (fade <= 0.001) return uv;
  float n = mix(28.0, 10.0, Vt.z);
  float layer = 1.0 / n;
  vec2 P = Vt.xy / max(Vt.z, 0.25) * uPomScale * fade;
  vec2 d = P / n;
  vec2 gx = duv1, gy = duv2;
  vec2 t = uv;
  float cur = 0.0;
  float h = 1.0 - textureGrad(tPomHeight, t, gx, gy).r;
  for (int i = 0; i < 32; i++) {
    if (cur >= h || float(i) >= n) break;
    t -= d; cur += layer;
    h = 1.0 - textureGrad(tPomHeight, t, gx, gy).r;
  }
  vec2 prev = t + d;
  float after = h - cur;
  float before = (1.0 - textureGrad(tPomHeight, prev, gx, gy).r) - cur + layer;
  float w = after / (after - before + 1e-5);
  return mix(t, prev, clamp(w, 0.0, 1.0));
}
`;
export function parallax(material, heightTex, scale = 0.03, key = 'pom') {
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey ? material.customProgramCacheKey() : '';
  material.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(material, sh, r);
    sh.uniforms.tPomHeight = { value: heightTex };
    sh.uniforms.uPomScale = { value: scale };
    let f = sh.fragmentShader;
    for (const c of ['map_fragment', 'normal_fragment_maps', 'roughnessmap_fragment', 'metalnessmap_fragment', 'aomap_fragment', 'emissivemap_fragment']) {
      f = f.replace(`#include <${c}>`, THREE.ShaderChunk[c]);
    }
    const i = f.indexOf('void main() {');
    let head = f.slice(0, i), body = f.slice(i);
    head += POM_FN;
    const base = material.normalMap ? 'vNormalMapUv' : material.map ? 'vMapUv' : material.roughnessMap ? 'vRoughnessMapUv' : 'vAoMapUv';
    body = body.replace(/\bv(Map|NormalMap|RoughnessMap|MetalnessMap|AoMap|EmissiveMap)Uv\b/g, 'pomUvC');
    body = body.replace('void main() {', `void main() {\n  vec2 pomUvC = pomUV(${base});`);
    sh.fragmentShader = head + body;
  };
  material.customProgramCacheKey = () => prevKey + '|' + key;
  material.needsUpdate = true;
  return material;
}
