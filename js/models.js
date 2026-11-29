// Waver — procedural low-poly models (island, port, boat, spawnables)
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/* ---------------- noise / helpers ---------------- */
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
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0; let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hpos = (x, y, z, s) => hash2(Math.round(x * 50) + Math.imul(Math.round(z * 50), 7919), Math.round(y * 50), s);

let _vc = null, _vcd = null;
const VC = () => _vc || (_vc = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.87, metalness: 0.02 }));
const VCD = () => _vcd || (_vcd = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.86, metalness: 0.02, side: THREE.DoubleSide }));

const _c = new THREE.Color();
function tint(geo, color, v = 0.12, seed = 3) {
  const p = geo.attributes.position, n = p.count, a = new Float32Array(n * 3);
  _c.set(color);
  for (let i = 0; i < n; i++) {
    const k = 1 + (hpos(p.getX(i), p.getY(i), p.getZ(i), seed) - 0.5) * 2 * v;
    a[i * 3] = _c.r * k; a[i * 3 + 1] = _c.g * k; a[i * 3 + 2] = _c.b * k;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
function jitter(geo, amt, seed = 7) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    p.setXYZ(i, x + (hpos(x, y, z, seed) - 0.5) * 2 * amt, y + (hpos(x, y, z, seed + 1) - 0.5) * 2 * amt, z + (hpos(x, y, z, seed + 2) - 0.5) * 2 * amt);
  }
  geo.computeVertexNormals();
  return geo;
}
function mesh(geo, color, v = 0.12, mat) {
  const m = new THREE.Mesh(color == null ? geo : tint(geo, color, v), mat || VC());
  m.castShadow = true; m.receiveShadow = true;
  return m;
}
function at(o, x, y, z, rx = 0, ry = 0, rz = 0) { o.position.set(x, y, z); o.rotation.set(rx, ry, rz); return o; }
const Box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const Cyl = (rt, rb, h, s = 8) => new THREE.CylinderGeometry(rt, rb, h, s);
const glowMat = (emissive, color = 0x2a241a) => new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: 0, roughness: 0.35, metalness: 0.1, flatShading: true });
function shadows(g) { g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } }); return g; }

/* ---------------- terrain ---------------- */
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

export function createIsland() {
  const g = new THREE.Group(); g.name = 'island';
  const S = 560, N = 220;
  const geo = new THREE.PlaneGeometry(S, S, N, N); geo.rotateX(-Math.PI / 2);
  const p = geo.attributes.position, n = p.count, col = new Float32Array(n * 3);
  const C = h => new THREE.Color(h);
  const cDeep = C(0x27302e), cWet = C(0x5c5644), cSand = C(0xa0937a), cGrass = C(0x5a6a3e), cMoss = C(0x6e7448),
    cForest = C(0x34422b), cRock = C(0x666865), cPeak = C(0x8d8e88), c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const x = p.getX(i), z = p.getZ(i), h = islandHeight(x, z);
    p.setY(i, h);
    const sl = slopeAt(x, z), nz = fbm(x * 0.05, z * 0.05, 2, 77);
    if (h < 0.4) c.copy(cWet).lerp(cDeep, sstep(0, -14, h));
    else if (h < 2.6 + nz * 0.8) c.copy(cSand).lerp(cWet, sstep(1.1, 0.4, h));
    else {
      c.copy(cGrass).lerp(cMoss, nz * 0.5 + 0.5);
      c.lerp(cForest, sstep(7, 18, h) * sstep(-0.2, 0.3, fbm(x * 0.02, z * 0.02, 3, 88)) * 0.85);
      c.lerp(cSand, sstep(4.5, 2.6, h) * 0.55);
    }
    c.lerp(cRock, Math.max(sstep(0.55, 0.95, sl), sstep(36, 48, h)));
    c.lerp(cPeak, sstep(47, 56, h) * 0.6);
    const k = 0.94 + hash2(i, 3, 5) * 0.12;
    col[i * 3] = c.r * k; col[i * 3 + 1] = c.g * k; col[i * 3 + 2] = c.b * k;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const idx = geo.index.array, keep = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], d = idx[t + 2];
    if (p.getY(a) > -24.95 || p.getY(b) > -24.95 || p.getY(d) > -24.95) keep.push(a, b, d);
  }
  geo.setIndex(keep);
  geo.computeVertexNormals();
  const terrain = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.93, metalness: 0 }));
  terrain.receiveShadow = true; terrain.castShadow = true; terrain.name = 'terrain';
  g.add(terrain);

  // lighthouse spot (east rocky point)
  const la = -0.25; let lr = 120;
  for (let r = 120; r < 240; r++) if (islandHeight(r * Math.cos(la), r * Math.sin(la)) > 2.5) lr = r;
  lr -= 3;
  const lx = lr * Math.cos(la), lz = lr * Math.sin(la);
  const avoid = (x, z) => (Math.abs(x) < 46 && z > 78) || Math.hypot(x - lx, z - lz) < 9;

  const R = rng(1337), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3(), cc = new THREE.Color();
  // trees
  const trees = [];
  for (let tries = 0; trees.length < 150 && tries < 30000; tries++) {
    const x = (R() - 0.5) * 400, z = (R() - 0.5) * 400, h = islandHeight(x, z);
    if (h < 4 || h > 40 || avoid(x, z) || slopeAt(x, z) > 0.5) continue;
    if (fbm(x * 0.018, z * 0.018, 2, 99) < -0.1 && R() < 0.85) continue;
    trees.push([x, h, z]);
  }
  const trunkG = tint(Cyl(0.12, 0.2, 1.6, 5).translate(0, 0.8, 0), 0x4a3a2a, 0.1);
  const folG = tint(jitter(mergeGeometries([
    new THREE.ConeGeometry(1.5, 2.6, 7).translate(0, 2.4, 0),
    new THREE.ConeGeometry(1.1, 2.2, 7).translate(0, 3.6, 0),
    new THREE.ConeGeometry(0.65, 1.6, 6).translate(0, 4.7, 0)]), 0.12), 0xffffff, 0.15);
  const tm = new THREE.InstancedMesh(trunkG, VC(), trees.length), fm = new THREE.InstancedMesh(folG, VC(), trees.length);
  trees.forEach(([x, h, z], i) => {
    const sc = 0.8 + R() * 0.9;
    q.setFromEuler(e.set((R() - 0.5) * 0.08, R() * 6.28, (R() - 0.5) * 0.08));
    m4.compose(v.set(x, h - 0.15, z), q, s.set(sc, sc * (0.9 + R() * 0.45), sc));
    tm.setMatrixAt(i, m4); fm.setMatrixAt(i, m4);
    fm.setColorAt(i, cc.setHSL(0.24 + R() * 0.1, 0.18 + R() * 0.14, 0.17 + R() * 0.09, THREE.SRGBColorSpace));
  });
  tm.castShadow = fm.castShadow = true; tm.receiveShadow = fm.receiveShadow = true;
  g.add(tm, fm);

  // rocks
  const rockG = tint(jitter(new THREE.IcosahedronGeometry(1, 0), 0.25), 0xffffff, 0.12);
  const rocks = [];
  for (let tries = 0; rocks.length < 80 && tries < 20000; tries++) {
    const x = (R() - 0.5) * 420, z = (R() - 0.5) * 420, h = islandHeight(x, z);
    if (h < -3 || h > 45 || avoid(x, z)) continue;
    if (h > 4 && slopeAt(x, z) < 0.35 && R() < 0.7) continue;
    rocks.push([x, h, z]);
  }
  const rm = new THREE.InstancedMesh(rockG, VC(), rocks.length);
  rocks.forEach(([x, h, z], i) => {
    const sc = 0.5 + R() * R() * 2.6;
    q.setFromEuler(e.set(R() * 3, R() * 6.28, R() * 3));
    m4.compose(v.set(x, h + sc * 0.15, z), q, s.set(sc * (0.8 + R() * 0.6), sc * (0.5 + R() * 0.5), sc * (0.8 + R() * 0.6)));
    rm.setMatrixAt(i, m4);
    rm.setColorAt(i, cc.setHSL(0.1 + R() * 0.08, 0.04 + R() * 0.05, 0.3 + R() * 0.12, THREE.SRGBColorSpace));
  });
  rm.castShadow = rm.receiveShadow = true; g.add(rm);

  // bushes
  const bushG = tint(jitter(new THREE.IcosahedronGeometry(0.8, 0), 0.18), 0xffffff, 0.15);
  const bushes = [];
  for (let tries = 0; bushes.length < 60 && tries < 20000; tries++) {
    const x = (R() - 0.5) * 400, z = (R() - 0.5) * 400, h = islandHeight(x, z);
    if (h < 3.5 || h > 32 || avoid(x, z) || slopeAt(x, z) > 0.6) continue;
    bushes.push([x, h, z]);
  }
  const bm = new THREE.InstancedMesh(bushG, VC(), bushes.length);
  bushes.forEach(([x, h, z], i) => {
    const sc = 0.6 + R() * 0.9;
    q.setFromEuler(e.set(0, R() * 6.28, 0));
    m4.compose(v.set(x, h + 0.1, z), q, s.set(sc * 1.3, sc * 0.8, sc * 1.2));
    bm.setMatrixAt(i, m4);
    bm.setColorAt(i, cc.setHSL(0.2 + R() * 0.1, 0.2 + R() * 0.12, 0.2 + R() * 0.08, THREE.SRGBColorSpace));
  });
  bm.castShadow = bm.receiveShadow = true; g.add(bm);

  // lighthouse
  const lh = new THREE.Group(), base = islandHeight(lx, lz);
  for (let i = 0; i < 9; i++) {
    const a = i / 9 * 6.28, rr = 3 + R() * 2.5, sc = 1 + R() * 1.6;
    lh.add(at(mesh(jitter(new THREE.DodecahedronGeometry(sc, 0), 0.3, 20 + i), 0x5f615d, 0.15), Math.cos(a) * rr, -0.5, Math.sin(a) * rr, R(), R() * 6, R()));
  }
  lh.add(at(mesh(Cyl(2.6, 3, 1.2, 10), 0x6b6a62), 0, 0.4, 0));
  lh.add(at(mesh(Cyl(1.3, 1.9, 10, 10).translate(0, 5, 0), 0xcfc8b6, 0.08), 0, 1, 0));
  lh.add(at(mesh(Cyl(1.62, 1.75, 1.4, 10), 0x7c2f25), 0, 4.2, 0));
  lh.add(at(mesh(Cyl(1.38, 1.45, 1.4, 10), 0x7c2f25), 0, 8.6, 0));
  lh.add(at(mesh(Cyl(1.9, 1.9, 0.25, 10), 0x2c2a27), 0, 11.1, 0));
  const lampMat = glowMat(0xfff0c0, 0x3a3428);
  const glass = new THREE.Mesh(Cyl(0.9, 0.9, 1.3, 8), lampMat); glass.position.y = 11.9; lh.add(glass);
  lh.add(at(mesh(new THREE.ConeGeometry(1.25, 1.2, 8), 0x7c2f25), 0, 13.1, 0));
  lh.add(at(mesh(Cyl(0.04, 0.04, 0.8, 4), 0x222222), 0, 14, 0));
  const lampLight = new THREE.PointLight(0xfff0c0, 0, 150, 1.5); lampLight.position.y = 11.9; lh.add(lampLight);
  lh.add(at(mesh(Box(0.9, 1.6, 0.1), 0x3a2e24), 0, 1.8, 1.62));
  lh.position.set(lx, base, lz);
  g.add(lh);
  g.userData.lampLight = lampLight;
  g.userData.lampMaterial = lampMat;
  g.userData.lighthouse = lh;
  return g;
}

/* ---------------- props ---------------- */
function makeBarrel(color = 0x5e4630) {
  const o = new THREE.Group();
  o.add(mesh(jitter(new THREE.CylinderGeometry(0.3, 0.3, 0.9, 10, 2).scale(1, 1, 1), 0.015), color, 0.12));
  const mid = mesh(Cyl(0.34, 0.34, 0.5, 10), color, 0.12); o.add(mid);
  for (const y of [-0.32, 0.32]) o.add(at(mesh(new THREE.TorusGeometry(0.32, 0.025, 4, 12), 0x2e2b27), 0, y, 0, Math.PI / 2));
  return o;
}
function makeCrate(sz = 1, color = 0x7a6040) {
  const o = new THREE.Group(), h = sz / 2;
  o.add(mesh(Box(sz * 0.94, sz * 0.94, sz * 0.94), color, 0.15));
  const dark = 0x4e3c28, t = sz * 0.1;
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) o.add(at(mesh(Box(t, sz, t), dark), x * (h - t / 2), 0, z * (h - t / 2)));
  for (const y of [-1, 1]) {
    o.add(at(mesh(Box(sz, t, t), dark), 0, y * (h - t / 2), h - t / 2)); o.add(at(mesh(Box(sz, t, t), dark), 0, y * (h - t / 2), -h + t / 2));
    o.add(at(mesh(Box(t, t, sz), dark), h - t / 2, y * (h - t / 2), 0)); o.add(at(mesh(Box(t, t, sz), dark), -h + t / 2, y * (h - t / 2), 0));
  }
  o.add(at(mesh(Box(sz * 1.2, t * 0.8, t * 0.6), dark), 0, 0, h, 0, 0, Math.PI / 4));
  return o;
}
const ropeCoil = () => at(mesh(new THREE.TorusGeometry(0.3, 0.09, 5, 14), 0x8a7552, 0.1), 0, 0.09, 0, Math.PI / 2);

/* ---------------- port ---------------- */
export function createPort() {
  const g = new THREE.Group(); g.name = 'port';
  const lights = [], lampMats = [];
  const R = rng(42), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3(1, 1, 1), cc = new THREE.Color();
  const wood = () => cc.setHSL(0.07 + R() * 0.03, 0.2 + R() * 0.12, 0.2 + R() * 0.1, THREE.SRGBColorSpace);
  const DY = 1.35;
  // main pier planks
  const mainN = Math.floor((170 - 117) / 0.3), tN = Math.floor(20 / 0.3);
  const pm = new THREE.InstancedMesh(tint(Box(3.2, 0.1, 0.27), 0xffffff, 0.08), VC(), mainN);
  for (let i = 0; i < mainN; i++) {
    q.setFromEuler(e.set(0, (R() - 0.5) * 0.04, (R() - 0.5) * 0.03));
    m4.compose(v.set((R() - 0.5) * 0.1, DY + (R() - 0.5) * 0.03, 117.15 + i * 0.3), q, s); pm.setMatrixAt(i, m4); pm.setColorAt(i, wood());
  }
  const tm = new THREE.InstancedMesh(tint(Box(0.27, 0.1, 6.4), 0xffffff, 0.08), VC(), tN);
  for (let i = 0; i < tN; i++) {
    q.setFromEuler(e.set((R() - 0.5) * 0.03, (R() - 0.5) * 0.03, 0));
    m4.compose(v.set(-10 + i * 0.3 + 0.15, DY + (R() - 0.5) * 0.03, 173.2 + (R() - 0.5) * 0.1), q, s); tm.setMatrixAt(i, m4); tm.setColorAt(i, wood());
  }
  pm.castShadow = pm.receiveShadow = tm.castShadow = tm.receiveShadow = true;
  g.add(pm, tm);
  // stringers
  for (const x of [-1.25, 1.25]) g.add(at(mesh(Box(0.2, 0.25, 53), 0x3e3226), x, DY - 0.18, 143.5));
  for (const z of [170.4, 173.2, 176]) g.add(at(mesh(Box(20, 0.25, 0.2), 0x3e3226), 0, DY - 0.18, z));
  // posts
  const posts = [];
  for (let z = 120; z <= 168; z += 4) posts.push([-1.45, z], [1.45, z]);
  for (let x = -9.6; x <= 9.7; x += 3.2) posts.push([x, 170.3], [x, 176.1]);
  const postG = Cyl(0.17, 0.2, 8, 6);
  { // algae on lower part
    const pp = postG.attributes.position, a = new Float32Array(pp.count * 3), up = new THREE.Color(0x3d3227), lo = new THREE.Color(0x2c3527);
    for (let i = 0; i < pp.count; i++) { const k = pp.getY(i) < 2.2 ? lo : up, f = 0.9 + hash2(i, 1, 2) * 0.2; a[i * 3] = k.r * f; a[i * 3 + 1] = k.g * f; a[i * 3 + 2] = k.b * f; }
    postG.setAttribute('color', new THREE.BufferAttribute(a, 3));
  }
  const pim = new THREE.InstancedMesh(postG, VC(), posts.length);
  posts.forEach(([x, z], i) => { q.setFromEuler(e.set((R() - 0.5) * 0.05, R() * 3, (R() - 0.5) * 0.05)); m4.compose(v.set(x, -2.4, z), q, s); pim.setMatrixAt(i, m4); });
  pim.castShadow = pim.receiveShadow = true; g.add(pim);
  // bollards & tires
  for (const [x, z] of [[-9, 176.2], [9, 176.2], [-1.4, 150], [1.4, 136], [0, 176.2]]) g.add(at(mesh(Cyl(0.16, 0.2, 0.5, 7), 0x2a2826), x, DY + 0.3, z));
  for (const [x, z] of [[-1.65, 140], [1.65, 147], [-1.65, 162], [1.65, 165], [-6, 176.6], [5, 176.6]])
    g.add(at(mesh(new THREE.TorusGeometry(0.28, 0.1, 6, 10), 0x1c1b1a), x, DY - 0.45, z, 0, Math.abs(x) < 2 ? Math.PI / 2 : 0));

  // huts
  const winMat = glowMat(0xffa850, 0x1c2224); lampMats.push(winMat);
  const hut = (x, z, ry, w, h, d, wall, roof) => {
    const o = new THREE.Group();
    o.add(at(mesh(Box(w + 0.3, 0.4, d + 0.3), 0x4a4a46), 0, 0.1, 0));
    o.add(at(mesh(jitter(new THREE.BoxGeometry(w, h, d, 3, 2, 3), 0.03), wall, 0.1), 0, h / 2 + 0.3, 0));
    for (let i = 0; i <= 3; i++) o.add(at(mesh(Box(0.12, h, 0.12), 0x3a2e22), -w / 2 + i * w / 3, h / 2 + 0.3, d / 2 + 0.03));
    const sh = new THREE.Shape(); sh.moveTo(-w / 2 - 0.4, 0); sh.lineTo(w / 2 + 0.4, 0); sh.lineTo(0, h * 0.55); sh.closePath();
    const rg = new THREE.ExtrudeGeometry(sh, { depth: d + 0.7, bevelEnabled: false }).translate(0, 0, -(d + 0.7) / 2);
    o.add(at(mesh(jitter(rg, 0.04), roof, 0.18), 0, h + 0.3, 0));
    o.add(at(mesh(Box(0.95, 1.85, 0.08), 0x2a221b), w * 0.22, 1.22, d / 2 + 0.05));
    const win = new THREE.Mesh(Box(0.75, 0.55, 0.06), winMat); win.position.set(-w * 0.27, h * 0.62 + 0.3, d / 2 + 0.05); o.add(win);
    o.add(at(mesh(Box(0.9, 0.1, 0.1), 0x3a2e22), -w * 0.27, h * 0.62 + 0.62, d / 2 + 0.08));
    o.add(at(mesh(Cyl(0.15, 0.18, 1.2, 6), 0x3b3632), w * 0.3, h + h * 0.4, -d * 0.2));
    o.position.set(x, 2, z); o.rotation.y = ry;
    return o;
  };
  g.add(hut(-22, 104, 0.08, 6, 3.2, 5, 0x6e5a45, 0x6a2f25), hut(-11, 99, -0.05, 5, 2.8, 4, 0x9a9484, 0x3d4a48),
    hut(13, 103, 0.12, 7, 3.4, 5, 0x4f5f58, 0x6b3a2a), hut(24, 111, -0.2, 4, 2.6, 4, 0x7a6650, 0x45403a));

  // crane
  const crane = new THREE.Group();
  crane.add(at(mesh(Box(1.6, 0.5, 1.6), 0x4a4a46), 0, 0.25, 0));
  crane.add(at(mesh(Cyl(0.18, 0.24, 6, 7), 0x7a4a2e), 0, 3.4, 0));
  const arm = new THREE.Group(); arm.position.y = 6.1; arm.rotation.set(-0.3, 0, 0);
  arm.add(at(mesh(Box(0.2, 0.2, 7.5), 0x7a4a2e), 0, 0, 3.4));
  arm.add(at(mesh(Box(0.12, 0.12, 2.2), 0x5a3a24), 0, -0.6, 0.8, 0.5));
  crane.add(arm);
  const tipZ = 7.1 * Math.cos(0.3), tipY = 6.1 + 7.1 * Math.sin(0.3);
  crane.add(at(mesh(Cyl(0.015, 0.015, tipY - 3, 3), 0x1a1a1a), 0, (tipY + 3) / 2, tipZ));
  crane.add(at(mesh(new THREE.TorusGeometry(0.15, 0.03, 4, 8, Math.PI * 1.3), 0x222222), 0, 2.9, tipZ, 0, 0, Math.PI));
  crane.position.set(5.5, 2, 116); crane.rotation.y = -0.35; g.add(crane);

  // net rack
  const rack = new THREE.Group();
  for (const x of [-2.2, 2.2]) rack.add(at(mesh(Cyl(0.08, 0.1, 3, 5), 0x3e3226), x, 1.5, 0));
  rack.add(at(mesh(Box(4.8, 0.12, 0.12), 0x3e3226), 0, 2.9, 0));
  const net = new THREE.Mesh(jitter(new THREE.PlaneGeometry(4.2, 2.3, 8, 5), 0.08),
    new THREE.MeshStandardMaterial({ color: 0x3a4838, roughness: 0.95, flatShading: true, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
  net.position.set(0, 1.7, 0.05); net.castShadow = true; rack.add(net);
  rack.position.set(-27, 2, 113); rack.rotation.y = 0.3; g.add(rack);

  // clutter
  for (const [x, y, z, c] of [[-4, 2, 114, 0x5e4630], [-4.7, 2, 114.6, 0x6a2e24], [-3.6, 2, 115.3, 0x5e4630], [0.9, DY + 0.05, 128, 0x3f5a57],
    [-0.8, DY + 0.05, 158, 0x5e4630], [7, 2, 107, 0x6a2e24], [-16, 2, 109, 0x5e4630], [6, DY + 0.05, 174, 0x3f5a57]]) {
    const b = makeBarrel(c); b.position.set(x, y + 0.45, z); b.rotation.y = R() * 3; g.add(b);
  }
  for (const [x, y, z, sz] of [[-6, 2, 112, 1], [-6.2, 3, 112.1, 0.8], [-7.2, 2, 111.5, 0.9], [0.6, DY + 0.05, 165, 0.8], [-7, DY + 0.05, 172, 1],
    [18, 2, 112, 1.1], [19.1, 2, 112.4, 0.8], [-2, 2, 106, 0.9]]) {
    const c = makeCrate(sz); c.position.set(x, y + sz / 2, z); c.rotation.y = R() * 1.5; g.add(c);
  }
  for (const [x, y, z] of [[-0.7, DY + 0.05, 124], [0.8, DY + 0.05, 152], [3, DY + 0.05, 172], [-3, 2, 116]]) { const r = ropeCoil(); r.position.add(v.set(x, y, z)); g.add(r); }

  // lamp posts
  const lamp = (x, y, z) => {
    const o = new THREE.Group();
    o.add(at(mesh(Cyl(0.06, 0.1, 3.3, 6), 0x2a2724), 0, 1.65, 0));
    o.add(at(mesh(Box(0.5, 0.06, 0.06), 0x2a2724), 0.2, 3.1, 0));
    const mat = glowMat(0xffb060, 0x3a3020);
    const gl = new THREE.Mesh(Box(0.26, 0.34, 0.26), mat); gl.position.set(0.42, 2.85, 0); o.add(gl);
    o.add(at(mesh(new THREE.ConeGeometry(0.24, 0.2, 4), 0x2a2724), 0.42, 3.12, 0, 0, Math.PI / 4));
    const L = new THREE.PointLight(0xffb060, 0, 25, 2); L.position.set(0.42, 2.75, 0); o.add(L);
    lights.push(L); lampMats.push(mat);
    o.position.set(x, y, z); g.add(o);
  };
  lamp(-1.5, DY, 132); lamp(1.5, DY, 158); lamp(-9.6, DY, 176.2); lamp(2.6, 2, 112);

  shadows(g);
  g.userData.lampMaterials = lampMats;
  return { group: g, lights };
}

/* ---------------- hull builder ---------------- */
function buildHull(o) {
  const L = o.len, B = o.beam / 2, D = o.depth, N = o.stations || 20, M = o.levels || 9, uMax = o.uMax ?? 1;
  const width = u => Math.max(0.03, B * (u < 0.5 ? Math.pow(Math.sin(u / 0.5 * Math.PI / 2), 0.7) : 1 - 0.1 * ((u - 0.5) / 0.5) ** 2));
  const top = u => o.free + o.sheer * (1 - u) ** 3;
  const keel = u => -D * (u < 0.35 ? 0.25 + 0.75 * Math.sin(u / 0.35 * Math.PI / 2) : 1 - 0.18 * ((u - 0.35) / 0.65) ** 2);
  const shape = t => 0.12 + 0.88 * (1 - (1 - t) ** 2.2);
  const zAt = u => -L / 2 + u * L;
  const pt = (i, j, s) => { const u = i / N * uMax, t = j / M, k = keel(u), y = k + (top(u) - k) * t; return [s * width(u) * shape(t), y, zAt(u)]; };
  const P = [], Cl = [], c = new THREE.Color();
  const push = (a, b, d) => { P.push(a[0], a[1], a[2], b[0], b[1], b[2], d[0], d[1], d[2]); for (let k = 0; k < 3; k++) Cl.push(c.r, c.g, c.b); };
  const quad = (a, b, cc, d) => { push(a, b, cc); push(a, cc, d); };
  for (let i = 0; i < N; i++) {
    for (const s of [-1, 1]) for (let j = 0; j < M; j++) {
      const a = pt(i, j, s), b = pt(i + 1, j, s), cc = pt(i + 1, j + 1, s), d = pt(i, j + 1, s);
      o.color(c, (a[1] + b[1] + cc[1] + d[1]) / 4, j / (M - 1), i / N, hash2(i * 3 + (s > 0 ? 1 : 0), j, o.seed || 9));
      quad(a, b, cc, d);
    }
    o.color(c, -9, 0, i / N, hash2(i, 99, 9)); quad(pt(i, 0, -1), pt(i + 1, 0, -1), pt(i + 1, 0, 1), pt(i, 0, 1));
    if (o.deck) {
      const u0 = i / N * uMax, u1 = (i + 1) / N * uMax;
      const dp = (u, s) => { const k = keel(u), y = top(u) - o.bulwark, t = (y - k) / (top(u) - k); return [s * width(u) * shape(t) * 0.98, y, zAt(u)]; };
      o.deck(c, i); quad(dp(u0, -1), dp(u1, -1), dp(u1, 1), dp(u0, 1));
    }
  }
  if (o.transom !== false) {
    const u = uMax, cen = [0, (keel(u) + top(u)) / 2, zAt(u)];
    for (const s of [-1, 1]) for (let j = 0; j < M; j++) {
      const a = pt(N, j, s), b = pt(N, j + 1, s);
      o.color(c, (cen[1] + a[1] + b[1]) / 3, j / (M - 1), 1, 0.5); push(cen, a, b);
    }
    o.color(c, -9, 0, 1, 0.5); push(cen, pt(N, 0, -1), pt(N, 0, 1));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(Cl, 3));
  geo.computeVertexNormals();
  return { geo, width, top, keel, zAt };
}

/* ---------------- boat ---------------- */
export function createBoatModel() {
  const g = new THREE.Group(); g.name = 'boat';
  const rust = new THREE.Color(0x7a4a30);
  const H = buildHull({
    len: 7, beam: 2.6, depth: 0.8, free: 0.65, sheer: 0.45, bulwark: 0.28, deck: (c, i) => c.set(i % 2 ? 0x6a5440 : 0x5c4936).multiplyScalar(0.9 + hash2(i, 4, 4) * 0.2),
    color: (c, y, t, u, r) => {
      if (y < -0.03) c.set(0x6b2a20); else if (y < 0.1) c.set(0x22201c); else if (t > 0.95) c.set(0x3b6461); else c.set(0xb9b2a0);
      if (r < 0.2 && y > 0.1) c.lerp(rust, 0.35);
      c.multiplyScalar(0.9 + r * 0.2);
    }
  });
  g.add(mesh(H.geo, null, 0, VCD()));
  const deckY = u => H.top(u) - 0.28;

  // wheelhouse
  const wz = -0.3, wy = deckY(0.45) - 0.02, wh = 1.45;
  const cab = new THREE.Group(); cab.position.set(0, wy, wz); g.add(cab);
  cab.add(at(mesh(new THREE.BoxGeometry(1.75, wh, 1.7, 2, 2, 2), 0xbfb8a6, 0.1), 0, wh / 2, 0));
  cab.add(at(mesh(Box(1.78, 0.18, 1.73), 0x3b6461), 0, 0.09, 0));
  cab.add(at(mesh(jitter(Box(2.0, 0.1, 1.95), 0.02), 0x3b6461), 0, wh + 0.05, -0.05));
  const winMat = glowMat(0xffc070, 0x1a2426);
  const win = (w, h, x, y, z, ry) => { const m = new THREE.Mesh(Box(w, h, 0.05), winMat); m.position.set(x, y, z); m.rotation.y = ry; cab.add(m); };
  for (const x of [-0.56, 0, 0.56]) win(0.44, 0.42, x, wh * 0.68, -0.87, 0);
  for (const s of [-1, 1]) for (const z of [-0.45, 0.2]) win(0.42, 0.38, s * 0.885, wh * 0.68, z, Math.PI / 2);
  cab.add(at(mesh(Box(0.7, 1.15, 0.05), 0x3b3530), 0.3, 0.62, 0.86));
  cab.add(at(mesh(new THREE.TorusGeometry(0.22, 0.06, 5, 12), 0xb85a3a), 0.9, 0.75, 0.3, 0, Math.PI / 2));
  cab.add(at(mesh(Cyl(0.09, 0.11, 0.9, 7), 0x2a2826), 0.6, wh + 0.5, 0.55));
  cab.add(at(mesh(Cyl(0.11, 0.11, 0.08, 7), 0x111111), 0.6, wh + 0.95, 0.55));
  // headlight
  cab.add(at(mesh(Cyl(0.12, 0.09, 0.22, 8), 0x2a2826), 0, wh + 0.22, -0.82, Math.PI / 2));
  const head = new THREE.SpotLight(0xfff2d8, 0, 90, 0.42, 0.55, 1.5);
  head.position.set(0, wy + wh + 0.22, wz - 0.95);
  const target = new THREE.Object3D(); target.position.set(0, -0.5, -30);
  head.target = target; g.add(head, target);
  g.userData.headlight = head;
  // mast + lantern
  const mz = 0.75, my = deckY(0.6);
  g.add(at(mesh(Cyl(0.05, 0.09, 4, 6), 0x5a4a3a), 0, my + 2, mz));
  g.add(at(mesh(Box(1.4, 0.06, 0.06), 0x5a4a3a), 0, my + 3.4, mz));
  g.add(at(mesh(Box(0.06, 0.06, 3.0), 0x5a4a3a), 0, my + 2.0, mz + 1.35, -0.45));
  g.add(at(mesh(Cyl(0.01, 0.01, 3.2, 3), 0x1a1a1a), 0, my + 2.1, -1.6, 0.85));
  const lanMat = glowMat(0xffb060, 0x3a3020);
  g.add(at(mesh(Cyl(0.1, 0.12, 0.05, 6), 0x222222), 0, my + 4.03, mz));
  const lg = new THREE.Mesh(Cyl(0.08, 0.08, 0.18, 6), lanMat); lg.position.set(0, my + 4.15, mz); g.add(lg);
  g.add(at(mesh(new THREE.ConeGeometry(0.12, 0.1, 6), 0x222222), 0, my + 4.29, mz));
  const lantern = new THREE.PointLight(0xffb060, 0, 30, 2); lantern.position.set(0, my + 4.1, mz); g.add(lantern);
  g.userData.lantern = lantern;
  g.userData.lanternMaterial = lanMat;
  g.userData.windowMaterial = winMat;

  // rails (bow)
  const pts = [];
  for (let k = 0; k <= 8; k++) { const u = 0.4 - k * 0.046; pts.push(new THREE.Vector3(-H.width(u) * 0.95, H.top(u) + 0.38, H.zAt(u))); }
  for (let k = 8; k >= 0; k--) { const u = 0.4 - k * 0.046; pts.push(new THREE.Vector3(H.width(u) * 0.95, H.top(u) + 0.38, H.zAt(u))); }
  g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.025, 4), 0x8c8a82, 0.05));
  for (let k = 0; k < 5; k++) for (const s of [-1, 1]) { const u = 0.07 + k * 0.08; g.add(at(mesh(Cyl(0.02, 0.02, 0.38, 4), 0x8c8a82), s * H.width(u) * 0.95, H.top(u) + 0.19, H.zAt(u))); }
  // tires
  for (const u of [0.35, 0.55, 0.75]) for (const s of [-1, 1])
    g.add(at(mesh(new THREE.TorusGeometry(0.2, 0.07, 6, 10), 0x1d1c1b), s * (H.width(u) + 0.05), H.top(u) - 0.3, H.zAt(u), 0, Math.PI / 2));
  // hatch
  g.add(at(mesh(Box(1.0, 0.18, 0.9), 0x4f4436), 0, deckY(0.7) + 0.09, H.zAt(0.68)));
  // net reel
  const rz = H.zAt(0.86), ry = deckY(0.86) + 0.55;
  g.add(at(mesh(jitter(new THREE.CylinderGeometry(0.32, 0.32, 1.3, 10, 3), 0.03).rotateZ(Math.PI / 2), 0x46543f, 0.2), 0, ry, rz));
  for (const x of [-0.68, 0.68]) {
    g.add(at(mesh(Cyl(0.48, 0.48, 0.06, 10).rotateZ(Math.PI / 2), 0x8a4a2a), x, ry, rz));
    g.add(at(mesh(Box(0.08, 0.6, 0.3), 0x3a3430), x * 1.1, ry - 0.3, rz));
  }
  // stern gantry
  const gz = H.zAt(0.965), gy = deckY(0.96);
  for (const x of [-0.95, 0.95]) g.add(at(mesh(Box(0.1, 2.2, 0.1), 0x8a5a32), x, gy + 1.1, gz, 0, 0, -x * 0.06));
  g.add(at(mesh(Box(2.0, 0.12, 0.12), 0x8a5a32), 0, gy + 2.2, gz));
  g.add(at(mesh(Cyl(0.08, 0.08, 0.2, 6), 0x222222).rotateX(0), 0, gy + 2.05, gz));
  // small extras
  const b = makeBarrel(0x3f5a57); b.scale.setScalar(0.6); b.position.set(-0.75, deckY(0.75) + 0.27, H.zAt(0.75)); g.add(b);
  const cr = makeCrate(0.5); cr.position.set(0.7, deckY(0.72) + 0.25, H.zAt(0.72)); g.add(cr);

  shadows(g);
  return g;
}

/* ---------------- spawnables ---------------- */
export function createSpawnable(type) {
  const g = new THREE.Group(); g.name = 'spawn_' + type;
  g.userData.type = type;
  if (type === 'crate') {
    const c = makeCrate(1); c.position.y = 0.1; c.rotation.set(0.05, 0.4, 0.03); g.add(c);
    g.userData.floats = true; g.userData.size = 0.8;
  } else if (type === 'barrel') {
    const b = makeBarrel(0x6a2e24); b.rotation.z = Math.PI / 2; b.position.y = 0.05; g.add(b);
    g.userData.floats = true; g.userData.size = 0.6;
  } else if (type === 'buoy') {
    const red = 0x8a2a22, white = 0xcfc8b8;
    g.add(at(mesh(Cyl(0.7, 0.5, 0.6, 10), red), 0, -0.25, 0));
    g.add(at(mesh(Cyl(0.72, 0.72, 0.18, 10), 0x2a2826), 0, 0.12, 0));
    for (let i = 0; i < 4; i++) g.add(at(mesh(Cyl(0.5 - i * 0.08, 0.58 - i * 0.08, 0.4, 8), i % 2 ? white : red), 0, 0.42 + i * 0.4, 0));
    for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI * 2; g.add(at(mesh(Cyl(0.03, 0.03, 0.9, 4), 0x2a2826), Math.cos(a) * 0.22, 2.4, Math.sin(a) * 0.22)); }
    const lm = glowMat(0xff5030, 0x401812); lm.emissiveIntensity = 1.2;
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.14, 6, 4), lm); l.position.y = 2.95; g.add(l);
    g.add(at(mesh(new THREE.ConeGeometry(0.26, 0.2, 6), 0x2a2826), 0, 3.15, 0));
    g.userData.lightMaterial = lm;
    g.userData.floats = true; g.userData.size = 0.9;
  } else if (type === 'rock') {
    const parts = [[3.4, -3.2, 0, 0, 1.0], [2.9, 0.2, 0.3, -0.2, 1.1], [2.2, 3.0, -0.2, 0.3, 1.15], [1.4, 5.2, 0.2, 0.1, 1.2], [1.6, -1, 2.6, 1.2, 0.8]];
    const geos = parts.map(([r, y, x, z, sy], i) => jitter(new THREE.DodecahedronGeometry(r, 1), r * 0.12, 30 + i).scale(1, sy, 1).rotateY(i * 1.3).translate(x, y, z));
    const geo = mergeGeometries(geos);
    jitter(geo, 0.12, 50);
    const pp = geo.attributes.position, a = new Float32Array(pp.count * 3), base = new THREE.Color(0x5d625f), algae = new THREE.Color(0x2f3a2c), guano = new THREE.Color(0xa9a79c), c = new THREE.Color();
    for (let i = 0; i < pp.count; i++) {
      const y = pp.getY(i), h = hpos(pp.getX(i), y, pp.getZ(i), 61);
      c.copy(base).lerp(algae, sstep(0.9, -0.4, y)).lerp(guano, sstep(4.8, 6.4, y) * 0.6 * h);
      c.multiplyScalar(0.85 + h * 0.3);
      a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
    g.add(mesh(geo, null));
    g.userData.floats = false; g.userData.size = 4;
  } else if (type === 'wreck') {
    const w = new THREE.Group();
    const H = buildHull({
      len: 6.5, beam: 2.4, depth: 0.9, free: 0.5, sheer: 0.4, bulwark: 0, uMax: 0.74, transom: false, seed: 21, stations: 14, levels: 7,
      color: (c, y, t, u, r) => { c.set(y < 0 ? 0x3a2a22 : r < 0.3 ? 0x5b4a3a : 0x6f6a5e); if (r > 0.8) c.lerp(new THREE.Color(0x2f3a2c), 0.5); c.multiplyScalar(0.85 + r * 0.25); }
    });
    jitter(H.geo, 0.06, 77);
    w.add(mesh(H.geo, null, 0, VCD()));
    const R = rng(5);
    for (let i = 0; i < 6; i++) {
      const u = 0.74, s = i % 2 ? 1 : -1, x = s * H.width(u) * (0.4 + R() * 0.6);
      w.add(at(mesh(Box(0.12, 0.8 + R() * 0.8, 0.08), 0x4a3a2c), x, H.top(u) - 0.2 + R() * 0.3, H.zAt(u) + R() * 0.3, (R() - 0.5) * 0.8, 0, (R() - 0.5) * 0.8));
    }
    w.add(at(mesh(Cyl(0.06, 0.09, 3.2, 6), 0x4a3a2c), 0.2, 1.6, -0.6, 0.5, 0, 0.3));
    w.add(at(mesh(Box(1.2, 0.5, 1.0), 0x5b5448), 0, 0.5, 0.4, 0.2, 0.1, 0.3));
    w.rotation.set(-0.12, 0, 0.38); w.position.y = -0.55;
    g.add(w);
    shadows(g);
    g.userData.floats = false; g.userData.size = 4;
  } else {
    g.add(mesh(Box(1, 1, 1), 0xff00ff));
    g.userData.floats = true; g.userData.size = 0.7;
  }
  return g;
}
