import * as THREE from 'three';
import { SKY_PARS } from './render/atmosphere.js';

// Gerstner wave ocean. Same math on GPU (vertex displacement) and CPU (physics).
// Base wave set: [angle offset from wind, wavelength m, amplitude m at scale 1]
const BASE = [
  [0.0, 90, 0.55], [0.5, 55, 0.36], [-0.4, 34, 0.25], [1.1, 21, 0.15],
  [-1.0, 14, 0.09], [0.25, 9, 0.06], [-0.7, 6, 0.04], [1.6, 4, 0.025],
];
const Q = 0.7;
const N = BASE.length;
const WAKE_N = 28;
const LAMPS = 6;
const TERRAIN_RECT = [-400, -400, 800];

const vert = /* glsl */`
uniform float uTime;
uniform vec4 uWaves[${N}]; // dx, dz, k, A
varying vec3 vWorld;
varying vec2 vGrid;
varying float vHeight;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec2 p = wp.xz;
  float dist = length(vec3(p.x, 0.0, p.y) - cameraPosition);
  vec3 d = vec3(0.0);
  for (int i = 0; i < ${N}; i++) {
    vec4 w = uWaves[i];
    float L = 6.2831853 / w.z;
    float A = w.w * (1.0 - smoothstep(L * 30.0, L * 60.0, dist));
    float c = sqrt(9.8 / w.z);
    float f = w.z * (dot(w.xy, p) - c * uTime);
    float qa = ${Q.toFixed(2)} * A;
    d.x += qa * w.x * cos(f);
    d.z += qa * w.y * cos(f);
    d.y += A * sin(f);
  }
  wp.xyz += d;
  vWorld = wp.xyz;
  vGrid = p;
  vHeight = d.y;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const frag = /* glsl */`
${SKY_PARS}
uniform float uTime;
uniform float uAmpSum;
uniform float uFoamThr;
uniform float uFoamRange;
uniform float uWind;
uniform float uRain;
uniform float uFlash;
uniform float uFogDensity;
uniform float uReflOn;
uniform sampler2D tRefrColor;
uniform sampler2D tRefrDepth;
uniform float uRefrOn;
uniform vec2 uRes;
uniform vec2 uNF;
float linZ(float d) { return uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x)); }
uniform float uEnvMaxLod;
uniform float uDetailAmp;
uniform vec4 uWaves[${N}];
uniform vec2 uWindDir;
uniform vec3 uSunIrr;
uniform vec3 uMoonIrr;
uniform vec3 uSkyIrr;
uniform vec3 uScatter;
uniform samplerCube uEnv;
uniform sampler2D uDetail;
uniform sampler2D uTerrain;
uniform sampler2D uRefl;
uniform vec3 uTerrainRect;
uniform mat4 uReflMat;
uniform vec4 uWake[${WAKE_N}];
uniform int uWakeCount;
uniform vec4 uWakeBox;
uniform vec4 uBoat;
uniform vec4 uLampPos[${LAMPS}];
uniform vec3 uLampCol[${LAMPS}];
varying vec3 vWorld;
varying vec2 vGrid;
varying float vHeight;

float sq(float x) { return x * x; }
vec3 hw3(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yzz) * q.zyx);
}
float terrainH(vec2 xz) {
  vec2 tuv = (xz - uTerrainRect.xy) / uTerrainRect.z;
  float edge = max(abs(tuv.x - 0.5), abs(tuv.y - 0.5));
  float h = texture(uTerrain, clamp(tuv, 0.0, 1.0)).r;
  return mix(h, -90.0, smoothstep(0.4, 0.5, edge));
}
vec2 detailLayer(vec2 xz, vec2 dir, float size, float speed, float amp) {
  vec2 pp = vec2(-dir.y, dir.x);
  vec2 u = vec2(dot(xz, dir) - speed * uTime, dot(xz, pp));
  vec2 s = texture(uDetail, u / size).rg * 2.0 - 1.0;
  return (dir * s.x + pp * s.y) * amp;
}
vec2 rot2(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
vec2 rainRipple(vec2 xz) {
  vec2 acc = vec2(0.0);
  for (int k = 0; k < 2; k++) {
    float fk = float(k);
    vec2 q = xz * (1.7 + fk * 0.9) + fk * 7.3;
    vec2 id = floor(q);
    vec2 f = fract(q) - 0.5;
    vec3 h = hw3(id + fk * 13.1);
    float ph = fract(uTime * (0.8 + h.z * 0.7) + h.x);
    vec2 dv = f - (h.xy - 0.5) * 0.5;
    float d = length(dv);
    float x = (d - ph * 0.45) * 30.0;
    float env = sq(1.0 - ph) * exp(-x * x * 0.2);
    acc += (dv / max(d, 1e-3)) * cos(x) * env;
  }
  return acc;
}
vec3 ggx(vec3 N, vec3 V, float NdV, vec3 L, vec3 E, float a) {
  vec3 H = normalize(L + V);
  float NdL = max(dot(N, L), 0.0);
  float NdH = max(dot(N, H), 0.0);
  float VdH = max(dot(V, H), 0.0);
  float a2 = a * a;
  float dd = NdH * NdH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * dd * dd);
  float vis = 0.5 / (NdL * sqrt(NdV * NdV * (1.0 - a2) + a2) + NdV * sqrt(NdL * NdL * (1.0 - a2) + a2) + 1e-5);
  float F = 0.02 + 0.98 * pow(1.0 - VdH, 5.0);
  return E * (D * vis * F * NdL);
}

void main() {
  vec3 toC = cameraPosition - vWorld;
  float dist = length(toC);
  vec3 V = toC / dist;
  vec2 xz = vWorld.xz;
  vec2 p = vGrid;

  // ---- Gerstner normal + Jacobian (folding) ----
  vec3 n = vec3(0.0, 1.0, 0.0);
  float jxx = 1.0, jzz = 1.0, jxz = 0.0;
  for (int i = 0; i < ${N}; i++) {
    vec4 w = uWaves[i];
    float L = 6.2831853 / w.z;
    float A = w.w * (1.0 - smoothstep(L * 30.0, L * 60.0, dist));
    float c = sqrt(9.8 / w.z);
    float f = w.z * (dot(w.xy, p) - c * uTime);
    float s = sin(f), co = cos(f);
    float wa = w.z * A;
    n.x -= w.x * wa * co;
    n.z -= w.y * wa * co;
    n.y -= ${Q.toFixed(2)} * wa * s;
    float q = ${Q.toFixed(2)} * wa * s;
    jxx -= q * w.x * w.x; jzz -= q * w.y * w.y; jxz -= q * w.x * w.y;
  }
  float J = jxx * jzz - jxz * jxz;
  vec2 slope = -n.xz / max(n.y, 0.05);

  // ---- foam noise ----
  vec2 drift = uWindDir * uTime;
  float fn = texture(uDetail, xz / 11.0 + drift * 0.018).b * 0.6 + texture(uDetail, xz / 3.7 - drift * 0.03).b * 0.4;

  // ---- wake ----
  float wake = 0.0;
  if (uWakeCount > 1 && xz.x > uWakeBox.x && xz.x < uWakeBox.z && xz.y > uWakeBox.y && xz.y < uWakeBox.w) {
    for (int i = 0; i < ${WAKE_N - 1}; i++) {
      if (i >= uWakeCount - 1) break;
      vec4 a = uWake[i];
      vec4 b = uWake[i + 1];
      vec2 ab = b.xy - a.xy;
      vec2 ap = xz - a.xy;
      float hh = clamp(dot(ap, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
      float d = length(ap - ab * hh);
      float age = mix(a.z, b.z, hh);
      float st = mix(a.w, b.w, hh);
      float wdt = 1.0 + age * 0.5;
      float core = exp(-d * d / (wdt * wdt));
      float arm = exp(-sq((d - (1.4 + age * 1.5)) / (0.45 + age * 0.22))) * 0.6;
      wake = max(wake, (core + arm) * st * exp(-age * 0.3));
    }
    vec2 fwd = vec2(-sin(uBoat.z), -cos(uBoat.z));
    vec2 bow = uBoat.xy + fwd * 3.3;
    vec2 bs = -fwd * 6.3;
    float h2 = clamp(dot(xz - bow, bs) / dot(bs, bs), 0.0, 1.0);
    float dh = length(xz - bow - bs * h2);
    float spd = clamp(uBoat.w / 6.0, 0.0, 1.0);
    wake = max(wake, exp(-sq((dh - 1.25) / 0.6)) * spd * (1.0 - h2 * 0.4));
  }

  // ---- detail normals ----
  float wf = clamp(0.85 + uWind * 0.035, 0.6, 2.2) * uDetailAmp;
  vec2 wd = uWindDir;
  vec2 g = detailLayer(xz, wd, 43.0, 1.6, 0.075 * wf)
         + detailLayer(xz, rot2(wd, 0.7), 13.0, 1.0, 0.06 * wf)
         + detailLayer(xz, rot2(wd, -0.9), 4.3, 0.6, 0.05 * wf)
         + detailLayer(xz, rot2(wd, 2.2), 1.45, 0.35, 0.04 * (0.6 + wf * 0.4));
  g += detailLayer(xz, rot2(wd, 1.3), 2.1, 0.5, 0.12) * wake;
  if (uRain > 0.01) g += rainRipple(xz) * 0.22 * uRain * (1.0 - smoothstep(15.0, 55.0, dist));
  slope += g;
  vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
  N = normalize(N + V * max(0.0, 0.06 - dot(N, V)));
  float NdV = max(dot(N, V), 1e-3);

  // ---- reflection ----
  float rough = clamp(0.07 + dist * 0.0001 + uWind * 0.003, 0.07, 0.5);
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 env = textureLod(uEnv, R, rough * uEnvMaxLod * 0.8).rgb;
  if (uReflOn > 0.5) {
    vec4 rc = uReflMat * vec4(xz.x, 0.0, xz.y, 1.0);
    vec2 ruv = rc.xy / rc.w + N.xz * vec2(0.05, 0.11);
    vec4 pr = texture(uRefl, ruv);
    env = mix(env, pr.rgb, pr.a * 0.75);
  }
  env = max(env, uSkyIrr * (0.8 / PI));
  env += vec3(0.5, 0.55, 0.75) * uFlash * 0.6;
  float F = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
  F *= 1.0 - rough * 0.6;

  float aS = max(rough * rough * 1.4, 0.0035);
  vec3 spec = ggx(N, V, NdV, uSunDir, uSunIrr, aS) + ggx(N, V, NdV, uMoonDir, uMoonIrr, aS);
  vec3 lampDiff = vec3(0.0);
  for (int i = 0; i < ${LAMPS}; i++) {
    vec4 lp = uLampPos[i];
    if (lp.w <= 0.0) continue;
    vec3 Lv = lp.xyz - vWorld;
    float d2 = max(dot(Lv, Lv), 1.0);
    vec3 L = Lv * inversesqrt(d2);
    vec3 E = uLampCol[i] * (lp.w / d2);
    spec += ggx(N, V, NdV, L, E, max(aS * 3.0, 0.02));
    // light entering the water: smooth (geometric) cosine, only mildly modulated by ripples
    lampDiff += E * (max(L.y, 0.0) * 0.8 + max(dot(N, L), 0.0) * 0.2);
  }
  spec = min(spec, vec3(80.0));

  // ---- water body: refraction to the seabed with Beer-Lambert absorption ----
  float depthHere = vWorld.y - terrainH(xz);
  vec3 Rf = refract(-V, N, 0.75);
  float ry = max(-Rf.y, 0.15);
  float tb = max(depthHere, 0.0) / ry;
  vec2 bxz = xz + Rf.xz * tb;
  float bd = max(vWorld.y - terrainH(bxz), 0.0);
  tb = min(bd / ry, 300.0);
  vec3 sigT = vec3(0.60, 0.24, 0.20); // coastal water: visibility of a few metres
  vec3 Tv = exp(-sigT * tb);
  vec3 Ein = uSunIrr * max(uSunDir.y, 0.0) + uMoonIrr * max(uMoonDir.y, 0.0) + uSkyIrr;
  vec3 deep = Ein * uScatter * vec3(2.4, 3.4, 2.6) + uSkyIrr * vec3(0.02, 0.065, 0.06) + lampDiff * vec3(0.004, 0.012, 0.014);
  vec3 Tdown = exp(-sigT * bd * 1.15);
  vec2 cu = bxz + vec2(uSunDir.x, uSunDir.z) * bd;
  float c1 = texture(uDetail, cu / 6.0 + vec2(uTime * 0.031, uTime * 0.017)).a;
  float c2 = texture(uDetail, cu / 4.7 - vec2(uTime * 0.022, -uTime * 0.029)).a;
  float caust = min(c1, c2) * smoothstep(0.2, 1.5, bd) * exp(-bd * 0.07);
  vec3 sunDown = uSunIrr * max(uSunDir.y, 0.0) + uMoonIrr * max(uMoonDir.y, 0.0);
  vec3 bed = vec3(0.55, 0.5, 0.37) * ((sunDown * (1.0 + caust * 3.0) + uSkyIrr) * Tdown / PI);
  vec3 body = deep * (1.0 - Tv) + bed * Tv;
  float crest = clamp(vHeight / max(uAmpSum, 0.01), 0.0, 1.0);
  float sss = pow(clamp(dot(-V, uSunDir) * 0.5 + 0.5, 0.0, 1.0), 4.0) * crest * crest;
  body += vec3(0.05, 0.42, 0.36) * uSunIrr * sss * 0.045;

  // ---- real transparency: refract the rendered scene below the surface ----
  float refrK = 0.0;
  if (uRefrOn > 0.5) {
    vec2 suv = gl_FragCoord.xy / uRes;
    float wz = -(viewMatrix * vec4(vWorld, 1.0)).z;
    vec2 off = N.xz * 0.11 * clamp(5.0 / max(wz, 1.0), 0.15, 1.0);
    vec2 ruv = clamp(suv + off, 0.001, 0.999);
    float sz = linZ(texture(tRefrDepth, ruv).x);
    if (sz < wz - 0.05) { ruv = suv; sz = linZ(texture(tRefrDepth, suv).x); }
    float thick = clamp((sz - wz) * dist / max(wz, 1e-3), 0.0, 400.0);
    vec3 sc = texture(tRefrColor, ruv).rgb;
    float vd = max(depthHere, 0.0);
    sc *= exp(-sigT * vd * 0.9) * (1.0 + caust * 2.5); // light reaching the bed + caustics
    vec3 Tr = exp(-sigT * thick);
    body = sc * Tr + deep * (1.0 - Tr) + vec3(0.05, 0.42, 0.36) * uSunIrr * sss * 0.045;
    refrK = 1.0;
  }

  // ---- foam ----
  float jf = 1.0 - smoothstep(uFoamThr - uFoamRange, uFoamThr, J);
  float crestF = clamp(jf * 1.5 - (1.0 - fn) * 0.95, 0.0, 1.0);
  vec2 us = vec2(dot(xz, uWindDir), dot(xz, vec2(-uWindDir.y, uWindDir.x)));
  float st = texture(uDetail, vec2(us.x / 70.0 - uTime * 0.04, us.y / 4.5)).b;
  float streak = smoothstep(0.55, 0.85, st) * smoothstep(13.0, 32.0, uWind) * 0.65;
  float shoreZone = 1.0 - smoothstep(0.0, 2.4, depthHere);
  float wavesIn = 0.5 + 0.5 * sin(depthHere * 3.4 - uTime * 1.6 + fn * 5.0);
  float shoreF = smoothstep(0.32, 0.7, shoreZone * (0.45 + 0.55 * wavesIn) * (0.45 + fn));
  float wakeF = clamp(wake * (0.45 + fn) * 1.2 - 0.12, 0.0, 1.0);
  float foam = clamp(crestF + streak + shoreF + wakeF, 0.0, 1.0);
  foam *= 1.0 - smoothstep(900.0, 2500.0, dist) * 0.7;
  vec3 foamCol = 0.85 * (uSunIrr * max(dot(N, uSunDir), 0.0) + uMoonIrr * max(dot(N, uMoonDir), 0.0) + uSkyIrr + lampDiff) / PI;

  // ---- composite (premultiplied alpha, shoreline transparency) ----
  float shoreA = smoothstep(0.0, 1.1, depthHere);
  vec3 refl = env * F + spec;
  float shoreB = mix(shoreA, 1.0, refrK);
  vec3 S = (refl + (1.0 - F) * shoreB * body) * (1.0 - foam) + foam * foamCol;
  float K = (1.0 - F) * (1.0 - shoreB) * (1.0 - foam);

  vec3 fd = -V;
  vec3 fogC = skyRadiance(normalize(vec3(fd.x, 0.015, fd.z + 1e-4)));
  float ff = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  ff = max(ff, smoothstep(3200.0, 5800.0, dist));
  vec3 outC = (1.0 - ff) * S + ff * fogC;
  float A = 1.0 - (1.0 - ff) * K;
  gl_FragColor = vec4(outC, A);
}`;

function buildGeometry(half = 6000, seg = 768, a = 0.03, pw = 3) {
  const coords = [];
  for (let i = 0; i <= seg; i++) {
    const t = (i / seg) * 2 - 1;
    coords.push(half * (a * t + (1 - a) * Math.sign(t) * Math.pow(Math.abs(t), pw)));
  }
  const pos = new Float32Array((seg + 1) * (seg + 1) * 3);
  let k = 0;
  for (let j = 0; j <= seg; j++) for (let i = 0; i <= seg; i++) { pos[k++] = coords[i]; pos[k++] = 0; pos[k++] = coords[j]; }
  const idx = new Uint32Array(seg * seg * 6);
  k = 0;
  for (let j = 0; j < seg; j++) for (let i = 0; i < seg; i++) {
    const a0 = j * (seg + 1) + i, b = a0 + 1, c = a0 + seg + 1, d = c + 1;
    idx[k++] = a0; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), half * 1.5);
  return g;
}

function terrainTexture(heightFn, minX, minZ, size, res = 384) {
  const data = new Uint16Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const x = minX + (i + 0.5) / res * size, z = minZ + (j + 0.5) / res * size;
    data[j * res + i] = THREE.DataUtils.toHalfFloat(heightFn(x, z));
  }
  const t = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.HalfFloatType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

// Tileable detail texture: RG = slopes of a many-wave height field, B = foam fBm, A = caustic network.
function detailTexture(renderer, R = 512) {
  const data = new Uint8Array(R * R * 4);
  const gx = new Float32Array(R * R), gz = new Float32Array(R * R);
  let seed = 1337;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const sx = new Float32Array(R), cx = new Float32Array(R), sz = new Float32Array(R), cz = new Float32Array(R);
  for (let w = 0; w < 44; w++) {
    const kmag = 2 * Math.pow(26, rnd());
    let ang = (rnd() + rnd() + rnd() - 1.5) * 1.3;
    if (rnd() < 0.15) ang = rnd() * Math.PI * 2;
    const kx = Math.round(Math.cos(ang) * kmag), kz = Math.round(Math.sin(ang) * kmag);
    if (kx === 0 && kz === 0) continue;
    const km = Math.hypot(kx, kz), amp = Math.pow(km, -1.25), ph = rnd() * Math.PI * 2;
    for (let i = 0; i < R; i++) {
      const ax = 2 * Math.PI * kx * i / R, az = 2 * Math.PI * kz * i / R + ph;
      sx[i] = Math.sin(ax); cx[i] = Math.cos(ax); sz[i] = Math.sin(az); cz[i] = Math.cos(az);
    }
    const fx = amp * 2 * Math.PI * kx, fz = amp * 2 * Math.PI * kz;
    for (let j = 0; j < R; j++) {
      const row = j * R, czj = cz[j], szj = sz[j];
      for (let i = 0; i < R; i++) {
        const c = cx[i] * czj - sx[i] * szj; // cos(ax + az)
        gx[row + i] += fx * c; gz[row + i] += fz * c;
      }
    }
  }
  let mx = 0;
  for (let i = 0; i < R * R; i++) mx = Math.max(mx, Math.abs(gx[i]), Math.abs(gz[i]));
  const sc = 0.9 / mx;
  // value-noise fBm (tileable)
  const lat = (per, s) => { const a = new Float32Array(per * per); for (let i = 0; i < a.length; i++) a[i] = rnd(); return a; };
  const octs = [8, 16, 32, 64].map((p) => ({ p, v: lat(p) }));
  const vn = (o, u, v) => {
    const x = u * o.p, y = v * o.p, i = Math.floor(x), j = Math.floor(y), fx2 = x - i, fy2 = y - j;
    const ux = fx2 * fx2 * (3 - 2 * fx2), uy = fy2 * fy2 * (3 - 2 * fy2), P = o.p;
    const at = (a, b) => o.v[((b % P + P) % P) * P + ((a % P + P) % P)];
    const a0 = at(i, j) + (at(i + 1, j) - at(i, j)) * ux, a1 = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * ux;
    return a0 + (a1 - a0) * uy;
  };
  // worley cells for caustics
  const CN = 10, pts = new Float32Array(CN * CN * 2);
  for (let i = 0; i < pts.length; i++) pts[i] = rnd();
  for (let j = 0; j < R; j++) for (let i = 0; i < R; i++) {
    const k = j * R + i, u = i / R, v = j / R;
    data[k * 4] = Math.round((gx[k] * sc * 0.5 + 0.5) * 255);
    data[k * 4 + 1] = Math.round((gz[k] * sc * 0.5 + 0.5) * 255);
    let f = vn(octs[0], u, v) * 0.5 + vn(octs[1], u, v) * 0.27 + vn(octs[2], u, v) * 0.15 + vn(octs[3], u, v) * 0.08;
    f = Math.min(1, Math.max(0, (f - 0.5) * 2.2 + 0.5));
    data[k * 4 + 2] = Math.round(f * 255);
    const x = u * CN, y = v * CN, ci = Math.floor(x), cj = Math.floor(y);
    let d1 = 9, d2 = 9;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const ca = ((ci + a) % CN + CN) % CN, cb = ((cj + b) % CN + CN) % CN, pi = (cb * CN + ca) * 2;
      const dx = ci + a + pts[pi] - x, dy = cj + b + pts[pi + 1] - y, d = dx * dx + dy * dy;
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    const edge = Math.sqrt(d2) - Math.sqrt(d1);
    data[k * 4 + 3] = Math.round(Math.max(0, 1 - edge / 0.16) ** 2 * 255);
  }
  const t = new THREE.DataTexture(data, R, R, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 1;
  t.needsUpdate = true;
  return t;
}

export class Ocean {
  constructor(scene, heightFn, opts = {}) {
    this.time = 0;
    this.scale = 1;
    this.windAngle = 0.6;
    this.waves = BASE.map(() => new THREE.Vector4());
    this.wake = Array.from({ length: WAKE_N }, () => new THREE.Vector4());
    this.lampPos = Array.from({ length: LAMPS }, () => new THREE.Vector4());
    this.lampCol = Array.from({ length: LAMPS }, () => new THREE.Vector3());
    this._wakePts = []; this._wakeT = 0;
    this.reflMat = new THREE.Matrix4();
    const sh = opts.shared || {};
    this.uniforms = {
      ...sh,
      uTime: { value: 0 }, uAmpSum: { value: 1 }, uFoamThr: { value: 0.8 }, uFoamRange: { value: 0.1 },
      uWind: { value: 5 }, uRain: { value: 0 }, uFlash: { value: 0 }, uFogDensity: { value: 0.0003 },
      uReflOn: { value: 0 }, tRefrColor: { value: null }, tRefrDepth: { value: null }, uRefrOn: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) }, uNF: { value: new THREE.Vector2(0.3, 12000) }, uEnvMaxLod: { value: 7 }, uDetailAmp: { value: 1 },
      uWaves: { value: this.waves }, uWindDir: { value: new THREE.Vector2(1, 0) },
      uSunIrr: { value: new THREE.Vector3() }, uMoonIrr: { value: new THREE.Vector3() }, uSkyIrr: { value: new THREE.Vector3() },
      uScatter: { value: new THREE.Vector3(0.0012, 0.0062, 0.0105) },
      uEnv: { value: null },
      uDetail: { value: detailTexture(opts.renderer) },
      uTerrain: { value: terrainTexture(heightFn, ...TERRAIN_RECT) },
      uRefl: { value: null }, uTerrainRect: { value: new THREE.Vector3(...TERRAIN_RECT) }, uReflMat: { value: this.reflMat },
      uWake: { value: this.wake }, uWakeCount: { value: 0 }, uWakeBox: { value: new THREE.Vector4() },
      uBoat: { value: new THREE.Vector4() },
      uLampPos: { value: this.lampPos }, uLampCol: { value: this.lampCol },
    };
    const mat = new THREE.ShaderMaterial({
      vertexShader: vert, fragmentShader: frag, uniforms: this.uniforms, fog: false,
      transparent: true, premultipliedAlpha: true, depthWrite: true,
    });
    this.mesh = new THREE.Mesh(buildGeometry(), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    scene.add(this.mesh);

    // planar reflection of scene objects (island, port, boat)
    this.reflOn = true; this.reflScale = 0.5;
    this.reflRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    this.uniforms.uRefl.value = this.reflRT.texture;
    this.reflCam = new THREE.PerspectiveCamera();
    // refraction: scene without the water, rendered first (colour + depth)
    this.refrOn = true; this.refrScale = 0.6;
    this.refrRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    this.refrRT.depthTexture = new THREE.DepthTexture(4, 4, THREE.FloatType);
    this.uniforms.tRefrColor.value = this.refrRT.texture;
    this.uniforms.tRefrDepth.value = this.refrRT.depthTexture;
    this._clearCol = new THREE.Color();
    this._updateWaves();
  }

  _updateWaves() {
    let sum = 0, steep = 0;
    BASE.forEach(([off, L, A], i) => {
      const ang = this.windAngle + off, k = (2 * Math.PI) / L, amp = A * this.scale;
      this.waves[i].set(Math.cos(ang), Math.sin(ang), k, amp);
      sum += amp; steep += Q * k * amp;
    });
    this.ampSum = sum; this.steepness = steep;
    this.uniforms.uAmpSum.value = sum;
  }

  update(dt, camera) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this._updateWaves();
    const s = 4;
    this.mesh.position.set(Math.round(camera.position.x / s) * s, 0, Math.round(camera.position.z / s) * s);
  }

  // copy lighting / weather into the shader
  setLighting(sky, weather) {
    const u = this.uniforms, w = weather.state;
    u.uSunIrr.value.copy(sky.sunIrr); u.uMoonIrr.value.copy(sky.moonIrr);
    u.uSkyIrr.value.copy(sky.skyIrr).addScalar(w.flash * 0.6);
    u.uWind.value = w.wind; u.uRain.value = Math.min(w.rain, 1.2); u.uFlash.value = w.flash;
    u.uFogDensity.value = w.fog;
    u.uWindDir.value.set(Math.cos(w.windAngle), Math.sin(w.windAngle));
    if (sky.envCube) { u.uEnv.value = sky.envCube; u.uEnvMaxLod.value = sky.envMaxLod; }
    const fc = THREE.MathUtils.clamp((w.wind - 3) / 25, 0, 1);
    u.uFoamThr.value = 1 - this.steepness * (1 - 0.62 * fc);
    u.uFoamRange.value = this.steepness * 0.22 + 0.02;
  }

  updateWake(dt, boat) {
    const fx = -Math.sin(boat.yaw), fz = -Math.cos(boat.yaw);
    const sx = boat.pos.x - fx * 3.0, sz = boat.pos.z - fz * 3.0;
    const st = THREE.MathUtils.clamp(boat.speed / 7, 0, 1);
    const pts = this._wakePts;
    for (const p of pts) p.age += dt;
    this._wakeT += dt;
    if (this._wakeT > 0.3) {
      this._wakeT = 0;
      pts.unshift({ x: sx, z: sz, age: 0, s: st });
      if (pts.length > WAKE_N - 1) pts.pop();
    }
    while (pts.length && pts[pts.length - 1].age > 12) pts.pop();
    this.wake[0].set(sx, sz, 0, st);
    let minX = sx, maxX = sx, minZ = sz, maxZ = sz;
    pts.forEach((p, i) => {
      this.wake[i + 1].set(p.x, p.z, p.age, p.s);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    });
    this.uniforms.uWakeCount.value = pts.length + 1;
    this.uniforms.uWakeBox.value.set(minX - 25, minZ - 25, maxX + 25, maxZ + 25);
    this.uniforms.uBoat.value.set(boat.pos.x, boat.pos.z, boat.yaw, boat.speed);
  }

  // lamps: array of { pos: Vector3, color: Color, intensity } (nearest first)
  setLamps(lamps) {
    for (let i = 0; i < LAMPS; i++) {
      const l = lamps[i];
      if (l && l.intensity > 0) { this.lampPos[i].set(l.pos.x, l.pos.y, l.pos.z, l.intensity); this.lampCol[i].set(l.color.r, l.color.g, l.color.b); }
      else this.lampPos[i].w = 0;
    }
  }

  resize(w, h) {
    this.refrRT.setSize(Math.max(4, Math.round(w * this.refrScale)), Math.max(4, Math.round(h * this.refrScale)));
    this.uniforms.uRes.value.set(w, h);
    this.reflRT.setSize(Math.max(4, Math.round(w * this.reflScale)), Math.max(4, Math.round(h * this.reflScale)));
  }

  renderRefraction(renderer, scene, camera, hidden) {
    const u = this.uniforms;
    const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    u.uRefrOn.value = this.refrOn && camPos.y > 0.2 ? 1 : 0;
    if (!u.uRefrOn.value) return;
    u.uNF.value.set(camera.near, camera.far);
    const vis = hidden.map((x) => x.visible);
    hidden.forEach((x) => (x.visible = false));
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.refrRT);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(prev);
    hidden.forEach((x, i) => (x.visible = vis[i]));
  }

  renderReflection(renderer, scene, camera, hidden) {
    this.uniforms.uReflOn.value = this.reflOn ? 1 : 0;
    if (!this.reflOn) return false;
    const normal = new THREE.Vector3(0, 1, 0), planePos = new THREE.Vector3(0, 0, 0);
    const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    if (camPos.y < 0.2) { this.uniforms.uReflOn.value = 0; return false; }
    const rot = new THREE.Matrix4().extractRotation(camera.matrixWorld);
    const view = planePos.clone().sub(camPos).reflect(normal).negate().add(planePos);
    const look = new THREE.Vector3(0, 0, -1).applyMatrix4(rot).add(camPos);
    const target = planePos.clone().sub(look).reflect(normal).negate().add(planePos);
    const rc = this.reflCam;
    rc.position.copy(view);
    rc.up.set(0, 1, 0).applyMatrix4(rot).reflect(normal);
    rc.lookAt(target);
    rc.far = camera.far; rc.near = camera.near;
    rc.updateMatrixWorld();
    rc.projectionMatrix.copy(camera.projectionMatrix);
    this.reflMat.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.reflMat.multiply(rc.projectionMatrix).multiply(rc.matrixWorldInverse);
    // oblique near plane clipping at the water plane
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, planePos).applyMatrix4(rc.matrixWorldInverse);
    const clip = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const pm = rc.projectionMatrix, e = pm.elements, q = new THREE.Vector4();
    q.x = (Math.sign(clip.x) + e[8]) / e[0];
    q.y = (Math.sign(clip.y) + e[9]) / e[5];
    q.z = -1; q.w = (1 + e[10]) / e[14];
    clip.multiplyScalar(2 / clip.dot(q));
    e[2] = clip.x; e[6] = clip.y; e[10] = clip.z + 1; e[14] = clip.w;
    rc.projectionMatrixInverse.copy(pm).invert();

    const vis = hidden.map((o) => o.visible);
    hidden.forEach((o) => (o.visible = false));
    const prevRT = renderer.getRenderTarget();
    renderer.getClearColor(this._clearCol); const prevA = renderer.getClearAlpha();
    renderer.setRenderTarget(this.reflRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, rc);
    renderer.setRenderTarget(prevRT);
    renderer.setClearColor(this._clearCol, prevA);
    hidden.forEach((o, i) => (o.visible = vis[i]));
    return true;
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
