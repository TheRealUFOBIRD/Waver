// Waver — photoreal procedural models (island terrain + vegetation, port, boat, spawnables)
// PBR textures: Poly Haven (CC0), see assets/textures/CREDITS.md. scene.environment provides reflections.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  tex, pbr, textureArrayUniforms, needleTexture, leafTexture, grassTexture, netTexture, ropeTexture,
  preloadTextures as waitTextures, parallax } from './textures.js';
import * as Veg from './nature/vegetation.js';
import { rockGeometry, RockMat } from './nature/rocks.js';
import { MEADOW_GLSL } from './nature/meadow.js';
import { buildPort } from './port/port.js';
import { addLOD, addCull } from './lod.js';

/* =====================================================================
   noise / helpers
   ===================================================================== */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

function hash2(ix, iz, s) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul((s | 0) + 1013, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise(x, z, s) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, s), b = hash2(ix + 1, iz, s), c = hash2(ix, iz + 1, s), d = hash2(ix + 1, iz + 1, s);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}
function fbm(x, z, oct, s) {
  let sum = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) { sum += amp * vnoise(x * f, z * f, s + i * 17); norm += amp; amp *= 0.5; f *= 2.03; }
  return sum / norm;
}
function hash3(ix, iy, iz, s) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(iz | 0, 1274126177) ^ Math.imul((s | 0) + 1013, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise3(x, y, z, s) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const L = (a, b, t) => a + (b - a) * t;
  const c = (dx, dy, dz) => hash3(ix + dx, iy + dy, iz + dz, s);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), u), L(c(0, 1, 0), c(1, 1, 0), u), v),
    L(L(c(0, 0, 1), c(1, 0, 1), u), L(c(0, 1, 1), c(1, 1, 1), u), v), w) * 2 - 1;
}
function fbm3(x, y, z, oct, s) {
  let sum = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) { sum += amp * vnoise3(x * f, y * f, z * f, s + i * 31); norm += amp; amp *= 0.5; f *= 2.07; }
  return sum / norm;
}
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0; let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V3(0, 1, 0);
const lin = (r, g, b) => new THREE.Color(r, g, b); // linear colour (may exceed 1 to brighten dark albedo maps)

/* =====================================================================
   terrain height (analytic — shared with ocean depth + boat collision)
   ===================================================================== */
/** 0 = sheltered sandy coast .. 1 = exposed rocky cliff coast (depends on direction from the island centre). */
function coastExposure(x, z) {
  const a = Math.atan2(z, x), ca = Math.cos(a), sa = Math.sin(a);
  let e = sstep(-0.25, 0.4, -sa * 0.8 + ca * 0.12 + fbm(ca * 2.2 + 9, sa * 2.2 + 9, 2, 13) * 0.7);
  e *= 1 - sstep(95, 70, Math.abs(x)) * sstep(20, 60, z);      // harbour side stays sheltered
  return e;
}
const SEA_STACKS = [[-112, -158, 8, 15], [-128, -150, 4.5, 9], [158, -112, 7, 12], [-196, 18, 6, 7], [118, 150, 5, 6]];
export function islandHeight(x, z) {
  const r = Math.hypot(x, z), a = Math.atan2(z, x), ca = Math.cos(a), sa = Math.sin(a);
  const cn = fbm(ca * 1.6 + 5, sa * 1.6 + 5, 3, 11);
  const cv = fbm(ca * 5.2 + 2.3, sa * 5.2 - 1.7, 2, 14);
  const ex = coastExposure(x, z);
  const cw = fbm(ca * 11 + 4.1, sa * 11 - 3.3, 2, 15);
  // bays: angular dents (west sandy bay, north-east cove), headland bulges
  const bay = (ac, w, d) => { let da = Math.abs(a - ac); if (da > Math.PI) da = 2 * Math.PI - da; return d * Math.exp(-(da * da) / (2 * w * w)); };
  const R = 168 + cn * 38 + cv * (12 + 8 * ex) + cw * 5 * ex - bay(3.05, 0.13, 34) - bay(-0.95, 0.09, 26) - bay(2.2, 0.07, 18) + bay(-0.25, 0.08, 16) + bay(0.95, 0.1, 14);
  const t = r / R;
  const land = sstep(1.02, 0.7, t);
  const hills = (fbm(x * 0.012 + 3, z * 0.012 - 7, 4, 23) * 0.5 + 0.5) * 12;
  // sheltered profile: long gentle beach
  const hb = -25 + 29.5 * sstep(1.5, 0.8, t) + land * hills;
  // exposed profile: plateau ending in a sea cliff
  const jag = fbm(x * 0.07, z * 0.07, 3, 52) * 0.02;
  const edge = sstep(1.035, 0.97, t + jag);
  const top = 6 + (fbm(x * 0.025 + 1, z * 0.025, 2, 51) * 0.5 + 0.5) * 9;
  const hc = -8 - 15 * sstep(1.04, 1.45, t) + (top + 8) * edge + land * hills * 0.7;
  let h = hb + (hc - hb) * ex;
  // stepped ledges on the cliff faces
  const band = ex * edge * (1 - edge) * 4;
  if (band > 0.02) {
    const k = 2.4, q = h / k, fq = q - Math.floor(q);
    h += ((Math.floor(q) + sstep(0.3, 0.7, fq)) * k - h) * band * 0.65;
  }
  // central ridge (NW -> SE) with a craggy summit
  const px = -72, pz = -8, qx = 52, qz = -82, sx = qx - px, sz = qz - pz;
  const u = clamp(((x - px) * sx + (z - pz) * sz) / (sx * sx + sz * sz), 0, 1);
  const dx = x - (px + u * sx), dz = z - (pz + u * sz), d2 = dx * dx + dz * dz;
  const rw = 38 + fbm(u * 4, 0.5, 2, 61) * 10;
  const ridge = Math.exp(-d2 / (2 * rw * rw)) * (8 + 17 * Math.pow(Math.sin(Math.PI * u), 0.8));
  const pkx = x - 10, pkz = z + 44, peak = Math.exp(-(pkx * pkx + pkz * pkz) / (2 * 30 * 30)) * 11;
  const m = ridge + peak;
  const crag = Math.pow(1 - Math.abs(fbm(x * 0.03 + 4, z * 0.03 - 2, 4, 31)), 3) + Math.pow(1 - Math.abs(fbm(x * 0.09 - 3, z * 0.09 + 5, 2, 32)), 3) * 0.35;
  const mk = sstep(10, 26, m);
  h += land * (m + crag * 9 * mk);
  // rocky ledges on the upper ridge
  if (mk > 0.01) { const k = 3.4, q = h / k, fq = q - Math.floor(q); h += ((Math.floor(q) + sstep(0.35, 0.65, fq)) * k - h) * mk * 0.55 * land; }
  h += fbm(x * 0.07, z * 0.07, 2, 41) * 1.1 + fbm(x * 0.25, z * 0.25, 2, 42) * 0.35 * ex;
  // sea stacks / islets
  for (const [kx, kz, kr, kh] of SEA_STACKS) {
    const dd = Math.hypot(x - kx, z - kz);
    if (dd > kr * 2.4) continue;
    const nn = fbm(x * 0.2, z * 0.2, 2, 71) * kr * 0.25;
    const hs = -14 + (kh + 14) * sstep(kr * 1.25, kr * 0.55, dd + nn) + fbm(x * 0.3, z * 0.3, 2, 72) * 1.2;
    h = Math.max(h, hs);
  }
  // valley behind the port (gentle rise instead of a wall)
  const vm = sstep(64, 30, Math.abs(x)) * sstep(25, 86, z);
  h += (Math.min(h, 2 + Math.max(0, 93 - z) * 0.17) - h) * vm;
  // port flat
  const pm = sstep(48, 32, Math.abs(x)) * sstep(80, 93, z) * sstep(160, 140, z);
  h += (2 - h) * pm;
  // south cove (widens toward the open sea)
  const cw2 = 38 + Math.max(0, z - 120) * 0.25 + fbm(z * 0.04, 3.3, 2, 17) * 6;
  const cm = sstep(cw2 + 22, cw2, Math.abs(x)) * sstep(116, 131, z);
  const target = -6.5 - sstep(131, 200, z) * 9;
  h += (Math.min(h, target) - h) * cm;
  return Math.max(-25, h);
}
const slopeAt = (x, z) => Math.hypot(islandHeight(x + 1, z) - islandHeight(x - 1, z), islandHeight(x, z + 1) - islandHeight(x, z - 1)) * 0.5;

/** Grass blade density 0..1 at (x,z) for the GPU grass field. */
export function grassDensity(x, z, h = islandHeight(x, z)) {
  if (h < 2.0 || h > 52) return 0;
  const sl = slopeAt(x, z);
  const w = layerWeights(x, z, h, sl);
  let d = w[1] * 1.0 + w[2] * 0.12 + w[0] * 0.05 + w[4] * 0.1;
  d *= 1 - sstep(0.5, 0.8, sl);
  d *= sstep(2.0, 3.2, h);
  if (Math.abs(x) < 32 && z > 92 && z < 128) d *= 0.15;  // trampled port strip
  if (Math.abs(x) < 3.5 && z > 110) d = 0;               // pier
  return clamp(d, 0, 1);
}

/** Forest density field 0..1 (clustered stands, thinning toward meadows). */
function forestField(x, z) {
  return fbm(x * 0.016, z * 0.016, 3, 99) + 0.1 + fbm(x * 0.06, z * 0.06, 2, 98) * 0.12;
}

/**
 * Terrain layer weights [sand, meadow, forest floor, cliff rock, shore pebbles, crag rock]
 * (shared by the splat map, grass density and vegetation placement).
 */
function layerWeights(x, z, h, sl) {
  const n1 = fbm(x * 0.05, z * 0.05, 2, 77), n2 = fbm(x * 0.21, z * 0.21, 2, 78);
  const ex = coastExposure(x, z);
  const beachTop = 2.4 + n1 * 0.9 + n2 * 0.25 - ex * 1.4;
  let sand = sstep(beachTop + 0.7, beachTop - 0.2, h);
  const port = sstep(48, 34, Math.abs(x)) * sstep(78, 92, z) * sstep(1.5, 1.9, h) * sstep(150, 135, z);
  sand = Math.max(sand * (1 - port), port * (0.45 + n2 * 0.3));
  const forestMask = sstep(-0.2, 0.15, forestField(x, z)) * sstep(3.8, 6.5, h) * (1 - sstep(40, 50, h + n1 * 4)) * (1 - port);
  let grass = 1 - sand;
  const forest = grass * forestMask;
  grass *= 1 - forestMask;
  // shore pebbles: band around the waterline (more on exposed coasts), plus underwater rubble patches
  const pebN = fbm(x * 0.06 + 5, z * 0.06 - 3, 2, 79);
  let peb = sstep(-2.2, -0.5, h) * sstep(1.5 + n2 * 0.5 + ex * 1.2, 0.5, h) * clamp(0.2 + ex * 0.9 + pebN * 0.9, 0, 1);
  peb = Math.max(peb, sstep(0.15, 0.45, pebN) * sstep(-0.5, -2.0, h) * 0.85) * (1 - port);
  // rock: cliff faces on steep slopes; crag: summit + rocky outcrops in the meadows
  const rock = clamp(sstep(0.55, 0.95, sl + n2 * 0.1), 0, 1);
  const outc = sstep(0.5, 0.72, fbm(x * 0.03 + 11, z * 0.03 + 7, 3, 81)) * sstep(5, 9, h) * sstep(0.12, 0.3, sl + n2 * 0.1);
  const crag = clamp(Math.max(sstep(40, 50, h + n1 * 5) * sstep(0.1, 0.35, sl + n2 * 0.15), outc) * (1 - rock), 0, 1);
  const kb = (1 - peb) * (1 - rock - crag), kp = peb * (1 - rock - crag);
  return [sand * kb, grass * kb, forest * kb, rock, kp, crag];
}

/* =====================================================================
   shader patches
   ===================================================================== */
const NOISE_GLSL = /* glsl */`
float wHash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float wNoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(wHash(i), wHash(i+vec2(1.0,0.0)), u.x), mix(wHash(i+vec2(0.0,1.0)), wHash(i+vec2(1.0,1.0)), u.x), u.y); }
float wFbm(vec2 p){ return wNoise(p)*0.5 + wNoise(p*2.03+7.1)*0.3 + wNoise(p*4.11+3.7)*0.2; }
vec2 wRot(vec2 p, float a){ float c = cos(a), s = sin(a); return vec2(c*p.x - s*p.y, s*p.x + c*p.y); }
`;
const WORLD_VARY_VERT = /* glsl */`
{
  vec4 wpp = vec4(transformed, 1.0); vec3 wpn = objectNormal;
  #ifdef USE_INSTANCING
    wpp = instanceMatrix * wpp; wpn = mat3(instanceMatrix) * wpn;
  #endif
  vWP = (modelMatrix * wpp).xyz; vWN = normalize(mat3(modelMatrix) * wpn);
}
`;

/** Generic onBeforeCompile injector. */
function patch(material, key, o) {
  material.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, o.uniforms || {});
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + (o.vertPars || ''))
      .replace('#include <fog_vertex>', '#include <fog_vertex>\n' + (o.vertMain || ''));
    let f = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + NOISE_GLSL + (o.fragPars || ''))
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + (o.afterMap || ''))
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + (o.afterRough || ''))
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n' + (o.afterMetal || ''))
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + (o.afterNormal || ''));
    if (o.noFaceFlip) f = f.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace(/normal\s*\*=\s*faceDirection\s*;/, ''));
    sh.fragmentShader = f;
  };
  material.customProgramCacheKey = () => key;
  return material;
}

/** Waterline grime: wet/dark algae band near world y=0 (pilings, wreck, hulls). */
function waterlinePatch(m, algae = 0x3a4a30, top = 0.9) {
  const c = new THREE.Color(algae);
  return patch(m, 'waterline', {
    uniforms: { uAlgae: { value: c }, uWLTop: { value: top } },
    vertPars: 'varying vec3 vWP; varying vec3 vWN;', vertMain: WORLD_VARY_VERT,
    fragPars: 'varying vec3 vWP; varying vec3 vWN; uniform vec3 uAlgae; uniform float uWLTop;',
    afterMap: `float wlW = 1.0 - smoothstep(-0.1, uWLTop + (wNoise(vWP.xz * 1.7 + vWP.y) - 0.5) * 0.5, vWP.y);
      diffuseColor.rgb *= mix(vec3(1.0), uAlgae * 1.6, wlW);`,
    afterRough: 'roughnessFactor = mix(roughnessFactor, 0.32, wlW * 0.8);',
  });
}

/** Painted metal with procedural rust patches & streaks (needs uv + normalMap). */
function rustPatch(m, amount) {
  return patch(m, 'rust', {
    uniforms: { tRust: { value: tex('rust_coarse_01_diff.jpg', true) }, uRustAmt: { value: amount } },
    fragPars: 'uniform sampler2D tRust; uniform float uRustAmt;',
    afterMap: `vec2 ruv = vNormalMapUv;
      float rn = wFbm(ruv * 4.0) * 0.65 + wNoise(ruv * vec2(14.0, 1.3)) * 0.35;
      float rM = smoothstep(1.0 - uRustAmt * 0.55, 1.08 - uRustAmt * 0.55, rn) * step(0.001, uRustAmt);
      diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(tRust, ruv * 0.9).rgb * 0.85, rM);`,
    afterRough: 'roughnessFactor = mix(roughnessFactor, 0.92, rM);',
    afterMetal: 'metalnessFactor = mix(metalnessFactor, 0.05, rM);',
  });
}

/** World-space triplanar PBR (rocks) with moss on top faces + wet band at the waterline. */
function triplanarMaterial(set, { scale = 3, color = 0xffffff, moss = 0x4a5530, mossAmt = 0.5, algae = 0x2e3a28 } = {}) {
  const t = pbr(set);
  const m = new THREE.MeshStandardMaterial({ color, roughness: 1, metalness: 0 });
  return patch(m, 'triplanar', {
    uniforms: {
      tpD: { value: t.map }, tpN: { value: t.normalMap }, tpR: { value: t.roughnessMap },
      tpScale: { value: scale }, tpMoss: { value: new THREE.Color(moss) }, tpMossAmt: { value: mossAmt }, tpAlgae: { value: new THREE.Color(algae) },
    },
    vertPars: 'varying vec3 vWP; varying vec3 vWN;', vertMain: WORLD_VARY_VERT,
    fragPars: `varying vec3 vWP; varying vec3 vWN; uniform sampler2D tpD; uniform sampler2D tpN; uniform sampler2D tpR;
      uniform float tpScale; uniform vec3 tpMoss; uniform float tpMossAmt; uniform vec3 tpAlgae;`,
    afterMap: `vec3 tN0 = normalize(vWN);
      vec3 tW = pow(abs(tN0), vec3(4.0)); tW /= dot(tW, vec3(1.0));
      vec3 tP = vWP / tpScale;
      vec2 uX = tP.zy, uY = tP.xz, uZ = tP.xy;
      vec3 tpAlb = texture2D(tpD, uX).rgb * tW.x + texture2D(tpD, uY).rgb * tW.y + texture2D(tpD, uZ).rgb * tW.z;
      float tpRo = texture2D(tpR, uX).g * tW.x + texture2D(tpR, uY).g * tW.y + texture2D(tpR, uZ).g * tW.z;
      vec3 nX = texture2D(tpN, uX).xyz * 2.0 - 1.0, nY = texture2D(tpN, uY).xyz * 2.0 - 1.0, nZ = texture2D(tpN, uZ).xyz * 2.0 - 1.0;
      nX = vec3(nX.xy + tN0.zy, abs(nX.z) * tN0.x);
      nY = vec3(nY.xy + tN0.xz, abs(nY.z) * tN0.y);
      nZ = vec3(nZ.xy + tN0.xy, abs(nZ.z) * tN0.z);
      vec3 tpNW = normalize(nX.zyx * tW.x + nY.xzy * tW.y + nZ.xyz * tW.z);
      float tpMossM = smoothstep(0.5, 0.85, tN0.y + (wFbm(vWP.xz * 0.7) - 0.5) * 0.7) * tpMossAmt * smoothstep(0.6, 1.6, vWP.y);
      tpAlb = mix(tpAlb, tpMoss * (0.55 + 0.9 * wNoise(vWP.xz * 4.0 + vWP.y)), tpMossM);
      float tpWet = 1.0 - smoothstep(-0.2, 1.1 + (wNoise(vWP.xz * 0.9) - 0.5) * 0.8, vWP.y);
      tpAlb *= mix(vec3(1.0), tpAlgae * 1.8, tpWet * 0.85);
      diffuseColor.rgb *= tpAlb;`,
    afterRough: 'roughnessFactor = mix(mix(tpRo, 0.95, tpMossM), 0.28, tpWet * 0.8);',
    afterNormal: 'normal = normalize((viewMatrix * vec4(tpNW, 0.0)).xyz);',
  });
}

/* =====================================================================
   shared materials (lazy singletons)
   ===================================================================== */
const MAT = {};
const once = (k, f) => MAT[k] || (MAT[k] = f());
const std = (o) => new THREE.MeshStandardMaterial(o);

const M = {
  planks: (k, color) => once('pl_' + k, () => parallax(std({ ...pbr('weathered_planks'), aoMap: tex('weathered_planks_ao.jpg'), aoMapIntensity: 0.9, color, roughness: 1, metalness: 0 }), tex('weathered_planks_disp.jpg'), 0.03, 'pomPlanks')),
  dock: () => M.planks('dock', lin(1.45, 1.32, 1.15)),
  darkWood: () => M.planks('dark', lin(0.85, 0.78, 0.7)),
  crateWood: () => M.planks('crate', lin(2.3, 1.85, 1.3)),
  piling: () => once('piling', () => waterlinePatch(std({ ...pbr('weathered_planks'), color: lin(0.9, 0.82, 0.72), roughness: 1 }), 0x34402a, 1.0)),
  wreckWood: () => once('wreck', () => waterlinePatch(std({ ...pbr('weathered_planks'), color: lin(0.95, 0.95, 0.85), roughness: 1, side: THREE.DoubleSide }), 0x3a4a2c, 1.4)),
  plaster: (k, color) => once('pls_' + k, () => std({ ...pbr('white_plaster_rough_01', { rough: false }), color, roughness: 0.93 })),
  concrete: () => M.plaster('concrete', lin(0.55, 0.54, 0.5)),
  roofIron: () => once('roof', () => std({ ...pbr('corrugated_iron_02', { rough: false }), metalness: 0.6, roughness: 0.55 })),
  paint: (k, color, rust = 0.3, metal = 0.35) => once('pt_' + k, () => parallax(rustPatch(std({ ...pbr('green_metal_rust', { diff: false }), aoMap: tex('green_metal_rust_ao.jpg'), aoMapIntensity: 0.8, color, roughness: 1, metalness: metal }), rust), tex('green_metal_rust_disp.jpg'), 0.012, 'pomPaint')),
  rubber: () => once('rubber', () => std({ color: 0x111111, roughness: 0.88, metalness: 0 })),
  steel: () => once('steel', () => std({ color: 0xc4c7c9, roughness: 0.3, metalness: 1 })),
  bark: () => once('bark', () => std({ ...pbr('pine_bark', { rough: false }), roughness: 0.95 })),
  rope: () => once('rope', () => std({ map: ropeTexture(), roughness: 0.95 })),
  net: () => once('net', () => std({ map: netTexture(), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.95, color: 0xa0b0a0 })),
  plastic: (k, color) => once('pla_' + k, () => std({ color, roughness: 0.55, metalness: 0 })),
  darkGlass: () => once('dglass', () => new THREE.MeshPhysicalMaterial({ color: 0x0a0e10, roughness: 0.06, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04 })),
  rockLand: () => once('rockL', () => triplanarMaterial('rock_boulder_dry', { scale: 3.2, color: lin(0.72, 0.72, 0.7), mossAmt: 0.55 })),
  rockSea: () => once('rockS', () => triplanarMaterial('rock_boulder_dry', { scale: 3.5, color: lin(0.55, 0.56, 0.55), mossAmt: 0.25, moss: 0x5a5a3a })),
  foliage: (k, map, alphaTest = 0.5) => once('fol_' + k, () => patch(std({ map, alphaTest, side: THREE.DoubleSide, roughness: 0.82, metalness: 0 }), 'foliage', { noFaceFlip: true })),
  needles: () => M.foliage('needle', needleTexture(), 0.5),
  leaves: () => M.foliage('leaf', leafTexture(), 0.5),
  grass: () => M.foliage('grass', grassTexture(), 0.42),
};
const glassMat = (emissive, intensity = 0) => new THREE.MeshPhysicalMaterial({
  color: 0x0c1113, roughness: 0.05, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, emissive, emissiveIntensity: intensity,
});
const lampGlass = (emissive, intensity = 0) => new THREE.MeshPhysicalMaterial({
  color: 0xf4efe4, roughness: 0.2, metalness: 0, emissive, emissiveIntensity: intensity, clearcoat: 0.6,
});

/* =====================================================================
   geometry helpers
   ===================================================================== */
/** Box/planar projection UVs by dominant normal axis (world-scale tiling, s metres per tile). */
function projUV(geo, s = 1, swapTop = false, ou = 0, ov = 0) {
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const p = geo.attributes.position, n = geo.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    let u, v;
    if (ay >= ax && ay >= az) { u = p.getX(i); v = p.getZ(i); if (swapTop) { const t = u; u = v; v = t; } }
    else if (ax >= az) { u = p.getZ(i); v = p.getY(i); }
    else { u = p.getX(i); v = p.getY(i); }
    uv[i * 2] = u / s + ou; uv[i * 2 + 1] = v / s + ov;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}
function scaleUV(geo, su, sv, ou = 0, ov = 0) {
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su + ou, uv.getY(i) * sv + ov);
  return geo;
}
const Box = (w, h, d, s = 1, swap = false, ou = 0, ov = 0) => projUV(new THREE.BoxGeometry(w, h, d), s, swap, ou, ov);
const Cyl = (rt, rb, h, seg = 12, s = 1, open = false) => scaleUV(new THREE.CylinderGeometry(rt, rb, h, seg, 1, open), Math.max(1, Math.round(Math.PI * (rt + rb) / s)), h / s);
function mk(geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}
/** Cylinder segment between two points (for branches, struts, cables). */
function segGeo(a, b, r0, r1, seg = 6, uvS = 1) {
  const d = V3().subVectors(b, a), len = d.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1, true);
  scaleUV(g, Math.max(1, Math.round(Math.PI * (r0 + r1) / uvS)), len / uvS);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()));
  g.translate(a.x, a.y, a.z);
  return g;
}

/** Merge static meshes of a group by material (cuts draw calls). Lights & instanced meshes untouched. */
function bake(group) {
  group.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const buckets = new Map();
  group.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.userData.keep || Array.isArray(o.material)) return;
    const key = o.material.uuid + (o.geometry.index ? 'i' : 'n') + (o.castShadow ? 'c' : '');
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(o);
  });
  const m4 = new THREE.Matrix4();
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    const geos = list.map((o) => {
      let g = o.geometry.clone();
      for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      g.morphAttributes = {};
      g.applyMatrix4(m4.multiplyMatrices(inv, o.matrixWorld));
      return g;
    });
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, list[0].material);
    mesh.castShadow = list[0].castShadow; mesh.receiveShadow = true;
    for (const o of list) o.parent.remove(o);
    group.add(mesh);
  }
  return group;
}

/* ---------- alpha card builder (foliage) ---------- */
class Cards {
  constructor() { this.p = []; this.n = []; this.uv = []; this.i = []; }
  /** quad centred at c with half-axes U (texture u) and V (texture v); nrm(point)->Vector3 */
  add(c, U, V, nrm, uv = [0, 0, 1, 1]) {
    const b = this.p.length / 3;
    for (const [a, bb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const q = V3(c.x + U.x * a + V.x * bb, c.y + U.y * a + V.y * bb, c.z + U.z * a + V.z * bb);
      const n = nrm(q);
      this.p.push(q.x, q.y, q.z); this.n.push(n.x, n.y, n.z);
      this.uv.push(a < 0 ? uv[0] : uv[2], bb < 0 ? uv[1] : uv[3]);
    }
    this.i.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

/* ---------- vegetation ---------- */
function buildConifer(seed, H) {
  const R = rng(seed), bark = [], C = new Cards();
  const r0 = 0.13 + H * 0.013;
  bark.push(Cyl(0.03, r0, H + 0.4, 10, 1.2, true).translate(0, (H + 0.4) / 2 - 0.4, 0));
  bark.push(Cyl(r0 * 0.95, r0 * 1.6, 0.6, 10, 1.2, true).translate(0, -0.1, 0)); // root flare
  const c0 = H * (0.2 + R() * 0.12), levels = Math.round(H * 0.95), cy = c0 + (H - c0) * 0.3;
  const nrm = (q) => V3(q.x, (q.y - cy) * 0.35 + 0.6, q.z).normalize();
  for (let l = 0; l < levels; l++) {
    const y = c0 + (H - c0 - 0.5) * (l / levels) + (R() - 0.5) * 0.3;
    const f = 1 - (y - c0) / (H - c0);
    const Lb = 0.45 + H * 0.27 * Math.pow(f, 0.9) * (0.85 + R() * 0.3);
    const nb = 4 + Math.floor(R() * 3), a0 = R() * 6.28;
    for (let b = 0; b < nb; b++) {
      const az = a0 + (b / nb) * 6.28 + (R() - 0.5) * 0.5, droop = -0.12 - 0.38 * f + (R() - 0.5) * 0.15;
      const D = V3(Math.cos(az) * Math.cos(droop), Math.sin(droop), Math.sin(az) * Math.cos(droop));
      const B = V3(0, y, 0);
      bark.push(segGeo(B, B.clone().addScaledVector(D, Lb * 0.85), 0.012 + 0.035 * Lb, 0.008, 4, 1));
      const side0 = V3().crossVectors(D, UP).normalize();
      const cl = Math.min(1.25, Lb * 0.75) + 0.25, cw = cl * 0.5;
      const steps = Math.max(1, Math.round((Lb - cl * 0.4) / (cl * 0.55)));
      for (let k = 0; k < steps; k++) {
        const t = Math.min(Lb - cl * 0.5, Lb * 0.12 + k * cl * 0.55 + cl * 0.5);
        const cen = B.clone().addScaledVector(D, t);
        const Dt = D.clone().addScaledVector(UP, 0.12 * k).normalize();
        for (const roll of [-0.2 + (R() - 0.5) * 0.3, 1.0 + R() * 0.3, -1.25 + R() * 0.3]) {
          const S = side0.clone().applyAxisAngle(Dt, roll);
          C.add(cen, Dt.clone().multiplyScalar(cl / 2), S.multiplyScalar(cw / 2), nrm);
        }
      }
    }
  }
  // leader at top
  for (let k = 0; k < 3; k++) {
    const a = k / 3 * Math.PI, S = V3(Math.cos(a), 0, Math.sin(a));
    C.add(V3(0, H - 0.35, 0), V3(0, 0.75, 0), S.multiplyScalar(0.32), nrm);
  }
  return { bark: mergeGeometries(bark), leaves: C.geo() };
}

function buildBroadleaf(seed, H) {
  const R = rng(seed), bark = [], C = new Cards(), tips = [];
  const r0 = 0.17 + H * 0.014;
  const top = V3((R() - 0.5) * 0.5, H * 0.36, (R() - 0.5) * 0.5);
  bark.push(segGeo(V3(0, -0.4, 0), top, r0, r0 * 0.75, 9, 1.2));
  bark.push(Cyl(r0 * 0.9, r0 * 1.5, 0.5, 9, 1.2, true).translate(0, -0.1, 0));
  const grow = (p, dir, len, r, depth) => {
    const end = p.clone().addScaledVector(dir, len);
    bark.push(segGeo(p, end, r, r * 0.68, depth > 1 ? 6 : 4, 1));
    if (depth === 0) { tips.push(end); return; }
    const n = depth === 3 ? 4 : 2 + (R() < 0.5 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.28 + R() * 1.2;
      const nd = dir.clone().add(V3(Math.cos(a) * 0.85, 0.15 + R() * 0.35, Math.sin(a) * 0.85)).normalize();
      grow(end, nd, len * (0.68 + R() * 0.15), r * 0.62, depth - 1);
    }
  };
  grow(top, V3(0, 1, 0), H * 0.2, r0 * 0.75, 3);
  const cc = V3(0, H * 0.68, 0);
  const nrm = (q) => V3().subVectors(q, cc).multiply(V3(1, 0.8, 1)).add(V3(0, 0.6, 0)).normalize();
  for (const t of tips) {
    for (let k = 0; k < 6; k++) {
      const c = t.clone().add(V3((R() - 0.5) * 1.6, (R() - 0.3) * 1.1, (R() - 0.5) * 1.6));
      const s = 1.15 + R() * 0.6;
      const U = V3(R() - 0.5, (R() - 0.5) * 0.6, R() - 0.5).normalize();
      const Vv = V3().crossVectors(U, V3(R() - 0.5, R() - 0.5, R() - 0.5).normalize()).normalize();
      C.add(c, U.multiplyScalar(s / 2), Vv.multiplyScalar(s / 2), nrm);
    }
  }
  return { bark: mergeGeometries(bark), leaves: C.geo() };
}

function buildBush(seed) {
  const R = rng(seed), C = new Cards(), cc = V3(0, 0.35, 0);
  const nrm = (q) => V3().subVectors(q, cc).add(V3(0, 0.5, 0)).normalize();
  for (let k = 0; k < 22; k++) {
    const a = R() * 6.28, rr = Math.sqrt(R()) * 0.9;
    const c = V3(Math.cos(a) * rr, 0.25 + R() * 0.75 * (1 - rr * 0.5), Math.sin(a) * rr * 0.85);
    const s = 0.8 + R() * 0.5;
    const U = V3(R() - 0.5, (R() - 0.5) * 0.8, R() - 0.5).normalize();
    const Vv = V3().crossVectors(U, V3(R() - 0.5, R() - 0.5, R() - 0.5).normalize()).normalize();
    C.add(c, U.multiplyScalar(s / 2), Vv.multiplyScalar(s / 2), nrm);
  }
  return C.geo();
}

function buildGrassClump() {
  const C = new Cards();
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI, S = V3(Math.cos(a), 0, Math.sin(a));
    C.add(V3(0, 0.26, 0), S.multiplyScalar(0.5), V3(0, 0.28, 0), (q) => V3(q.x * 0.3, 1, q.z * 0.3).normalize());
  }
  return C.geo();
}

function rockGeo(seed, detail = 5) {
  const R = rng(seed);
  let g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal'); g.deleteAttribute('uv');
  g = mergeVertices(g);
  const cuts = [];
  for (let i = 0; i < 6; i++) cuts.push([V3(R() - 0.5, (R() - 0.3) * 1.2, R() - 0.5).normalize(), 0.72 + R() * 0.22]);
  const p = g.attributes.position, v = V3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    let r = 1 + fbm3(v.x * 1.4 + seed, v.y * 1.4, v.z * 1.4, 4, seed) * 0.32 + (1 - Math.abs(vnoise3(v.x * 4, v.y * 4, v.z * 4, seed + 5))) * 0.06;
    for (const [n, d] of cuts) { const k = v.dot(n); if (k > 0.05) r = Math.min(r, d / k + fbm3(v.x * 6, v.y * 6, v.z * 6, 2, seed + 9) * 0.03); }
    let y = v.y * r * 0.72;
    if (y < -0.3) y = -0.3 + (y + 0.3) * 0.35;
    p.setXYZ(i, v.x * r, y, v.z * r);
  }
  g.computeVertexNormals();
  return g;
}

/* =====================================================================
   island
   ===================================================================== */
let terrainArrays = null;
function terrainUniforms() {
  if (!terrainArrays) {
    terrainArrays = textureArrayUniforms(
      ['coast_sand_01', 'leafy_grass', 'forest_leaves_02', 'cliff_side', 'coast_sand_rocks_02', 'rock_face_03'],
      [[150, 135, 110], [60, 80, 35], [60, 50, 35], [90, 88, 84], [90, 85, 70], [100, 98, 94]]);
  }
  return terrainArrays;
}

function terrainMaterial() {
  const arr = terrainUniforms();
  const m = std({ color: 0xffffff, roughness: 1, metalness: 0 });
  return patch(m, 'terrain6', {
    uniforms: { tAlb: arr.albedo, tNor: arr.normal },
    vertPars: 'attribute vec4 splat; attribute vec2 splat2; varying vec4 vSplat; varying vec2 vSplat2; varying vec3 vWP; varying vec3 vWN;',
    vertMain: 'vSplat = splat; vSplat2 = splat2;\n' + WORLD_VARY_VERT,
    fragPars: /* glsl */`
      precision highp sampler2DArray;
      uniform sampler2DArray tAlb; uniform sampler2DArray tNor;
      varying vec4 vSplat; varying vec2 vSplat2; varying vec3 vWP; varying vec3 vWN;
      ${MEADOW_GLSL}
      float tLum(vec4 c) { return dot(c.rgb, vec3(0.3, 0.59, 0.11)); }
      vec3 tTriA(float L, vec3 P, vec3 N, float sc) {
        vec3 w = pow(abs(N), vec3(4.0)); w /= dot(w, vec3(1.0));
        vec3 p = P / sc;
        return texture(tAlb, vec3(p.zy, L)).rgb * w.x + texture(tAlb, vec3(p.xz, L)).rgb * w.y + texture(tAlb, vec3(p.xy, L)).rgb * w.z;
      }
      void tPlanar(float L, vec2 xz, float sc, float mv, vec3 N, out vec4 a, out vec3 nW) {
        float ang = 1.9 + L * 1.3;
        vec2 uv1 = xz / sc, uv2 = wRot(xz, ang) / (sc * 1.7) + vec2(0.37, 0.71);
        vec4 a1 = texture(tAlb, vec3(uv1, L)), a2 = texture(tAlb, vec3(uv2, L));
        vec3 n1 = texture(tNor, vec3(uv1, L)).xyz * 2.0 - 1.0, n2 = texture(tNor, vec3(uv2, L)).xyz * 2.0 - 1.0;
        n2.xy = wRot(n2.xy, -ang);
        a = mix(a1, a2, mv);
        vec3 tn = normalize(mix(n1, n2, mv));
        vec3 T = normalize(vec3(1.0, 0.0, 0.0) - N * N.x), B = normalize(vec3(0.0, 0.0, 1.0) - N * N.z);
        nW = normalize(T * tn.x + B * tn.y + N * tn.z);
      }
      void tTri(float L, vec3 P, vec3 N, float sc, out vec4 a, out vec3 nW) {
        vec3 w = pow(abs(N), vec3(4.0)); w /= dot(w, vec3(1.0));
        vec3 p = P / sc;
        a = texture(tAlb, vec3(p.zy, L)) * w.x + texture(tAlb, vec3(p.xz, L)) * w.y + texture(tAlb, vec3(p.xy, L)) * w.z;
        vec3 nX = texture(tNor, vec3(p.zy, L)).xyz * 2.0 - 1.0, nY = texture(tNor, vec3(p.xz, L)).xyz * 2.0 - 1.0, nZ = texture(tNor, vec3(p.xy, L)).xyz * 2.0 - 1.0;
        nX = vec3(nX.xy + N.zy, abs(nX.z) * N.x);
        nY = vec3(nY.xy + N.xz, abs(nY.z) * N.y);
        nZ = vec3(nZ.xy + N.xy, abs(nZ.z) * N.z);
        nW = normalize(nX.zyx * w.x + nY.xzy * w.y + nZ.xyz * w.z);
      }`,
    afterMap: /* glsl */`
      vec3 tN0 = normalize(vWN);
      vec2 txz = vWP.xz;
      float tD = length(vWP - cameraPosition);
      float tmv = smoothstep(0.25, 0.75, wFbm(txz * 0.035));
      vec4 tA0 = vec4(0.0), tA1 = vec4(0.0), tA2 = vec4(0.0), tA3 = vec4(0.0), tA4 = vec4(0.0), tA5 = vec4(0.0);
      vec3 tN_0 = tN0, tN_1 = tN0, tN_2 = tN0, tN_3 = tN0, tN_4 = tN0, tN_5 = tN0;
      vec4 tSw = vSplat; vec2 tSw2 = vSplat2;
      vec3 tMd = meadowTint(txz);
      // 0 sand
      if (tSw.x > 0.004) { tPlanar(0.0, txz, 4.5, tmv, tN0, tA0, tN_0); tA0.rgb *= vec3(0.86, 0.82, 0.76); }
      // 1 meadow soil/grass (photo detail, recoloured to the shared meadow tint)
      if (tSw.y > 0.004) { tPlanar(1.0, txz, 3.2, tmv, tN0, tA1, tN_1);
        float gl = tLum(tA1);
        tA1.rgb = mix(tA1.rgb * vec3(0.62, 0.8, 0.42), tMd * (gl / 0.1) * 0.75, 0.6); }
      // 2 forest floor: dark needle litter with moss patches
      if (tSw.z > 0.004) { tPlanar(2.0, txz, 3.5, tmv, tN0, tA2, tN_2);
        float fl = tLum(tA2);
        float mossP = smoothstep(0.42, 0.68, wFbm(txz * 0.11 + 4.0));
        tA2.rgb = mix(tA2.rgb * vec3(0.5, 0.45, 0.36), vec3(0.03, 0.06, 0.014) * (0.5 + fl * 5.0), mossP * 0.7); }
      // 3 layered cliff rock (triplanar, detail + macro, desaturated cool grey, sediment strata)
      if (tSw.w > 0.004) { tTri(3.0, vWP, tN0, 8.0, tA3, tN_3);
        tA3.rgb = mix(tA3.rgb, tTriA(3.0, vWP + 31.0, tN0, 34.0), 0.35);
        float l3 = tLum(tA3);
        tA3.rgb = mix(vec3(l3), tA3.rgb, 0.18) * vec3(0.6, 0.61, 0.62);
        float st = wNoise(vec2(vWP.y * 1.1, (vWP.x + vWP.z) * 0.025)) * 0.6 + wNoise(vec2(vWP.y * 3.7, vWP.x * 0.08)) * 0.4;
        tA3.rgb *= 0.72 + 0.56 * st; }
      // 4 shore pebbles
      if (tSw2.x > 0.004) { tPlanar(4.0, txz, 3.0, tmv, tN0, tA4, tN_4); tA4.rgb *= 0.85; }
      // 5 crag rock (granite-like, triplanar)
      if (tSw2.y > 0.004) { tTri(5.0, vWP, tN0, 6.0, tA5, tN_5);
        tA5.rgb = mix(tA5.rgb, tTriA(5.0, vWP + 17.0, tN0, 27.0), 0.3);
        float l5 = tLum(tA5); tA5.rgb = mix(vec3(l5), tA5.rgb, 0.22) * vec3(0.66, 0.67, 0.68); }
      // height-aware blend (albedo luminance as height proxy)
      vec4 tH = vec4(tLum(tA0), tLum(tA1), tLum(tA2), tLum(tA3)) * 2.5; vec2 tH2 = vec2(tLum(tA4), tLum(tA5)) * 2.5;
      vec4 tHb = tSw + tH * 0.45 * step(0.004, tSw); vec2 tHb2 = tSw2 + tH2 * 0.45 * step(0.004, tSw2);
      float tMx = max(max(max(tHb.x, tHb.y), max(tHb.z, tHb.w)), max(tHb2.x, tHb2.y)) - 0.22;
      vec4 tWt = max(tHb - tMx, 0.0) * step(0.004, tSw); vec2 tWt2 = max(tHb2 - tMx, 0.0) * step(0.004, tSw2);
      float tSum = max(dot(tWt, vec4(1.0)) + tWt2.x + tWt2.y, 1e-4); tWt /= tSum; tWt2 /= tSum;
      vec4 tAlbR = tA0 * tWt.x + tA1 * tWt.y + tA2 * tWt.z + tA3 * tWt.w + tA4 * tWt2.x + tA5 * tWt2.y;
      vec3 tNW = normalize(tN_0 * tWt.x + tN_1 * tWt.y + tN_2 * tWt.z + tN_3 * tWt.w + tN_4 * tWt2.x + tN_5 * tWt2.y);
      // moss / grass tufts on flat-ish rock tops (not near the water)
      float tRockW = tWt.w + tWt2.y;
      float tMossM = smoothstep(0.6, 0.88, tNW.y + (wFbm(txz * 0.5) - 0.5) * 0.6) * tRockW * smoothstep(2.0, 4.0, vWP.y);
      tAlbR.rgb = mix(tAlbR.rgb, mix(vec3(0.028, 0.05, 0.012), vec3(0.075, 0.1, 0.025), wNoise(txz * 2.5)), tMossM * 0.85);
      // macro variation (breaks up repetition at distance)
      tAlbR.rgb *= 0.82 + 0.36 * wFbm(txz * 0.009);
      // meadow converges to the shared meadow tint (= GPU grass blade colour); soil shows near the camera
      float tFar = smoothstep(12.0, 160.0, tD);
      tAlbR.rgb = mix(tAlbR.rgb, tMd * mix(0.72, 1.0, tFar), clamp(tWt.y * mix(0.45, 0.95, tFar), 0.0, 1.0));
      // forest floor from afar: dark under-canopy tone
      tAlbR.rgb = mix(tAlbR.rgb, vec3(0.025, 0.04, 0.016), tWt.z * smoothstep(60.0, 300.0, tD) * 0.6);
      // wet sand / shoreline
      float tWetTop = 1.2 + (wFbm(txz * 0.15) - 0.5) * 0.7;
      float tWet = 1.0 - smoothstep(tWetTop - 0.9, tWetTop, vWP.y);
      tAlbR.rgb *= mix(1.0, 0.5, tWet);
      float tRough = mix(mix(tAlbR.a, 0.95, tMossM), 0.18, tWet * smoothstep(-1.5, 0.3, vWP.y));
      tNW = normalize(mix(tNW, tN0, tWet * 0.5));
      // underwater: wave ripples in the sand, dark weed patches
      float tUw = 1.0 - smoothstep(-0.8, 0.1, vWP.y);
      if (tUw > 0.0) {
        float ra = 0.7 + (wNoise(txz * 0.015) - 0.5) * 1.4; vec2 rd = vec2(cos(ra), sin(ra));
        float rph = dot(txz, rd) * 2.4 + wNoise(txz * 0.3) * 3.0;
        float weed = smoothstep(0.62, 0.78, wFbm(txz * 0.03 + 3.1)) * smoothstep(-1.5, -3.0, vWP.y) * (tWt.x + tWt2.x * 0.5);
        vec2 rg = rd * (cos(rph) + 0.35 * cos(rph * 2.0 + 1.0)) * 0.09 * tUw * tWt.x * (1.0 - weed);
        tNW = normalize(tNW - vec3(rg.x, 0.0, rg.y));
        tAlbR.rgb = mix(tAlbR.rgb, vec3(0.04, 0.06, 0.02) * (0.6 + 0.8 * wNoise(txz * 1.7)), weed * 0.8);
      }
      // far away: soften normal detail (no shimmer)
      tNW = normalize(mix(tNW, tN0, smoothstep(120.0, 450.0, tD) * 0.5));
      diffuseColor.rgb *= tAlbR.rgb;`,
    afterRough: 'roughnessFactor = tRough;',
    afterMetal: 'metalnessFactor = 0.0;',
    afterNormal: 'normal = normalize((viewMatrix * vec4(tNW, 0.0)).xyz);',
  });
}

function buildTerrain(N = 512) {
  const S = 560, step = S / N, W = N + 1;
  const geo = new THREE.PlaneGeometry(S, S, N, N); geo.rotateX(-Math.PI / 2);
  const p = geo.attributes.position, n = p.count;
  const H = new Float32Array(n);
  for (let i = 0; i < n; i++) H[i] = islandHeight(p.getX(i), p.getZ(i));
  const nor = new Float32Array(n * 3), spl = new Float32Array(n * 4), spl2 = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const ix = i % W, iz = (i / W) | 0;
    const hL = H[iz * W + Math.max(0, ix - 1)], hR = H[iz * W + Math.min(N, ix + 1)];
    const hU = H[Math.max(0, iz - 1) * W + ix], hD = H[Math.min(N, iz + 1) * W + ix];
    const gx = (hR - hL) / (2 * step), gz = (hD - hU) / (2 * step);
    const il = 1 / Math.hypot(gx, 1, gz);
    nor[i * 3] = -gx * il; nor[i * 3 + 1] = il; nor[i * 3 + 2] = -gz * il;
    p.setY(i, H[i]);
    const w = layerWeights(p.getX(i), p.getZ(i), H[i], Math.hypot(gx, gz));
    spl[i * 4] = w[0]; spl[i * 4 + 1] = w[1]; spl[i * 4 + 2] = w[2]; spl[i * 4 + 3] = w[3];
    spl2[i * 2] = w[4]; spl2[i * 2 + 1] = w[5];
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('splat', new THREE.BufferAttribute(spl, 4));
  geo.setAttribute('splat2', new THREE.BufferAttribute(spl2, 2));
  geo.deleteAttribute('uv');
  const idx = geo.index.array, keep = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], d = idx[t + 2];
    if (H[a] > -24.95 || H[b] > -24.95 || H[d] > -24.95) keep.push(a, b, d);
  }
  geo.setIndex(keep);
  geo.computeBoundingSphere();
  const terrain = new THREE.Mesh(geo, terrainMaterial());
  terrain.receiveShadow = true; terrain.castShadow = true; terrain.name = 'terrain';
  return terrain;
}

function instanced(geo, mat, list, cast = true) {
  const im = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
  im.count = list.length;
  list.forEach((e, i) => { im.setMatrixAt(i, e.m); if (e.c) im.setColorAt(i, e.c); });
  im.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.castShadow = cast; im.receiveShadow = true;
  im.computeBoundingSphere();
  return im;
}

/** Vegetation, rocks, stones and driftwood (instanced; trees use distance LOD). */
function populateIsland(g, R, mtx, avoid) {
  const terrain = g.getObjectByName('terrain');
  if (terrain) terrain.onBeforeRender = (r, s, cam) => Veg.updateVegetationLod(cam);
  const tint = (base, gr = 1, b = 0.75) => new THREE.Color(base * 0.86, base * gr, base * b);
  const site = (x, z) => { const h = islandHeight(x, z), sl = slopeAt(x, z); return { h, sl, w: layerWeights(x, z, h, sl) }; };
  // lowest ground under a small footprint (trunks / stems never float on the downhill side)
  const onStack = (x, z) => SEA_STACKS.some(([kx, kz, kr]) => Math.hypot(x - kx, z - kz) < kr * 1.8);
  const low = (x, z, r, h = islandHeight(x, z)) => Math.min(h, islandHeight(x + r, z), islandHeight(x - r, z), islandHeight(x, z + r), islandHeight(x, z - r));

  // ---- conifer forest (jittered grid, clustered by the forest field) ----
  const CON = [[11, 19], [12, 16], [13, 13.5], [14, 10], [15, 6.5]];   // seed, height
  const conV = CON.map(([sd, H]) => ({ n: Veg.buildConifer(sd, H, 0), m: Veg.buildConifer(sd, H, 1), f: Veg.buildConifer(sd, H, 2) }));
  const conL = CON.map(() => []);
  const brdV = [[21, 11], [22, 9], [23, 7]].map(([sd, H]) => ({ n: Veg.buildBroadleaf(sd, H, 0), m: Veg.buildBroadleaf(sd, H, 1), f: Veg.buildBroadleaf(sd, H, 2) }));
  const brdL = brdV.map(() => []);
  const SP = 3.5;
  for (let gx = -235; gx < 235; gx += SP) for (let gz = -235; gz < 235; gz += SP) {
    const x = gx + (R() - 0.5) * SP * 0.95, z = gz + (R() - 0.5) * SP * 0.95;
    const h = islandHeight(x, z);
    if (h < 3.2 || h > 50 || avoid(x, z)) { R(); continue; }
    const sl = slopeAt(x, z);
    if (sl > 0.7) continue;
    const w = layerWeights(x, z, h, sl);
    const ff = forestField(x, z);
    if (w[3] > 0.3 || w[0] > 0.3 || onStack(x, z)) continue;       // no trees on bare rock faces, beach sand or the little sea stacks
    const pCon = w[2] * 0.92 + w[1] * 0.025 + w[5] * 0.08;
    const edge = w[2] > 0.08 && w[2] < 0.75 ? 1 : 0;
    const pBrd = (edge * 0.16 + w[1] * 0.012) * (h < 26 ? 1 : 0.2);
    const r = R();
    if (r < pCon) {
      // size class: tall in the forest core, small at edges / exposed heights
      const core = clamp((ff + 0.1) * 2.2, 0, 1) * (1 - sstep(30, 48, h)) * (1 - sstep(0.4, 0.7, sl));
      const k = R() < 0.12 ? 4 : clamp(Math.floor((1 - core) * 3.2 + R() * 1.6), 0, 4);
      const sc = 0.82 + R() * 0.36;
      conL[k].push({ m: mtx(x, low(x, z, 0.7, h) - 0.2, z, (R() - 0.5) * 0.05, R() * 6.28, (R() - 0.5) * 0.05, sc, sc * (0.9 + R() * 0.2), sc), c: tint(0.62 + R() * 0.3, 1, 0.7 + R() * 0.15) });
    } else if (r < pCon + pBrd) {
      const sc = 0.75 + R() * 0.5;
      brdL[(R() * brdL.length) | 0].push({ m: mtx(x, low(x, z, 0.6, h) - 0.2, z, (R() - 0.5) * 0.06, R() * 6.28, (R() - 0.5) * 0.06, sc, sc * (0.9 + R() * 0.25), sc), c: tint(0.42 + R() * 0.28, 1.05, 0.55 + R() * 0.2) });
    }
  }
  const fir = Veg.VegMat.fir(), lvs = Veg.VegMat.leaves(), bark = Veg.VegMat.bark();
  // 3 LOD levels: full < 25 m, medium < 70 m, crossed cards beyond (dithered crossfades, far level casts no shadow)
  const lvls = (v, leafMat) => [
    [{ geo: v.n.bark, mat: bark, tint: false }, { geo: v.n.leaves, mat: leafMat }],
    [{ geo: v.m.bark, mat: bark, tint: false }, { geo: v.m.leaves, mat: leafMat }],
    [{ geo: v.f.bark, mat: bark, tint: false, cast: false }, { geo: v.f.leaves, mat: leafMat, cast: false }],
  ];
  const withBB = (l) => [...l, { billboard: true, src: l[2] }];   // 4th level: camera-facing 2D impostor
  conV.forEach((v, i) => Veg.lodInstancesN(g, withBB(lvls(v, fir)), conL[i], [25, 70, 300]));
  brdV.forEach((v, i) => Veg.lodInstancesN(g, withBB(lvls(v, lvs)), brdL[i], [25, 65, 280]));

  // ---- shrubs (forest edges, meadows, cliff tops) and ferns (forest floor) ----
  const bushV = [Veg.buildBush(31, 22), Veg.buildBush(32, 16), Veg.buildBush(33, 12)], bushL = [[], [], []];
  const fernV = [Veg.buildFern(41), Veg.buildFern(42)], fernL = [[], []];
  for (let t = 0, nb = 0, nf = 0; t < 140000 && (nb < 900 || nf < 3200); t++) {
    const x = (R() - 0.5) * 460, z = (R() - 0.5) * 460;
    const { h, sl, w } = site(x, z);
    if (h < 2.6 || h > 46 || sl > 0.75 || avoid(x, z, -4) || w[0] > 0.35 || w[3] > 0.45) continue;
    const r = R();
    if (nb < 900 && r < (w[1] * 0.08 + (w[2] > 0.05 && w[2] < 0.8 ? 0.35 : w[2] * 0.06) + w[5] * 0.2)) {
      const sc = 0.55 + R() * 0.9;
      bushL[nb % 3].push({ m: mtx(x, low(x, z, 0.8, h) - 0.1, z, 0, R() * 6.28, 0, sc * 1.15, sc * (0.7 + R() * 0.5), sc * 1.15), c: tint(0.4 + R() * 0.25, 1.05, 0.55 + R() * 0.2) });
      nb++;
    } else if (nf < 3200 && r < w[2] * 0.75 && sl < 0.6) {
      const sc = 0.6 + R() * 0.7;
      fernL[nf % 2].push({ m: mtx(x, low(x, z, 0.4, h) - 0.03, z, (R() - 0.5) * 0.15, R() * 6.28, (R() - 0.5) * 0.15, sc, sc * (0.8 + R() * 0.4), sc), c: tint(0.6 + R() * 0.4, 1, 0.7) });
      nf++;
    }
  }
  bushV.forEach((geo, i) => Veg.lodInstancesN(g, [[{ geo, mat: lvs }]], bushL[i], [], 190));
  fernV.forEach((geo, i) => Veg.lodInstances(g, [{ geo, mat: Veg.VegMat.fern(), cast: false }], [], fernL[i], 90));

  // ---- rocks ----
  const slabV = [rockGeometry(51, 'slab', 7), rockGeometry(52, 'slab', 7), rockGeometry(53, 'boulder', 6)], slabL = [[], [], []];
  const cragV = [rockGeometry(61, 'slab', 6), rockGeometry(62, 'slab', 6)], cragL = [[], []];
  const bouldV = [rockGeometry(71, 'boulder', 4), rockGeometry(72, 'boulder', 3), rockGeometry(73, 'pebble', 3)], bouldL = [[], [], []];
  const stoneV = [rockGeometry(81, 'pebble', 2), rockGeometry(82, 'boulder', 2)], stoneL = [[], []];
  // large rocks also keep out of the breakwater corridor and the harbour entrance lane
  const BW = [[-62, 127], [-53, 141], [-43, 155], [-32, 165], [-22.5, 170.5]];
  const nearBreakwater = (x, z, pad) => {
    for (let i = 0; i < BW.length - 1; i++) {
      const [ax, az] = BW[i], [bx, bz] = BW[i + 1], sx = bx - ax, sz = bz - az;
      const u = clamp(((x - ax) * sx + (z - az) * sz) / (sx * sx + sz * sz), 0, 1);
      if (Math.hypot(x - ax - u * sx, z - az - u * sz) < 5 + pad) return true;
    }
    return false;
  };
  const harbourLane = (x, z, pad) => Math.abs(x) < 50 + pad && z > 110 - pad;
  /**
   * Seat a rock on the terrain: tilt it toward the local slope (align 0..1, capped), sink it until its whole base
   * outline is below the ground (sampled over the footprint), then embed `emb` of its visible height.
   * Returns the instance matrix, or null if it would hang over a drop / be mostly buried.
   * Unit rock: base at local y = -0.3, top around +0.55 -> visible height ~0.85 * sy.
   */
  const qA = new THREE.Quaternion(), qY = new THREE.Quaternion(), qJ = new THREE.Quaternion(), eJ = new THREE.Euler(), nV = V3();
  const seat = (x, z, yaw, sx, sy, sz, align, emb, jitter = 0.08, maxTilt = 0.45, maxSink = 0.6, floor = -99) => {
    const rad = Math.max(sx, sz) * 0.85, d = Math.max(0.6, rad);
    const h0 = islandHeight(x, z);
    let gx = (islandHeight(x + d, z) - islandHeight(x - d, z)) / (2 * d) * align;
    let gz = (islandHeight(x, z + d) - islandHeight(x, z - d)) / (2 * d) * align;
    const gl = Math.hypot(gx, gz), cap = Math.tan(maxTilt);
    if (gl > cap) { gx *= cap / gl; gz *= cap / gl; }
    // lowest base-plane offset that keeps the base outline under the terrain (centre + two rings)
    let base = 0, lo = h0, hi = h0;
    for (let k = 0; k < 12; k++) {
      const a = k / 12 * 6.283 + yaw, rr = (k & 1) ? rad : rad * 0.5, dx = Math.cos(a) * rr, dz = Math.sin(a) * rr;
      // below `floor` the underside is hidden under the sea surface (rock rests on a wave-cut ledge at the foot)
      const th = Math.max(floor, islandHeight(x + dx, z + dz));
      lo = Math.min(lo, th); hi = Math.max(hi, th);
      base = Math.min(base, th - h0 - (gx * dx + gz * dz));
    }
    const H = 0.85 * sy, sink = -base;
    if (sink > maxSink * H) return null;                     // would be swallowed by the slope / hang over a drop
    nV.set(-gx, 1, -gz).normalize();
    qA.setFromUnitVectors(UP, nV);
    qY.setFromAxisAngle(UP, yaw);
    qJ.setFromEuler(eJ.set((R() - 0.5) * jitter, 0, (R() - 0.5) * jitter));
    const q4 = qA.multiply(qY).multiply(qJ);
    const y = h0 + base + 0.3 * sy - emb * H;
    return { m: new THREE.Matrix4().compose(V3(x, y, z), q4, V3(sx, sy, sz)), lo, hi };
  };
  for (let t = 0, n1 = 0, n2 = 0, n3 = 0, n4 = 0; t < 160000; t++) {
    const x = (R() - 0.5) * 480, z = (R() - 0.5) * 480;
    const h = islandHeight(x, z);
    if (h < -6 || h > 58 || avoid(x, z, 2)) continue;
    const sl = slopeAt(x, z), w = layerWeights(x, z, h, sl);
    const r = R(), yaw = R() * 6.28;
    if (n1 < 260 && w[3] > 0.35 && h < 32 && r < 0.5) {       // cliff chunks along steep faces / sea cliffs
      // smaller on steeper ground so they don't overhang the face
      const sc = (2.2 + R() * R() * 5) * (1 - 0.35 * clamp(sl - 0.6, 0, 1)), sx = sc * (1 + R() * 0.45), sy = sc * (0.6 + R() * 0.5), sz = sc * (1 + R() * 0.4);
      const rr = Math.max(sx, sz);
      if (avoid(x, z, 2 + rr) || nearBreakwater(x, z, rr) || harbourLane(x, z, rr)) continue;
      const s = seat(x, z, yaw, sx, sy, sz, 0.6, 0.12, 0.12, 0.5, 1.5, -1.3);
      if (!s) continue;
      slabL[n1 % 3].push(s);
      n1++;
    } else if (n2 < 90 && w[5] > 0.3 && r < 0.25) {                    // crag boulders / outcrops
      const sc = 1.2 + R() * R() * 4, sx = sc * (0.9 + R() * 0.4), sy = sc * (0.6 + R() * 0.55), sz = sc * (0.9 + R() * 0.4);
      const rr = Math.max(sx, sz);
      if (avoid(x, z, 2 + rr) || harbourLane(x, z, rr)) continue;
      const s = seat(x, z, yaw, sx, sy, sz, 0.6, 0.22, 0.15, 0.45, 0.85);
      if (!s) continue;
      cragL[n2 % 2].push(s);
      n2++;
    } else if (n3 < 260 && h > 3 && (w[1] + w[2]) > 0.5 && w[0] < 0.2 && r < 0.035) {  // mossy boulders in meadows and forest
      const sc = 0.4 + R() * R() * 2.4, sx = sc * (0.8 + R() * 0.5), sy = sc * (0.6 + R() * 0.5), sz = sc * (0.8 + R() * 0.5);
      if (avoid(x, z, 2 + Math.max(sx, sz))) continue;
      const s = seat(x, z, yaw, sx, sy, sz, 0.8, 0.28, 0.3, 0.5);
      if (!s) continue;
      bouldL[n3 % 3].push(s);
      n3++;
    } else if (n4 < 1100 && h > -2 && h < 3.2 && (w[0] + w[4]) > 0.4 && r < 0.45 && !(Math.abs(x) < 34 && z > 88) && !nearBreakwater(x, z, 0)) { // beach stones
      const sc = 0.1 + R() * R() * 0.65;
      const s = seat(x, z, yaw, sc * (0.8 + R() * 0.6), sc * (0.5 + R() * 0.4), sc * (0.8 + R() * 0.6), 0.9, 0.3, 0.4, 0.6);
      if (!s) continue;
      stoneL[n4 % 2].push(s);
      n4++;
    }
    if (n1 >= 260 && n2 >= 90 && n3 >= 260 && n4 >= 1100) break;
  }
  slabV.forEach((geo, i) => g.add(instanced(geo, RockMat.cliff(), slabL[i])));
  cragV.forEach((geo, i) => g.add(instanced(geo, RockMat.crag(), cragL[i])));
  bouldV.forEach((geo, i) => g.add(instanced(geo, RockMat.mossy(), bouldL[i])));
  stoneV.forEach((geo, i) => Veg.lodInstances(g, [{ geo, mat: RockMat.stone(), cast: false }], [], stoneL[i], 170));

  // ---- driftwood on the sandy beaches ----
  const driftV = [Veg.buildDriftwood(91), Veg.buildDriftwood(92), Veg.buildDriftwood(93)], driftL = [[], [], []];
  for (let t = 0, n = 0; t < 60000 && n < 24; t++) {
    const x = (R() - 0.5) * 460, z = (R() - 0.5) * 460, h = islandHeight(x, z);
    if (h < 1.5 || h > 2.9 || avoid(x, z, 6) || (Math.abs(x) < 40 && z > 80)) continue;
    const w = layerWeights(x, z, h, slopeAt(x, z));
    if (w[0] < 0.6) continue;
    const sc = 0.8 + R() * 0.5;
    driftL[n % 3].push({ m: mtx(x, low(x, z, 1.4, h) - 0.1, z, (R() - 0.5) * 0.08, R() * 6.28, (R() - 0.5) * 0.08, sc, sc, sc) });
    n++;
  }
  driftV.forEach((geo, i) => Veg.lodInstancesN(g, [[{ geo, mat: Veg.VegMat.driftwood() }]], driftL[i], [], 150));
}

export function createIsland() {
  const g = new THREE.Group(); g.name = 'island';
  const terrainHi = buildTerrain(512);
  const terrainMid = buildTerrain(200); terrainMid.name = 'terrainMid';
  const terrainLo = buildTerrain(96); terrainLo.name = 'terrainLow';
  // shadows come from a cheap invisible proxy (writes only into the shadow maps)
  const shadowProxy = buildTerrain(160); shadowProxy.name = 'terrainShadow';
  shadowProxy.material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  shadowProxy.castShadow = true; shadowProxy.receiveShadow = false;
  for (const t of [terrainHi, terrainMid, terrainLo]) t.castShadow = false;
  g.add(terrainHi, terrainMid, terrainLo, shadowProxy);
  // whole-island terrain LOD (distance from the island centre)
  addLOD(new THREE.Vector3(0, 0, 0), [{ object: terrainHi, max: 420 }, { object: terrainMid, max: 1000 }, { object: terrainLo, max: Infinity }]);

  // lighthouse spot (east rocky point)
  const la = -0.25; let lr = 120;
  for (let r = 120; r < 240; r++) if (islandHeight(r * Math.cos(la), r * Math.sin(la)) > 2.5) lr = r;
  lr -= 10;                                   // keep the plinth + base rocks back from the cliff edge
  const lx = lr * Math.cos(la), lz = lr * Math.sin(la);
  const avoid = (x, z, pad = 0) => (Math.abs(x) < 46 + pad && z > 76 - pad) || Math.hypot(x - lx, z - lz) < 15 + pad;   // clearing around the lighthouse

  const R = rng(1337), q = new THREE.Quaternion(), e = new THREE.Euler(), s = V3();
  const mtx = (x, y, z, rx, ry, rz, sx, sy, sz) => new THREE.Matrix4().compose(V3(x, y, z), q.setFromEuler(e.set(rx, ry, rz)), s.set(sx, sy, sz));
  const col = (h, sa, l) => new THREE.Color().setHSL(h, sa, l, THREE.SRGBColorSpace);

  populateIsland(g, R, mtx, avoid);
  const rockV = [rockGeo(41, 5), rockGeo(42, 5), rockGeo(43, 5)];

  // ---- lighthouse ----
  const lh = buildLighthouse(rockV);
  // plinth rests on the lowest ground under its footprint (never overhangs a dip)
  let lhY = islandHeight(lx, lz);
  for (let k = 0; k < 8; k++) lhY = Math.min(lhY, islandHeight(lx + Math.cos(k * 0.785) * 3, lz + Math.sin(k * 0.785) * 3));
  lh.position.set(lx, lhY, lz);
  g.add(lh);
  g.userData.lampLight = lh.userData.lampLight;
  g.userData.lampMaterial = lh.userData.lampMaterial;
  g.userData.lighthouse = lh;
  return g;
}

function buildLighthouse(rockV) {
  const lh = new THREE.Group(), R = rng(77);
  const white = M.plaster('lhWhite', lin(1.05, 1.03, 0.98)), red = M.plaster('lhRed', lin(0.75, 0.1, 0.07));
  const iron = M.paint('lhIron', 0x1d2022, 0.25, 0.5);
  // base rocks + plinth
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * 6.28 + R() * 0.3, rr = 3.4 + R() * 2.2, sc = 1 + R() * 1.4;
    const m = mk(rockV[i % 3], RockMat.cliff(), Math.cos(a) * rr, -0.6, Math.sin(a) * rr, (R() - 0.5) * 0.4, R() * 6, (R() - 0.5) * 0.4);
    m.scale.set(sc * 1.2, sc, sc * 1.1); lh.add(m);
  }
  lh.add(mk(Cyl(2.7, 3.0, 1.4, 32, 2), M.concrete(), 0, 0.2, 0));
  // tower (lathe sections with painted bands)
  const rAt = (y) => 1.95 - 0.062 * y;
  const bands = [[0.9, 3.6, white], [3.6, 5.0, red], [5.0, 7.9, white], [7.9, 9.3, red], [9.3, 10.6, white]];
  for (const [y0, y1, m] of bands) {
    const pts = []; for (let k = 0; k <= 4; k++) { const y = y0 + (y1 - y0) * k / 4; pts.push(new THREE.Vector2(rAt(y), y)); }
    const geo = new THREE.LatheGeometry(pts, 40);
    scaleUV(geo, Math.round(2 * Math.PI * rAt(y0) / 2.5), (y1 - y0) / 2.5);
    lh.add(mk(geo, m));
  }
  // door + windows
  lh.add(mk(Box(0.95, 1.9, 0.25, 2), M.darkWood(), 0, 1.95, rAt(1.9) - 0.04));
  lh.add(mk(Box(1.15, 0.12, 0.3), white, 0, 2.95, rAt(2.9)));
  for (const [y, a] of [[5.8, 2.2], [8.5, -1.0]]) {
    const r = rAt(y) - 0.03, w = mk(Box(0.38, 0.6, 0.12), M.darkGlass(), Math.sin(a) * r, y, Math.cos(a) * r, 0, a, 0);
    lh.add(w, mk(Box(0.5, 0.08, 0.2), white, Math.sin(a) * (r + 0.03), y - 0.36, Math.cos(a) * (r + 0.03), 0, a, 0));
  }
  // gallery + railing
  lh.add(mk(Cyl(2.05, 1.6, 0.35, 32, 2), iron, 0, 10.75, 0));
  for (const y of [11.25, 11.85]) lh.add(mk(new THREE.TorusGeometry(1.98, 0.025, 6, 48).rotateX(Math.PI / 2), iron, 0, y, 0));
  for (let k = 0; k < 20; k++) { const a = k / 20 * 6.28; lh.add(mk(Cyl(0.02, 0.02, 0.95, 5), iron, Math.cos(a) * 1.98, 11.4, Math.sin(a) * 1.98)); }
  // lantern room
  lh.add(mk(Cyl(1.15, 1.15, 0.5, 24, 2), iron, 0, 11.15, 0));
  const lampMat = lampGlass(0xfff0c8, 2.0);
  const glass = mk(new THREE.CylinderGeometry(1.0, 1.0, 1.4, 24, 1, true), lampMat, 0, 12.1, 0); glass.castShadow = false;
  lh.add(glass);
  lh.add(mk(new THREE.SphereGeometry(0.35, 16, 12), lampGlass(0xfff4d8, 3.0), 0, 12.1, 0));
  for (let k = 0; k < 8; k++) { const a = k / 8 * 6.28; lh.add(mk(Box(0.05, 1.45, 0.05), iron, Math.cos(a) * 1.0, 12.1, Math.sin(a) * 1.0, 0, -a, 0)); }
  lh.add(mk(Cyl(1.12, 1.12, 0.1, 24), iron, 0, 12.85, 0));
  const dome = new THREE.SphereGeometry(1.12, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2);
  lh.add(mk(dome, M.paint('lhDome', 0x5a1612, 0.3, 0.6), 0, 12.88, 0));
  lh.add(mk(new THREE.SphereGeometry(0.14, 12, 8), iron, 0, 14.05, 0));
  lh.add(mk(Cyl(0.02, 0.02, 0.9, 4), M.steel(), 0, 14.5, 0));
  const lampLight = new THREE.PointLight(0xfff0c0, 0, 150, 1.5); lampLight.position.y = 12.1; lh.add(lampLight);
  bake(lh);
  lh.userData.lampLight = lampLight;
  lh.userData.lampMaterial = lampMat;
  return lh;
}

/* =====================================================================
   props
   ===================================================================== */
function makeBarrel(kind = 'wood', color = 0x7a1e18) {
  const o = new THREE.Group();
  if (kind === 'wood') {
    const pts = []; pts.push(new THREE.Vector2(0.001, 0));
    for (let k = 0; k <= 12; k++) { const y = k / 12 * 0.9; pts.push(new THREE.Vector2(0.27 + 0.05 * Math.sin(Math.PI * y / 0.9), y)); }
    pts.push(new THREE.Vector2(0.001, 0.9));
    const geo = new THREE.LatheGeometry(pts, 24); scaleUV(geo, 1, 0.45);
    o.add(mk(geo, M.planks('barrel', lin(1.6, 1.25, 0.9)), 0, -0.45, 0));
    for (const y of [0.08, 0.28, 0.62, 0.82]) {
      const r = 0.27 + 0.05 * Math.sin(Math.PI * y / 0.9) + 0.006;
      o.add(mk(new THREE.TorusGeometry(r, 0.013, 6, 28).rotateX(Math.PI / 2), M.paint('hoop', 0x2a2522, 0.6, 0.6), 0, y - 0.45, 0));
    }
  } else {
    const pts = [[0.001, 0], [0.285, 0], [0.295, 0.015], [0.29, 0.04], [0.29, 0.28], [0.302, 0.295], [0.302, 0.305], [0.29, 0.32], [0.29, 0.58],
      [0.302, 0.595], [0.302, 0.605], [0.29, 0.62], [0.29, 0.86], [0.295, 0.885], [0.285, 0.9], [0.001, 0.9]].map(([r, y]) => new THREE.Vector2(r, y));
    const geo = new THREE.LatheGeometry(pts, 28); scaleUV(geo, 1.8, 0.9);
    o.add(mk(geo, M.paint('drum' + color, color, 0.55, 0.4), 0, -0.45, 0));
  }
  return o;
}
function makeCrate(sz = 1, R = Math.random) {
  const o = new THREE.Group(), h = sz / 2, t = sz * 0.09, w = M.crateWood(), d = M.planks('crateFrame', lin(1.7, 1.4, 1.0));
  o.add(mk(Box(sz * 0.94, sz * 0.94, sz * 0.94, 1.6, false, R(), R()), w));
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) o.add(mk(Box(t, sz, t, 1.6, false, R()), d, x * (h - t / 2), 0, z * (h - t / 2)));
  for (const y of [-1, 1]) {
    o.add(mk(Box(sz, t, t, 1.6), d, 0, y * (h - t / 2), h - t / 2), mk(Box(sz, t, t, 1.6), d, 0, y * (h - t / 2), -h + t / 2));
    o.add(mk(Box(t, t, sz, 1.6), d, h - t / 2, y * (h - t / 2), 0), mk(Box(t, t, sz, 1.6), d, -h + t / 2, y * (h - t / 2), 0));
  }
  o.add(mk(Box(sz * 1.25, t * 0.8, t * 0.5, 1.6), d, 0, 0, h, 0, 0, Math.PI / 4));
  o.add(mk(Box(sz * 1.25, t * 0.8, t * 0.5, 1.6), d, 0, 0, -h, 0, 0, -Math.PI / 4));
  return o;
}
function ropeCoil(r = 0.32, turns = 4) {
  const pts = [];
  for (let k = 0; k <= turns * 24; k++) { const a = k / 24 * Math.PI * 2, rr = r - (k / (turns * 24)) * r * 0.45; pts.push(V3(Math.cos(a) * rr, 0.035 + Math.floor(k / 24) * 0.012, Math.sin(a) * rr)); }
  const geo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), turns * 40, 0.035, 6);
  scaleUV(geo, turns * r * 6, 1);
  return mk(geo, M.rope());
}
function fishBoxes(n, color = 0x2a5c8f) {
  const o = new THREE.Group(), m = M.plastic('fb' + color, color);
  for (let i = 0; i < n; i++) {
    const b = new THREE.Group();
    b.add(mk(Box(0.8, 0.04, 0.5), m, 0, 0.02, 0));
    for (const s of [-1, 1]) { b.add(mk(Box(0.8, 0.28, 0.035), m, 0, 0.16, s * 0.235)); b.add(mk(Box(0.035, 0.28, 0.5), m, s * 0.385, 0.16, 0)); }
    b.position.y = i * 0.29; b.rotation.y = (i % 2) * 0.06;
    o.add(b);
  }
  return o;
}
function lifeRing() {
  const o = new THREE.Group();
  o.add(mk(new THREE.TorusGeometry(0.3, 0.065, 10, 32), M.plastic('lifering', 0xd4521c)));
  for (let k = 0; k < 4; k++) o.add(mk(new THREE.TorusGeometry(0.3, 0.068, 10, 6, Math.PI / 8), M.plastic('white', 0xe8e6e0), 0, 0, 0, 0, 0, k * Math.PI / 2));
  return o;
}
function hangingNet(w, h, seed) {
  const R = rng(seed), geo = new THREE.PlaneGeometry(w, h, 12, 14), p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), t = (h / 2 - y) / h;
    p.setXYZ(i, x * (1 - t * 0.25) + Math.sin(y * 3 + seed) * 0.05, y, Math.sin(x * 2.5 + y * 1.7 + seed) * 0.12 * t + (R() - 0.5) * 0.04);
  }
  geo.computeVertexNormals();
  scaleUV(geo, w / 0.35, h / 0.35);
  return mk(geo, M.net());
}

/* =====================================================================
   port
   ===================================================================== */
export function createPort() {
  // the harbour village lives in js/port/port.js; shared helpers are passed in (no circular import)
  const port = buildPort({
    M, mk, Box, Cyl, segGeo, scaleUV, projUV, bake, rng, islandHeight, glassMat, lampGlass, lin, V3, patch, rockGeo,
    makeBarrel, makeCrate, ropeCoil, fishBoxes, lifeRing, hangingNet,
  });
  // town LOD: small pieces (props, lamps, ropes, fenders, signs...) are hidden when the camera is far away
  const g = port.group, sph = new THREE.Sphere(), center = new THREE.Vector3(0, 0, 130);
  g.updateWorldMatrix(true, true);
  for (const o of [...g.children]) {
    if (o.isLight) continue;
    let r = 0;
    o.traverse((c) => {
      if (!c.isMesh || !c.geometry) return;
      if (!c.geometry.boundingSphere) c.geometry.computeBoundingSphere();
      sph.copy(c.geometry.boundingSphere).applyMatrix4(c.matrixWorld);
      if (c.isInstancedMesh) r = Math.max(r, 0.5);               // instanced props: small by definition
      else r = Math.max(r, sph.radius);
    });
    if (r > 0 && r < 3.0) addCull(o, 280, center);
    else if (r >= 3.0 && r < 9.0) addCull(o, 900, center);
  }
  return port;
}

/* =====================================================================
   hull builder (smooth, indexed, UV'd)
   ===================================================================== */
function buildHull(o) {
  const L = o.len, B = o.beam / 2, NS = o.stations || 56, NG = o.girth || 18, uMax = o.uMax ?? 1;
  const free = o.free, sheerRise = o.sheer, D = o.depth, rake = o.rake ?? 0.6, flare = o.flare ?? 0.12;
  const dims = (u) => ({
    b: Math.max(0.0, B * (u < 0.55 ? Math.pow(Math.sin(Math.min(u / 0.55, 1) * Math.PI / 2), 0.75) : 1 - 0.1 * ((u - 0.55) / 0.45) ** 2)),
    s: free + sheerRise * Math.pow(1 - u, 2.2),
    k: -(0.2 * D + 0.8 * D * sstep(0, 0.4, u)) * (1 - 0.12 * u * u),
    q: 0.72 + 0.22 * u,
  });
  const zAt = (u) => -L / 2 + u * L;
  const pt = (u, t, side) => {
    const { b, s, k, q } = dims(u), th = t * Math.PI / 2;
    const x = side * b * Math.sin(th) * (1 + flare * (1 - u) ** 2 * t ** 3);
    const y = k + (s - k) * Math.pow(1 - Math.cos(th), q);
    return [x, y, zAt(u) + rake * (1 - u) ** 3 * (1 - t)];
  };
  const tAtY = (u, y) => { const { s, k, q } = dims(u); const r = clamp((y - k) / (s - k), 0, 1); return Math.acos(clamp(1 - Math.pow(r, 1 / q), -1, 1)) / (Math.PI / 2); };
  const C = 2 * NG + 1, P = [], UV = [], SH = [], I = [], uvS = o.uvScale || 1.5;
  for (let i = 0; i <= NS; i++) {
    const u = Math.pow(i / NS, 1.35) * uMax;
    for (let j = 0; j < C; j++) {
      const t = Math.abs(j - NG) / NG, side = j < NG ? -1 : 1;
      const p = pt(u, t, side);
      P.push(p[0], p[1], p[2]);
      if (o.uvSwap) UV.push(p[1] / uvS, p[2] / uvS); else UV.push(p[2] / uvS, p[1] / uvS);
      SH.push(dims(u).s);
    }
  }
  for (let i = 0; i < NS; i++) for (let j = 0; j < C - 1; j++) {
    const a = i * C + j, b = (i + 1) * C + j, c = b + 1, d = a + 1;
    I.push(a, b, c, a, c, d);
  }
  const base = P.length / 3;
  let transomStart = -1;
  if (o.transom !== false) {
    const u = uMax, { s, k } = dims(u);
    transomStart = I.length;
    const cen = [0, (s + k) / 2, zAt(u)];
    P.push(...cen); UV.push(0, cen[1] / uvS); SH.push(s);
    for (let j = 0; j < C; j++) { const q = (NS * C + j) * 3; P.push(P[q], P[q + 1], P[q + 2]); UV.push(P[q] / uvS, P[q + 1] / uvS); SH.push(s); }
    for (let j = 0; j < C - 1; j++) I.push(base, base + 1 + j, base + 2 + j);
    I.push(base, base + C, base + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  geo.setAttribute('aSheer', new THREE.Float32BufferAttribute(SH, 1));
  geo.setIndex(I);
  geo.computeVertexNormals();
  // make sure the shell faces outward (starboard sheer normal +x, transom normal +z)
  const nA = geo.attributes.normal, chk = Math.floor(NS / 2) * C + (C - 2);
  if (nA.getX(chk) < 0) {
    for (let t = 0; t < (transomStart < 0 ? I.length : transomStart); t += 3) { const tmp = I[t + 1]; I[t + 1] = I[t + 2]; I[t + 2] = tmp; }
  }
  if (transomStart >= 0) {
    const a = V3().fromArray(P, I[transomStart] * 3), b = V3().fromArray(P, I[transomStart + 1] * 3), c = V3().fromArray(P, I[transomStart + 2] * 3);
    const fn = V3().subVectors(b, a).cross(V3().subVectors(c, a));
    if (fn.z < 0) for (let t = transomStart; t < I.length; t += 3) { const tmp = I[t + 1]; I[t + 1] = I[t + 2]; I[t + 2] = tmp; }
  }
  geo.setIndex(I);
  geo.computeVertexNormals();
  return { geo, dims, pt, zAt, tAtY, rake };
}

function hullMaterial() {
  const t = pbr('rusty_painted_metal', { diff: false });
  const m = std({ normalMap: t.normalMap, roughnessMap: t.roughnessMap, aoMap: tex('rusty_painted_metal_ao.jpg'), aoMapIntensity: 1.0, roughness: 1, metalness: 0.3, side: THREE.DoubleSide, normalScale: new THREE.Vector2(0.9, 0.9) });
  patch(m, 'hull', {
    uniforms: {
      tRust: { value: tex('rust_coarse_01_diff.jpg', true) }, tWear: { value: tex('rusty_painted_metal_diff.jpg', true) },
      uTop: { value: new THREE.Color(0x14304a) }, uStripe: { value: new THREE.Color(0xe6e2d6) },
      uBoot: { value: new THREE.Color(0x111111) }, uBottom: { value: new THREE.Color(0x7a2016) },
    },
    vertPars: 'attribute float aSheer; varying float vSheer; varying vec3 vHP;',
    vertMain: 'vSheer = aSheer; vHP = position;',
    fragPars: 'uniform sampler2D tRust; uniform sampler2D tWear; uniform vec3 uTop; uniform vec3 uStripe; uniform vec3 uBoot; uniform vec3 uBottom; varying float vSheer; varying vec3 vHP;',
    afterMap: /* glsl */`
      float hy = vHP.y;
      vec3 paint = hy < 0.05 ? uBottom : (hy < 0.17 ? uBoot : uTop);
      paint = mix(paint, uStripe, step(vSheer - 0.11, hy));
      vec2 ruv = vec2(vHP.z + vHP.x * 1.7, hy);
      float streak = wNoise(vec2(ruv.x * 9.0, hy * 0.7)) * 0.55 + wFbm(ruv * 2.2) * 0.45;
      float topW = smoothstep(vSheer - 0.7, vSheer - 0.05, hy);
      float rM = smoothstep(0.66, 0.8, streak + topW * 0.12) * step(0.17, hy);
      rM = max(rM, smoothstep(0.72, 0.85, wFbm(ruv * 5.0 + 3.0)) * 0.8);
      vec3 rustC = texture2D(tRust, ruv * 0.7).rgb;
      vec3 wear = texture2D(tWear, vNormalMapUv).rgb;
      float wl = dot(wear, vec3(0.299, 0.587, 0.114));
      float wearRust = smoothstep(0.14, 0.32, wear.r - wear.b) * 0.6;
      rM = max(rM, wearRust * step(0.17, hy));
      paint *= mix(0.7, 1.25, smoothstep(0.1, 0.7, wl));
      vec3 hc = mix(paint, mix(rustC, wear, 0.5) * 0.85, rM);
      float grime = (1.0 - smoothstep(0.0, 0.22, abs(hy - 0.06))) * (0.4 + 0.4 * wNoise(ruv * 6.0));
      hc = mix(hc, vec3(0.06, 0.075, 0.045), grime);
      diffuseColor.rgb = hc;`,
    afterRough: 'roughnessFactor = mix(roughnessFactor * 0.75, 0.92, max(rM, grime));',
    afterMetal: 'metalnessFactor = mix(0.3, 0.05, rM);',
  });
  return parallax(m, tex('rusty_painted_metal_disp.jpg'), 0.018, 'pomHull');
}

/* =====================================================================
   boat
   ===================================================================== */
export function createBoatModel() {
  const g = new THREE.Group(); g.name = 'boat';
  const R = rng(9);
  const H = buildHull({ len: 7, beam: 2.7, depth: 0.85, free: 1.0, sheer: 0.5, rake: 0.65, flare: 0.14 });
  const hull = mk(H.geo, hullMaterial()); hull.userData.keep = true; g.add(hull);
  const BW = 0.42; // bulwark height
  const deckY = (u) => H.dims(u).s - BW;

  // deck
  {
    const P = [], UV = [], I = [], NS = 40;
    for (let i = 0; i <= NS; i++) {
      const u = 0.03 + (i / NS) * 0.965, y = deckY(u), t = H.tAtY(u, y);
      const pr = H.pt(u, t, 1), hw = Math.max(0, pr[0] - 0.03);
      for (const s of [-1, 1]) { P.push(s * hw, y, pr[2]); UV.push(s * hw / 2, pr[2] / 2); }
      if (i < NS) { const a = i * 2; I.push(a, a + 2, a + 3, a, a + 3, a + 1); }
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    dg.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
    dg.setIndex(I); dg.computeVertexNormals();
    if (dg.attributes.normal.getY(0) < 0) { for (let k = 0; k < I.length; k += 3) { const t = I[k + 1]; I[k + 1] = I[k + 2]; I[k + 2] = t; } dg.setIndex(I); dg.computeVertexNormals(); }
    g.add(mk(dg, M.planks('deck', lin(1.25, 1.15, 1.0))));
  }
  // gunwale cap rail + rubbing strake
  const capMat = M.paint('cap', 0xe6e2d6, 0.25, 0.3);
  for (const [tt, r, off, mat] of [[1, 0.045, 0.0, capMat], [0.93, 0.04, 0.02, M.paint('rubstrake', 0x1a1a1a, 0.4, 0.3)]]) {
    const pts = [];
    for (let k = 0; k <= 30; k++) { const u = k / 30; const p = H.pt(u, tt, -1); pts.push(V3(p[0] - off, p[1], p[2])); }
    for (let k = 30; k >= 0; k--) { const u = k / 30; const p = H.pt(u, tt, 1); pts.push(V3(p[0] + off, p[1], p[2])); }
    g.add(mk(scaleUV(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 140, r, 6), 20, 1), mat));
  }
  // keel skeg + rudder
  const darkRed = M.paint('antifoul', 0x6a1c14, 0.3, 0.2);
  g.add(mk(Box(0.12, 0.25, 4.6, 1.5), darkRed, 0, H.dims(0.6).k - 0.08, 0.4));
  g.add(mk(Box(0.06, 0.65, 0.5, 1.5), darkRed, 0, -0.5, 3.55));

  // wheelhouse
  const wz = -0.3, wy = deckY(0.45) - 0.02, wh = 1.45, ww = 1.6;
  const cabMat = M.paint('cabin', 0xe9e6de, 0.22, 0.3);
  const cab = new THREE.Group(); cab.position.set(0, wy, wz); g.add(cab);
  {
    const sh = new THREE.Shape(); sh.moveTo(0.85, 0); sh.lineTo(-0.8, 0); sh.lineTo(-0.95, wh); sh.lineTo(0.85, wh); sh.closePath();
    const ex = new THREE.ExtrudeGeometry(sh, { depth: ww - 0.08, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 3 });
    const p = ex.attributes.position;
    for (let i = 0; i < p.count; i++) { const sx = p.getX(i), sy = p.getY(i), ez = p.getZ(i); p.setXYZ(i, -(ez - (ww - 0.08) / 2), sy, sx); }
    ex.deleteAttribute('normal'); ex.computeVertexNormals();
    projUV(ex, 1.5);
    cab.add(mk(ex, cabMat));
  }
  cab.add(mk(Box(ww + 0.06, 0.2, 1.78, 1.5), M.paint('cabBase', 0x14304a, 0.35, 0.3), 0, 0.1, -0.02));
  cab.add(mk(Box(ww + 0.3, 0.08, 2.05, 1.5), cabMat, 0, wh + 0.04, -0.08));
  const winMat = glassMat(0xffc070, 0);
  const blk = M.rubber();
  const pane = (w, h, x, y, z, rx, ry) => {
    const pg = new THREE.Group(); pg.position.set(x, y, z); pg.rotation.set(rx, ry, 0);
    const gl = mk(new THREE.PlaneGeometry(w, h), winMat); gl.castShadow = false; pg.add(gl);
    pg.add(mk(Box(w + 0.07, h + 0.07, 0.015), blk, 0, 0, -0.01));
    cab.add(pg);
  };
  const rakeA = Math.atan2(0.15, wh);
  for (const x of [-0.53, 0, 0.53]) { const y = 1.02; pane(0.46, 0.52, x, y, -0.8 - 0.15 * (y / wh) - 0.05, -rakeA, Math.PI); }
  for (const s of [-1, 1]) for (const z of [-0.4, 0.28]) pane(0.5, 0.44, s * (ww / 2 + 0.005), 1.02, z, 0, s * Math.PI / 2);
  cab.add(mk(Box(0.62, 1.15, 0.05, 1.5), M.paint('door', 0x14304a, 0.3, 0.3), 0.3, 0.68, 0.895));
  cab.add(mk(new THREE.CircleGeometry(0.12, 16), M.darkGlass(), 0.3, 0.98, 0.925));
  const ring = lifeRing(); ring.position.set(-ww / 2 - 0.08, 0.95, 0.35); ring.rotation.y = Math.PI / 2; cab.add(ring);
  // roof gear
  cab.add(mk(Cyl(0.07, 0.07, 0.35, 10), cabMat, 0.1, wh + 0.25, 0.1));
  cab.add(mk(Box(1.0, 0.07, 0.12, 1), cabMat, 0.1, wh + 0.45, 0.1, 0, 0.6, 0));
  for (const [x, z, hh] of [[0.6, 0.6, 1.8], [-0.6, 0.6, 1.4]]) cab.add(mk(Cyl(0.008, 0.02, hh, 6), M.plastic('whip', 0xf0eee8), x, wh + 0.08 + hh / 2, z));
  cab.add(mk(Cyl(0.06, 0.06, 0.25, 10), M.steel(), -0.5, wh + 0.2, -0.3, 0, 0, Math.PI / 2));
  // exhaust
  cab.add(mk(Cyl(0.08, 0.09, 1.0, 12), M.paint('exhaust', 0x161616, 0.5, 0.6), 0.62, wh + 0.45, 0.62));
  cab.add(mk(Cyl(0.1, 0.1, 0.04, 12), M.paint('exhaust', 0x161616, 0.5, 0.6), 0.62, wh + 0.97, 0.62));
  // headlight (searchlight on the roof front)
  cab.add(mk(Cyl(0.12, 0.1, 0.24, 14).rotateX(Math.PI / 2), M.paint('search', 0x202224, 0.2, 0.7), 0, wh + 0.22, -0.82));
  const lens = mk(new THREE.CircleGeometry(0.1, 16), lampGlass(0xfff2d8, 0.6), 0, wh + 0.22, -0.945, 0, Math.PI, 0); lens.castShadow = false; cab.add(lens);
  const head = new THREE.SpotLight(0xfff2d8, 0, 90, 0.42, 0.55, 1.5);
  head.position.set(0, wy + wh + 0.22, wz - 0.95);
  const target = new THREE.Object3D(); target.position.set(0, -0.5, -30);
  head.target = target; g.add(head, target);
  g.userData.headlight = head;

  // mast + lantern
  const mz = 0.75, my = deckY(0.6), mastMat = M.paint('mast', 0xe9e6de, 0.3, 0.4);
  g.add(mk(Cyl(0.045, 0.075, 4, 12), mastMat, 0, my + 2, mz));
  g.add(mk(Cyl(0.03, 0.03, 1.4, 8).rotateZ(Math.PI / 2), mastMat, 0, my + 3.3, mz));
  const wire = M.paint('wire', 0x2a2a2a, 0, 0.8);
  g.add(mk(segGeo(V3(0, my + 3.8, mz), V3(0, H.dims(0.02).s + 0.05, H.zAt(0.02) + 0.05), 0.006, 0.006, 4), wire));
  for (const s of [-1, 1]) g.add(mk(segGeo(V3(0, my + 3.3, mz), V3(s * H.dims(0.62).b * 0.95, deckY(0.62) + BW, H.zAt(0.62)), 0.005, 0.005, 4), wire));
  const lanMat = lampGlass(0xffb060, 0);
  g.add(mk(Cyl(0.1, 0.12, 0.05, 10), mastMat, 0, my + 4.03, mz));
  const lg = mk(Cyl(0.08, 0.08, 0.18, 12), lanMat, 0, my + 4.15, mz); lg.castShadow = false; g.add(lg);
  g.add(mk(new THREE.ConeGeometry(0.12, 0.1, 12), M.paint('lancap', 0x1a1a1a, 0.2, 0.6), 0, my + 4.29, mz));
  const lantern = new THREE.PointLight(0xffb060, 0, 30, 2); lantern.position.set(0, my + 4.1, mz); g.add(lantern);
  g.userData.lantern = lantern;
  g.userData.lanternMaterial = lanMat;
  g.userData.windowMaterial = winMat;

  // bow railing (stainless)
  const steel = M.steel();
  for (const s of [-1, 1]) {
    const pts = [];
    for (let k = 0; k <= 10; k++) { const u = 0.02 + k * 0.032; const p = H.pt(u, 1, s); pts.push(V3(p[0] * 0.94, p[1] + 0.42, p[2])); }
    g.add(mk(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 30, 0.022, 8), steel));
    for (let k = 0; k <= 4; k++) { const u = 0.04 + k * 0.075; const p = H.pt(u, 1, s); g.add(mk(Cyl(0.016, 0.016, 0.42, 6), steel, p[0] * 0.94, p[1] + 0.21, p[2])); }
  }
  // tyre fenders
  for (const u of [0.35, 0.55, 0.75]) for (const s of [-1, 1]) {
    const p = H.pt(u, 0.82, s);
    g.add(mk(new THREE.TorusGeometry(0.2, 0.075, 10, 18), M.rubber(), p[0] + s * 0.07, p[1], p[2], 0, Math.PI / 2, 0));
    const top = H.pt(u, 1, s);
    g.add(mk(segGeo(V3(p[0] + s * 0.07, p[1] + 0.2, p[2]), V3(top[0], top[1], top[2]), 0.012, 0.012, 4), M.rope()));
  }
  // hatch
  g.add(mk(Box(1.0, 0.2, 0.9, 1.5), M.paint('hatch', 0x14304a, 0.4, 0.3), 0, deckY(0.7) + 0.1, H.zAt(0.68)));
  // net drum
  const rz = H.zAt(0.86), ry = deckY(0.86) + 0.55;
  const drumMat = M.paint('drum', 0xb3401c, 0.5, 0.35);
  g.add(mk(Cyl(0.3, 0.3, 1.3, 20).rotateZ(Math.PI / 2), M.plastic('netcore', 0x2c4630), 0, ry, rz));
  const netWrap = mk(scaleUV(new THREE.CylinderGeometry(0.34, 0.34, 1.28, 24, 1, true), 6, 4).rotateZ(Math.PI / 2), M.net(), 0, ry, rz); g.add(netWrap);
  for (const x of [-0.68, 0.68]) {
    g.add(mk(Cyl(0.5, 0.5, 0.05, 24).rotateZ(Math.PI / 2), drumMat, x, ry, rz));
    g.add(mk(Box(0.08, 0.6, 0.3, 1.5), drumMat, x * 1.1, ry - 0.3, rz));
  }
  // stern gantry (A-frame) + hanging net
  const gz = H.zAt(0.965), gy = deckY(0.96);
  for (const x of [-0.95, 0.95]) g.add(mk(segGeo(V3(x, gy, gz), V3(x * 0.85, gy + 2.2, gz), 0.055, 0.05, 10), drumMat));
  g.add(mk(Cyl(0.05, 0.05, 1.8, 10).rotateZ(Math.PI / 2), drumMat, 0, gy + 2.2, gz));
  g.add(mk(Cyl(0.1, 0.1, 0.08, 14).rotateZ(Math.PI / 2), steel, 0, gy + 2.05, gz));
  const hn = hangingNet(1.2, 1.7, 5); hn.position.set(0.25, gy + 1.25, gz + 0.05); g.add(hn);
  // deck clutter
  const b = makeBarrel('drum', 0x24506a); b.scale.setScalar(0.65); b.position.set(-0.75, deckY(0.75) + 0.29, H.zAt(0.75)); g.add(b);
  const cr = makeCrate(0.5, R); cr.position.set(0.72, deckY(0.72) + 0.25, H.zAt(0.72)); g.add(cr);
  const fb = fishBoxes(3); fb.position.set(0.6, deckY(0.8), H.zAt(0.8)); fb.rotation.y = 0.1; g.add(fb);
  const rc = ropeCoil(0.25, 3); rc.position.set(-0.4, deckY(0.22), H.zAt(0.22)); g.add(rc);

  bake(g);
  return g;
}

/* =====================================================================
   spawnables
   ===================================================================== */
export function createSpawnable(type) {
  const g = new THREE.Group(); g.name = 'spawn_' + type;
  g.userData.type = type;
  if (type === 'crate') {
    const c = makeCrate(1); c.position.y = 0.1; c.rotation.set(0.05, 0.4, 0.03); g.add(c);
    g.userData.floats = true; g.userData.size = 0.8;
  } else if (type === 'barrel') {
    const b = makeBarrel(Math.random() < 0.5 ? 'wood' : 'drum', 0x7a1e18); b.rotation.z = Math.PI / 2; b.position.y = 0.05; g.add(b);
    g.userData.floats = true; g.userData.size = 0.6;
  } else if (type === 'buoy') {
    const red = M.paint('buoyRed', 0x9a1a12, 0.35, 0.3), white = M.paint('buoyWhite', 0xe4e0d6, 0.35, 0.3), blackM = M.paint('buoyBlack', 0x141414, 0.4, 0.5);
    const body = scaleUV(new THREE.LatheGeometry([[0.001, -0.75], [0.4, -0.7], [0.68, -0.4], [0.74, -0.05], [0.74, 0.05], [0.001, 0.08]].map(([r, y]) => new THREE.Vector2(r, y)), 32), 3, 1.2);
    g.add(mk(body, red));
    g.add(mk(new THREE.TorusGeometry(0.75, 0.07, 10, 36).rotateX(Math.PI / 2), M.rubber(), 0, 0.0, 0));
    for (let i = 0; i < 4; i++) g.add(mk(Cyl(0.5 - i * 0.08, 0.58 - i * 0.08, 0.4, 24, 1.5), i % 2 ? white : red, 0, 0.28 + i * 0.4, 0));
    for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI * 2; g.add(mk(segGeo(V3(Math.cos(a) * 0.3, 1.85, Math.sin(a) * 0.3), V3(Math.cos(a) * 0.16, 2.8, Math.sin(a) * 0.16), 0.025, 0.025, 6), blackM)); }
    g.add(mk(Cyl(0.2, 0.2, 0.05, 16), blackM, 0, 2.8, 0));
    const lm = lampGlass(0xff4020, 1.2); lm.color.set(0xb02010);
    const l = mk(Cyl(0.11, 0.11, 0.22, 16), lm, 0, 2.95, 0); l.castShadow = false; g.add(l);
    g.add(mk(new THREE.ConeGeometry(0.2, 0.16, 16), blackM, 0, 3.14, 0));
    g.add(mk(new THREE.TorusGeometry(0.16, 0.025, 6, 16), blackM, 0, 3.3, 0));
    g.userData.lightMaterial = lm;
    g.userData.floats = true; g.userData.size = 0.9;
  } else if (type === 'rock') {
    const parts = [[3.4, -3.2, 0, 0, 1.0], [2.9, -0.4, 0.3, -0.2, 1.1], [2.2, 2.2, -0.2, 0.3, 1.15], [1.5, 4.2, 0.2, 0.1, 1.2], [1.7, -1.2, 2.6, 1.2, 0.8], [1.2, -1.6, -2.4, -1.4, 0.8]];
    const geos = parts.map(([r, y, x, z, sy], i) => rockGeo(60 + i, 5).scale(r, r * sy, r).rotateY(i * 1.3).translate(x, y, z));
    g.add(mk(mergeGeometries(geos), M.rockSea()));
    g.userData.floats = false; g.userData.size = 4;
  } else if (type === 'wreck') {
    const w = new THREE.Group();
    const H = buildHull({ len: 6.5, beam: 2.4, depth: 0.9, free: 0.5, sheer: 0.4, uMax: 0.74, transom: false, stations: 30, girth: 12, uvSwap: true, uvScale: 2, rake: 0.4 });
    const p = H.geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      p.setXYZ(i, x + vnoise3(x * 3, y * 3, z * 3, 7) * 0.05, y + vnoise3(x * 2, y * 2, z * 2, 8) * 0.06, z);
    }
    H.geo.computeVertexNormals();
    const wood = M.wreckWood();
    w.add(mk(H.geo, wood));
    const R = rng(5), ribMat = M.darkWood();
    for (let k = 0; k < 7; k++) {
      const u = 0.12 + k * 0.1, pts = [];
      for (let j = 0; j <= 10; j++) { const t = Math.abs(j - 5) / 5, pp = H.pt(u, t, j < 5 ? -1 : 1); pts.push(V3(pp[0] * 0.95, pp[1] + 0.03, pp[2])); }
      w.add(mk(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.05, 5), ribMat));
    }
    for (let i = 0; i < 6; i++) {
      const u = 0.74, s = i % 2 ? 1 : -1, pp = H.pt(u, 0.4 + R() * 0.6, s);
      w.add(mk(Box(0.12, 0.8 + R() * 0.8, 0.06, 2, false, R()), wood, pp[0], pp[1] + 0.1, pp[2] + R() * 0.3, (R() - 0.5) * 0.8, 0, (R() - 0.5) * 0.8));
    }
    w.add(mk(Cyl(0.06, 0.09, 3.2, 10, 1.5), ribMat, 0.2, 1.6, -0.6, 0.5, 0, 0.3));
    w.add(mk(Box(1.2, 0.5, 1.0, 1.5), M.paint('wreckBox', 0x4a5048, 0.9, 0.3), 0, 0.5, 0.4, 0.2, 0.1, 0.3));
    w.rotation.set(-0.12, 0, 0.38); w.position.y = -0.55;
    g.add(w);
    g.userData.floats = false; g.userData.size = 4;
  } else {
    g.add(mk(Box(1, 1, 1), M.plastic('err', 0xff00ff)));
    g.userData.floats = true; g.userData.size = 0.7;
  }
  return g;
}

/* =====================================================================
   texture preloading
   ===================================================================== */
/** Requests every texture used by the models and resolves once they are all loaded (safe to call any time). */
export function preloadTextures() {
  terrainUniforms();
  M.dock(); M.darkWood(); M.crateWood(); M.piling(); M.wreckWood(); M.concrete(); M.roofIron(); M.bark();
  M.paint('cabin', 0xe9e6de, 0.22, 0.3); M.rockLand(); M.rockSea(); M.plaster('hutWhite', lin(0.95, 0.92, 0.86));
  return waitTextures();
}
