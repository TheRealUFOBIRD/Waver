// Waver — instanced glTF props for the port (Poly Haven CC0 models, see assets/textures/CREDITS.md).
// Materials are created synchronously (so sky.setupMaterials / CSM sees them at startup);
// geometry streams in from assets/models/<name>/<name>.gltf and is swapped into the InstancedMesh.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { trackLoad } from '../textures.js';

const BASE = 'assets/models/';
const gltf = new GLTFLoader();
const tl = new THREE.TextureLoader();
const geoP = new Map(), matC = new Map(), texC = new Map();

function mtex(url, srgb) {
  if (texC.has(url)) return texC.get(url);
  let t;
  const p = new Promise((res) => { t = tl.load(url, () => res(), undefined, () => { console.warn('[props] failed', url); res(); }); });
  t.flipY = false; // glTF UV convention
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  trackLoad(p);
  texC.set(url, t);
  return t;
}

/** PBR material from a Poly Haven model's 1k textures (diff / nor_gl / arm [+ emission]). */
export function propMaterial(name, { metal = 1, color = 0xffffff, emissive = false, rough = 1 } = {}) {
  const key = name + metal + color + emissive;
  if (matC.has(key)) return matC.get(key);
  const d = `${BASE}${name}/textures/${name}_`;
  const arm = mtex(d + 'arm_1k.jpg', false);
  const m = new THREE.MeshStandardMaterial({
    map: mtex(d + 'diff_1k.jpg', true), normalMap: mtex(d + 'nor_gl_1k.jpg', false),
    aoMap: arm, roughnessMap: arm, metalnessMap: arm, metalness: metal, roughness: rough, color,
  });
  if (emissive) { m.emissiveMap = mtex(d + 'emission_1k.jpg', true); m.emissive.set(0xffffff); m.emissiveIntensity = 0; }
  matC.set(key, m);
  return m;
}

/** Loads and merges all meshes of a model into one geometry (position/normal/uv). Textures are NOT fetched by the loader. */
export function propGeometry(name) {
  if (geoP.has(name)) return geoP.get(name);
  const dir = `${BASE}${name}/`;
  const p = fetch(`${dir}${name}.gltf`).then((r) => r.json()).then((j) => {
    // strip materials/textures so GLTFLoader does not download the images a second time
    delete j.materials; delete j.textures; delete j.images; delete j.samplers;
    for (const m of j.meshes) for (const pr of m.primitives) delete pr.material;
    return gltf.parseAsync(JSON.stringify(j), dir);
  }).then((res) => {
    res.scene.updateMatrixWorld(true);
    const geos = [];
    res.scene.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
      for (const n of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(n)) g.deleteAttribute(n);
      geos.push(g);
    });
    const list = geos.every((x) => x.index) ? geos : geos.map((x) => (x.index ? x.toNonIndexed() : x));
    const g = list.length > 1 ? mergeGeometries(list, false) : list[0];
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }).catch((e) => { console.warn('[props] model failed', name, e); return null; });
  trackLoad(p);
  geoP.set(name, p);
  return p;
}

const tmpO = new THREE.Object3D();
/**
 * InstancedMesh of a glTF prop. list: [[x, y, z, ry, scale, rx?, rz?], ...] (y = base of the model).
 * Geometry is swapped in when loaded.
 */
export function instancedProp(name, list, matOpts = {}) {
  const ph = new THREE.BufferGeometry();
  ph.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
  ph.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
  ph.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(6), 2));
  const mesh = new THREE.InstancedMesh(ph, propMaterial(name, matOpts), list.length);
  list.forEach(([x, y, z, ry = 0, s = 1, rx = 0, rz = 0], i) => {
    tmpO.position.set(x, y, z); tmpO.rotation.set(rx, ry, rz); tmpO.scale.setScalar(s); tmpO.updateMatrix();
    mesh.setMatrixAt(i, tmpO.matrix);
  });
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.name = 'prop_' + name;
  propGeometry(name).then((g) => {
    if (!g) return;
    mesh.geometry.dispose(); mesh.geometry = g;
    mesh.boundingSphere = null; mesh.boundingBox = null;
  });
  return mesh;
}
