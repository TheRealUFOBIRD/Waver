// Waver — island vegetation: photo-textured conifers (Poly Haven fir_tree_01 twig atlas), broadleaf trees,
// shrubs and ferns built from alpha cards, plus a distance LOD system for instanced vegetation.
// Textures: Poly Haven (CC0) — see assets/textures/CREDITS.md.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { tex, leafTexture } from '../textures.js';

const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V3(0, 1, 0);
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0; let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------------------------------------------------------------
   atlas regions (pixels in a 1024 image, x0,y0,x1,y1; sprig base at the bottom edge)
   --------------------------------------------------------------------- */
const px2uv = ([x0, y0, x1, y1]) => [x0 / 1024, 1 - y1 / 1024, x1 / 1024, 1 - y0 / 1024];
const FIR_BIG = [[190, 40, 440, 325], [665, 40, 965, 380], [310, 405, 660, 800]].map((r) => ({ uv: px2uv(r), asp: (r[2] - r[0]) / (r[3] - r[1]) }));
const FIR_SMALL = [[545, 95, 610, 235], [395, 290, 475, 395], [500, 260, 650, 410]].map((r) => ({ uv: px2uv(r), asp: (r[2] - r[0]) / (r[3] - r[1]) }));
const FERN = [[85, 105, 245, 975], [315, 20, 470, 775], [515, 20, 700, 515], [520, 515, 650, 995], [730, 105, 865, 920]].map((r) => ({ uv: px2uv(r), asp: (r[2] - r[0]) / (r[3] - r[1]) }));
const SHRUB_LEAVES = [[170, 290, 335, 880], [470, 320, 650, 865], [690, 410, 850, 845], [830, 410, 970, 845]];

/* ---------------------------------------------------------------------
   materials
   --------------------------------------------------------------------- */
const MAT = {};
const once = (k, f) => MAT[k] || (MAT[k] = f());

/** Alpha-card foliage: crown normals (no back-face flip), alpha coverage kept at distance (mip-aware). */
function foliageMaterial(key, o) {
  const m = new THREE.MeshStandardMaterial({ alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.8, metalness: 0, vertexColors: true, ...o });
  const uvVar = o.alphaMap ? 'vAlphaMapUv' : 'vMapUv';
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace(/normal\s*\*=\s*faceDirection\s*;/, ''))
      .replace('#include <alphatest_fragment>', `{
        vec2 fdx = dFdx(${uvVar} * 1024.0), fdy = dFdy(${uvVar} * 1024.0);
        float flod = max(0.0, 0.5 * log2(max(dot(fdx, fdx), dot(fdy, fdy))));
        diffuseColor.a *= 1.0 + flod * 0.3;
      }
      #include <alphatest_fragment>`)
      // a touch of light transmission: back-lit leaves never go fully black
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.035;');
  };
  m.customProgramCacheKey = () => 'foliage_' + key;
  return m;
}

export const VegMat = {
  fir: () => once('fir', () => foliageMaterial('fir', { map: tex('fir_twig_diff.jpg', true), alphaMap: tex('fir_twig_alpha.jpg'), alphaTest: 0.38 })),
  fern: () => once('fern', () => foliageMaterial('fern', { map: tex('fern_diff.jpg', true), alphaMap: tex('fern_alpha.jpg'), alphaTest: 0.4, roughness: 0.7 })),
  leaves: () => once('leaves', () => {
    const m = foliageMaterial('leaf', { map: leafTexture(), alphaTest: 0.45 });
    leafClusterTexture().then((t) => { if (t) { m.map = t; m.needsUpdate = true; } });
    return m;
  }),
  bark: () => once('fbark', () => new THREE.MeshStandardMaterial({ map: tex('fir_bark_diff.jpg', true), normalMap: tex('fir_bark_nor.jpg'), roughness: 0.95, metalness: 0, color: new THREE.Color(0.85, 0.8, 0.75) })),
  driftwood: () => once('drift', () => new THREE.MeshStandardMaterial({ map: tex('fir_bark_diff.jpg', true), normalMap: tex('fir_bark_nor.jpg'), normalScale: new THREE.Vector2(0.6, 0.6), roughness: 0.9, metalness: 0, color: new THREE.Color(1.9, 1.8, 1.65) })),
};

/* ---------- leaf-cluster texture composed from the shrub_02 leaf atlas (async, falls back to procedural) ---------- */
function loadImage(url) {
  return new Promise((res) => { new THREE.ImageLoader().load(url, res, undefined, () => res(null)); });
}
let leafTexP = null;
function leafClusterTexture() {
  if (leafTexP) return leafTexP;
  leafTexP = (async () => {
    const [di, ai] = await Promise.all([loadImage('assets/textures/shrub_leaf_diff.jpg'), loadImage('assets/textures/shrub_leaf_alpha.jpg')]);
    if (!di || !ai) return null;
    const S = 1024;
    const cv = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    const src = cv(S, S), sx = src.getContext('2d', { willReadFrequently: true });
    sx.drawImage(ai, 0, 0, S, S); const A = sx.getImageData(0, 0, S, S).data;
    sx.drawImage(di, 0, 0, S, S); const D = sx.getImageData(0, 0, S, S);
    for (let i = 0; i < D.data.length; i += 4) D.data[i + 3] = A[i];
    sx.putImageData(D, 0, 0);
    const T = 512, out = cv(T, T), cx = out.getContext('2d', { willReadFrequently: true }), R = rng(91);
    cx.lineCap = 'round';
    const tips = [];
    for (let i = 0; i < 7; i++) {
      const a = -Math.PI / 2 + (R() - 0.5) * 2.5, len = 150 + R() * 140;
      const x0 = T / 2 + (R() - 0.5) * 50, y0 = T - 6, x1 = x0 + Math.cos(a) * len, y1 = y0 + Math.sin(a) * len * 1.25;
      cx.strokeStyle = 'rgb(58,44,30)'; cx.lineWidth = 3.5; cx.beginPath(); cx.moveTo(x0, y0); cx.lineTo(x1, y1); cx.stroke();
      for (let k = 0; k < 9; k++) { const t = 0.25 + k / 9 * 0.75; tips.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, a]); }
    }
    const leaf = (x, y, ang, len) => {
      const [l0, t0, l1, b0] = SHRUB_LEAVES[(R() * SHRUB_LEAVES.length) | 0];
      const w = l1 - l0, h = b0 - t0, s = len / h;
      cx.save(); cx.translate(x, y); cx.rotate(ang + Math.PI / 2);
      cx.filter = `brightness(${0.75 + R() * 0.5}) saturate(${1.1 + R() * 0.5}) hue-rotate(${(R() - 0.3) * 25}deg)`;
      cx.drawImage(src, l0, t0, w, h, -w * s / 2, -h * s, w * s, h * s);
      cx.restore();
    };
    for (let i = 0; i < 190; i++) {
      let x, y, a;
      if (i < tips.length * 1.6) { const t = tips[i % tips.length]; x = t[0]; y = t[1]; a = t[2] + (R() - 0.5) * 2.4; }
      else { x = 50 + R() * (T - 100); y = 40 + R() * (T - 110); a = R() * 6.28; }
      leaf(x, y, a, 60 + R() * 45);
    }
    cx.filter = 'none';
    const img = cx.getImageData(0, 0, T, T), d = img.data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    if (n) { r /= n; g /= n; b /= n; }
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 128) {
      const k = d[i + 3] / 128;
      d[i] = d[i] * k + r * (1 - k); d[i + 1] = d[i + 1] * k + g * (1 - k); d[i + 2] = d[i + 2] * k + b * (1 - k);
    }
    const flip = new Uint8Array(d.length), row = T * 4;
    for (let y = 0; y < T; y++) flip.set(d.subarray(y * row, y * row + row), (T - 1 - y) * row);
    const t = new THREE.DataTexture(flip, T, T, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
    t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
    return t;
  })().catch((e) => { console.warn('[vegetation] leaf texture', e); return null; });
  return leafTexP;
}

/* ---------------------------------------------------------------------
   card geometry builder (position, normal, uv, color=AO)
   --------------------------------------------------------------------- */
class Cards {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.i = []; }
  /** quad: base point B, direction D (unit, base->tip = texture v), side S (unit, texture u), length L, width W */
  sprig(B, D, S, L, W, uv, nrm, ao0 = 0.6, ao1 = 1) {
    const b = this.p.length / 3;
    const corners = [[-1, 0], [1, 0], [1, 1], [-1, 1]];
    for (const [su, sv] of corners) {
      const q = V3().copy(B).addScaledVector(S, su * W * 0.5).addScaledVector(D, sv * L);
      const n = nrm(q);
      this.p.push(q.x, q.y, q.z); this.n.push(n.x, n.y, n.z);
      this.uv.push(su < 0 ? uv[0] : uv[2], sv === 0 ? uv[1] : uv[3]);
      const a = sv === 0 ? ao0 : ao1; this.c.push(a, a, a);
    }
    this.i.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  /** curved strip (ferns): points along a polyline, width profile */
  strip(pts, S, widths, uv, nrm, ao0 = 0.5, ao1 = 1) {
    const b = this.p.length / 3, n = pts.length;
    for (let k = 0; k < n; k++) {
      const t = k / (n - 1), w = widths[k];
      for (const su of [-1, 1]) {
        const q = V3().copy(pts[k]).addScaledVector(S, su * w * 0.5);
        const nn = nrm(q, t);
        this.p.push(q.x, q.y, q.z); this.n.push(nn.x, nn.y, nn.z);
        this.uv.push(su < 0 ? uv[0] : uv[2], uv[1] + (uv[3] - uv[1]) * t);
        const a = ao0 + (ao1 - ao0) * t; this.c.push(a, a, a);
      }
      if (k < n - 1) { const i0 = b + k * 2; this.i.push(i0, i0 + 1, i0 + 3, i0, i0 + 3, i0 + 2); }
    }
  }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

function cylUV(geo, su, sv) { const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv); return geo; }
function seg(a, b, r0, r1, sides) {
  const d = V3().subVectors(b, a), len = d.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, sides, 1, true);
  cylUV(g, Math.max(1, Math.round(Math.PI * (r0 + r1) / 0.6)), len / 1.2);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()));
  g.translate(a.x, a.y, a.z);
  return g;
}

/* ---------------------------------------------------------------------
   conifer (fir/spruce): whorls of branches carrying flat photo sprigs
   lod 0 = full (~1k tris), lod 1 = far (~120 tris, bigger sprigs)
   --------------------------------------------------------------------- */
export function buildConifer(seed, H, lod = 0) {
  const R = rng(seed), C = new Cards(), bark = [];
  const far = lod >= 2, mid = lod === 1;
  const r0 = 0.12 + H * 0.014;
  const trunk = new THREE.CylinderGeometry(0.03, r0, H + 0.5, far ? 5 : mid ? 6 : 8, far || mid ? 1 : 3, true);
  cylUV(trunk, far ? 1 : 2, (H + 0.5) / 1.6); trunk.translate(0, (H + 0.5) / 2 - 0.5, 0);
  bark.push(trunk);
  if (!far && !mid) { const fl = new THREE.CylinderGeometry(r0 * 0.95, r0 * 1.7, 0.7, 9, 1, true); cylUV(fl, 2, 0.5); fl.translate(0, -0.15, 0); bark.push(fl); }
  const c0 = H * (0.05 + R() * 0.1);                     // crown base
  const levels = far ? Math.max(5, Math.round(H * 0.5)) : mid ? Math.max(6, Math.round(H * 0.72)) : Math.round(H * 1.0);
  const width = 0.3 + R() * 0.08;                         // crown radius / height
  const cy = c0 + (H - c0) * 0.35;
  const nrm = (q) => V3(q.x, (q.y - cy) * 0.45 + 0.55 * (H * width), q.z).normalize();
  for (let l = 0; l < levels; l++) {
    const y = c0 + (H - c0 - 0.6) * (l / levels) + (R() - 0.5) * (far ? 0.6 : 0.3);
    const f = 1 - (y - c0) / (H - c0);                     // 1 at bottom, 0 at top
    const Lb = 0.35 + H * width * Math.pow(f, 0.85) * (0.85 + R() * 0.3);
    const nb = far ? 4 + (R() < 0.5 ? 1 : 0) : mid ? 4 + (R() < 0.6 ? 1 : 0) : 5 + Math.floor(R() * 2);
    const a0 = R() * 6.28;
    for (let b = 0; b < nb; b++) {
      const az = a0 + (b / nb) * 6.28 + (R() - 0.5) * 0.6;
      const droop = -0.08 - 0.42 * f + (R() - 0.5) * 0.18;
      const D = V3(Math.cos(az) * Math.cos(droop), Math.sin(droop), Math.sin(az) * Math.cos(droop));
      const S = V3().crossVectors(D, UP).normalize();
      const B = V3(0, y, 0);
      if (!far && !mid && f > 0.4 && R() < 0.5) bark.push(seg(B, B.clone().addScaledVector(D, Lb * 0.7), 0.012 + 0.012 * Lb, 0.006, 3));
      // sprigs along the branch; the last one at the tip points outward
      const nS = far ? (Lb > 1.6 ? 2 : 1) : Math.max(1, Math.min(mid ? 2 : 3, Math.round(Lb / (mid ? 0.8 : 0.6))));
      for (let k = 0; k < nS; k++) {
        const big = FIR_BIG[(R() * FIR_BIG.length) | 0];
        const L = far ? Math.max(1.0, Lb * (nS > 1 ? 0.62 : 1.05)) : mid ? Math.min(1.9, 0.8 + Lb * 0.55) * (0.9 + R() * 0.2) : Math.min(1.6, 0.6 + Lb * 0.45) * (0.85 + R() * 0.3);
        const t = nS === 1 ? Math.max(0, Lb - L) * 0.6 : (k / (nS - 1)) * Math.max(0, Lb - L * 0.9);
        const base = B.clone().addScaledVector(D, t + (far ? 0 : 0.05));
        // sprig plane: mostly horizontal, slight roll; tip curls slightly up
        const Dk = D.clone().addScaledVector(UP, 0.18 + R() * 0.12).normalize();
        const roll = far ? (b % 2 ? 1 : -1) * (0.75 + R() * 0.35) : (R() - 0.5) * 0.9;
        const Sk = S.clone().applyAxisAngle(Dk, roll);
        const aoBase = 0.35 + 0.35 * (1 - f) + (t / Math.max(Lb, 0.01)) * 0.25;
        C.sprig(base, Dk, Sk, L, L * big.asp * (far ? 1.7 : 1.4), big.uv, nrm, Math.min(1, aoBase), Math.min(1, aoBase + 0.35));
        if (far) {                                         // crossed card: visible from the side at distance
          const Sk2 = S.clone().applyAxisAngle(Dk, -roll);
          C.sprig(base, Dk, Sk2, L, L * big.asp * 1.7, FIR_BIG[(R() * FIR_BIG.length) | 0].uv, nrm, Math.min(1, aoBase), Math.min(1, aoBase + 0.35));
          continue;
        }
        if (!mid) for (let fsx = 0; fsx < 2; fsx++) if (R() < 0.35) {                         // side fill sprig, tilted up
          const sm = FIR_SMALL[(R() * FIR_SMALL.length) | 0];
          const Ds = D.clone().applyAxisAngle(UP, (R() - 0.5) * 1.4).addScaledVector(UP, 0.5).normalize();
          const Ss = V3().crossVectors(Ds, UP).normalize();
          const Ls = L * 0.55;
          C.sprig(base.clone().addScaledVector(D, L * 0.3), Ds, Ss, Ls, Ls * sm.asp * 1.2, sm.uv, nrm, Math.min(1, aoBase + 0.1), Math.min(1, aoBase + 0.4));
        }
      }
    }
  }
  // leader
  const top = FIR_BIG[1];
  for (let k = 0; k < (far ? 2 : 3); k++) {
    const a = k / (far ? 2 : 3) * Math.PI, S = V3(Math.cos(a), 0, Math.sin(a));
    C.sprig(V3(0, H - 1.2, 0), UP, S, 1.6, 1.6 * top.asp, top.uv, nrm, 0.8, 1);
  }
  return { bark: mergeGeometries(bark), leaves: C.geo() };
}

/* ---------------------------------------------------------------------
   broadleaf (birch/alder-like): branching skeleton + leaf-cluster cards
   --------------------------------------------------------------------- */
export function buildBroadleaf(seed, H, lod = 0) {
  const R = rng(seed), bark = [], C = new Cards(), tips = [];
  const far = lod >= 2, mid = lod === 1;
  const r0 = 0.15 + H * 0.013;
  const top = V3((R() - 0.5) * 0.6, H * 0.38, (R() - 0.5) * 0.6);
  bark.push(seg(V3(0, -0.4, 0), top, r0, r0 * 0.75, far ? 5 : 9));
  const grow = (p, dir, len, r, depth) => {
    const end = p.clone().addScaledVector(dir, len);
    if ((!far && !mid) || depth > 1) bark.push(seg(p, end, r, r * 0.68, depth > 1 ? (far || mid ? 4 : 6) : 3));
    if (depth === 0) { tips.push(end); return; }
    const n = depth === 3 ? 4 : 2 + (R() < 0.5 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.28 + R() * 1.2;
      const nd = dir.clone().add(V3(Math.cos(a) * 0.85, 0.2 + R() * 0.35, Math.sin(a) * 0.85)).normalize();
      grow(end, nd, len * (0.68 + R() * 0.15), r * 0.62, depth - 1);
    }
  };
  grow(top, V3(0, 1, 0), H * 0.2, r0 * 0.75, 3);
  const cc = V3(0, H * 0.66, 0);
  const nrm = (q) => V3().subVectors(q, cc).multiply(V3(1, 0.8, 1)).add(V3(0, H * 0.12, 0)).normalize();
  const per = far ? 2 : mid ? 3 : 4, full = [0, 0, 1, 1];
  for (const t of tips) {
    for (let k = 0; k < per; k++) {
      const c = t.clone().add(V3((R() - 0.5) * 1.6, (R() - 0.35) * 1.1, (R() - 0.5) * 1.6));
      const s = (far ? 2.3 : mid ? 1.8 : 1.45) + R() * 0.6;
      const D = V3(R() - 0.5, (R() - 0.2) * 0.8, R() - 0.5).normalize();
      const S = V3().crossVectors(D, V3(R() - 0.5, R() - 0.5, R() - 0.5).normalize()).normalize();
      const dc = c.distanceTo(cc) / (H * 0.4);
      C.sprig(c.clone().addScaledVector(D, -s / 2), D, S, s, s, full, nrm, 0.45 + 0.4 * Math.min(1, dc), 0.65 + 0.35 * Math.min(1, dc));
    }
  }
  return { bark: mergeGeometries(bark), leaves: C.geo() };
}

export function buildBush(seed, n = 20) {
  const R = rng(seed), C = new Cards(), cc = V3(0, 0.3, 0), full = [0, 0, 1, 1];
  const nrm = (q) => V3().subVectors(q, cc).add(V3(0, 0.45, 0)).normalize();
  for (let k = 0; k < n; k++) {
    const a = R() * 6.28, rr = Math.sqrt(R()) * 0.85;
    const c = V3(Math.cos(a) * rr, 0.2 + R() * 0.8 * (1 - rr * 0.45), Math.sin(a) * rr * 0.9);
    const s = 0.75 + R() * 0.5;
    const D = V3(R() - 0.5, (R() - 0.1) * 0.9, R() - 0.5).normalize();
    const S = V3().crossVectors(D, V3(R() - 0.5, R() - 0.5, R() - 0.5).normalize()).normalize();
    C.sprig(c.addScaledVector(D, -s / 2), D, S, s, s, full, nrm, 0.45 + rr * 0.3, 0.8 + rr * 0.2);
  }
  return C.geo();
}

/** Fern: 6–8 arching fronds radiating from the centre. */
export function buildFern(seed) {
  const R = rng(seed), C = new Cards();
  const nf = 6 + Math.floor(R() * 3);
  for (let i = 0; i < nf; i++) {
    const fr = FERN[(R() * FERN.length) | 0];
    const az = (i / nf) * 6.28 + (R() - 0.5) * 0.5, L = 0.7 + R() * 0.45;
    const dir = V3(Math.cos(az), 0, Math.sin(az)), S = V3(-dir.z, 0, dir.x);
    const rise = 0.9 + R() * 0.5, pts = [], widths = [];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      // arch: up then outward and down
      pts.push(V3().addScaledVector(dir, L * t * 0.95).add(V3(0, L * (Math.sin(t * Math.PI * 0.8) * 0.55 * rise - t * t * 0.15), 0)));
      widths.push(L * fr.asp * (0.6 + 0.4 * Math.sin(Math.min(1, t * 1.2) * Math.PI * 0.9 + 0.15)));
    }
    C.strip(pts, S, widths, fr.uv, (q) => V3(q.x * 0.4, 1, q.z * 0.4).normalize(), 0.45, 1);
  }
  return C.geo();
}

/** Driftwood log: bent trunk with broken branch stubs (lies along +x). */
export function buildDriftwood(seed) {
  const R = rng(seed), parts = [];
  const L = 2.5 + R() * 3.5, r = 0.12 + R() * 0.16;
  const pts = [];
  for (let k = 0; k <= 4; k++) { const t = k / 4; pts.push(V3((t - 0.5) * L, Math.sin(t * Math.PI) * 0.08 + r * 0.6, (R() - 0.5) * 0.35)); }
  for (let k = 0; k < 4; k++) parts.push(seg(pts[k], pts[k + 1], r * (1 - k * 0.12), r * (1 - (k + 1) * 0.12), 7));
  // root flare / broken end
  parts.push(seg(pts[0].clone().add(V3(-0.15, 0, 0)), pts[0].clone().add(V3(0.25, 0, 0)), r * 1.6, r, 7));
  for (let k = 0; k < 3; k++) {
    const p = pts[1 + k].clone(), d = V3((R() - 0.5) * 0.6, 0.3 + R() * 0.6, (R() - 0.5) * 2).normalize();
    parts.push(seg(p, p.clone().addScaledVector(d, 0.4 + R() * 0.8), r * 0.35, r * 0.15, 5));
  }
  return mergeGeometries(parts.map((g) => { g.deleteAttribute('uv'); g.setAttribute('uv', planarUV(g)); return g; }));
}
function planarUV(g) {
  const p = g.attributes.position, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) / 1.2; uv[i * 2 + 1] = (p.getY(i) + p.getZ(i)) / 0.6; }
  return new THREE.BufferAttribute(uv, 2);
}

/* ---------------------------------------------------------------------
   distance LOD for instanced vegetation: N levels, dithered crossfade between neighbours
   --------------------------------------------------------------------- */
const LODS = [];
let lastLod = -1e9;
const FADE_W = 9;    // half-width of each crossfade band (m)
const MARGIN = 10;   // extra membership margin (LOD lists update every 150 ms)

// level visible between lo and hi (crossfading over lo±W / hi±W); lo/hi < 0 = open end
function lodFadeMaterial(mat, lo, hi) {
  const m = mat.clone();
  const base = mat.onBeforeCompile, baseKey = mat.customProgramCacheKey ? mat.customProgramCacheKey() : '';
  m.onBeforeCompile = (sh, r) => {
    if (base) base.call(m, sh, r);
    sh.uniforms.uLodLo = { value: lo }; sh.uniforms.uLodHi = { value: hi }; sh.uniforms.uLodW = { value: FADE_W };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLodP;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vLodP = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#else
  vLodP = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLodP; uniform float uLodLo, uLodHi, uLodW;')
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
{
  float ld = length(vLodP.xz - cameraPosition.xz);
  float dz = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (uLodLo >= 0.0 && dz > smoothstep(uLodLo - uLodW, uLodLo + uLodW, ld)) discard;   // fading in
  if (uLodHi >= 0.0 && dz <= smoothstep(uLodHi - uLodW, uLodHi + uLodW, ld)) discard;  // fading out
}`);
  };
  m.customProgramCacheKey = () => baseKey + '|lodN';
  return m;
}

/**
 * levels: [[{ geo, mat, cast?, tint? }, ...], ...] from most to least detailed.
 * dists: switch distances between consecutive levels (length = levels.length - 1); the last level
 * ends at `endDist` (fades out) or never (endDist <= 0).
 */
export function lodInstancesN(group, levels, list, dists, endDist = -1) {
  const pos = list.map((e) => new THREE.Vector3().setFromMatrixPosition(e.m));
  const box = new THREE.Box3().setFromPoints(pos.length ? pos : [V3()]);
  const sph = box.getBoundingSphere(new THREE.Sphere()); sph.radius += 25;
  const lv = levels.map((parts, i) => {
    const lo = i > 0 ? dists[i - 1] : -1, hi = i < dists.length ? dists[i] : endDist;
    if (parts.billboard) {
      const bb = makeBillboard(parts.src, lo, hi, list, sph);
      group.add(bb);
      const a = lo < 0 ? -1 : Math.max(0, lo - FADE_W - MARGIN), b = hi < 0 ? -1 : hi + FADE_W + MARGIN;
      return { meshes: [bb], a2: a < 0 ? -1 : a * a, b2: b < 0 ? -1 : b * b };
    }
    const meshes = parts.map((p) => {
      const im = new THREE.InstancedMesh(p.geo, lodFadeMaterial(p.mat, lo, hi), Math.max(1, list.length));
      im.count = 0; im.castShadow = p.cast !== false; im.receiveShadow = true;
      if (p.tint !== false && list.some((e) => e.c)) im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, list.length) * 3).fill(1), 3);
      im.boundingSphere = sph.clone();
      group.add(im);
      return im;
    });
    const a = lo < 0 ? -1 : Math.max(0, lo - FADE_W - MARGIN), b = hi < 0 ? -1 : hi + FADE_W + MARGIN;
    return { meshes, a2: a < 0 ? -1 : a * a, b2: b < 0 ? -1 : b * b };
  });
  const set = { list, pos, lv, mask: new Uint8Array(list.length).fill(255) };
  LODS.push(set);
  updateSet(set, 0, 0, true);
  return set;
}

/** Backwards-compatible 2-level form. */
export function lodInstances(group, parts0, parts1, list, dist = 110) {
  return parts1.length ? lodInstancesN(group, [parts0, parts1], list, [dist * 0.7]) : lodInstancesN(group, [parts0], list, [], dist * 0.7);
}

function updateSet(set, cx, cz, force) {
  let changed = force;
  const mk = set.mask, L = set.lv;
  for (let i = 0; i < set.pos.length; i++) {
    const p = set.pos[i], dx = p.x - cx, dz = p.z - cz, q = dx * dx + dz * dz;
    let bits = 0;
    for (let k = 0; k < L.length; k++) if ((L[k].a2 < 0 || q >= L[k].a2) && (L[k].b2 < 0 || q <= L[k].b2)) bits |= 1 << k;
    if (mk[i] !== bits) { mk[i] = bits; changed = true; }
  }
  if (!changed) return;
  const n = L.map(() => 0);
  for (let i = 0; i < set.list.length; i++) {
    const e = set.list[i];
    for (let k = 0; k < L.length; k++) {
      if (!(mk[i] & (1 << k))) continue;
      const idx = n[k]++;
      for (const im of L[k].meshes) { im.setMatrixAt(idx, e.m); if (e.c && im.instanceColor) im.setColorAt(idx, e.c); }
    }
  }
  L.forEach((l, k) => { for (const im of l.meshes) { im.count = n[k]; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; } });
}

/** Call from any per-frame render hook (e.g. terrain.onBeforeRender). Throttled. */
export function updateVegetationLod(camera) {
  if (!camera || !camera.isPerspectiveCamera || camera.position.y < -0.05) return; // skip mirrored reflection cameras
  const now = performance.now();
  if (now - lastLod < 150) return;
  lastLod = now;
  for (const s of LODS) updateSet(s, camera.position.x, camera.position.z, false);
}


/* ---------------------------------------------------------------------
   2D billboard impostors (farthest LOD): one camera-facing quad per tree.
   The texture is baked once from the tree's far geometry (bakeImpostors).
   --------------------------------------------------------------------- */
const IMPOSTORS = [];
function makeBillboard(src, lo, hi, list, sph) {
  const box = new THREE.Box3();
  for (const p of src) { p.geo.computeBoundingBox(); box.union(p.geo.boundingBox); }
  const size = box.getSize(V3()), w = Math.max(size.x, size.z) * 1.02, h = size.y * 1.02;
  const geo = new THREE.PlaneGeometry(w, h).translate(0, box.min.y + h / 2, 0);
  const rt = new THREE.WebGLRenderTarget(128, 256, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const base = new THREE.MeshStandardMaterial({ map: rt.texture, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.92, metalness: 0 });
  base.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <defaultnormal_vertex>', `
vec4 bbN = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
vec3 bbT = cameraPosition - bbN.xyz; bbT.y = 0.0; bbT = normalize(bbT + vec3(1e-4, 0.0, 0.0));
vec3 transformedNormal = normalize(mat3(viewMatrix) * normalize(vec3(0.0, 0.85, 0.0) + bbT * 0.55));`)
      .replace('#include <project_vertex>', `
vec4 bbP = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
float bbSx = length(instanceMatrix[0].xyz), bbSy = length(instanceMatrix[1].xyz);
vec3 bbC = cameraPosition - bbP.xyz; bbC.y = 0.0; bbC = normalize(bbC + vec3(1e-4, 0.0, 0.0));
vec3 bbR = vec3(bbC.z, 0.0, -bbC.x);
vec3 bbW = bbP.xyz + bbR * transformed.x * bbSx + vec3(0.0, transformed.y * bbSy, 0.0);
vec4 mvPosition = viewMatrix * vec4(bbW, 1.0);
gl_Position = projectionMatrix * mvPosition;`);
  };
  base.customProgramCacheKey = () => 'billboard';
  const im = new THREE.InstancedMesh(geo, lodFadeMaterial(base, lo, hi), Math.max(1, list.length));
  im.count = 0; im.castShadow = false; im.receiveShadow = false;
  if (list.some((e) => e.c)) im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, list.length) * 3).fill(1), 3);
  im.boundingSphere = sph.clone();
  IMPOSTORS.push({ src, rt, box, w, h });
  return im;
}

/** Render every billboard texture once (albedo only, from the side). Call after the island is built. */
export function bakeImpostors(renderer) {
  const prevRT = renderer.getRenderTarget(), prevCol = new THREE.Color(), prevA = renderer.getClearAlpha();
  renderer.getClearColor(prevCol);
  const prevTM = renderer.toneMapping;
  for (const it of IMPOSTORS) {
    if (it.done) continue;
    const scene = new THREE.Scene();
    for (const p of it.src) {
      const m = p.mat;
      const bm = new THREE.MeshBasicMaterial({ map: m.map || null, alphaMap: m.alphaMap || null, color: m.color ? m.color.clone() : 0xffffff, alphaTest: m.alphaTest || 0.4,
        transparent: false, side: THREE.DoubleSide, vertexColors: !!p.geo.attributes.color });
      scene.add(new THREE.Mesh(p.geo, bm));
    }
    const cam = new THREE.OrthographicCamera(-it.w / 2, it.w / 2, it.box.min.y + it.h, it.box.min.y, 0.1, 200);
    cam.position.set(0, 0, 60); cam.lookAt(0, 0, 0);
    // average two views so the impostor isn't one-sided
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setRenderTarget(it.rt);
    renderer.setClearColor(0x2c3a1c, 0);
    renderer.clear();
    renderer.render(scene, cam);
    it.done = true;
    scene.traverse((o) => { if (o.material && o.material.dispose) o.material.dispose(); });
  }
  renderer.toneMapping = prevTM;
  renderer.setRenderTarget(prevRT);
  renderer.setClearColor(prevCol, prevA);
}
