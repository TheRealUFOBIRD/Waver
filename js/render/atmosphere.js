// Physically based single-scattering atmosphere (Rayleigh + Mie + ozone).
// GLSL is used to bake a sky-view LUT every frame; the JS port mirrors it for
// CPU-side light colours (sun transmittance, fog colour, sky irradiance).
//
// Radiometric scale: SUN_E is the solar irradiance at the top of the atmosphere
// in "scene units"; a white Lambertian surface under the noon sun reads ~0.9.

export const SUN_E = 3.4;
export const MOON_E = 0.05;

export const ATMOS_GLSL = /* glsl */`
#ifndef PI
#define PI 3.141592653589793
#endif
const float R_E = 6360000.0;
const float R_A = 6460000.0;
const vec3 B_R = vec3(5.802e-6, 13.558e-6, 33.1e-6);
const float B_M = 3.996e-6;
const float B_ME = 4.44e-6;
const vec3 B_O = vec3(0.65e-6, 1.881e-6, 0.085e-6);
vec2 rsi(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return vec2(-1e9);
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}
vec3 atmDensity(float h) {
  return vec3(exp(-h / 8000.0), exp(-h / 1200.0), max(0.0, 1.0 - abs(h - 25000.0) / 15000.0));
}
vec3 atmosphere(vec3 rd, vec3 sd, float camH, float sunE) {
  vec3 ro = vec3(0.0, R_E + camH, 0.0);
  float tMax = rsi(ro, rd, R_A).y;
  vec2 tg = rsi(ro, rd, R_E);
  if (tg.x > 0.0) tMax = min(tMax, tg.x);
  float ds = tMax / 24.0;
  vec3 odV = vec3(0.0);
  vec3 sR = vec3(0.0);
  vec3 sM = vec3(0.0);
  for (int i = 0; i < 24; i++) {
    vec3 p = ro + rd * ((float(i) + 0.5) * ds);
    vec3 dn = atmDensity(length(p) - R_E) * ds;
    odV += dn;
    if (rsi(p, sd, R_E).x > 0.0) continue;
    float dl = rsi(p, sd, R_A).y / 8.0;
    vec3 odL = vec3(0.0);
    for (int j = 0; j < 8; j++) odL += atmDensity(length(p + sd * ((float(j) + 0.5) * dl)) - R_E) * dl;
    vec3 tau = B_R * (odV.x + odL.x) + B_ME * (odV.y + odL.y) + B_O * (odV.z + odL.z);
    vec3 att = exp(-tau);
    sR += dn.x * att;
    sM += dn.y * att;
  }
  float mu = dot(rd, sd);
  float pR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float g = 0.76;
  float pM = 3.0 / (8.0 * PI) * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  return sunE * (sR * B_R * pR + sM * B_M * pM);
}
`;

// Shared sky lookup (sky-view LUT parametrised by azimuth relative to the sun).
// Declares the shared uniforms - shaders including this must not redeclare them.
export const SKY_PARS = /* glsl */`
#ifndef PI
#define PI 3.141592653589793
#endif
uniform sampler2D uSkyLUT;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uMoonSky;
uniform vec3 uAirglow;
uniform vec3 uDeckRad;
uniform float uOvercast;
vec2 skyLutUV(vec3 d) {
  float el = asin(clamp(d.y, -1.0, 1.0));
  float az = atan(d.z, d.x + 1e-7);
  float saz = atan(uSunDir.z, uSunDir.x + 1e-7);
  float rel = abs(mod(az - saz + PI, 2.0 * PI) - PI);
  return vec2(sqrt(rel / PI), 0.5 + 0.5 * sign(el) * sqrt(abs(el) / (0.5 * PI)));
}
vec3 clearSky(vec3 dir) {
  vec3 d = normalize(vec3(dir.x, max(dir.y, 0.0) + 1e-4, dir.z));
  vec3 c = texture(uSkyLUT, skyLutUV(d)).rgb;
  {
    // multiple-scattering approximation: daytime sky is far brighter than single scattering
    float msF = smoothstep(-0.05, 0.25, uSunDir.y);
    float hzm = 1.0 - d.y;
    c = c * (1.0 + msF) + vec3(0.06, 0.10, 0.17) * msF * (0.6 + 0.8 * hzm * hzm);
  }
  {
    float lumC = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float hzW = exp(-d.y * 9.0) * smoothstep(0.08, 0.4, uSunDir.y) * 0.9;
    c = mix(c, lumC * vec3(1.0, 1.06, 1.16), hzW);
  }
  float hz = 1.0 - d.y;
  float mu = dot(d, uMoonDir);
  c += uAirglow * (0.6 + 0.8 * hz * hz) + uMoonSky * ((1.0 + mu * mu) * (0.6 + 0.6 * hz) + 3.0 * pow(max(mu, 0.0), 40.0));
  return c;
}
vec3 skyRadiance(vec3 dir) {
  vec3 c = clearSky(dir);
  vec3 deck = uDeckRad * (0.85 + 0.25 * max(dir.y, 0.0));
  return mix(c, deck, uOvercast);
}
`;

/* ------------------------------ JS mirror ------------------------------ */
const RE = 6360e3, RA = 6460e3;
const BR = [5.802e-6, 13.558e-6, 33.1e-6], BM = 3.996e-6, BME = 4.44e-6, BO = [0.65e-6, 1.881e-6, 0.085e-6];

function rsi(ox, oy, oz, dx, dy, dz, r) {
  const b = ox * dx + oy * dy + oz * dz;
  const c = ox * ox + oy * oy + oz * oz - r * r;
  let d = b * b - c;
  if (d < 0) return null;
  d = Math.sqrt(d);
  return [-b - d, -b + d];
}
function dens(h, out) {
  out[0] = Math.exp(-h / 8000); out[1] = Math.exp(-h / 1200); out[2] = Math.max(0, 1 - Math.abs(h - 25000) / 15000);
  return out;
}
const _d = [0, 0, 0];

// optical depth from point (x,y,z earth-centric) along s to the top; null if the ground blocks it
function odToTop(px, py, pz, s, steps, out) {
  const g = rsi(px, py, pz, s.x, s.y, s.z, RE);
  if (g && g[0] > 0) return null;
  const t = rsi(px, py, pz, s.x, s.y, s.z, RA)[1], dl = t / steps;
  out[0] = out[1] = out[2] = 0;
  for (let j = 0; j < steps; j++) {
    const tt = (j + 0.5) * dl, qx = px + s.x * tt, qy = py + s.y * tt, qz = pz + s.z * tt;
    dens(Math.hypot(qx, qy, qz) - RE, _d);
    out[0] += _d[0] * dl; out[1] += _d[1] * dl; out[2] += _d[2] * dl;
  }
  return out;
}

// Transmittance from altitude h toward direction s (unit Vector3-like).
export function transmittanceJS(s, h, out = [0, 0, 0]) {
  const od = odToTop(0, RE + h, 0, s, 16, [0, 0, 0]);
  if (!od) { out[0] = out[1] = out[2] = 0; return out; }
  for (let c = 0; c < 3; c++) out[c] = Math.exp(-(BR[c] * od[0] + BME * od[1] + BO[c] * od[2]));
  return out;
}

export function atmosphereJS(rd, sd, camH, sunE, out = [0, 0, 0]) {
  const oy = RE + camH;
  let tMax = rsi(0, oy, 0, rd.x, rd.y, rd.z, RA)[1];
  const tg = rsi(0, oy, 0, rd.x, rd.y, rd.z, RE);
  if (tg && tg[0] > 0) tMax = Math.min(tMax, tg[0]);
  const ST = 16, ds = tMax / ST;
  const odV = [0, 0, 0], sR = [0, 0, 0], sM = [0, 0, 0], odL = [0, 0, 0], dn = [0, 0, 0];
  for (let i = 0; i < ST; i++) {
    const t = (i + 0.5) * ds, px = rd.x * t, py = oy + rd.y * t, pz = rd.z * t;
    dens(Math.hypot(px, py, pz) - RE, dn);
    dn[0] *= ds; dn[1] *= ds; dn[2] *= ds;
    odV[0] += dn[0]; odV[1] += dn[1]; odV[2] += dn[2];
    if (!odToTop(px, py, pz, sd, 6, odL)) continue;
    for (let c = 0; c < 3; c++) {
      const att = Math.exp(-(BR[c] * (odV[0] + odL[0]) + BME * (odV[1] + odL[1]) + BO[c] * (odV[2] + odL[2])));
      sR[c] += dn[0] * att; sM[c] += dn[1] * att;
    }
  }
  const mu = rd.x * sd.x + rd.y * sd.y + rd.z * sd.z;
  const pR = 3 / (16 * Math.PI) * (1 + mu * mu);
  const g = 0.76;
  const pM = 3 / (8 * Math.PI) * ((1 - g * g) * (1 + mu * mu)) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));
  for (let c = 0; c < 3; c++) out[c] = sunE * (sR[c] * BR[c] * pR + sM[c] * BM * pM);
  return out;
}

// Mirrors skyRadiance() in SKY_PARS. P = { sunDir, moonDir, moonSky:[3], airglow:[3], deck:[3], overcast, camH }
const _v = { x: 0, y: 0, z: 0 };
export function skyRadianceJS(dir, P, out = [0, 0, 0]) {
  const y = Math.max(dir.y, 0) + 1e-4, l = Math.hypot(dir.x, y, dir.z);
  _v.x = dir.x / l; _v.y = y / l; _v.z = dir.z / l;
  atmosphereJS(_v, P.sunDir, P.camH, SUN_E, out);
  {
    const t0 = Math.min(1, Math.max(0, (P.sunDir.y + 0.05) / 0.3)), msF = t0 * t0 * (3 - 2 * t0);
    const hzm = 1 - _v.y, k = msF * (0.6 + 0.8 * hzm * hzm), msC = [0.06, 0.10, 0.17];
    for (let c = 0; c < 3; c++) out[c] = out[c] * (1 + msF) + msC[c] * k;
  }
  {
    const lumC = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
    const sy = P.sunDir.y, t = Math.min(1, Math.max(0, (sy - 0.08) / 0.32));
    const hzW = Math.exp(-_v.y * 9) * t * t * (3 - 2 * t) * 0.9;
    const tint = [1.0, 1.06, 1.16];
    for (let c = 0; c < 3; c++) out[c] += (lumC * tint[c] - out[c]) * hzW;
  }
  const hz = 1 - _v.y, mu = _v.x * P.moonDir.x + _v.y * P.moonDir.y + _v.z * P.moonDir.z;
  const mk = (1 + mu * mu) * (0.6 + 0.6 * hz) + 3 * Math.pow(Math.max(mu, 0), 40);
  const dk = 0.85 + 0.25 * Math.max(dir.y, 0);
  for (let c = 0; c < 3; c++) {
    const clear = out[c] + P.airglow[c] * (0.6 + 0.8 * hz * hz) + P.moonSky[c] * mk;
    out[c] = clear + (P.deck[c] * dk - clear) * P.overcast;
  }
  return out;
}
