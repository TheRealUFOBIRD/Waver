// Waver — shell grass: N stacked copies of a camera-following ground patch. Each layer keeps only
// the cross-sections of tapering blades at its height, so the stack reads as a dense meadow without
// any per-blade geometry. Used for mid/far distance; real blades are kept only near the camera.
import * as THREE from 'three';
import { MEADOW_GLSL } from './nature/meadow.js';

export function shellGrass(mask, rect, o, shared) {
  const { size = 270, seg = 180, layers = 10, inner = 15, radius = 130, hMul = 1.0, density = 5.0 } = o;
  const base = new THREE.PlaneGeometry(size, size, seg, seg).rotateX(-Math.PI / 2);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.attributes.position);
  geo.setAttribute('normal', base.attributes.normal);
  geo.setAttribute('uv', base.attributes.uv);
  const sh = new Float32Array(layers);
  for (let i = 0; i < layers; i++) sh[i] = (i + 1) / layers;
  geo.setAttribute('aShell', new THREE.InstancedBufferAttribute(sh, 1));
  geo.instanceCount = layers;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
  const U = {
    tGrassMask: { value: mask }, uGrassRect: { value: new THREE.Vector3(...rect) },
    uSnap: { value: size / seg }, uInner: { value: inner }, uRadius: { value: radius }, uHMul: { value: hMul }, uBladeD: { value: density },
    ...shared,
  };
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aShell;
uniform sampler2D tGrassMask; uniform vec3 uGrassRect; uniform vec3 uGCam; uniform float uGTime;
uniform float uSnap, uHMul, uGWind; uniform vec2 uGWindDir;
varying vec3 vShW; varying float vShell; varying float vShDens; varying float vShDist; varying vec3 vGTint;
${MEADOW_GLSL}`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3(1.0, 0.0, 0.0);\n#endif')
      .replace('#include <begin_vertex>', `
vec2 sxz = position.xz + floor(uGCam.xz / uSnap) * uSnap;
vec2 muv = (sxz - uGrassRect.xy) / uGrassRect.z;
vec4 mk = texture2D(tGrassMask, muv);
float inside = step(0.0, muv.x) * step(muv.x, 1.0) * step(0.0, muv.y) * step(muv.y, 1.0);
float dens = mk.g * inside;
float ground = mk.r * 100.0 - 30.0;
float has = step(0.03, dens);
float gust = sin(uGTime * 1.3 + dot(sxz, uGWindDir) * 0.12) * 0.5 + 0.5;
float sway = (0.04 + uGWind * 0.012) * (0.5 + gust);
float hh = (0.35 + dens * 0.4) * uHMul;
vec3 transformed = vec3(sxz.x, ground - 0.02 + aShell * hh * has - (1.0 - has) * 0.6, sxz.y);
transformed.xz += uGWindDir * sway * aShell * aShell * hh * 1.5;
vShW = transformed; vShell = aShell; vShDens = dens; vShDist = length(sxz - uGCam.xz);
vGTint = meadowTint(sxz);`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vShW; varying float vShell; varying float vShDens; varying float vShDist; varying vec3 vGTint;
uniform float uInner, uRadius, uBladeD;
float shh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
{
  if (vShDens < 0.03 || vShDist > uRadius) discard;
  vec2 q = vShW.xz * uBladeD;
  vec2 cell = floor(q);
  float r0 = shh(cell), r1 = shh(cell + 7.13), r2 = shh(cell + 3.31);
  // dithered fade-in behind the real-blade ring and fade-out at the far edge
  float vis = (uInner > 0.0 ? smoothstep(uInner * 0.75, uInner * 1.25, vShDist) : 1.0) * (1.0 - smoothstep(uRadius * 0.7, uRadius, vShDist));
  if (r2 > vis) discard;
  float bh = (0.35 + 0.65 * shh(cell + 11.7)) * min(1.0, vShDens * 1.3);
  if (vShell > bh) discard;
  vec2 f = fract(q) - 0.5 - (vec2(r0, r1) - 0.5) * 0.45;
  float rad = 0.46 * (1.0 - vShell / bh) + 0.05;
  if (dot(f, f) > rad * rad) discard;
}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  vec3 c = vGTint * mix(0.42, 1.08, smoothstep(0.0, 0.7, vShell));
  c *= 0.85 + 0.3 * shh(floor(vShW.xz * uBladeD) + 5.0);
  diffuseColor.rgb = c;
}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = 0.9;');
  };
  mat.customProgramCacheKey = () => 'grassshell';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.name = 'grassfield';
  return mesh;
}
