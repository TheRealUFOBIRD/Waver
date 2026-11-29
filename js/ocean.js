import * as THREE from 'three';
import { SKY_PARS } from './render/atmosphere.js';
import { detailTexture, foamTexture } from './water/watertex.js';

// Ocean surface.
// Geometry: one camera-centred grid with geometric spacing (0.2 m near the camera, tens of metres
// at the horizon); displacement is band-limited to the local vertex spacing so it never swims.
// Waves: GPU FFT cascades (js/render/fftocean.js) when available, otherwise a 16-wave Gerstner set
// evaluated identically on GPU and CPU (boat physics).
// Shading: GGX sun/moon/lamp specular with roughness = unresolved slope variance (Cox-Munk + LEAN
// style filtering of faded wave bands), Fresnel (IOR 1.33), sky reflection from the env cube with
// roughness LOD, planar reflection for nearby objects, screen-space refraction with Beer-Lambert
// absorption + in-scattering, subsurface glow, whitecaps / shore / wake foam, rain ripples.

const NW = 16;          // Gerstner waves
const NSPRAY = 8;       // first waves exposed as ocean.waves (weather spray uses uWaves[8])
const WAKE_N = 40;
const WAKE_DT = 0.3;                       // seconds between trail points
const WAKE_LIFE = (WAKE_N - 2) * WAKE_DT;  // the trail fades out completely before points are dropped
const LAMPS = 6;
const TERRAIN_RECT = [-400, -400, 800];
const TERRAIN_RES = 384;

// Gerstner set: [angle offset from wind, wavelength m, steepness k*A at scale 1]
const GERSTNER = (() => {
  const out = [];
  let s = 4242;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < NW; i++) {
    const L = 118 * Math.pow(0.79, i);
    const spread = 0.35 + 0.75 * (i / (NW - 1));            // swell aligned with the wind, chop spread out
    const off = (rnd() * 2 - 1) * spread + (i % 2 ? 0.12 : -0.12);
    const steep = 0.022 + 0.03 * (i / (NW - 1));
    out.push([off, L, steep]);
  }
  return out;
})();

/* ------------------------------------------------------------------ shaders */

const COMMON = /* glsl */`
uniform sampler2D uTerrain;
uniform vec3 uTerrainRect;
float terrainH(vec2 xz) {
  vec2 tuv = (xz - uTerrainRect.xy) / uTerrainRect.z;
  float edge = max(abs(tuv.x - 0.5), abs(tuv.y - 0.5));
  float h = textureLod(uTerrain, clamp(tuv, 0.0, 1.0), 0.0).r;
  return mix(h, -90.0, smoothstep(0.4, 0.5, edge));
}
// island shelter (lee of the island + harbour cove): smooth, weather-aware amplitude scale.
// uShelterK = how much the waves must shrink so the sheltered zone stays at ~1 m (1 in calm weather).
uniform float uShelterK;
float shelterF(vec2 xz) {
  float s = mix(min(0.35, uShelterK), 1.0, smoothstep(250.0, 900.0, length(xz)));
  float hb = mix(min(0.25, uShelterK * 0.6), 1.0, smoothstep(40.0, 160.0, length(xz - vec2(0.0, 150.0))));
  return min(s, hb);
}
float shoalF(vec2 xz) { return mix(0.25, 1.0, smoothstep(0.3, 6.0, -terrainH(xz))) * shelterF(xz); }
`;

function fftDecl(n) {
  let s = 'uniform vec3 uFFTVar; uniform vec3 uCascL;\n';
  for (let i = 0; i < n; i++) s += `uniform sampler2D tDisp${i};\nuniform sampler2D tDer${i};\n`;
  return s;
}

function vertSrc(fftN) {
  let disp = '';
  if (fftN) {
    for (let i = 0; i < fftN; i++) {
      const L = `uCascL[${i}]`;
      // mip level matching the vertex spacing (band-limits displacement), fade when far too coarse
      disp += `  { float tx = ${L} / 256.0;
    float lod = max(log2(sp / tx), 0.0);
    d += textureLod(tDisp${i}, p / ${L}, lod).xyz * (1.0 - smoothstep(${L} * 0.12, ${L} * 0.3, sp)); }\n`;
    }
  }
  return /* glsl */`
${COMMON}
uniform float uTime;
uniform float uQ;
uniform vec4 uWaves[${NW}]; // dx, dz, k, A
${fftN ? fftDecl(fftN) : ''}
attribute float aSpacing;
uniform vec4 uWake[${WAKE_N}];
uniform int uWakeCount;
uniform vec4 uWakeBox;
uniform vec4 uBoat;

float wkSq(float x) { return x * x; }
// boat wake as a height field (m) + foam weight: Kelvin arms with trailing ripples, churned core, bow wave
float wakeField(vec2 xz, out float fw) {
  fw = 0.0;
  if (uWakeCount < 2 || xz.x < uWakeBox.x || xz.x > uWakeBox.z || xz.y < uWakeBox.y || xz.y > uWakeBox.w) return 0.0;
  float h = 0.0;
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
    float decay = exp(-age * 0.22) * st * (1.0 - smoothstep(${(WAKE_LIFE * 0.55).toFixed(2)}, ${(WAKE_LIFE * 0.97).toFixed(2)}, age));
    if (decay < 0.003) continue;
    float wdt = 0.85 + age * 0.45;
    float core = exp(-d * d / (wdt * wdt));
    float armR = 1.25 + age * 1.6, armW = 0.32 + age * 0.2;
    float grow = smoothstep(0.0, 0.8, age);            // waves build up behind the stern instead of popping in
    float arm = exp(-wkSq((d - armR) / armW)) * grow;
    float rip = cos((d - armR) * 3.6) * exp(-wkSq((d - armR) / (armW * 3.0))) * grow;
    fw = max(fw, (core * 0.9 + arm * 0.65) * decay);
    float churn = core * (0.18 + 0.12 * sin(d * 9.0 + age * 7.0 + xz.x * 1.3));
    h = max(h, (arm * 0.55 + rip * 0.22 + churn) * decay * 0.6);
  }
  // bow wave hugging the hull (boat frame: lz forward, lx right)
  vec2 fwd = vec2(-sin(uBoat.z), -cos(uBoat.z));
  vec2 rel = xz - uBoat.xy;
  float lz = dot(rel, fwd), lx = dot(rel, vec2(-fwd.y, fwd.x));
  float spd = clamp(uBoat.w / 6.0, 0.0, 1.0);
  if (spd > 0.01 && lz < 4.2 && lz > -16.0) {
    float hw = lz > 1.0 ? 1.35 * sqrt(clamp((3.75 - lz) / 2.75, 0.0, 1.0)) : 1.35;
    // continues past the stern, flaring outward (~Kelvin angle) and fading, so it hands over to the wake arms
    float behind = max(0.0, -3.5 - lz);
    float off = hw + 0.22 + (1.0 - smoothstep(-4.0, 3.0, lz)) * 0.6 + behind * 0.36;
    float side = exp(-wkSq((abs(lx) - off) / (0.32 + behind * 0.07)));
    float along = smoothstep(4.0, 3.2, lz) * (0.35 + 0.65 * smoothstep(-3.5, 2.5, lz)) * (1.0 - smoothstep(0.0, 12.0, behind));
    float bw = side * along * spd;
    h += bw * 0.32;
    fw = max(fw, bw * 0.85);
  }
  return h;
}


varying vec3 vWorld;
varying vec2 vGrid;
varying float vHeight;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec2 p = wp.xz;
  float sp = aSpacing;
  vec3 d = vec3(0.0);
#ifdef USE_FFT
${disp}
#else
  for (int i = 0; i < ${NW}; i++) {
    vec4 w = uWaves[i];
    float L = 6.2831853 / w.z;
    float A = w.w * (1.0 - smoothstep(L * 0.12, L * 0.3, sp));
    float c = sqrt(9.81 / w.z);
    float f = w.z * (dot(w.xy, p) - c * uTime);
    float qa = uQ * A;
    d.x += qa * w.x * cos(f);
    d.z += qa * w.y * cos(f);
    d.y += A * sin(f);
  }
#endif
  d *= shoalF(p);
  { float fwv; float wh = wakeField(p + d.xz, fwv); d.y += wh + fwv * 0.05; }
  wp.xyz += d;
  vWorld = wp.xyz;
  vGrid = p;
  vHeight = d.y;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
}

function fragSrc(fftN) {
  let fftBlock = '';
  if (fftN) {
    for (let i = 0; i < fftN; i++) {
      const L = `uCascL[${i}]`;
      fftBlock += `  {
    float tx = ${L} / 256.0;
    float w = 1.0 - smoothstep(tx * 2.0, tx * 24.0, fp);   // textures are mipmapped: w only drives the LEAN roughness
    vec4 dd = texture(tDer${i}, p / ${L});
    slope += dd.rg * w;
    // foam from a blurrier mip: coherent whitecaps instead of per-texel specks
    vec4 fb = texture(tDer${i}, p / ${L}, ${['0.5', '1.5', '2.5'][i] || '2.0'});
    cov += fb.b * ${['1.0', '0.6', '0.12'][i] || '0.15'};
    jdev += (fb.a - 1.0) * ${['1.0', '1.0', '0.5'][i] || '0.5'};
    unres += (1.0 - w) * uFFTVar[${i}];
  }\n`;
    }
  }
  return /* glsl */`
${SKY_PARS}
${COMMON}
uniform float uTime;
uniform float uQ;
uniform float uWaveH;
uniform float uFoamThr;
uniform float uFoamRange;
uniform float uFoamAmt;
uniform float uDetailA;
uniform float uDetailVar;
uniform float uWind;
uniform float uRain;
uniform float uFlash;
uniform float uFogDensity;
uniform float uReflOn;
uniform sampler2D tRefrColor;
uniform sampler2D tRefrDepth;
uniform float uRefrOn;
uniform vec2 uRes;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform float uEnvMaxLod;
uniform vec4 uWaves[${NW}];
uniform vec2 uWindDir;
uniform vec3 uSunIrr;
uniform vec3 uMoonIrr;
uniform vec3 uSkyIrr;
uniform samplerCube uEnv;
uniform sampler2D uDetail;
uniform sampler2D uFoam;
uniform sampler2D uRefl;
uniform mat4 uReflMat;
uniform vec4 uWake[${WAKE_N}];
uniform int uWakeCount;
uniform vec4 uWakeBox;
uniform vec4 uBoat;

float wkSq(float x) { return x * x; }
// boat wake as a height field (m) + foam weight: Kelvin arms with trailing ripples, churned core, bow wave
float wakeField(vec2 xz, out float fw) {
  fw = 0.0;
  if (uWakeCount < 2 || xz.x < uWakeBox.x || xz.x > uWakeBox.z || xz.y < uWakeBox.y || xz.y > uWakeBox.w) return 0.0;
  float h = 0.0;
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
    float decay = exp(-age * 0.22) * st * (1.0 - smoothstep(${(WAKE_LIFE * 0.55).toFixed(2)}, ${(WAKE_LIFE * 0.97).toFixed(2)}, age));
    if (decay < 0.003) continue;
    float wdt = 0.85 + age * 0.45;
    float core = exp(-d * d / (wdt * wdt));
    float armR = 1.25 + age * 1.6, armW = 0.32 + age * 0.2;
    float grow = smoothstep(0.0, 0.8, age);            // waves build up behind the stern instead of popping in
    float arm = exp(-wkSq((d - armR) / armW)) * grow;
    float rip = cos((d - armR) * 3.6) * exp(-wkSq((d - armR) / (armW * 3.0))) * grow;
    fw = max(fw, (core * 0.9 + arm * 0.65) * decay);
    float churn = core * (0.18 + 0.12 * sin(d * 9.0 + age * 7.0 + xz.x * 1.3));
    h = max(h, (arm * 0.55 + rip * 0.22 + churn) * decay * 0.6);
  }
  // bow wave hugging the hull (boat frame: lz forward, lx right)
  vec2 fwd = vec2(-sin(uBoat.z), -cos(uBoat.z));
  vec2 rel = xz - uBoat.xy;
  float lz = dot(rel, fwd), lx = dot(rel, vec2(-fwd.y, fwd.x));
  float spd = clamp(uBoat.w / 6.0, 0.0, 1.0);
  if (spd > 0.01 && lz < 4.2 && lz > -16.0) {
    float hw = lz > 1.0 ? 1.35 * sqrt(clamp((3.75 - lz) / 2.75, 0.0, 1.0)) : 1.35;
    // continues past the stern, flaring outward (~Kelvin angle) and fading, so it hands over to the wake arms
    float behind = max(0.0, -3.5 - lz);
    float off = hw + 0.22 + (1.0 - smoothstep(-4.0, 3.0, lz)) * 0.6 + behind * 0.36;
    float side = exp(-wkSq((abs(lx) - off) / (0.32 + behind * 0.07)));
    float along = smoothstep(4.0, 3.2, lz) * (0.35 + 0.65 * smoothstep(-3.5, 2.5, lz)) * (1.0 - smoothstep(0.0, 12.0, behind));
    float bw = side * along * spd;
    h += bw * 0.32;
    fw = max(fw, bw * 0.85);
  }
  return h;
}
uniform vec4 uLampPos[${LAMPS}];
uniform vec3 uLampCol[${LAMPS}];
${fftN ? fftDecl(fftN) : ''}
varying vec3 vWorld;
varying vec2 vGrid;
varying float vHeight;

float sq(float x) { return x * x; }
float sat(float x) { return clamp(x, 0.0, 1.0); }
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 hw3(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yzz) * q.zyx);
}
vec2 rot2(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
// one layer of the tileable detail slope texture; w = band-limit weight from the pixel footprint
vec2 detailLayer(vec2 xz, vec2 dir, float size, float speed, float amp, float fp, inout float unres) {
  float w = 1.0 - smoothstep(size / 90.0, size / 14.0, fp);
  unres += sq(amp) * uDetailVar * (1.0 - w);
  if (w <= 0.0) return vec2(0.0);
  vec2 pp = vec2(-dir.y, dir.x);
  vec2 u = vec2(dot(xz, dir) - speed * uTime, dot(xz, pp));
  vec2 s = texture(uDetail, u / size).rg * 2.0 - 1.0;
  return (dir * s.x + pp * s.y) * amp * w;
}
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
vec3 specGGX(vec3 N, vec3 V, float NdV, vec3 L, vec3 E, float a) {
  float NdL = dot(N, L);
  if (NdL <= 0.0) return vec3(0.0);
  vec3 H = normalize(L + V);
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
  float dist = max(length(toC), 1e-3);
  vec3 V = toC / dist;
  vec2 xz = vWorld.xz;
  vec2 p = vGrid;
  // pixel footprint on the water (metres, worst axis) -> band limiting / LEAN roughness
  float fp = max(max(length(dFdx(p)), length(dFdy(p))), 1e-3);
  float restDepth = max(-terrainH(p), 0.0);
  float shoal = shoalF(p);
  float depthHere = vWorld.y - terrainH(xz);
  float windU = max(uWind, 0.5);
  float cm = 0.003 + 0.00512 * windU;          // Cox-Munk mean-square slope of the real sea

  vec2 slope = vec2(0.0);
  float cov = 0.0;      // foam coverage 0..1
  float unres = 0.0;    // unresolved slope variance
#ifdef USE_FFT
  float jdev = 0.0;
${fftBlock}
  // fresh whitecaps where the combined surface compresses (Jacobian), plus the simulated persistent foam
  float jc = 1.0 - smoothstep(uFoamThr - uFoamRange, uFoamThr, 1.0 + jdev);
  cov = max(sat(cov) * uFoamAmt, jc);
#else
  {
    float jxx = 1.0, jzz = 1.0, jxz = 0.0, ny = 1.0;
    vec2 nxz = vec2(0.0);
    for (int i = 0; i < ${NW}; i++) {
      vec4 w = uWaves[i];
      float L = 6.2831853 / w.z;
      float wf = 1.0 - smoothstep(L * 0.12, L * 0.45, fp);
      float A = w.w;
      float c = sqrt(9.81 / w.z);
      float f = w.z * (dot(w.xy, p) - c * uTime);
      float s = sin(f), co = cos(f);
      float wa = w.z * A;
      unres += 0.5 * wa * wa * (1.0 - wf);
      wa *= wf;
      nxz += w.xy * wa * co;
      float q = uQ * wa * s;
      ny -= q;
      jxx -= q * w.x * w.x; jzz -= q * w.y * w.y; jxz -= q * w.x * w.y;
    }
    slope = nxz / max(ny, 0.2);
    float J = jxx * jzz - jxz * jxz;
    float jf = 1.0 - smoothstep(uFoamThr - uFoamRange, uFoamThr, J);
    cov = jf;
  }
#endif
  float steepG = length(slope);   // geometric wave steepness (before ripples)
  // small-scale wind ripples: fill the slope variance up to the Cox-Munk value of a real sea
  {
    vec2 wd = uWindDir;
    slope += detailLayer(p, wd, 31.0, 1.4, uDetailA, fp, unres)
           + detailLayer(p, rot2(wd, 0.8), 9.7, 0.9, uDetailA * 0.9, fp, unres)
           + detailLayer(p, rot2(wd, -0.9), 3.1, 0.55, uDetailA * 0.8, fp, unres)
           + detailLayer(p, rot2(wd, 2.3), 1.05, 0.3, uDetailA * 0.65, fp, unres);
    unres += 0.07 * cm;
  }
  slope *= shoal;

  // ---- wake (3D height field: Kelvin arms, churned core, bow wave) ----
  float wake = 0.0;
  {
    float h0 = wakeField(xz, wake);
    if (wake > 0.002 || h0 != 0.0) {
      float e = 0.1, fd0;
      float hx = wakeField(xz + vec2(e, 0.0), fd0), hz = wakeField(xz + vec2(0.0, e), fd0);
      slope += vec2(hx - h0, hz - h0) / e;
      float dum = 0.0;
      slope += detailLayer(xz, rot2(uWindDir, 1.3), 2.1, 0.5, 0.16, fp, dum) * wake;
    }
  }
  if (uRain > 0.01) slope += rainRipple(xz) * 0.2 * uRain * (1.0 - smoothstep(15.0, 55.0, dist));

  vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
  N = normalize(N + V * max(0.0, 0.05 - dot(N, V)));
  float NdV = max(dot(N, V), 1e-3);
  // roughness: tiny unresolved capillaries + everything the filtering removed
  float a = sqrt(sq(0.012 + 0.0022 * windU) + 2.0 * unres + wake * 0.01);
  a = clamp(a, 0.015, 0.55);

  // ---- reflection: sky env (roughness LOD) + planar reflection of nearby objects ----
  vec3 R = reflect(-V, N);
  float downR = sat(-R.y * 4.0);
  R.y = abs(R.y) + 0.002;
  R = normalize(R);
  float lod = clamp(uEnvMaxLod + log2(a * 1.4), 0.0, uEnvMaxLod);
  vec3 env = textureLod(uEnv, R, lod).rgb;
  env *= 1.0 - downR * 0.45;                    // downward rays see other waves, not sky
  if (uReflOn > 0.5) {
    vec4 rc = uReflMat * vec4(xz.x, 0.0, xz.y, 1.0);
    vec2 ruv0 = rc.xy / rc.w;
    vec2 ruv = ruv0 + slope * vec2(0.07, 0.17) * clamp(60.0 / dist, 0.35, 1.0);
    vec4 pr = texture(uRefl, ruv);
    vec2 eg = smoothstep(vec2(0.0), vec2(0.06), ruv) * smoothstep(vec2(0.0), vec2(0.06), 1.0 - ruv);
    float wr = sat(pr.a) * eg.x * eg.y * (1.0 - smoothstep(0.12, 0.4, a)) * 0.92;
    env = mix(env, pr.rgb / max(pr.a, 1e-3), wr);
  }
  env = max(env, uSkyIrr * (0.55 / PI));        // never black (dark env cube at dusk / night)
  env += vec3(0.5, 0.55, 0.75) * uFlash * 0.6;
  float F = 0.02 + (max(1.0 - a, 0.02) - 0.02) * pow(1.0 - NdV, 5.0);

  vec3 spec = specGGX(N, V, NdV, uSunDir, uSunIrr, max(a, 0.02))
            + specGGX(N, V, NdV, uMoonDir, uMoonIrr, max(a, 0.02));
  vec3 lampDiff = vec3(0.0);
  for (int i = 0; i < ${LAMPS}; i++) {
    vec4 lp = uLampPos[i];
    if (lp.w <= 0.0) continue;
    vec3 Lv = lp.xyz - vWorld;
    float d2 = max(dot(Lv, Lv), 1.0);
    vec3 L = Lv * inversesqrt(d2);
    vec3 E = uLampCol[i] * (lp.w / d2);
    spec += specGGX(N, V, NdV, L, E, max(a * 1.25, 0.035));
    lampDiff += E * (max(L.y, 0.0) * 0.8 + max(dot(N, L), 0.0) * 0.2);
  }
  spec = min(spec, vec3(60.0));

  // ---- water body ----
  float coast = 1.0 - smoothstep(6.0, 30.0, restDepth);
  vec3 sigA = mix(vec3(0.33, 0.045, 0.022), vec3(0.34, 0.052, 0.06), coast);  // absorption 1/m
  float sigS = mix(0.01, 0.028, coast);                                        // scattering 1/m
  vec3 sigT = sigA + sigS;
  vec3 Kd = sigA + sigS * 0.35;                                                 // downwelling attenuation
  vec3 Ein = uSunIrr * max(uSunDir.y, 0.0) + uMoonIrr * max(uMoonDir.y, 0.0) + uSkyIrr;
  vec3 deepK = mix(vec3(0.00055, 0.0026, 0.0088), vec3(0.0011, 0.0062, 0.0066), coast);
  vec3 deep = (Ein + lampDiff * 0.5) * deepK + uSkyIrr * vec3(0.0004, 0.0012, 0.0018);
  // bubbles under breaking crests scatter strongly: bright aquamarine around whitecaps
  float bub = sat(cov * 1.6 + wake * 0.6);
  deep += Ein * vec3(0.006, 0.019, 0.019) * bub;
  // subsurface glow through thin crests, strongest looking toward a low sun
  float crest = sat(vHeight / max(uWaveH, 0.05) - 0.2) * smoothstep(0.08, 0.35, steepG * shoal);
  vec3 sh = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-4);
  float back = pow(sat(dot(normalize(vec3(-V.x, 0.0, -V.z) + 1e-4), sh) * 0.5 + 0.5), 3.0);
  float tilt = sat(dot(N, -sh) * 3.0 + 0.3);
  vec3 sss = (uSunIrr * (0.04 + back * 0.96) * tilt + uSkyIrr * 0.15) * crest * vec3(0.004, 0.034, 0.028);

  // caustics helper
  vec3 sunDown = uSunIrr * max(uSunDir.y, 0.0);
  float sunFrac = lum(sunDown) / max(lum(Ein), 1e-5);

  vec3 body;
  float refrK = 0.0;
  if (uRefrOn > 0.5) {
    vec2 suv = gl_FragCoord.xy / uRes;
    float wz = -(viewMatrix * vec4(vWorld, 1.0)).z;
    vec2 eo = smoothstep(vec2(0.0), vec2(0.05), suv) * smoothstep(vec2(0.0), vec2(0.05), 1.0 - suv);
    vec2 off = slope * 0.09 * clamp(6.0 / max(wz, 1.0), 0.12, 1.0) * eo.x * eo.y;
    vec2 ruv = clamp(suv + off, 0.001, 0.999);
    float dz = texture(tRefrDepth, ruv).x;
    vec4 vp = uInvProj * vec4(ruv * 2.0 - 1.0, dz * 2.0 - 1.0, 1.0);
    if (-vp.z / vp.w < wz - 0.05) {
      ruv = suv; dz = texture(tRefrDepth, ruv).x;
      vp = uInvProj * vec4(ruv * 2.0 - 1.0, dz * 2.0 - 1.0, 1.0);
    }
    vec3 hit = (uCamWorld * vec4(vp.xyz / vp.w, 1.0)).xyz;
    float path = dz >= 0.99999 ? 600.0 : clamp(length(hit - vWorld), 0.0, 600.0);
    if (-vp.z / vp.w < wz) path = 0.0;
    float bedD = max(-hit.y, 0.0);
    vec3 sc = texture(tRefrColor, ruv).rgb;
    vec2 cu = hit.xz - uSunDir.xz / max(uSunDir.y, 0.25) * bedD;
    float c1 = texture(uDetail, cu / 6.0 + vec2(uTime * 0.031, uTime * 0.017)).a;
    float c2 = texture(uDetail, cu / 4.7 - vec2(uTime * 0.022, -uTime * 0.029)).a;
    float caust = min(c1, c2) * smoothstep(0.2, 1.5, bedD) * exp(-bedD * 0.08) * sunFrac;
    vec3 bed = sc * exp(-Kd * bedD) * (1.0 + caust * 2.2);
    vec3 Tv = exp(-sigT * path);
    body = bed * Tv + deep * (1.0 - Tv) + sss;
    refrK = 1.0;
  } else {
    // analytic seabed from the terrain height map
    vec3 Rf = refract(-V, N, 0.75);
    float ry = max(-Rf.y, 0.15);
    float tb = max(depthHere, 0.0) / ry;
    vec2 bxz = xz + Rf.xz * tb;
    float bd = max(vWorld.y - terrainH(bxz), 0.0);
    tb = min(bd / ry, 300.0);
    vec3 Tv = exp(-sigT * tb);
    float c1 = texture(uDetail, bxz / 6.0 + vec2(uTime * 0.031, uTime * 0.017)).a;
    float c2 = texture(uDetail, bxz / 4.7 - vec2(uTime * 0.022, -uTime * 0.029)).a;
    float caust = min(c1, c2) * smoothstep(0.2, 1.5, bd) * exp(-bd * 0.08);
    vec3 bed = vec3(0.55, 0.5, 0.37) * ((sunDown * (1.0 + caust * 2.5) + uSkyIrr) * exp(-Kd * bd) / PI);
    body = deep * (1.0 - Tv) + bed * Tv + sss;
  }

  // ---- foam ----
  vec2 wd = uWindDir;
  vec2 fuv = vec2(dot(p, wd), dot(p, vec2(-wd.y, wd.x)));
  float tdrift = uTime * 0.25;
  // shore: breaking lines running up the beach + a lace fringe at the waterline
  float shoreZone = (1.0 - smoothstep(0.0, 4.5, depthHere)) * (0.55 + 0.45 * smoothstep(2.0, 14.0, uWind));
  float fbmA = texture(uFoam, p / 23.0).a;
  float wavesIn = 0.5 + 0.5 * sin(depthHere * 2.6 - uTime * 1.3 + fbmA * 6.0);
  float shoreC = shoreZone * (0.35 + 0.65 * wavesIn) + (1.0 - smoothstep(0.0, 0.45, depthHere)) * 0.6;
  // wind streaks (Beaufort 5+)
  float windF = smoothstep(8.0, 22.0, uWind);
  float stv = texture(uFoam, vec2(fuv.x / 90.0 - uTime * 0.006, fuv.y / 7.0)).b;
  float streakZone = smoothstep(0.45, 0.8, stv) * windF;
  // thin long lines of old foam aligned with the wind
  float sl = texture(uFoam, vec2(fuv.x / 70.0 - uTime * 0.01, fuv.y / 1.6)).g;
  float streakLine = 0.0 * sl; // thin wind lines removed (looked like stripes)
  cov *= smoothstep(0.2, 0.75, shelterF(p));   // sheltered water near the island: little whitecapping
  float covT = sat(cov + streakZone * 0.08 * cov + shoreC + wake * 1.1);
  // lace pattern, stretched along the wind and drifting with it
  float lace1 = texture(uFoam, vec2(fuv.x * 0.55 - tdrift, fuv.y) / 8.5).r;
  float lace2 = texture(uFoam, vec2(fuv.x * 0.8 - tdrift * 1.6, fuv.y) / 2.6 + 0.37).g;
  float pat = lace1 * 0.62 + lace2 * 0.38;
  float patFar = smoothstep(0.05, 0.4, fp);
  float foamNear = sat((pat - (1.0 - covT * 0.92)) * 2.2) * smoothstep(0.06, 0.3, covT);
  foamNear *= mix(0.6, 1.0, smoothstep(0.15, 0.7, lace2)) ;          // bubbly, not paper-flat
  foamNear = max(foamNear, streakLine * mix(0.35, 0.8, lace2));
  float foam = mix(foamNear, (covT * 0.6 + streakZone * 0.08) * 0.8, patFar);
  vec3 Nf = N;
  {
    float fe = 0.05;
    float lgx = texture(uFoam, vec2((fuv.x + fe) * 0.55 - tdrift, fuv.y) / 8.5).r - lace1;
    float lgz = texture(uFoam, vec2(fuv.x * 0.55 - tdrift, fuv.y + fe) / 8.5).r - lace1;
    vec2 fg = vec2(lgx, lgz) / fe * 0.45 * (1.0 - patFar);
    vec2 fgw = fg.x * wd + fg.y * vec2(-wd.y, wd.x);
    Nf = normalize(N + vec3(-fgw.x, 0.0, -fgw.y) * sat(foam * 1.5));
  }
  foam *= 1.0 - smoothstep(1500.0, 4000.0, dist) * 0.6;
  vec3 foamCol = 0.82 * (uSunIrr * (max(dot(Nf, uSunDir), 0.0) * 0.8 + max(uSunDir.y, 0.0) * 0.2)
               + uMoonIrr * max(dot(Nf, uMoonDir), 0.0) + uSkyIrr + lampDiff) / PI;
  foamCol *= mix(1.0, 0.68 + 0.32 * smoothstep(0.25, 0.85, pat), 1.0 - patFar); // cavities between bubbles
  foamCol = mix(foamCol, foamCol * vec3(0.7, 0.9, 0.95) + body, 1.0 - sat(covT * 1.3)); // thin foam is translucent

  // ---- composite (premultiplied alpha; shoreline transparency without refraction) ----
  float shoreA = smoothstep(0.0, 1.1, depthHere);
  vec3 refl = env * F + spec;
  float shoreB = mix(shoreA, 1.0, refrK);
  vec3 S = (refl + (1.0 - F) * shoreB * body) * (1.0 - foam) + foam * foamCol;
  float K = (1.0 - F) * (1.0 - shoreB) * (1.0 - foam);

  // ---- aerial perspective (matches scene FogExp2) + soft fade at the grid edge ----
  vec3 fd = -V;
  vec3 fogC = skyRadiance(normalize(vec3(fd.x, 0.012, fd.z + 1e-4)));
  float ff = 1.0 - exp(-sq(uFogDensity * dist));
  ff = max(ff, smoothstep(4600.0, 5900.0, length(toC.xz)));
  vec3 outC = (1.0 - ff) * S + ff * fogC;
  float A = 1.0 - (1.0 - ff) * K;
  gl_FragColor = vec4(max(outC, vec3(0.0)), A);
}`;
}

/* ---------------------------------------------------------------- geometry */

function buildGeometry(half = 6000, seg = 640, a = 0.022, pw = 3) {
  const coords = new Float64Array(seg + 1);
  for (let i = 0; i <= seg; i++) {
    const t = (i / seg) * 2 - 1;
    coords[i] = half * (a * t + (1 - a) * Math.sign(t) * Math.pow(Math.abs(t), pw));
  }
  const gap = new Float32Array(seg + 1);
  for (let i = 0; i <= seg; i++) gap[i] = Math.max(i > 0 ? coords[i] - coords[i - 1] : 0, i < seg ? coords[i + 1] - coords[i] : 0);
  const n = (seg + 1) * (seg + 1);
  const pos = new Float32Array(n * 3), spc = new Float32Array(n);
  let k = 0, q = 0;
  for (let j = 0; j <= seg; j++) for (let i = 0; i <= seg; i++) {
    pos[k++] = coords[i]; pos[k++] = 0; pos[k++] = coords[j];
    spc[q++] = Math.max(gap[i], gap[j]);
  }
  const idx = new Uint32Array(seg * seg * 6);
  k = 0;
  for (let j = 0; j < seg; j++) for (let i = 0; i < seg; i++) {
    const a0 = j * (seg + 1) + i, b = a0 + 1, c = a0 + seg + 1, d = c + 1;
    // alternate the diagonal per quadrant so the grid stays symmetric around the camera
    if ((i < seg / 2) === (j < seg / 2)) { idx[k++] = a0; idx[k++] = c; idx[k++] = d; idx[k++] = a0; idx[k++] = d; idx[k++] = b; }
    else { idx[k++] = a0; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSpacing', new THREE.BufferAttribute(spc, 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), half * 1.5);
  g.userData.cell = coords[seg / 2 + 1] - coords[seg / 2];
  return g;
}

function terrainData(heightFn, minX, minZ, size, res = TERRAIN_RES) {
  const f = new Float32Array(res * res), half = new Uint16Array(res * res);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    const x = minX + (i + 0.5) / res * size, z = minZ + (j + 0.5) / res * size;
    const h = heightFn(x, z);
    f[j * res + i] = h; half[j * res + i] = THREE.DataUtils.toHalfFloat(h);
  }
  const t = new THREE.DataTexture(half, res, res, THREE.RedFormat, THREE.HalfFloatType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return { tex: t, data: f };
}

/* ------------------------------------------------------------------- class */

export class Ocean {
  constructor(scene, heightFn, opts = {}) {
    this.time = 0;
    this.scale = 1;
    this.windAngle = 0.6;
    this.wind = 5;
    this.Q = 0.7;
    this.foamTune = [0.42, 0.06, 0.1];   // FFT whitecaps: full-white Jacobian at calm, + growth with wind, lace band
    this.allWaves = GERSTNER.map(() => new THREE.Vector4());
    this.waves = this.allWaves.slice(0, NSPRAY);
    this.wake = Array.from({ length: WAKE_N }, () => new THREE.Vector4());
    this.lampPos = Array.from({ length: LAMPS }, () => new THREE.Vector4());
    this.lampCol = Array.from({ length: LAMPS }, () => new THREE.Vector3());
    this._wakePts = []; this._wakeT = 0;
    this.reflMat = new THREE.Matrix4();
    const terr = terrainData(heightFn, ...TERRAIN_RECT);
    this._terr = terr.data;
    const sh = opts.shared || {};
    this.uniforms = {
      ...sh,
      uTime: { value: 0 }, uQ: { value: this.Q }, uWaveH: { value: 1 }, uShelterK: { value: 1 }, uFoamThr: { value: 0.8 }, uFoamRange: { value: 0.1 }, uFoamAmt: { value: 1 }, uDetailA: { value: 0.05 }, uDetailVar: { value: 0.3 }, uFFTVar: { value: new THREE.Vector3() },
      uWind: { value: 5 }, uRain: { value: 0 }, uFlash: { value: 0 }, uFogDensity: { value: 0.0003 },
      uReflOn: { value: 0 }, tRefrColor: { value: null }, tRefrDepth: { value: null }, uRefrOn: { value: 0 },
      uRes: { value: new THREE.Vector2(1, 1) }, uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
      uEnvMaxLod: { value: 7 },
      uWaves: { value: this.allWaves }, uWindDir: { value: new THREE.Vector2(1, 0) },
      uSunIrr: { value: new THREE.Vector3() }, uMoonIrr: { value: new THREE.Vector3() }, uSkyIrr: { value: new THREE.Vector3() },
      uEnv: { value: null },
      uDetail: { value: null },
      uFoam: { value: foamTexture(opts.renderer) },
      uTerrain: { value: terr.tex }, uTerrainRect: { value: new THREE.Vector3(...TERRAIN_RECT) },
      uRefl: { value: null }, uReflMat: { value: this.reflMat },
      uWake: { value: this.wake }, uWakeCount: { value: 0 }, uWakeBox: { value: new THREE.Vector4() },
      uBoat: { value: new THREE.Vector4() },
      uLampPos: { value: this.lampPos }, uLampCol: { value: this.lampCol },
      uCascL: { value: new THREE.Vector3(250, 37, 6) },
      tDisp0: { value: null }, tDisp1: { value: null }, tDisp2: { value: null },
      tDer0: { value: null }, tDer1: { value: null }, tDer2: { value: null },
    };
    const det = detailTexture(opts.renderer);
    this.uniforms.uDetail.value = det;
    this.uniforms.uDetailVar.value = det.userData.slopeVar || 0.3;
    this._fftVar = [0, 0, 0]; this._fftHVar = [0, 0, 0]; this._fftVarT = 0; this._fftVarC = 0;
    this.material = this._makeMaterial(0);
    const geo = buildGeometry();
    this._snap = geo.userData.cell * 2;
    this.mesh = new THREE.Mesh(geo, this.material);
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
    this._camPos = new THREE.Vector3();
    this._updateWaves();

    // GPU FFT waves (optional module, written in parallel) - Gerstner stays as fallback
    this.fft = null; this.fftOn = false; this._hRms = 0.3; this._hSeed = 0;
    if (opts.renderer && opts.fft !== false) this._initFFT(opts.renderer);
  }

  _makeMaterial(fftN) {
    return new THREE.ShaderMaterial({
      vertexShader: vertSrc(fftN), fragmentShader: fragSrc(fftN), uniforms: this.uniforms, fog: false,
      defines: fftN ? { USE_FFT: 1 } : {},
      transparent: true, premultipliedAlpha: true, depthWrite: true,
    });
  }

  async _initFFT(renderer) {
    try {
      const m = await import('./render/fftocean.js');
      if (!m || !m.FFTOcean) return;
      this.fft = new m.FFTOcean(renderer, { size: 256, cascades: [250, 37, 6], mipmapDisplacement: true });
    } catch (e) {
      console.info('Waver ocean: FFT waves unavailable, using Gerstner fallback.', e && e.message);
      this.fft = null;
    }
  }

  _setFFT(on) {
    if (on === this.fftOn) return;
    const n = on ? Math.min(3, this.fft.cascades.length) : 0;
    const old = this.material;
    this.material = this._makeMaterial(n);
    this.mesh.material = this.material;
    old.dispose();
    this.fftOn = on;
    console.info('Waver ocean:', on ? `FFT waves (${n} cascades)` : 'Gerstner waves');
  }

  _bindFFT() {
    const c = this.fft.cascades, u = this.uniforms;
    if (!c || c.length < 1) return false;
    for (let i = 0; i < Math.min(3, c.length); i++) {
      if (!c[i] || !c[i].displacement || !c[i].derivatives) return false;
      u['tDisp' + i].value = c[i].displacement; u['tDer' + i].value = c[i].derivatives;
      u.uCascL.value.setComponent(i, c[i].L);
    }
    return true;
  }

  _updateWaves() {
    let steep = 0, sum = 0;
    const sc = this.scale;
    GERSTNER.forEach(([off, L, s], i) => {
      const ang = this.windAngle + off, k = (2 * Math.PI) / L;
      // grow amplitude with the sea state, but keep the short chop from looping over
      const st = Math.min(s * sc, 0.13);
      const amp = st / k;
      this.allWaves[i].set(Math.cos(ang), Math.sin(ang), k, amp);
      sum += amp; steep += st;
    });
    this.Q = Math.min(0.75, 0.82 / Math.max(steep, 1e-3));
    this.ampSum = sum; this.steepness = this.Q * steep;
    this.uniforms.uQ.value = this.Q;
  }

  update(dt, camera) {
    this.time += dt;
    this.uniforms.uTime.value = this.time;
    this._updateWaves();
    camera.getWorldPosition(this._camPos);
    const s = this._snap;
    this.mesh.position.set(Math.round(this._camPos.x / s) * s, 0, Math.round(this._camPos.z / s) * s);

    if (this.fft) {
      try {
        // stronger contrast between calm and rough weather (calm smaller, storms bigger)
        this.fft.update(dt, { wind: this.wind, windAngle: this.windAngle, scale: Math.pow(Math.max(this.scale, 0), 1.3) * 1.05, choppiness: 1.0 + THREE.MathUtils.clamp((this.wind - 5) / 25, 0, 1) * 0.3 });
        const ok = this._bindFFT() && this.fft.supported !== false && this.fft.cpuReady !== false;
        this._setFFT(ok);
        if (ok) {
          this._measureFFT(dt);
          const hv = this._fftHVar[0] + this._fftHVar[1] + this._fftHVar[2];
          this._hRms += (Math.sqrt(hv) - this._hRms) * Math.min(1, dt * 2);
        }
      } catch (e) {
        console.warn('Waver ocean: FFT update failed, falling back to Gerstner.', e);
        this.fft = null; this._setFFT(false);
      }
    }
    this.uniforms.uWaveH.value = this.fftOn ? Math.max(0.05, this._hRms * 1.6) : Math.max(0.05, this.ampSum * 0.35);
    this._shelterK = Math.min(1, 0.9 / Math.max(this.uniforms.uWaveH.value, 0.05));
    this.uniforms.uShelterK.value = this._shelterK;
  }

  // slope / height variance of the FFT cascades: small sync readback (96^2 texels of one cascade
  // every 0.4 s; spectra are stationary so a sub-window is representative)
  _measureFFT(dt) {
    // spectra are stationary: only re-measure when wind/scale changed noticeably (blocking readback)
    if (!this.fft._out) return;
    const key = Math.round(this.scale * 20) + '|' + Math.round(this.wind);
    if ((this._fftVarT -= dt) > 0) return;
    if (key === this._fftVarKey && this._fftVarDone >= 3) return;
    if (key !== this._fftVarKey) { this._fftVarKey = key; this._fftVarDone = 0; }
    this._fftVarT = 0.6;
    const c = this._fftVarDone % Math.min(3, this.fft.cascades.length);
    this._fftVarDone++;
    const r = this.fft.renderer, gl = r.getContext(), n = Math.min(64, this.fft.size || 256);
    const prev = r.getRenderTarget();
    const h2f = (h) => { const e = (h >> 10) & 31, m = h & 1023, sg = h >> 15 ? -1 : 1; return e === 0 ? sg * m * 5.960464477539063e-8 : e === 31 ? 0 : sg * (1 + m / 1024) * Math.pow(2, e - 15); };
    try {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      r.setRenderTarget(this.fft._out[c]);
      const read = (att) => {
        gl.readBuffer(att);
        const type = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE), fmt = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT);
        if (fmt !== gl.RGBA) return null;
        if (type === gl.HALF_FLOAT) { const u = new Uint16Array(n * n * 4); gl.readPixels(0, 0, n, n, gl.RGBA, gl.HALF_FLOAT, u); return Float32Array.from(u, h2f); }
        const f = this._varBuf || (this._varBuf = new Float32Array(n * n * 4)); gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, f); return f;
      };
      const avg = (buf, fn) => { let v = 0; for (let i = 0; i < buf.length; i += 4) v += fn(buf, i); return v / (buf.length / 4); };
      const d1 = read(gl.COLOR_ATTACHMENT1);
      if (d1) { const sv = avg(d1, (q, i) => q[i] * q[i] + q[i + 1] * q[i + 1]); if (Number.isFinite(sv)) this._fftVar[c] = sv; }
      const d0 = read(gl.COLOR_ATTACHMENT0);
      if (d0) { const hv = avg(d0, (q, i) => q[i + 1] * q[i + 1]); if (Number.isFinite(hv)) this._fftHVar[c] = hv; }
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
    } catch (e) { /* keep the previous estimate */ }
    r.setRenderTarget(prev);
    this.uniforms.uFFTVar.value.fromArray(this._fftVar);
  }

  // copy lighting / weather into the shader
  setLighting(sky, weather) {
    const u = this.uniforms, w = weather.state;
    u.uSunIrr.value.copy(sky.sunIrr); u.uMoonIrr.value.copy(sky.moonIrr);
    u.uSkyIrr.value.copy(sky.skyIrr).addScalar(w.flash * 0.6);
    this.wind = w.wind;
    u.uWind.value = w.wind; u.uRain.value = Math.min(w.rain, 1.2); u.uFlash.value = w.flash;
    u.uFogDensity.value = w.fog;
    u.uWindDir.value.set(Math.cos(w.windAngle), Math.sin(w.windAngle));
    if (sky.envCube) { u.uEnv.value = sky.envCube; u.uEnvMaxLod.value = sky.envMaxLod; }
    const fc = THREE.MathUtils.clamp((w.wind - 3) / 25, 0, 1);
    // FFT: combined Jacobian has sigma ~0.1; fully white below 'full', lace up to full + 0.1
    if (this.fftOn) { const full = this.foamTune[0] + this.foamTune[1] * THREE.MathUtils.clamp((w.wind - 4) / 18, 0, 1.3); u.uFoamThr.value = full + this.foamTune[2]; u.uFoamRange.value = this.foamTune[2]; }
    else { u.uFoamThr.value = 1 - this.steepness * (1 - 0.6 * fc); u.uFoamRange.value = this.steepness * 0.22 + 0.02; }
    u.uFoamAmt.value = this.fftOn ? THREE.MathUtils.clamp(0.9 + (w.wind - 4) / 8, 0.9, 2.6) : THREE.MathUtils.clamp(0.35 + (w.wind - 4) / 14, 0.35, 1.3);
    // detail ripples fill the resolved slope variance up to ~85 % of Cox-Munk (rest -> roughness)
    let waveVar = 0;
    if (this.fftOn) waveVar = this._fftVar[0] + this._fftVar[1] + this._fftVar[2];
    else for (const v of this.allWaves) waveVar += 0.5 * (v.z * v.w) ** 2;
    const cm = 0.003 + 0.00512 * Math.max(w.wind, 0.5);
    const deficit = Math.max(0.9 * cm - waveVar, 0.1 * cm);
    u.uDetailA.value = Math.sqrt(deficit / (2.87 * u.uDetailVar.value));
  }

  updateWake(dt, boat) {
    const fx = -Math.sin(boat.yaw), fz = -Math.cos(boat.yaw);
    const sx = boat.pos.x - fx * 3.3, sz = boat.pos.z - fz * 3.3;
    const stT = THREE.MathUtils.clamp(boat.speed / 7, 0, 1);
    this._wakeSt = (this._wakeSt ?? 0) + (stT - (this._wakeSt ?? 0)) * Math.min(1, dt * 2.5);
    const st = this._wakeSt;
    const pts = this._wakePts;
    for (const p of pts) p.age += dt;
    this._wakeT += dt;
    if (this._wakeT > WAKE_DT) {
      this._wakeT = 0;
      pts.unshift({ x: sx, z: sz, age: 0, s: st });
      if (pts.length > WAKE_N - 1) pts.pop();
    }
    while (pts.length && pts[pts.length - 1].age > WAKE_LIFE) pts.pop();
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
    const camPos = this._camPos.setFromMatrixPosition(camera.matrixWorld);
    u.uRefrOn.value = this.refrOn && camPos.y > 0.2 ? 1 : 0;
    if (!u.uRefrOn.value) return;
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);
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

  // wave attenuation in shallow water (same as shoalF in the shader)
  _shoal(x, z) {
    const [mx, mz, size] = TERRAIN_RECT, R = TERRAIN_RES;
    const u = (x - mx) / size, v = (z - mz) / size;
    const edge = Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5));
    let h = -90;
    if (edge < 0.5) {
      const fx = THREE.MathUtils.clamp(u * R - 0.5, 0, R - 1), fz = THREE.MathUtils.clamp(v * R - 0.5, 0, R - 1);
      const i = Math.min(Math.floor(fx), R - 2), j = Math.min(Math.floor(fz), R - 2), tx = fx - i, tz = fz - j, T = this._terr;
      const a = T[j * R + i] + (T[j * R + i + 1] - T[j * R + i]) * tx;
      const b = T[(j + 1) * R + i] + (T[(j + 1) * R + i + 1] - T[(j + 1) * R + i]) * tx;
      const t = THREE.MathUtils.smoothstep(edge, 0.4, 0.5);
      h = (a + (b - a) * tz) * (1 - t) - 90 * t;
    }
    const ss = THREE.MathUtils.smoothstep, r = Math.hypot(x, z), rh = Math.hypot(x, z - 150);
    const k = this._shelterK ?? 1;
    const nI = Math.min(0.35, k), nH = Math.min(0.25, k * 0.6);
    const shelter = Math.min(nI + (1 - nI) * ss(r, 250, 900), nH + (1 - nH) * ss(rh, 40, 160));
    return (0.25 + 0.75 * ss(-h, 0.3, 6.0)) * shelter;
  }

  _disp(x, z, out) {
    let dx = 0, dy = 0, dz = 0;
    const Q = this.Q;
    for (const w of this.allWaves) {
      const c = Math.sqrt(9.81 / w.z);
      const f = w.z * (w.x * x + w.y * z - c * this.time);
      const qa = Q * w.w, cf = Math.cos(f);
      dx += qa * w.x * cf; dz += qa * w.y * cf; dy += w.w * Math.sin(f);
    }
    out.x = dx; out.y = dy; out.z = dz;
    return out;
  }

  // Water surface height at world (x, z) - boat physics, camera clamp, floaters.
  heightAt(x, z) {
    const sh = this._shoal(x, z);
    if (this.fftOn && this.fft) {
      const h = this.fft.heightAt(x, z);
      if (Number.isFinite(h)) return h * sh;
    }
    const d = this._tmp || (this._tmp = { x: 0, y: 0, z: 0 });
    let px = x, pz = z;
    for (let i = 0; i < 4; i++) { this._disp(px, pz, d); px = x - d.x * sh; pz = z - d.z * sh; }
    return this._disp(px, pz, d).y * sh;
  }
}
