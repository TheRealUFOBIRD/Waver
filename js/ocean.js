import * as THREE from 'three';

// Gerstner wave ocean. Same math on GPU (rendering) and CPU (physics).
// Base wave set: [angle offset from wind, wavelength m, amplitude m at scale 1]
const BASE = [
  [0.0, 90, 0.55], [0.5, 55, 0.36], [-0.4, 34, 0.25], [1.1, 21, 0.15],
  [-1.0, 14, 0.09], [0.25, 9, 0.06], [-0.7, 6, 0.04], [1.6, 4, 0.025],
];
const Q = 0.7;
const N = BASE.length;

const vert = /* glsl */`
uniform float uTime;
uniform vec4 uWaves[${N}]; // dx, dz, k, A
varying vec3 vWorld;
varying vec2 vGrid;
varying float vHeight;
#include <fog_pars_vertex>
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec2 p = wp.xz;
  vec3 d = vec3(0.0);
  for (int i = 0; i < ${N}; i++) {
    vec4 w = uWaves[i];
    float c = sqrt(9.8 / w.z);
    float f = w.z * (dot(w.xy, p) - c * uTime);
    float qa = ${Q.toFixed(2)} * w.w;
    d.x += qa * w.x * cos(f);
    d.z += qa * w.y * cos(f);
    d.y += w.w * sin(f);
  }
  wp.xyz += d;
  vWorld = wp.xyz;
  vGrid = p;
  vHeight = d.y;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const frag = /* glsl */`
uniform float uTime, uAmpSum, uAmbient, uSunStrength, uMoonStrength, uRipple, uFlash, uFoamAmt;
uniform vec4 uWaves[${N}];
uniform vec3 uSunDir, uMoonDir, uSunCol, uZenith, uHorizon, uDeep, uShallow, uFoam;
uniform sampler2D uTerrain;
uniform vec4 uTerrainRect; // minX, minZ, size, unused
varying vec3 vWorld;
varying vec2 vGrid;
varying float vHeight;
#include <fog_pars_fragment>

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), u.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), u.x), u.y);
}
float ripples(vec2 p){
  float t = uTime;
  return noise(p*0.9 + vec2(t*0.6, t*0.2)) * 0.5
       + noise(p*2.1 - vec2(t*0.3, t*0.9)) * 0.3
       + noise(p*4.7 + vec2(t*1.1, -t*0.5)) * 0.2;
}

void main() {
  vec2 p = vGrid;
  vec3 n = vec3(0.0, 1.0, 0.0);
  for (int i = 0; i < ${N}; i++) {
    vec4 w = uWaves[i];
    float c = sqrt(9.8 / w.z);
    float f = w.z * (dot(w.xy, p) - c * uTime);
    float wa = w.z * w.w;
    n.x -= w.x * wa * cos(f);
    n.z -= w.y * wa * cos(f);
    n.y -= ${Q.toFixed(2)} * wa * sin(f);
  }
  float e = 0.15;
  float r0 = ripples(vWorld.xz);
  float rx = ripples(vWorld.xz + vec2(e, 0.0)) - r0;
  float rz = ripples(vWorld.xz + vec2(0.0, e)) - r0;
  vec3 N = normalize(normalize(n) + vec3(-rx, 0.0, -rz) / e * uRipple);

  vec3 V = normalize(cameraPosition - vWorld);
  float dist = length(cameraPosition - vWorld);
  float ndv = max(dot(N, V), 0.0);
  float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  fres = mix(fres, 0.6, smoothstep(300.0, 1800.0, dist)) ; // distant water reflects more
  vec3 R = reflect(-V, N); R.y = abs(R.y);
  vec3 sky = mix(uHorizon, uZenith, pow(clamp(R.y, 0.0, 1.0), 0.55));

  // body color + subsurface glow on crests
  float crest = clamp(vHeight / max(uAmpSum, 0.01) * 0.8 + 0.4, 0.0, 1.0);
  vec3 water = uDeep * uAmbient;
  float sss = pow(max(dot(V, -uSunDir) * 0.5 + 0.5, 0.0), 3.0) * crest;
  water += uShallow * uSunCol * sss * 0.35 * uSunStrength;

  // depth (terrain heightmap)
  vec2 tuv = (vWorld.xz - uTerrainRect.xy) / uTerrainRect.z;
  float th = -30.0;
  if (tuv.x > 0.0 && tuv.x < 1.0 && tuv.y > 0.0 && tuv.y < 1.0) th = texture2D(uTerrain, tuv).r * 100.0 - 30.0;
  float depth = max(vWorld.y - th, 0.0);
  float shallow = exp(-depth * 0.18);
  water = mix(water, uShallow * uAmbient * 1.2, shallow * 0.8);

  vec3 col = mix(water, sky, fres * (1.0 - shallow * 0.5));
  float sunSpec = pow(max(dot(R, uSunDir), 0.0), 350.0) * 6.0 + pow(max(dot(R, uSunDir), 0.0), 30.0) * 0.12;
  col += uSunCol * sunSpec * uSunStrength;
  col += vec3(0.6, 0.7, 0.9) * pow(max(dot(R, uMoonDir), 0.0), 200.0) * 2.0 * uMoonStrength;

  // foam
  float fn = noise(vWorld.xz * 0.35 + uTime * 0.15) * 0.6 + noise(vWorld.xz * 1.3 - uTime * 0.2) * 0.4;
  float crestFoam = smoothstep(0.45, 0.95, vHeight / max(uAmpSum, 0.01) + fn * 0.35) * uFoamAmt;
  float shoreFoam = smoothstep(1.6, 0.0, depth) * smoothstep(0.35, 0.7, fn + sin(depth * 4.0 - uTime * 2.0) * 0.2);
  float foam = clamp(crestFoam + shoreFoam, 0.0, 1.0);
  col = mix(col, uFoam * (uAmbient * 0.9 + 0.1), foam * 0.85);
  col += vec3(0.7, 0.75, 1.0) * uFlash * 0.25;

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

function buildGeometry(size = 4000, seg = 400) {
  const half = size / 2, a = 0.04;
  const coords = [];
  for (let i = 0; i <= seg; i++) {
    const t = (i / seg) * 2 - 1;
    coords.push(half * (a * t + (1 - a) * Math.sign(t) * Math.pow(Math.abs(t), 2.5)));
  }
  const pos = new Float32Array((seg + 1) * (seg + 1) * 3);
  let k = 0;
  for (let j = 0; j <= seg; j++) for (let i = 0; i <= seg; i++) {
    pos[k++] = coords[i]; pos[k++] = 0; pos[k++] = coords[j];
  }
  const idx = new Uint32Array(seg * seg * 6);
  k = 0;
  for (let j = 0; j < seg; j++) for (let i = 0; i < seg; i++) {
    const a0 = j * (seg + 1) + i, b = a0 + 1, c = a0 + seg + 1, d = c + 1;
    idx[k++] = a0; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), size);
  return g;
}

function terrainTexture(heightFn, minX, minZ, size, res = 256) {
  const data = new Uint8Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const x = minX + (i + 0.5) / res * size, z = minZ + (j + 0.5) / res * size;
    data[j * res + i] = Math.max(0, Math.min(255, ((heightFn(x, z) + 30) / 100) * 255));
  }
  const t = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

export class Ocean {
  constructor(scene, heightFn) {
    this.time = 0;
    this.scale = 1;
    this.windAngle = 0.6;
    this.waves = BASE.map(() => new THREE.Vector4());
    const rect = new THREE.Vector4(-320, -320, 640, 0);
    this.uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uTime: { value: 0 }, uAmpSum: { value: 1 }, uAmbient: { value: 1 },
      uSunStrength: { value: 1 }, uMoonStrength: { value: 0 }, uRipple: { value: 0.25 },
      uFlash: { value: 0 }, uFoamAmt: { value: 0.5 },
      uWaves: { value: this.waves },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
      uSunCol: { value: new THREE.Color(1, 0.95, 0.85) },
      uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() },
      uDeep: { value: new THREE.Color(0x0b2a33) }, uShallow: { value: new THREE.Color(0x2f7a72) },
      uFoam: { value: new THREE.Color(0xdfe8e6) },
      uTerrain: { value: null }, uTerrainRect: { value: rect },
    }]);
    this.uniforms.uWaves.value = this.waves; // merge clones; keep reference
    this.uniforms.uTerrain.value = terrainTexture(heightFn, rect.x, rect.y, rect.z);
    const mat = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, uniforms: this.uniforms, fog: true });
    this.mesh = new THREE.Mesh(buildGeometry(), mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = false;
    scene.add(this.mesh);
    this._updateWaves();
  }

  _updateWaves() {
    let sum = 0;
    BASE.forEach(([off, L, A], i) => {
      const ang = this.windAngle + off, k = (2 * Math.PI) / L, amp = A * this.scale;
      this.waves[i].set(Math.cos(ang), Math.sin(ang), k, amp);
      sum += amp;
    });
    this.ampSum = sum;
    this.uniforms.uAmpSum.value = sum;
  }

  update(dt, camera) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this._updateWaves();
    const s = 4;
    this.mesh.position.set(Math.round(camera.position.x / s) * s, 0, Math.round(camera.position.z / s) * s);
  }

  _disp(x, z, out) {
    let dx = 0, dy = 0, dz = 0;
    for (const w of this.waves) {
      const c = Math.sqrt(9.8 / w.z);
      const f = w.z * (w.x * x + w.y * z - c * this.time);
      const qa = Q * w.w, cf = Math.cos(f);
      dx += qa * w.x * cf; dz += qa * w.y * cf; dy += w.w * Math.sin(f);
    }
    out.x = dx; out.y = dy; out.z = dz;
    return out;
  }

  // Water surface height at world (x, z) — inverts horizontal Gerstner displacement.
  heightAt(x, z) {
    const d = this._tmp || (this._tmp = { x: 0, y: 0, z: 0 });
    let px = x, pz = z;
    for (let i = 0; i < 3; i++) { this._disp(px, pz, d); px = x - d.x; pz = z - d.z; }
    return this._disp(px, pz, d).y;
  }
}
