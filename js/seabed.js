// Waver — sea floor covering the whole map (sand with dunes, ripples, rocks).
// Sits just under the island terrain near the island and slopes into deep water outside.
import * as THREE from 'three';
import { pbr } from './textures.js';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function seabedHeight(heightFn, x, z) {
  const r = Math.hypot(x, z);
  const near = Math.min(heightFn(x, z), -1.0) - 0.35;       // under the terrain mesh
  const dunes = Math.sin(x * 0.021 + Math.sin(z * 0.013) * 2.0) * 1.2 + Math.sin(z * 0.034 + x * 0.008) * 0.7;
  const far = -25 - smooth(320, 1800, r) * 38 + dunes;
  return near * (1 - smooth(260, 360, r)) + Math.min(far, near + 0.0) * smooth(260, 360, r);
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
  const m = new THREE.MeshStandardMaterial({ ...pbr('coast_sand_01'), color: new THREE.Color(0.78, 0.76, 0.66), roughness: 1, metalness: 0 });
  // break up tiling + darker patches of weed / silt
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSbW;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvSbW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vSbW;
float sbH(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float sbN(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(sbH(i), sbH(i+vec2(1,0)), u.x), mix(sbH(i+vec2(0,1)), sbH(i+vec2(1,1)), u.x), u.y); }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  vec4 t2 = texture2D(map, vMapUv * 0.37 + vec2(0.31, 0.17));
  float bl = sbN(vSbW.xz * 0.05);
  diffuseColor.rgb *= mix(vec3(1.0), t2.rgb * 1.6, bl * 0.5);
  float weed = smoothstep(0.62, 0.8, sbN(vSbW.xz * 0.025 + 3.1) * 0.7 + sbN(vSbW.xz * 0.2) * 0.3);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.2, 0.1), weed * 0.7);
}`);
  };
  m.customProgramCacheKey = () => 'seabed';
  const mesh = new THREE.Mesh(g, m);
  mesh.receiveShadow = true;
  mesh.name = 'seabed';
  return mesh;
}
