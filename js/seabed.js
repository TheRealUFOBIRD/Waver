// Waver — sea floor covering the whole map (sand with dunes + ripples, silt/weed patches), plus near-shore
// detail visible through the clear water: scattered rocks and swaying seaweed / kelp patches.
// Sits just under the island terrain near the island and slopes into deep water outside.
import * as THREE from 'three';
import { pbr } from './textures.js';
import { rockGeometry, RockMat } from './nature/rocks.js';
import { rng } from './nature/vegetation.js';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function seabedHeight(heightFn, x, z) {
  const r = Math.hypot(x, z);
  const near = Math.min(heightFn(x, z), -1.0) - 0.35;       // under the terrain mesh
  const dunes = Math.sin(x * 0.021 + Math.sin(z * 0.013) * 2.0) * 1.2 + Math.sin(z * 0.034 + x * 0.008) * 0.7;
  const far = -25 - smooth(320, 1800, r) * 38 + dunes;
  return near * (1 - smooth(260, 360, r)) + Math.min(far, near + 0.0) * smooth(260, 360, r);
}

const SEABED_GLSL = /* glsl */`
varying vec3 vSbW;
float sbH(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float sbN(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(sbH(i), sbH(i+vec2(1,0)), u.x), mix(sbH(i+vec2(0,1)), sbH(i+vec2(1,1)), u.x), u.y); }
`;

function seabedMaterial() {
  const m = new THREE.MeshStandardMaterial({ ...pbr('coast_sand_01'), color: new THREE.Color(0.74, 0.72, 0.62), roughness: 1, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSbW;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvSbW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + SEABED_GLSL)
      .replace('#include <map_fragment>', `#include <map_fragment>
float sbWeed;
{
  vec4 t2 = texture2D(map, vMapUv * 0.37 + vec2(0.31, 0.17));
  float bl = sbN(vSbW.xz * 0.05);
  diffuseColor.rgb *= mix(vec3(1.0), t2.rgb * 1.6, bl * 0.5);
  diffuseColor.rgb *= 0.8 + 0.4 * sbN(vSbW.xz * 0.012 + 5.0);
  sbWeed = smoothstep(0.6, 0.78, sbN(vSbW.xz * 0.025 + 3.1) * 0.7 + sbN(vSbW.xz * 0.2) * 0.3);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.07, 0.03), sbWeed * 0.75);
  float silt = smoothstep(0.55, 0.8, sbN(vSbW.xz * 0.008 - 2.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.75, 0.78, 0.7), silt);
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  // sand ripples (wave-formed), direction slowly varying; flattened in weed patches
  vec2 p = vSbW.xz;
  float a = 0.7 + (sbN(p * 0.015) - 0.5) * 1.4;
  vec2 d = vec2(cos(a), sin(a));
  float ph = dot(p, d) * 2.4 + sbN(p * 0.3) * 3.0;
  float amp = 0.09 * (1.0 - sbWeed) * (0.5 + sbN(p * 0.05));
  vec2 g = d * (cos(ph) + 0.35 * cos(ph * 2.0 + 1.0)) * amp;
  vec3 nW = normalize(vec3(-g.x, 1.0, -g.y));
  normal = normalize(normal + (viewMatrix * vec4(nW - vec3(0.0, 1.0, 0.0), 0.0)).xyz);
}`);
  };
  m.customProgramCacheKey = () => 'seabed2';
  return m;
}

/* ---------- seaweed: instanced curved ribbons swaying in the current ---------- */
function weedGeometry(seed) {
  const R = rng(seed), P = [], N = [], UV = [], I = [];
  const blades = 7;
  for (let b = 0; b < blades; b++) {
    const a = R() * 6.28, rr = R() * 0.35, ox = Math.cos(a) * rr, oz = Math.sin(a) * rr;
    const H = 0.6 + R() * 1.4, W = 0.05 + R() * 0.05, seg = 6, base = P.length / 3;
    const ca = Math.cos(a + 1.3), sa = Math.sin(a + 1.3), lean = (R() - 0.5) * 0.5;
    for (let s = 0; s <= seg; s++) {
      const t = s / seg, w = W * (0.6 + Math.sin(t * Math.PI) * 0.8) * (1 - t * 0.5);
      for (const side of [-1, 1]) {
        P.push(ox + side * w * ca + lean * t * t * Math.cos(a), t * H, oz + side * w * sa + lean * t * t * Math.sin(a));
        N.push(-sa, 0.3, ca); UV.push(side * 0.5 + 0.5, t);
      }
      if (s < seg) { const k = base + s * 2; I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2));
  g.setIndex(I);
  return g;
}

function weedMaterial(timeU) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uWeedT = timeU;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uWeedT; varying float vWt;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
      {
        vec3 ip = vec3(0.0);
        #ifdef USE_INSTANCING
          ip = instanceMatrix[3].xyz;
        #endif
        float t = position.y;
        float ph = uWeedT * 0.9 + ip.x * 0.21 + ip.z * 0.17;
        transformed.x += (sin(ph) * 0.25 + sin(ph * 2.3 + t * 2.0) * 0.08) * t * t;
        transformed.z += (cos(ph * 0.8 + 1.0) * 0.2) * t * t;
        vWt = uv.y;
      }`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vWt;')
      .replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.rgb *= mix(vec3(0.025, 0.035, 0.01), vec3(0.11, 0.12, 0.03), smoothstep(0.0, 1.0, vWt));`);
  };
  m.customProgramCacheKey = () => 'seaweed';
  return m;
}

export function createSeabed(heightFn) {
  const size = 4000, seg = 320, half = size / 2;
  // denser in the middle (where the water is shallow and visible)
  const coord = (i) => { const t = (i / seg) * 2 - 1; return half * (0.12 * t + 0.88 * Math.sign(t) * Math.abs(t) ** 2.2); };
  const pos = new Float32Array((seg + 1) ** 2 * 3), uv = new Float32Array((seg + 1) ** 2 * 2);
  let k = 0, q = 0;
  for (let j = 0; j <= seg; j++) for (let i = 0; i <= seg; i++) {
    const x = coord(i), z = coord(j);
    pos[k++] = x; pos[k++] = seabedHeight(heightFn, x, z); pos[k++] = z;
    uv[q++] = x / 7; uv[q++] = z / 7;
  }
  const idx = new Uint32Array(seg * seg * 6); k = 0;
  for (let j = 0; j < seg; j++) for (let i = 0; i < seg; i++) {
    const a = j * (seg + 1) + i, b = a + 1, c = a + seg + 1, d = c + 1;
    idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, seabedMaterial());
  mesh.receiveShadow = true;
  mesh.name = 'seabed';

  // ---- near-shore detail (rocks + seaweed) on the island's underwater slopes ----
  const R = rng(4242), mtx = new THREE.Matrix4(), qt = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const inPort = (x, z) => Math.abs(x) < 30 && z > 100 && z < 200;     // keep the pier / harbour lane clear
  const rocks = [[], [], []], weeds = [[], []];
  for (let t = 0; t < 40000 && rocks[0].length + rocks[1].length + rocks[2].length < 420; t++) {
    const a = R() * 6.28, r = 120 + R() * 140, x = Math.cos(a) * r, z = Math.sin(a) * r;
    const h = heightFn(x, z);
    if (h > -0.8 || h < -16 || inPort(x, z)) continue;
    const sc = (0.3 + R() * R() * 2.2) * (h < -8 ? 1.6 : 1);
    s.set(sc * (0.8 + R() * 0.6), sc * (0.5 + R() * 0.5), sc * (0.8 + R() * 0.6));
    // sit on the lowest ground under the footprint (no floating downhill edge)
    const rr = Math.max(s.x, s.z) * 0.8;
    const lo = Math.min(h, heightFn(x + rr, z), heightFn(x - rr, z), heightFn(x, z + rr), heightFn(x, z - rr));
    // keep the top (~0.8 * sy above the centre) well below the surface
    const maxSy = (-0.6 - lo) / 0.8;
    if (s.y > maxSy) { const k = Math.max(0.15, maxSy / s.y); s.multiplyScalar(k); }
    p.set(x, lo, z); e.set((R() - 0.5) * 0.6, R() * 6.28, (R() - 0.5) * 0.6);
    if (p.y + s.y * 0.8 > -0.5) continue;
    rocks[(R() * 3) | 0].push(mtx.compose(p, qt.setFromEuler(e), s).clone());
  }
  for (let t = 0; t < 60000 && weeds[0].length + weeds[1].length < 1400; t++) {
    const a = R() * 6.28, r = 110 + R() * 150, x = Math.cos(a) * r, z = Math.sin(a) * r;
    const h = heightFn(x, z);
    if (h > -1.4 || h < -12 || inPort(x, z)) continue;
    // clustered patches
    const patch = Math.sin(x * 0.07 + Math.sin(z * 0.05) * 2.0) * Math.cos(z * 0.06 - x * 0.02);
    if (patch < 0.35) continue;
    const sc = 0.7 + R() * 0.9;
    const sy = Math.min(sc * (0.8 + R() * 0.7), (-h - 0.7) / 2.0);
    if (sy < 0.2) continue;
    p.set(x, h - 0.05, z); e.set(0, R() * 6.28, 0); s.set(sc, sy, sc);
    weeds[(R() * 2) | 0].push(mtx.compose(p, qt.setFromEuler(e), s).clone());
  }
  const rockGeos = [rockGeometry(901, 'boulder', 3), rockGeometry(902, 'slab', 3), rockGeometry(903, 'pebble', 2)];
  rocks.forEach((list, i) => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(rockGeos[i], RockMat.stone(), list.length);
    list.forEach((m, j) => im.setMatrixAt(j, m));
    im.receiveShadow = true; im.castShadow = false; im.computeBoundingSphere();
    mesh.add(im);
  });
  const timeU = { value: 0 };
  const wm = weedMaterial(timeU);
  const t0 = performance.now();
  weeds.forEach((list, i) => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(weedGeometry(77 + i), wm, list.length);
    list.forEach((m, j) => im.setMatrixAt(j, m));
    im.receiveShadow = true; im.castShadow = false; im.computeBoundingSphere();
    im.onBeforeRender = () => { timeU.value = (performance.now() - t0) / 1000; };
    mesh.add(im);
  });
  return mesh;
}
