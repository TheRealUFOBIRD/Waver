// Waver — GPU grass field: individual blades instanced on camera-following rings (near / mid / far).
// Placement/height come from a baked mask (terrain height + grass density + flowers), wind sways the tips.
// Blade colour comes from the shared meadowTint() field, the same one the terrain uses for its far tint,
// so the outer ring fades into the terrain without a visible seam.
import * as THREE from 'three';
import { MEADOW_GLSL } from './nature/meadow.js';

const RECT = [-320, -320, 640];
const ISLAND_R = 240; // rings are skipped entirely when the camera is far from the island

function hashN(x, z) { const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return s - Math.floor(s); }
function vn(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hashN(ix, iz), b = hashN(ix + 1, iz), c = hashN(ix, iz + 1), d = hashN(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function bakeMask(heightFn, densityFn, res = 512) {
  const data = new Uint8Array(res * res * 4);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const x = RECT[0] + (i + 0.5) / res * RECT[2], z = RECT[1] + (j + 0.5) / res * RECT[2];
    const h = heightFn(x, z);
    const k = (j * res + i) * 4;
    const d = Math.max(0, Math.min(1, densityFn(x, z, h)));
    data[k] = Math.max(0, Math.min(255, ((h + 30) / 100) * 255));
    data[k + 1] = Math.round(d * 255);
    // flower patches: clustered, only in proper meadows
    const fl = Math.max(0, (vn(x * 0.045 + 3.7, z * 0.045 - 1.3) * 0.7 + vn(x * 0.17, z * 0.17) * 0.3) - 0.52) * 4.0;
    data[k + 2] = Math.round(Math.max(0, Math.min(1, fl * Math.max(0, d - 0.55) * 2.2)) * 255);
    data[k + 3] = 255;
  }
  const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// clump of `blades` tapered, curved blades with `seg` segments; uv.y = 0 root .. 1 tip
function bladeClump(blades, seg, width = 0.075) {
  const P = [], N = [], UV = [], I = [];
  for (let b = 0; b < blades; b++) {
    const a = b * 2.39996 + 0.3, rr = blades > 1 ? 0.07 : 0;
    const ox = Math.cos(a * 1.7) * rr, oz = Math.sin(a * 1.3) * rr;
    const ca = Math.cos(a), sa = Math.sin(a), lean = 0.1 + (b % 3) * 0.07;
    const base = P.length / 3;
    for (let s = 0; s <= seg; s++) {
      const t = s / seg, w = width * (1 - Math.pow(t, 1.4) * 0.92), bend = lean * t * t;
      for (const side of [-1, 1]) {
        const lx = side * w, lz = bend;
        P.push(ox + lx * ca - lz * sa, t, oz + lx * sa + lz * ca);
        // slightly rounded blade normal (folded leaf), tilted along the bend
        N.push(-sa * 0.35 + side * ca * 0.3, 1, ca * 0.35 + side * sa * 0.3);
        UV.push(side * 0.5 + 0.5, t);
      }
      if (s < seg) { const k = base + s * 2; I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  return g;
}

function ring(mask, o, shared) {
  const { spacing, radius, inner = 0, hMul = 1, wMul = 1, blades = 3, seg = 4, flowers = 0 } = o;
  const n = Math.ceil((radius * 2) / spacing);
  const geo = bladeClump(blades, seg);
  // only cells inside the annulus (saves the square corners and the hole)
  const r2o = (radius / spacing + 1.5) ** 2, r2i = Math.max(0, inner * 0.8 / spacing - 1.5) ** 2;
  const off = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = i - n / 2, z = j - n / 2, d2 = x * x + z * z;
    if (d2 <= r2o && d2 >= r2i) off.push(x, z);
  }
  geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(new Float32Array(off), 2));
  geo.instanceCount = off.length / 2;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
  const U = {
    tGrassMask: { value: mask }, uGrassRect: { value: new THREE.Vector3(...RECT) },
    uSpacing: { value: spacing }, uRadius: { value: radius }, uInner: { value: inner }, uHMul: { value: hMul }, uWMul: { value: wMul },
    uFlowers: { value: flowers },
    ...shared,
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 aOffset;
uniform sampler2D tGrassMask; uniform vec3 uGrassRect; uniform vec3 uGCam; uniform float uGTime;
uniform float uSpacing, uRadius, uInner, uHMul, uWMul, uGWind, uFlowers; uniform vec2 uGWindDir;
varying vec3 vGr; varying vec3 vGTint; varying vec4 vGFlower;
float gh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
${MEADOW_GLSL}`)
      .replace('#include <beginnormal_vertex>', `vec3 objectNormal = normal;
#ifdef USE_TANGENT
vec3 objectTangent = vec3(1.0, 0.0, 0.0);
#endif`)
      .replace('#include <defaultnormal_vertex>', `
vec2 gCell = floor(uGCam.xz / uSpacing) * uSpacing;
vec2 gBase = gCell + aOffset * uSpacing;
float h1 = gh(gBase), h2 = gh(gBase + 17.31), h3 = gh(gBase + 41.73), h4 = gh(gBase + 63.11);
gBase += (vec2(h1, h2) - 0.5) * uSpacing * 1.7;
vec2 muv = (gBase - uGrassRect.xy) / uGrassRect.z;
vec4 mk = texture2D(tGrassMask, muv);
float ground = mk.r * 100.0 - 30.0;
float dist = length(gBase - uGCam.xz);
float inside = step(0.0, muv.x) * step(muv.x, 1.0) * step(0.0, muv.y) * step(muv.y, 1.0);
float fadeOut = 1.0 - smoothstep(uRadius * 0.55, uRadius, dist);
float fadeIn = smoothstep(uInner * 0.8, uInner, dist);
float keep = step(h3, mk.g * 1.12) * inside * fadeIn * step(0.02, fadeOut);
float isFl = step(h4, mk.b * 0.6) * uFlowers;
float hgt = (0.26 + h1 * 0.45 + mk.g * 0.3) * uHMul * keep * (0.2 + 0.8 * fadeOut) * (1.0 + isFl * 0.35);
float tf = position.y;
float ang = h2 * 6.2831853;
float ca = cos(ang), sa = sin(ang);
float fTip = isFl * step(0.97, tf);
float wd = (0.8 + h3 * 0.6) * uWMul * (1.0 + fTip * 7.0);
vec3 lp = vec3(position.x * wd, position.y * hgt * (1.0 - fTip * 0.2), position.z * hgt + fTip * 0.04);
lp = vec3(lp.x * ca - lp.z * sa, lp.y, lp.x * sa + lp.z * ca);
vec3 gN = vec3(objectNormal.x * ca - objectNormal.z * sa, objectNormal.y, objectNormal.x * sa + objectNormal.z * ca);
float gust = sin(uGTime * 1.3 + dot(gBase, uGWindDir) * 0.12) * 0.5 + 0.5;
float gust2 = sin(uGTime * 0.55 + dot(gBase, uGWindDir) * 0.035 + 1.7) * 0.5 + 0.5;
float sway = (0.05 + uGWind * 0.013) * (0.4 + gust * gust2 * 1.4) + sin(uGTime * 2.7 + gBase.x * 0.7 + gBase.y * 0.5) * 0.035;
lp.xz += uGWindDir * sway * tf * tf * hgt * 2.0;
lp.y -= sway * sway * tf * hgt * 0.8;
// normals lean toward up at distance (soft, terrain-like shading for the far ring)
objectNormal = normalize(mix(gN, vec3(0.0, 1.0, 0.0), 0.35 + 0.5 * smoothstep(20.0, uRadius, dist)));
vGr = vec3(tf, h1, h3);
vGTint = meadowTint(gBase);
vec3 flc = h1 < 0.45 ? vec3(0.85, 0.83, 0.74) : (h1 < 0.8 ? vec3(0.80, 0.55, 0.04) : vec3(0.36, 0.17, 0.55));
vGFlower = vec4(flc, isFl);
#include <defaultnormal_vertex>`)
      .replace('#include <begin_vertex>', 'vec3 transformed = vec3(gBase.x, ground - 0.03, gBase.y) + lp * step(0.001, keep);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGr; varying vec3 vGTint; varying vec4 vGFlower;')
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  // gradient root -> tip relative to the meadow tint (average ~1.0 so the far terrain tint matches)
  float g = vGr.x;
  vec3 c = vGTint * mix(0.42, 1.05, smoothstep(0.0, 0.55, g));
  c = mix(c, vGTint * vec3(1.35, 1.3, 1.1), smoothstep(0.55, 1.0, g) * 0.8);
  c *= 0.78 + 0.44 * vGr.y;
  c = mix(c, c * vec3(1.6, 1.3, 0.62), smoothstep(0.9, 1.0, vGr.z) * 0.55); // a few dry blades
  float fl = vGFlower.w * smoothstep(0.8, 0.86, g);
  c = mix(c, vGFlower.rgb, fl);
  diffuseColor.rgb = c;
}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.95, 0.62, vGr.x);');
  };
  mat.customProgramCacheKey = () => 'grassfield2';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.name = 'grassfield';
  return mesh;
}

export class GrassField {
  constructor(scene, heightFn, densityFn) {
    const mask = bakeMask(heightFn, densityFn);
    this.shared = {
      uGCam: { value: new THREE.Vector3() }, uGTime: { value: 0 },
      uGWind: { value: 4 }, uGWindDir: { value: new THREE.Vector2(1, 0) },
    };
    this.group = new THREE.Group();
    this.near = ring(mask, { spacing: 0.16, radius: 20, inner: 0, hMul: 1.0, blades: 3, seg: 3, flowers: 1, wMul: 1.3 }, this.shared);
    this.far = ring(mask, { spacing: 0.42, radius: 60, inner: 17, hMul: 1.15, blades: 3, seg: 2, flowers: 1, wMul: 1.7 }, this.shared);
    this.far2 = ring(mask, { spacing: 1.2, radius: 150, inner: 54, hMul: 1.35, blades: 2, seg: 1, wMul: 3.4 }, this.shared);
    this.group.add(this.near, this.far, this.far2);
    this.quality = 1;
    scene.add(this.group);
  }
  get meshes() { return [this.near, this.far, this.far2]; }
  setQuality(level) { this.quality = level; }
  update(dt, camera, wind, windAngle) {
    const s = this.shared;
    s.uGTime.value += dt;
    s.uGCam.value.copy(camera.position);
    s.uGWind.value = wind;
    s.uGWindDir.value.set(Math.cos(windAngle), Math.sin(windAngle));
    // distance-based ring culling (camera far out at sea or high up)
    const p = camera.position, dIsl = Math.hypot(p.x, p.z) - ISLAND_R, alt = p.y;
    this.near.visible = dIsl < 22 && alt < 60;
    this.far.visible = this.quality > 0 && dIsl < 68 && alt < 120;
    this.far2.visible = this.quality > 0 && dIsl < 200 && alt < 250;
  }
}
