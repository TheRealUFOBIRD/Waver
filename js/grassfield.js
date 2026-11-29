// Waver — GPU grass field: individual blades instanced on a camera-following grid.
// Placement/height come from a baked mask (terrain height + grass density), wind sways the tips.
import * as THREE from 'three';

const RECT = [-320, -320, 640];

function bakeMask(heightFn, densityFn, res = 512) {
  const data = new Uint8Array(res * res * 4);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const x = RECT[0] + (i + 0.5) / res * RECT[2], z = RECT[1] + (j + 0.5) / res * RECT[2];
    const h = heightFn(x, z);
    const k = (j * res + i) * 4;
    data[k] = Math.max(0, Math.min(255, ((h + 30) / 100) * 255));
    data[k + 1] = Math.round(Math.max(0, Math.min(1, densityFn(x, z, h))) * 255);
    data[k + 2] = 0; data[k + 3] = 255;
  }
  const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// clump of 3 tapered, slightly curved blades; uv.y = 0 root .. 1 tip
function bladeClump() {
  const P = [], N = [], UV = [], I = [];
  const SEG = 4;
  for (let b = 0; b < 3; b++) {
    const a = b * 2.1 + 0.3, ox = Math.cos(a * 1.7) * 0.06, oz = Math.sin(a * 1.3) * 0.06;
    const ca = Math.cos(a), sa = Math.sin(a), lean = 0.12 + b * 0.06;
    const base = P.length / 3;
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG, w = 0.075 * (1 - t * 0.9), bend = lean * t * t;
      for (const side of [-1, 1]) {
        const lx = side * w, lz = bend;
        P.push(ox + lx * ca - lz * sa, t, oz + lx * sa + lz * ca);
        N.push(-sa * 0.4, 1, ca * 0.4);
        UV.push(side * 0.5 + 0.5, t);
      }
      if (s < SEG) { const k = base + s * 2; I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  return g;
}

function ring(mask, spacing, radius, innerCut, heightMul, shared, wMul = 1) {
  const n = Math.ceil((radius * 2) / spacing);
  const geo = bladeClump();
  const off = new Float32Array(n * n * 2);
  let k = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { off[k++] = i - n / 2; off[k++] = j - n / 2; }
  geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(off, 2));
  geo.instanceCount = n * n;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
  const U = {
    tGrassMask: { value: mask }, uGrassRect: { value: new THREE.Vector3(...RECT) },
    uSpacing: { value: spacing }, uRadius: { value: radius }, uInner: { value: innerCut }, uHMul: { value: heightMul }, uWMul: { value: wMul },
    ...shared,
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 aOffset;
uniform sampler2D tGrassMask; uniform vec3 uGrassRect; uniform vec3 uGCam; uniform float uGTime;
uniform float uSpacing, uRadius, uInner, uHMul, uWMul, uGWind; uniform vec2 uGWindDir;
varying vec3 vGr;
float gh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
      .replace('#include <beginnormal_vertex>', `vec3 objectNormal = vec3(0.0, 1.0, 0.0);
#ifdef USE_TANGENT
vec3 objectTangent = vec3(1.0, 0.0, 0.0);
#endif`)
      .replace('#include <begin_vertex>', `
vec2 gCell = floor(uGCam.xz / uSpacing) * uSpacing;
vec2 gBase = gCell + aOffset * uSpacing;
float h1 = gh(gBase), h2 = gh(gBase + 17.31), h3 = gh(gBase + 41.73);
gBase += (vec2(h1, h2) - 0.5) * uSpacing * 1.7;
vec2 muv = (gBase - uGrassRect.xy) / uGrassRect.z;
vec4 mk = texture2D(tGrassMask, muv);
float ground = mk.r * 100.0 - 30.0;
float dist = length(gBase - uGCam.xz);
float inside = step(0.0, muv.x) * step(muv.x, 1.0) * step(0.0, muv.y) * step(muv.y, 1.0);
float fadeOut = 1.0 - smoothstep(uRadius * 0.6, uRadius, dist);
float fadeIn = smoothstep(uInner * 0.85, uInner, dist);
float keep = step(h3, mk.g * 1.15) * inside * fadeIn;
float hgt = (0.28 + h1 * 0.5 + mk.g * 0.25) * uHMul * keep * (0.25 + 0.75 * fadeOut);
float tf = position.y;
float ang = h2 * 6.2831853;
float ca = cos(ang), sa = sin(ang);
vec3 lp = vec3(position.x * (0.8 + h3 * 0.6) * uWMul, position.y * hgt, position.z * hgt);
lp = vec3(lp.x * ca - lp.z * sa, lp.y, lp.x * sa + lp.z * ca);
float gust = sin(uGTime * 1.3 + dot(gBase, uGWindDir) * 0.12) * 0.5 + 0.5;
float sway = (0.06 + uGWind * 0.012) * (0.6 + gust) + sin(uGTime * 2.7 + gBase.x * 0.7 + gBase.y * 0.5) * 0.04;
lp.xz += uGWindDir * sway * tf * tf * hgt * 2.0;
lp.y -= sway * sway * tf * hgt * 0.8;
vec3 transformed = vec3(gBase.x, ground - 0.03, gBase.y) + lp * step(0.001, keep);
vGr = vec3(tf, h1, h3);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGr;')
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  vec3 root = vec3(0.02, 0.05, 0.015), mid = vec3(0.055, 0.13, 0.03), tip = vec3(0.12, 0.22, 0.05);
  vec3 c = mix(root, mid, smoothstep(0.0, 0.5, vGr.x));
  c = mix(c, tip, smoothstep(0.45, 1.0, vGr.x));
  c *= 0.75 + 0.5 * vGr.y;
  c = mix(c, c * vec3(1.35, 1.1, 0.6), smoothstep(0.88, 1.0, vGr.z) * 0.5); // a few dry blades
  diffuseColor.rgb = c;
}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.95, 0.6, vGr.x);');
  };
  mat.customProgramCacheKey = () => 'grassfield';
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
    this.near = ring(mask, 0.12, 20, 0, 1.0, this.shared);
    this.far = ring(mask, 0.32, 55, 17, 1.2, this.shared);
    this.far2 = ring(mask, 0.95, 180, 50, 1.5, this.shared, 2.6);
    this.group.add(this.near, this.far, this.far2);
    scene.add(this.group);
  }
  get meshes() { return [this.near, this.far, this.far2]; }
  setQuality(level) { this.far.visible = level > 0; this.far2.visible = level > 0; }
  update(dt, camera, wind, windAngle) {
    const s = this.shared;
    s.uGTime.value += dt;
    s.uGCam.value.copy(camera.position);
    s.uGWind.value = wind;
    s.uGWindDir.value.set(Math.cos(windAngle), Math.sin(windAngle));
  }
}
