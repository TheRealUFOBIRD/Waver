// Procedural, tileable textures for the water shader (generated once at start-up).
import * as THREE from 'three';

function rng(seed) { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); }

// tileable value-noise fBm
function makeNoise(rnd, periods) {
  const octs = periods.map((p) => { const v = new Float32Array(p * p); for (let i = 0; i < v.length; i++) v[i] = rnd(); return { p, v }; });
  const vn = (o, u, v) => {
    const P = o.p, x = u * P, y = v * P, i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const at = (a, b) => o.v[((b % P + P) % P) * P + ((a % P + P) % P)];
    const a0 = at(i, j) + (at(i + 1, j) - at(i, j)) * ux, a1 = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * ux;
    return a0 + (a1 - a0) * uy;
  };
  return (u, v) => { let s = 0, w = 0.5, t = 0; for (const o of octs) { s += vn(o, u, v) * w; t += w; w *= 0.55; } return s / t; };
}

// tileable worley: returns [F1, F2] in cell units
function makeWorley(rnd, CN) {
  const pts = new Float32Array(CN * CN * 2);
  for (let i = 0; i < pts.length; i++) pts[i] = rnd();
  const out = [0, 0];
  return (u, v) => {
    const x = u * CN, y = v * CN, ci = Math.floor(x), cj = Math.floor(y);
    let d1 = 9, d2 = 9;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const ca = ((ci + a) % CN + CN) % CN, cb = ((cj + b) % CN + CN) % CN, pi = (cb * CN + ca) * 2;
      const dx = ci + a + pts[pi] - x, dy = cj + b + pts[pi + 1] - y, d = dx * dx + dy * dy;
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    out[0] = Math.sqrt(d1); out[1] = Math.sqrt(d2);
    return out;
  };
}

// histogram equalisation -> values uniformly distributed in [0,1]
function equalize(src) {
  const n = src.length, idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  idx.sort((a, b) => src[a] - src[b]);
  const out = new Float32Array(n);
  for (let r = 0; r < n; r++) out[idx[r]] = r / (n - 1);
  return out;
}

function toTex(data, R, renderer) {
  const t = new THREE.DataTexture(data, R, R, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;
  t.needsUpdate = true;
  return t;
}

// RG = slopes of a many-wave height field (fallback detail normals), B = fBm, A = caustic network.
export function detailTexture(renderer, R = 512) {
  const data = new Uint8Array(R * R * 4);
  const gx = new Float32Array(R * R), gz = new Float32Array(R * R);
  const rnd = rng(1337);
  const sx = new Float32Array(R), cx = new Float32Array(R), sz = new Float32Array(R), cz = new Float32Array(R);
  for (let w = 0; w < 56; w++) {
    const kmag = 2 * Math.pow(30, rnd());
    let ang = (rnd() + rnd() + rnd() - 1.5) * 1.4;
    if (rnd() < 0.2) ang = rnd() * Math.PI * 2;
    const kx = Math.round(Math.cos(ang) * kmag), kz = Math.round(Math.sin(ang) * kmag);
    if (kx === 0 && kz === 0) continue;
    const km = Math.hypot(kx, kz), amp = Math.pow(km, -1.3), ph = rnd() * Math.PI * 2;
    for (let i = 0; i < R; i++) {
      const ax = 2 * Math.PI * kx * i / R, az = 2 * Math.PI * kz * i / R + ph;
      sx[i] = Math.sin(ax); cx[i] = Math.cos(ax); sz[i] = Math.sin(az); cz[i] = Math.cos(az);
    }
    const fx = amp * 2 * Math.PI * kx, fz = amp * 2 * Math.PI * kz;
    for (let j = 0; j < R; j++) {
      const row = j * R, czj = cz[j], szj = sz[j];
      for (let i = 0; i < R; i++) { const c = cx[i] * czj - sx[i] * szj; gx[row + i] += fx * c; gz[row + i] += fz * c; }
    }
  }
  let mx = 0;
  for (let i = 0; i < R * R; i++) mx = Math.max(mx, Math.abs(gx[i]), Math.abs(gz[i]));
  const sc = 0.9 / mx;
  const fbm = makeNoise(rnd, [8, 16, 32, 64]);
  const wor = makeWorley(rnd, 10);
  for (let j = 0; j < R; j++) for (let i = 0; i < R; i++) {
    const k = j * R + i, u = i / R, v = j / R;
    data[k * 4] = Math.round((gx[k] * sc * 0.5 + 0.5) * 255);
    data[k * 4 + 1] = Math.round((gz[k] * sc * 0.5 + 0.5) * 255);
    const f = Math.min(1, Math.max(0, (fbm(u, v) - 0.5) * 2.2 + 0.5));
    data[k * 4 + 2] = Math.round(f * 255);
    const [d1, d2] = wor(u, v);
    data[k * 4 + 3] = Math.round(Math.max(0, 1 - (d2 - d1) / 0.16) ** 2 * 255);
  }
  let v = 0;
  for (let k = 0; k < R * R; k++) { const a = data[k * 4] / 127.5 - 1, b = data[k * 4 + 1] / 127.5 - 1; v += a * a + b * b; }
  const t = toTex(data, R, renderer);
  t.userData.slopeVar = v / (R * R);   // mean |slope|^2 of the RG channels (unit amplitude)
  return t;
}

// Foam: R = coarse bubbly lace (equalised: fraction of texels > 1-c equals c),
//       G = fine bubble lace (equalised), B = long wind streak noise, A = soft fBm.
export function foamTexture(renderer, R = 512) {
  const rnd = rng(9001);
  const warpA = makeNoise(rnd, [4, 8, 16]), warpB = makeNoise(rnd, [4, 8, 16]);
  const fbm = makeNoise(rnd, [8, 16, 32, 64, 128]);
  const fine = makeNoise(rnd, [32, 64, 128]);
  const w1 = makeWorley(rnd, 7), w2 = makeWorley(rnd, 16), w3 = makeWorley(rnd, 37);
  const cellOpen = new Float32Array(64 * 64); for (let i = 0; i < cellOpen.length; i++) cellOpen[i] = rnd();
  const coarse = new Float32Array(R * R), fineA = new Float32Array(R * R);
  const strand = (d1, d2, w) => { const e = d2 - d1; return Math.exp(-(e * e) / (w * w)); };
  for (let j = 0; j < R; j++) for (let i = 0; i < R; i++) {
    const u = i / R, v = j / R, k = j * R + i;
    // domain warp (periodic, so the result still tiles)
    const wu = u + (warpA(u, v) - 0.5) * 0.09, wv = v + (warpB(u, v) - 0.5) * 0.09;
    const [a1, a2] = w1(wu, wv);
    const s1 = strand(a1, a2, 0.3);
    const hole1 = Math.min(1, a1 * 1.25);           // bubbles: dark centres, bright rims
    const [b1, b2] = w2(wu * 1.0 + 0.13, wv);
    const s2 = strand(b1, b2, 0.18);
    const n = fbm(u, v);
    coarse[k] = 0.26 * s1 + 0.14 * s2 + 0.12 * hole1 + 0.8 * n + 0.25 * fine(u * 0.5, v * 0.5);
    const [c1, c2] = w3(u, v);
    fineA[k] = 0.5 * strand(c1, c2, 0.25) + 0.25 * Math.min(1, c1 * 1.3) + 0.45 * fine(u, v);
  }
  const eqC = equalize(coarse), eqF = equalize(fineA);
  // wind streaks: noise stretched along u, tileable because of integer periods
  const streak = makeNoise(rnd, [2, 4, 8]);
  const cross = makeNoise(rnd, [32, 64, 128]);
  const data = new Uint8Array(R * R * 4);
  for (let j = 0; j < R; j++) for (let i = 0; i < R; i++) {
    const u = i / R, v = j / R, k = j * R + i;
    const s = cross(streak(u, v) * 0.35 + 0.0, v) * 0.7 + streak(u, v) * 0.3;
    data[k * 4] = Math.round(eqC[k] * 255);
    data[k * 4 + 1] = Math.round(eqF[k] * 255);
    data[k * 4 + 2] = Math.round(Math.min(1, Math.max(0, (s - 0.5) * 2.4 + 0.5)) * 255);
    data[k * 4 + 3] = Math.round(fbm(u, v) * 255);
  }
  return toTex(data, R, renderer);
}
