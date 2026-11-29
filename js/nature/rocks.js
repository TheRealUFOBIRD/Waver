// Waver — rocks: procedural boulder / cliff-chunk / pebble geometry + world-space triplanar rock materials
// (detail + macro scale, sediment strata, moss on top faces, wet dark band at the waterline, algae below).
// Textures: Poly Haven (CC0) — see assets/textures/CREDITS.md.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { pbr } from '../textures.js';
import { rng } from './vegetation.js';

/* ---------- 3D value noise (pure JS) ---------- */
function hash3(ix, iy, iz, s) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(iz | 0, 1274126177) ^ Math.imul((s | 0) + 1013, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise3(x, y, z, s) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const L = (a, b, t) => a + (b - a) * t, c = (dx, dy, dz) => hash3(ix + dx, iy + dy, iz + dz, s);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), u), L(c(0, 1, 0), c(1, 1, 0), u), v),
    L(L(c(0, 0, 1), c(1, 0, 1), u), L(c(0, 1, 1), c(1, 1, 1), u), v), w) * 2 - 1;
}
function fbm3(x, y, z, oct, s) {
  let sum = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) { sum += amp * vnoise3(x * f, y * f, z * f, s + i * 31); norm += amp; amp *= 0.5; f *= 2.07; }
  return sum / norm;
}

/**
 * Rock geometry. kind: 'boulder' (rounded, cut facets), 'slab' (layered, flat-topped cliff chunk),
 * 'pebble' (smooth, low poly). Unit size (~1 m radius), base flattened below y=-0.3.
 */
export function rockGeometry(seed, kind = 'boulder', detail = 4) {
  const R = rng(seed);
  let g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal'); g.deleteAttribute('uv');
  g = mergeVertices(g);
  const cuts = [];
  const nc = kind === 'pebble' ? 0 : kind === 'slab' ? 5 : 7;
  for (let i = 0; i < nc; i++) cuts.push([new THREE.Vector3(R() - 0.5, (R() - 0.3) * 1.2, R() - 0.5).normalize(), 0.7 + R() * 0.24]);
  const p = g.attributes.position, v = new THREE.Vector3();
  const sq = kind === 'slab' ? 0.55 : kind === 'pebble' ? 0.6 : 0.75;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    let r;
    if (kind === 'pebble') r = 1 + fbm3(v.x * 1.2 + seed, v.y * 1.2, v.z * 1.2, 2, seed) * 0.25;
    else {
      r = 1 + fbm3(v.x * 1.4 + seed, v.y * 1.4, v.z * 1.4, 4, seed) * 0.3 + (1 - Math.abs(vnoise3(v.x * 4, v.y * 4, v.z * 4, seed + 5))) * 0.07;
      for (const [n, d] of cuts) { const k = v.dot(n); if (k > 0.05) r = Math.min(r, d / k + fbm3(v.x * 6, v.y * 6, v.z * 6, 2, seed + 9) * 0.035); }
    }
    let y = v.y * r * sq;
    if (kind === 'slab') {                               // sediment ledges
      const q = y * 6.5 + fbm3(v.x * 2, 0, v.z * 2, 2, seed + 3) * 0.6, fq = q - Math.floor(q);
      const k = 1 - Math.pow(Math.abs(fq - 0.5) * 2, 3) * 0.12;
      r *= k; if (y > 0.36) y = 0.36 + (y - 0.36) * 0.25;
    }
    if (y < -0.3) y = -0.3 + (y + 0.3) * 0.3;
    p.setXYZ(i, v.x * r, y, v.z * r);
  }
  g.computeVertexNormals();
  return g;
}

/* ---------- triplanar rock material ---------- */
const TRI_GLSL = /* glsl */`
float rkH(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float rkN(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(rkH(i), rkH(i+vec2(1.0,0.0)), u.x), mix(rkH(i+vec2(0.0,1.0)), rkH(i+vec2(1.0,1.0)), u.x), u.y); }
float rkF(vec2 p){ return rkN(p)*0.5 + rkN(p*2.03+7.1)*0.3 + rkN(p*4.11+3.7)*0.2; }
`;
const CACHE = {};

/**
 * opts: set (Poly Haven name), scale (m per tile), tint (linear Color), desat (0..1), moss (0..1),
 * strata (0..1), wet (0..1 waterline darkening), key (program cache key)
 */
export function rockMaterial(o) {
  const key = o.key || o.set;
  if (CACHE[key]) return CACHE[key];
  const t = pbr(o.set);
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  const U = {
    rkD: { value: t.map }, rkNm: { value: t.normalMap }, rkR: { value: t.roughnessMap },
    rkScale: { value: o.scale || 3 }, rkTint: { value: o.tint || new THREE.Color(1, 1, 1) },
    rkDesat: { value: o.desat ?? 0.3 }, rkMoss: { value: o.moss ?? 0.5 }, rkStrata: { value: o.strata ?? 0 }, rkWet: { value: o.wet ?? 1 },
  };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRkP; varying vec3 vRkN;')
      .replace('#include <fog_vertex>', `#include <fog_vertex>
      { vec4 rp = vec4(transformed, 1.0); vec3 rn = objectNormal;
        #ifdef USE_INSTANCING
          rp = instanceMatrix * rp; rn = mat3(instanceMatrix) * rn;
        #endif
        vRkP = (modelMatrix * rp).xyz; vRkN = normalize(mat3(modelMatrix) * rn); }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vRkP; varying vec3 vRkN;
uniform sampler2D rkD; uniform sampler2D rkNm; uniform sampler2D rkR;
uniform float rkScale, rkDesat, rkMoss, rkStrata, rkWet; uniform vec3 rkTint;
${TRI_GLSL}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      vec3 rN0 = normalize(vRkN);
      vec3 rW = pow(abs(rN0), vec3(4.0)); rW /= dot(rW, vec3(1.0));
      vec3 rP = vRkP / rkScale;
      vec2 uX = rP.zy, uY = rP.xz, uZ = rP.xy;
      vec3 rAlb = texture2D(rkD, uX).rgb * rW.x + texture2D(rkD, uY).rgb * rW.y + texture2D(rkD, uZ).rgb * rW.z;
      // macro scale (kills tiling at distance)
      vec3 rPM = vRkP / (rkScale * 4.7) + 0.37;
      vec3 rAlbM = texture2D(rkD, rPM.zy).rgb * rW.x + texture2D(rkD, rPM.xz).rgb * rW.y + texture2D(rkD, rPM.xy).rgb * rW.z;
      rAlb = mix(rAlb, rAlb * rAlbM / max(dot(rAlbM, vec3(0.333)), 0.03) * 0.5 + rAlbM * 0.5, 0.45);
      float rRo = texture2D(rkR, uX).g * rW.x + texture2D(rkR, uY).g * rW.y + texture2D(rkR, uZ).g * rW.z;
      vec3 nX = texture2D(rkNm, uX).xyz * 2.0 - 1.0, nY = texture2D(rkNm, uY).xyz * 2.0 - 1.0, nZ = texture2D(rkNm, uZ).xyz * 2.0 - 1.0;
      nX = vec3(nX.xy + rN0.zy, abs(nX.z) * rN0.x);
      nY = vec3(nY.xy + rN0.xz, abs(nY.z) * rN0.y);
      nZ = vec3(nZ.xy + rN0.xy, abs(nZ.z) * rN0.z);
      vec3 rNW = normalize(nX.zyx * rW.x + nY.xzy * rW.y + nZ.xyz * rW.z);
      float rL = dot(rAlb, vec3(0.3, 0.59, 0.11));
      rAlb = mix(rAlb, vec3(rL), rkDesat) * rkTint;
      // sediment strata: horizontal bands of slightly different tone
      float rS = rkN(vec2(vRkP.y * 1.3, (vRkP.x + vRkP.z) * 0.03)) * 0.65 + rkN(vec2(vRkP.y * 4.1, vRkP.x * 0.1)) * 0.35;
      rAlb *= mix(1.0, 0.72 + 0.56 * rS, rkStrata);
      // large-scale tone variation
      rAlb *= 0.82 + 0.36 * rkF(vRkP.xz * 0.05 + vRkP.y * 0.05);
      // moss on upward faces (not near the water)
      float rMn = rkF(vRkP.xz * 0.6 + vRkP.y * 0.3);
      float rMoss = smoothstep(0.45, 0.8, rNW.y + (rMn - 0.5) * 0.8) * rkMoss * smoothstep(1.2, 2.6, vRkP.y);
      vec3 mossC = mix(vec3(0.035, 0.06, 0.014), vec3(0.09, 0.12, 0.03), rkN(vRkP.xz * 3.0));
      rAlb = mix(rAlb, mossC, rMoss);
      // wet band at the waterline, dark algae below it
      float rWetTop = 1.3 + (rkN(vRkP.xz * 0.7) - 0.5) * 0.9;
      float rWet = (1.0 - smoothstep(rWetTop - 1.2, rWetTop, vRkP.y)) * rkWet;
      float rAlg = (1.0 - smoothstep(-0.6, 0.35, vRkP.y)) * rkWet;
      rAlb *= mix(1.0, 0.45, rWet);
      rAlb = mix(rAlb, vec3(0.03, 0.045, 0.02) * (0.6 + 0.8 * rkN(vRkP.xz * 2.0)), rAlg * 0.75);
      diffuseColor.rgb *= rAlb;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(mix(rRo, 0.92, rMoss), 0.25, rWet * (1.0 - rAlg * 0.5));')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(normalize(mix(rNW, rN0, rMoss * 0.6)), 0.0)).xyz);');
  };
  m.customProgramCacheKey = () => 'rock_' + key;
  CACHE[key] = m;
  return m;
}

export const RockMat = {
  /** layered sea-cliff rock (cliff_side), cool grey */
  cliff: () => rockMaterial({ key: 'cliff', set: 'cliff_side', scale: 6, tint: new THREE.Color(0.6, 0.61, 0.62), desat: 0.82, moss: 0.55, strata: 0.6 }),
  /** mossy boulders on land */
  mossy: () => rockMaterial({ key: 'mossy', set: 'mossy_rock', scale: 2.6, tint: new THREE.Color(0.95, 0.95, 0.9), desat: 0.15, moss: 0.35, strata: 0 }),
  /** grey granite-like crag rock (rock_face_03) */
  crag: () => rockMaterial({ key: 'crag', set: 'rock_face_03', scale: 4, tint: new THREE.Color(0.7, 0.71, 0.72), desat: 0.75, moss: 0.5, strata: 0.15 }),
  /** beach stones / underwater rocks */
  stone: () => rockMaterial({ key: 'stone', set: 'rock_face_03', scale: 1.3, tint: new THREE.Color(0.66, 0.66, 0.65), desat: 0.7, moss: 0.0, strata: 0 }),
};
