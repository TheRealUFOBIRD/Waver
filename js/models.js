// Waver — photoreal procedural models (island terrain + vegetation, port, boat, spawnables)
// PBR textures: Poly Haven (CC0), see assets/textures/CREDITS.md. scene.environment provides reflections.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  tex, pbr, textureArrayUniforms, needleTexture, leafTexture, grassTexture, netTexture, ropeTexture,
  preloadTextures as waitTextures, parallax } from './textures.js';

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
export function islandHeight(x, z) {
  const r = Math.hypot(x, z), a = Math.atan2(z, x);
  const cn = fbm(Math.cos(a) * 1.6 + 5, Math.sin(a) * 1.6 + 5, 3, 11);
  const R = 170 + cn * 34;
  const t = r / R;
  let h = -25 + 29.5 * sstep(1.5, 0.8, t);
  const land = sstep(1.02, 0.72, t);
  h += land * (fbm(x * 0.012 + 3, z * 0.012 - 7, 4, 23) * 0.5 + 0.5) * 13;
  const dx = x - 12, dz = z + 45, mnt = Math.exp(-(dx * dx + dz * dz) / (2 * 52 * 52));
  h += land * mnt * (38 + Math.abs(fbm(x * 0.035, z * 0.035, 3, 31)) * 9);
  h += fbm(x * 0.07, z * 0.07, 2, 41) * 1.1;
  // port flat
  const pm = sstep(45, 32, Math.abs(x)) * sstep(80, 93, z);
  h += (2 - h) * pm;
  // south cove
  const cm = sstep(64, 40, Math.abs(x)) * sstep(116, 131, z);
  const target = -6.5 - sstep(131, 200, z) * 9;
  h += (Math.min(h, target) - h) * cm;
  return Math.max(-25, h);
}
const slopeAt = (x, z) => Math.hypot(islandHeight(x + 1, z) - islandHeight(x - 1, z), islandHeight(x, z + 1) - islandHeight(x, z - 1)) * 0.5;

/** Grass blade density 0..1 at (x,z) for the GPU grass field. */
export function grassDensity(x, z, h = islandHeight(x, z)) {
  if (h < 2.0 || h > 44) return 0;
  const sl = slopeAt(x, z);
  const w = layerWeights(x, z, h, sl);
  let d = w[1] * 1.0 + w[2] * 0.45 + w[0] * 0.05;
  d *= 1 - sstep(0.45, 0.7, sl);
  d *= sstep(2.0, 3.2, h);
  if (Math.abs(x) < 32 && z > 92 && z < 128) d *= 0.15;  // trampled port strip
  if (Math.abs(x) < 3.5 && z > 110) d = 0;               // pier
  return clamp(d, 0, 1);
}

/** Terrain layer weights [sand, grass, forest, rock] (shared by splat map + vegetation placement). */
function layerWeights(x, z, h, sl) {
  const n1 = fbm(x * 0.05, z * 0.05, 2, 77), n2 = fbm(x * 0.21, z * 0.21, 2, 78);
  const beachTop = 2.3 + n1 * 0.9 + n2 * 0.25;
  let sand = sstep(beachTop + 0.7, beachTop - 0.2, h);
  const port = sstep(48, 34, Math.abs(x)) * sstep(78, 92, z) * sstep(1.5, 1.9, h);
  sand = Math.max(sand * (1 - port), port * (0.45 + n2 * 0.3));
  const forestMask = sstep(-0.18, 0.22, fbm(x * 0.018, z * 0.018, 2, 99)) * sstep(4.5, 8, h) * (1 - sstep(36, 46, h)) * (1 - port);
  let grass = 1 - sand;
  const forest = grass * forestMask;
  grass *= 1 - forestMask;
  const rock = clamp(Math.max(sstep(0.5, 0.95, sl + n2 * 0.08), sstep(40, 50, h + n1 * 4)), 0, 1);
  const k = 1 - rock;
  return [sand * k, grass * k, forest * k, rock];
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
      ['coast_sand_01', 'grass_ground', 'forest_leaves_02', 'rock_boulder_dry'],
      [[150, 135, 110], [85, 90, 55], [70, 58, 40], [120, 118, 112]]);
  }
  return terrainArrays;
}

function terrainMaterial() {
  const arr = terrainUniforms();
  const m = std({ color: 0xffffff, roughness: 1, metalness: 0 });
  return patch(m, 'terrain', {
    uniforms: { tAlb: arr.albedo, tNor: arr.normal, uTile: { value: new THREE.Vector4(4.5, 4.0, 3.5, 7.0) } },
    vertPars: 'attribute vec4 splat; varying vec4 vSplat; varying vec3 vWP; varying vec3 vWN;',
    vertMain: 'vSplat = splat;\n' + WORLD_VARY_VERT,
    fragPars: /* glsl */`
      precision highp sampler2DArray;
      uniform sampler2DArray tAlb; uniform sampler2DArray tNor; uniform vec4 uTile;
      varying vec4 vSplat; varying vec3 vWP; varying vec3 vWN;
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
      float tmv = smoothstep(0.25, 0.75, wFbm(txz * 0.035));
      vec4 tA0 = vec4(0.0), tA1 = vec4(0.0), tA2 = vec4(0.0), tA3 = vec4(0.0);
      vec3 tN_0 = tN0, tN_1 = tN0, tN_2 = tN0, tN_3 = tN0;
      vec4 tSw = vSplat;
      if (tSw.x > 0.004) { tPlanar(0.0, txz, uTile.x, tmv, tN0, tA0, tN_0); tA0.rgb *= 0.8; }
      if (tSw.y > 0.004) { tPlanar(1.0, txz, uTile.y, tmv, tN0, tA1, tN_1); float gl = dot(tA1.rgb, vec3(0.3, 0.59, 0.11)); tA1.rgb = mix(tA1.rgb, gl * vec3(0.55, 0.95, 0.38), 0.75) * 0.85; }
      if (tSw.z > 0.004) { tPlanar(2.0, txz, uTile.z, tmv, tN0, tA2, tN_2); float fl = dot(tA2.rgb, vec3(0.3, 0.59, 0.11)); tA2.rgb = mix(tA2.rgb * vec3(0.6, 0.72, 0.45), fl * vec3(0.32, 0.5, 0.2), 0.6); }
      if (tSw.w > 0.004) { tTri(3.0, vWP, tN0, uTile.w, tA3, tN_3); tA3.rgb *= vec3(0.5, 0.5, 0.48); }
      // height-aware blend (albedo luminance as height proxy)
      vec4 tH = vec4(dot(tA0.rgb, vec3(0.33)), dot(tA1.rgb, vec3(0.33)), dot(tA2.rgb, vec3(0.33)), dot(tA3.rgb, vec3(0.33))) * 2.5;
      vec4 tHb = tSw + tH * 0.45 * step(0.004, tSw);
      float tMx = max(max(tHb.x, tHb.y), max(tHb.z, tHb.w)) - 0.22;
      vec4 tWt = max(tHb - tMx, 0.0) * step(0.004, tSw);
      tWt /= max(dot(tWt, vec4(1.0)), 1e-4);
      vec4 tAlbR = tA0 * tWt.x + tA1 * tWt.y + tA2 * tWt.z + tA3 * tWt.w;
      vec3 tNW = normalize(tN_0 * tWt.x + tN_1 * tWt.y + tN_2 * tWt.z + tN_3 * tWt.w);
      // macro variation (breaks up repetition at distance)
      float tMac = wFbm(txz * 0.011);
      tAlbR.rgb *= 0.78 + 0.44 * tMac;
      tAlbR.rgb = mix(tAlbR.rgb, tAlbR.rgb * vec3(0.8, 1.05, 0.75), (wFbm(txz * 0.02 + 9.0) - 0.4) * tWt.y);
      // lush meadow tone matching the GPU grass blades (reads as grass from far away)
      {
        float gN = wFbm(txz * 0.08) * 0.6 + wNoise(txz * 0.9) * 0.4;
        vec3 meadow = mix(vec3(0.045, 0.10, 0.025), vec3(0.10, 0.19, 0.045), gN);
        float gD = length(vWP - cameraPosition);
        float gW = (tWt.y + tWt.z * 0.45) * mix(0.55, 0.92, smoothstep(15.0, 120.0, gD));
        tAlbR.rgb = mix(tAlbR.rgb, meadow, clamp(gW, 0.0, 1.0));
      }
      // wet sand / shoreline
      float tWetTop = 1.15 + (wFbm(txz * 0.15) - 0.5) * 0.7;
      float tWet = 1.0 - smoothstep(tWetTop - 0.9, tWetTop, vWP.y);
      tAlbR.rgb *= mix(1.0, 0.52, tWet);
      float tRough = mix(tAlbR.a, 0.2, tWet * smoothstep(-1.5, 0.3, vWP.y));
      tNW = normalize(mix(tNW, tN0, tWet * 0.55));
      diffuseColor.rgb *= tAlbR.rgb;`,
    afterRough: 'roughnessFactor = tRough;',
    afterMetal: 'metalnessFactor = 0.0;',
    afterNormal: 'normal = normalize((viewMatrix * vec4(tNW, 0.0)).xyz);',
  });
}

function buildTerrain() {
  const S = 560, N = 512, step = S / N, W = N + 1;
  const geo = new THREE.PlaneGeometry(S, S, N, N); geo.rotateX(-Math.PI / 2);
  const p = geo.attributes.position, n = p.count;
  const H = new Float32Array(n);
  for (let i = 0; i < n; i++) H[i] = islandHeight(p.getX(i), p.getZ(i));
  const nor = new Float32Array(n * 3), spl = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const ix = i % W, iz = (i / W) | 0;
    const hL = H[iz * W + Math.max(0, ix - 1)], hR = H[iz * W + Math.min(N, ix + 1)];
    const hU = H[Math.max(0, iz - 1) * W + ix], hD = H[Math.min(N, iz + 1) * W + ix];
    const gx = (hR - hL) / (2 * step), gz = (hD - hU) / (2 * step);
    const il = 1 / Math.hypot(gx, 1, gz);
    nor[i * 3] = -gx * il; nor[i * 3 + 1] = il; nor[i * 3 + 2] = -gz * il;
    p.setY(i, H[i]);
    const w = layerWeights(p.getX(i), p.getZ(i), H[i], Math.hypot(gx, gz));
    spl.set(w, i * 4);
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('splat', new THREE.BufferAttribute(spl, 4));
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

export function createIsland() {
  const g = new THREE.Group(); g.name = 'island';
  g.add(buildTerrain());

  // lighthouse spot (east rocky point)
  const la = -0.25; let lr = 120;
  for (let r = 120; r < 240; r++) if (islandHeight(r * Math.cos(la), r * Math.sin(la)) > 2.5) lr = r;
  lr -= 3;
  const lx = lr * Math.cos(la), lz = lr * Math.sin(la);
  const avoid = (x, z, pad = 0) => (Math.abs(x) < 46 + pad && z > 76 - pad) || Math.hypot(x - lx, z - lz) < 10 + pad;

  const R = rng(1337), q = new THREE.Quaternion(), e = new THREE.Euler(), s = V3();
  const mtx = (x, y, z, rx, ry, rz, sx, sy, sz) => new THREE.Matrix4().compose(V3(x, y, z), q.setFromEuler(e.set(rx, ry, rz)), s.set(sx, sy, sz));
  const col = (h, sa, l) => new THREE.Color().setHSL(h, sa, l, THREE.SRGBColorSpace);

  // ---- trees ----
  const conV = [buildConifer(11, 13), buildConifer(12, 15), buildConifer(13, 11)];
  const brdV = [buildBroadleaf(21, 10), buildBroadleaf(22, 8.5)];
  const conL = conV.map(() => []), brdL = brdV.map(() => []);
  let placed = 0;
  for (let tries = 0; placed < 720 && tries < 60000; tries++) {
    const x = (R() - 0.5) * 420, z = (R() - 0.5) * 420, h = islandHeight(x, z);
    if (h < 3.6 || h > 44 || avoid(x, z)) continue;
    const sl = slopeAt(x, z);
    if (sl > 0.6) continue;
    const w = layerWeights(x, z, h, sl);
    const dens = w[2] * 1.0 + w[1] * 0.12;
    if (R() > dens) continue;
    const broad = h < 16 && R() < (w[1] > w[2] ? 0.7 : 0.18);
    const sc = 0.75 + R() * 0.5;
    const m = mtx(x, h - 0.1, z, (R() - 0.5) * 0.06, R() * 6.28, (R() - 0.5) * 0.06, sc, sc * (0.9 + R() * 0.25), sc);
    if (broad) brdL[(R() * brdV.length) | 0].push({ m, c: col(0.22 + R() * 0.07, 0.35 + R() * 0.25, 0.42 + R() * 0.16) });
    else conL[(R() * conV.length) | 0].push({ m, c: col(0.27 + R() * 0.06, 0.25 + R() * 0.2, 0.4 + R() * 0.15) });
    placed++;
  }
  conV.forEach((v, i) => { g.add(instanced(v.bark, M.bark(), conL[i]), instanced(v.leaves, M.needles(), conL[i])); });
  brdV.forEach((v, i) => { g.add(instanced(v.bark, M.bark(), brdL[i]), instanced(v.leaves, M.leaves(), brdL[i])); });

  // ---- bushes ----
  const bushV = [buildBush(31), buildBush(32)], bushL = [[], []];
  for (let tries = 0, k = 0; k < 340 && tries < 30000; tries++) {
    const x = (R() - 0.5) * 420, z = (R() - 0.5) * 420, h = islandHeight(x, z);
    if (h < 2.8 || h > 34 || avoid(x, z, -6)) continue;
    const sl = slopeAt(x, z); if (sl > 0.7) continue;
    const w = layerWeights(x, z, h, sl); if (R() > w[1] * 0.7 + w[2] * 0.5) continue;
    const sc = 0.6 + R() * 0.9;
    bushL[k % 2].push({ m: mtx(x, h - 0.05, z, 0, R() * 6.28, 0, sc * 1.2, sc * (0.7 + R() * 0.5), sc * 1.2), c: col(0.2 + R() * 0.09, 0.3 + R() * 0.25, 0.38 + R() * 0.16) });
    k++;
  }
  bushV.forEach((geo, i) => g.add(instanced(geo, M.leaves(), bushL[i])));

  // ---- grass clumps (meadows + around the port) ----
  const grassL = [];
  for (let tries = 0; grassL.length < 11000 && tries < 120000; tries++) {
    const nearPort = R() < 0.3;
    const x = nearPort ? (R() - 0.5) * 120 : (R() - 0.5) * 400, z = nearPort ? 60 + R() * 60 : (R() - 0.5) * 400;
    const h = islandHeight(x, z);
    if (h < 2.2 || h > 36) continue;
    if (Math.abs(x) < 34 && z > 94 && z < 126 && Math.abs(x) < 30 && R() < 0.75) continue; // trampled port strip
    if (Math.abs(x) < 3 && z > 112) continue;
    const sl = slopeAt(x, z); if (sl > 0.55) continue;
    const w = layerWeights(x, z, h, sl);
    if (R() > w[1] * 1.1 + w[0] * 0.08 + w[2] * 0.12) continue;
    const sc = 0.6 + R() * 0.8;
    grassL.push({ m: mtx(x, h - 0.04, z, (R() - 0.5) * 0.15, R() * 6.28, (R() - 0.5) * 0.15, sc * (0.9 + R() * 0.4), sc, sc), c: col(0.18 + R() * 0.08, 0.3 + R() * 0.2, 0.42 + R() * 0.2) });
  }
  void grassL; // old card grass replaced by js/grassfield.js

  // ---- rocks / boulders ----
  const rockV = [rockGeo(41, 5), rockGeo(42, 5), rockGeo(43, 5)], rockL = [[], [], []];
  for (let tries = 0, k = 0; k < 170 && tries < 30000; tries++) {
    const x = (R() - 0.5) * 440, z = (R() - 0.5) * 440, h = islandHeight(x, z);
    if (h < -4 || h > 52 || avoid(x, z)) continue;
    const sl = slopeAt(x, z);
    if (h > 3.5 && sl < 0.32 && R() < 0.8) continue;
    const sc = 0.5 + R() * R() * 3.2;
    rockL[k % 3].push({ m: mtx(x, h + sc * 0.05, z, (R() - 0.5) * 0.5, R() * 6.28, (R() - 0.5) * 0.5, sc * (0.8 + R() * 0.5), sc * (0.6 + R() * 0.5), sc * (0.8 + R() * 0.5)) });
    k++;
  }
  rockV.forEach((geo, i) => g.add(instanced(geo, M.rockLand(), rockL[i])));

  // ---- lighthouse ----
  const lh = buildLighthouse(rockV);
  lh.position.set(lx, islandHeight(lx, lz), lz);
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
    const m = mk(rockV[i % 3], M.rockSea(), Math.cos(a) * rr, -0.6, Math.sin(a) * rr, (R() - 0.5) * 0.4, R() * 6, (R() - 0.5) * 0.4);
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
  const g = new THREE.Group(); g.name = 'port';
  const lights = [], lampMats = [];
  const R = rng(42);
  const DY = 1.35;
  const dock = M.dock(), dark = M.darkWood(), piling = M.piling();

  // ---- deck: main pier (planks across) + T-head ----
  for (let z = 117; z < 170; z += 2) {
    const len = Math.min(2, 170 - z);
    g.add(mk(Box(3.2, 0.1, len - 0.01, 2, true, R(), R()), dock, (R() - 0.5) * 0.04, DY - 0.05 + (R() - 0.5) * 0.02, z + len / 2, 0, (R() - 0.5) * 0.006, (R() - 0.5) * 0.008));
  }
  for (let x = -10; x < 10; x += 2) g.add(mk(Box(1.99, 0.1, 5.8, 2, false, R(), R()), dock, x + 1, DY - 0.05 + (R() - 0.5) * 0.02, 173.2, (R() - 0.5) * 0.008, 0, 0));
  // edge boards + joists
  for (const x of [-1.66, 1.66]) g.add(mk(Box(0.12, 0.3, 53, 2), dark, x, DY - 0.15, 143.5));
  for (const x of [-1.25, 0, 1.25]) g.add(mk(Box(0.18, 0.25, 53, 2), dark, x, DY - 0.23, 143.5));
  for (const z of [170.4, 173.2, 176]) g.add(mk(Box(20, 0.25, 0.2, 2), dark, 0, DY - 0.23, z));
  g.add(mk(Box(20.2, 0.3, 0.12, 2), dark, 0, DY - 0.15, 176.16));
  for (let z = 119; z < 169; z += 2) g.add(mk(Box(3.2, 0.18, 0.16, 2), dark, 0, DY - 0.33, z));
  // pilings (reach the seabed)
  const posts = [];
  for (let z = 120; z <= 168; z += 4) posts.push([-1.55, z], [1.55, z]);
  for (let x = -9.6; x <= 9.7; x += 3.2) posts.push([x, 170.3], [x, 176.1]);
  for (const [x, z] of posts) {
    const bottom = Math.min(-2, islandHeight(x, z) - 0.5), top = DY + 0.12, hgt = top - bottom;
    g.add(mk(Cyl(0.17, 0.2, hgt, 10, 1.2), piling, x, bottom + hgt / 2, z, (R() - 0.5) * 0.03, R() * 3, (R() - 0.5) * 0.03));
  }
  // cross bracing under the pier
  for (let z = 120; z < 168; z += 8) {
    g.add(mk(segGeo(V3(-1.55, -1.2, z), V3(1.55, DY - 0.4, z + 4), 0.06, 0.06, 6), dark));
  }
  // ladder
  const steel = M.steel();
  for (const zz of [149.6, 150.4]) g.add(mk(Cyl(0.025, 0.025, 3.2, 8), steel, 1.72, DY - 1.4, zz));
  for (let k = 0; k < 9; k++) g.add(mk(Cyl(0.018, 0.018, 0.8, 6).rotateX(Math.PI / 2), steel, 1.72, DY - 2.8 + k * 0.32, 150));
  // bollards
  const bolPts = [[0.001, 0], [0.2, 0], [0.19, 0.04], [0.13, 0.08], [0.12, 0.34], [0.15, 0.4], [0.21, 0.45], [0.21, 0.52], [0.16, 0.56], [0.001, 0.57]].map(([r, y]) => new THREE.Vector2(r, y));
  const bolGeo = scaleUV(new THREE.LatheGeometry(bolPts, 18), 1.5, 0.6), bolMat = M.paint('bollard', 0x151719, 0.45, 0.6);
  for (const [x, z] of [[-9, 175.6], [9, 175.6], [-1.3, 150], [1.3, 136], [0, 175.6], [1.3, 162], [-1.3, 124]]) g.add(mk(bolGeo, bolMat, x, DY, z));
  // tyre fenders on ropes
  const tyreGeo = new THREE.TorusGeometry(0.3, 0.12, 10, 20);
  for (const [x, z] of [[-1.8, 140], [1.8, 147], [-1.8, 162], [1.8, 165], [-6, 176.35], [5, 176.35], [1.8, 128]]) {
    const side = Math.abs(x) < 3;
    g.add(mk(tyreGeo, M.rubber(), x, DY - 0.75, z, 0, side ? Math.PI / 2 : 0, 0));
    g.add(mk(Cyl(0.015, 0.015, 0.5, 5), M.rope(), x, DY - 0.3, z));
  }

  // ---- huts ----
  const winMat = glassMat(0xffa850, 0); lampMats.push(winMat);
  const trim = M.plaster('trim', lin(0.92, 0.9, 0.85));
  const hut = (x, z, ry, w, h, d, wallMat, roofMat) => {
    const o = new THREE.Group();
    o.add(mk(Box(w + 0.3, 0.55, d + 0.3, 2), M.concrete(), 0, 0.0, 0));
    o.add(mk(Box(w, h, d, 2.2, false, R(), 0), wallMat, 0, h / 2 + 0.27, 0));
    const sh = new THREE.Shape(); sh.moveTo(-w / 2, 0); sh.lineTo(w / 2, 0); sh.lineTo(0, h * 0.5); sh.closePath();
    const gable = projUV(new THREE.ExtrudeGeometry(sh, { depth: d, bevelEnabled: false }).translate(0, 0, -d / 2), 2.2);
    o.add(mk(gable, wallMat, 0, h + 0.27, 0));
    // roof slabs (corrugations run down-slope)
    const rh = h * 0.5, half = w / 2 + 0.35, pitch = Math.atan2(rh, w / 2), sl = half / Math.cos(pitch) + 0.05;
    for (const s of [-1, 1]) {
      const slab = Box(sl, 0.05, d + 0.7, 1.4, true);
      const m = mk(slab, roofMat, s * (sl / 2) * Math.cos(pitch) - s * 0.02, h + 0.27 + rh - (sl / 2) * Math.sin(pitch) + 0.06, 0, 0, 0, -s * pitch);
      o.add(m);
    }
    o.add(mk(Box(0.28, 0.06, d + 0.75, 1.4), M.steel(), 0, h + 0.27 + rh + 0.08, 0, 0, 0, Math.PI / 4));
    // door
    o.add(mk(Box(0.95, 1.9, 0.08, 2, false, R()), dark, w * 0.22, 1.25, d / 2 + 0.04));
    o.add(mk(Box(1.1, 0.1, 0.12), trim, w * 0.22, 2.25, d / 2 + 0.06));
    o.add(mk(new THREE.SphereGeometry(0.035, 8, 6), steel, w * 0.22 + 0.36, 1.25, d / 2 + 0.1));
    // windows (front + side)
    const win = (wx, wy, wz, ryy) => {
      const wg = new THREE.Group(); wg.position.set(wx, wy, wz); wg.rotation.y = ryy;
      wg.add(mk(Box(0.86, 0.66, 0.06), trim, 0, 0, 0));
      const gl = mk(Box(0.74, 0.54, 0.02), winMat, 0, 0, 0.025); gl.castShadow = false; wg.add(gl);
      wg.add(mk(Box(0.035, 0.56, 0.05), trim, 0, 0, 0.03), mk(Box(0.76, 0.035, 0.05), trim, 0, 0, 0.03));
      wg.add(mk(Box(0.98, 0.06, 0.16), trim, 0, -0.36, 0.05));
      o.add(wg);
    };
    win(-w * 0.25, h * 0.6 + 0.27, d / 2 + 0.02, 0);
    win(w / 2 + 0.02, h * 0.6 + 0.27, 0, Math.PI / 2);
    win(-w / 2 - 0.02, h * 0.6 + 0.27, -d * 0.15, -Math.PI / 2);
    // chimney
    o.add(mk(Box(0.45, 1.4, 0.45, 1.5), M.plaster('chim', lin(0.6, 0.55, 0.5)), w * 0.28, h + rh + 0.2, -d * 0.2));
    o.add(mk(Box(0.55, 0.08, 0.55), M.concrete(), w * 0.28, h + rh + 0.92, -d * 0.2));
    o.position.set(x, 2, z); o.rotation.y = ry;
    return o;
  };
  const roof = M.roofIron();
  g.add(hut(-22, 104, 0.08, 6, 3.2, 5, M.planks('hutRed', lin(3.6, 0.95, 0.7)), roof));
  g.add(hut(-11, 99, -0.05, 5, 2.8, 4, M.plaster('hutWhite', lin(0.95, 0.92, 0.86)), roof));
  g.add(hut(13, 103, 0.12, 7, 3.4, 5, M.planks('hutGrey', lin(1.5, 1.75, 1.85)), roof));
  g.add(hut(24, 111, -0.2, 4, 2.6, 4, M.planks('hutTar', lin(0.9, 0.85, 0.8)), roof));

  // ---- crane ----
  const yellow = M.paint('crane', 0xb88a1c, 0.5, 0.4);
  const crane = new THREE.Group();
  crane.add(mk(Box(1.8, 0.6, 1.8, 2), M.concrete(), 0, 0.3, 0));
  crane.add(mk(Cyl(0.2, 0.26, 5.6, 16, 1.5), yellow, 0, 3.4, 0));
  crane.add(mk(Box(0.8, 0.7, 0.9, 1.5), yellow, 0, 6.0, -0.15));
  const tipZ = 7.1 * Math.cos(0.3), tipY = 6.1 + 7.1 * Math.sin(0.3);
  for (const s of [-1, 1]) crane.add(mk(segGeo(V3(s * 0.18, 6.1, 0.2), V3(s * 0.05, tipY, tipZ), 0.06, 0.05, 6), yellow));
  for (let k = 0; k < 7; k++) {
    const t0 = k / 7, t1 = (k + 1) / 7, P = (t, s) => V3(s * (0.18 - 0.13 * t), 6.1 + (tipY - 6.1) * t, 0.2 + (tipZ - 0.2) * t);
    crane.add(mk(segGeo(P(t0, -1), P(t1, 1), 0.02, 0.02, 4), yellow));
  }
  crane.add(mk(segGeo(V3(0, 6.4, -0.5), V3(0, tipY + 0.1, tipZ), 0.012, 0.012, 4), M.steel()));
  crane.add(mk(segGeo(V3(0, tipY, tipZ), V3(0, 3.0, tipZ), 0.01, 0.01, 4), M.paint('cable', 0x222222, 0, 0.8)));
  crane.add(mk(Box(0.18, 0.3, 0.12), yellow, 0, 3.0, tipZ));
  crane.add(mk(new THREE.TorusGeometry(0.12, 0.025, 6, 12, Math.PI * 1.4), M.steel(), 0, 2.75, tipZ, 0, 0, Math.PI * 0.8));
  crane.position.set(5.5, 2, 116); crane.rotation.y = -0.35; g.add(crane);

  // ---- net rack ----
  const rack = new THREE.Group();
  for (const x of [-2.2, 2.2]) rack.add(mk(Cyl(0.08, 0.1, 3, 8, 1.5), dark, x, 1.5, 0));
  rack.add(mk(Box(4.8, 0.12, 0.12, 2), dark, 0, 2.9, 0));
  const net = hangingNet(4.2, 2.3, 3); net.position.set(0, 1.7, 0.05); rack.add(net);
  rack.position.set(-27, 2, 113); rack.rotation.y = 0.3; g.add(rack);
  // net pile
  const pile = hangingNet(2.2, 1.6, 9); pile.rotation.set(-Math.PI / 2 + 0.25, 0, 0.3); pile.position.set(-24.5, 2.18, 115.2); g.add(pile);

  // ---- clutter ----
  for (const [x, y, z, k, c] of [[-4, 2, 114, 'wood'], [-4.7, 2, 114.6, 'drum', 0x7a1e18], [-3.6, 2, 115.3, 'wood'], [0.9, DY, 128, 'drum', 0x24506a],
    [-0.8, DY, 158, 'wood'], [7, 2, 107, 'drum', 0x7a1e18], [-16, 2, 109, 'wood'], [6, DY, 174, 'drum', 0x24506a], [-15.4, 2, 109.5, 'drum', 0x3c5a2c]]) {
    const b = makeBarrel(k, c); b.position.set(x, y + 0.45, z); b.rotation.y = R() * 3; g.add(b);
  }
  for (const [x, y, z, sz] of [[-6, 2, 112, 1], [-6.2, 3, 112.1, 0.8], [-7.2, 2, 111.5, 0.9], [0.6, DY, 165, 0.8], [-7, DY, 172, 1],
    [18, 2, 112, 1.1], [19.1, 2, 112.4, 0.8], [-2, 2, 106, 0.9]]) {
    const c = makeCrate(sz, R); c.position.set(x, y + sz / 2, z); c.rotation.y = R() * 1.5; g.add(c);
  }
  for (const [x, y, z] of [[-0.7, DY, 124], [0.8, DY, 152], [3, DY, 172], [-3, 2, 116]]) { const r = ropeCoil(); r.position.set(x, y, z); g.add(r); }
  for (const [x, y, z, n, c] of [[-8.5, DY, 172.5, 3, 0x2a5c8f], [-1.0, 2, 110, 4, 0xc8c2b0], [-0.2, 2, 110.3, 2, 0x2a5c8f], [8.5, DY, 174.5, 2, 0xb04a22]]) {
    const f = fishBoxes(n, c); f.position.set(x, y, z); f.rotation.y = R() * 0.6; g.add(f);
  }

  // ---- lamp posts ----
  const lampMat = lampGlass(0xffb060, 0); lampMats.push(lampMat);
  const postMat = M.paint('lamppost', 0x1a1c1e, 0.3, 0.6);
  const postGeo = scaleUV(new THREE.LatheGeometry([[0.001, 0], [0.13, 0], [0.13, 0.25], [0.08, 0.35], [0.06, 1.2], [0.045, 3.3], [0.001, 3.3]].map(([r, y]) => new THREE.Vector2(r, y)), 16), 1, 2);
  const lamp = (x, y, z, ry) => {
    const o = new THREE.Group();
    o.add(mk(postGeo, postMat));
    o.add(mk(segGeo(V3(0, 3.1, 0), V3(0.45, 3.2, 0), 0.025, 0.02, 6), postMat));
    o.add(mk(segGeo(V3(0, 2.75, 0), V3(0.3, 3.15, 0), 0.015, 0.015, 5), postMat));
    const gl = mk(Cyl(0.15, 0.11, 0.32, 12), lampMat, 0.45, 2.98, 0); gl.castShadow = false; o.add(gl);
    o.add(mk(new THREE.ConeGeometry(0.24, 0.16, 16), postMat, 0.45, 3.2, 0));
    o.add(mk(Cyl(0.13, 0.13, 0.04, 12), postMat, 0.45, 2.81, 0));
    const L = new THREE.PointLight(0xffb060, 0, 25, 2); L.position.set(0.45, 2.85, 0); o.add(L);
    lights.push(L);
    o.position.set(x, y, z); o.rotation.y = ry; g.add(o);
  };
  lamp(-1.45, DY, 132, 0); lamp(1.45, DY, 158, Math.PI); lamp(-9.6, DY, 175.8, Math.PI / 2); lamp(2.6, 2, 112, 0);

  bake(g);
  g.userData.lampMaterials = lampMats;
  return { group: g, lights };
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
