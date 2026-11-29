import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { SKY_PARS } from './atmosphere.js';

/* ---------------- 3D noise generation (GPU, once at startup) ----------------
   R = Perlin-Worley (cloud shape), G/B/A = Worley fBm at 4/8/16 cells per tile.
   All tileable. R is histogram-equalised at runtime through a 1D CDF texture so
   "coverage" maps predictably to cloud fraction. */
const NOISE_RES = 128;

const genFrag = /* glsl */`
uniform float uZ;
vec3 h33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
float worley(vec3 p, float per) {
  vec3 id = floor(p);
  vec3 f = p - id;
  float md = 9.0;
  for (int z = -1; z <= 1; z++)
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++) {
    vec3 o = vec3(float(x), float(y), float(z));
    vec3 c = mod(id + o, per);
    vec3 d = o + h33(c + vec3(1.37, 7.11, 3.73)) - f;
    md = min(md, dot(d, d));
  }
  return 1.0 - clamp(sqrt(md), 0.0, 1.0);
}
vec3 grad3(vec3 c, float per) {
  vec3 h = h33(mod(c, per) + vec3(3.1, 1.7, 9.3)) * 2.0 - 1.0;
  return normalize(h + vec3(1e-4));
}
float perlin(vec3 p, float per) {
  vec3 i = floor(p);
  vec3 f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(grad3(i, per), f);
  float n100 = dot(grad3(i + vec3(1, 0, 0), per), f - vec3(1, 0, 0));
  float n010 = dot(grad3(i + vec3(0, 1, 0), per), f - vec3(0, 1, 0));
  float n110 = dot(grad3(i + vec3(1, 1, 0), per), f - vec3(1, 1, 0));
  float n001 = dot(grad3(i + vec3(0, 0, 1), per), f - vec3(0, 0, 1));
  float n101 = dot(grad3(i + vec3(1, 0, 1), per), f - vec3(1, 0, 1));
  float n011 = dot(grad3(i + vec3(0, 1, 1), per), f - vec3(0, 1, 1));
  float n111 = dot(grad3(i + vec3(1, 1, 1), per), f - vec3(1, 1, 1));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
             mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
float perlinFbm(vec3 p, float freq) {
  float s = 0.0, a = 1.0, n = 0.0;
  for (int i = 0; i < 6; i++) { s += a * perlin(p * freq, freq); n += a; a *= 0.5; freq *= 2.0; }
  return s / n;
}
float worleyFbm(vec3 p, float freq) {
  return worley(p * freq, freq) * 0.625 + worley(p * freq * 2.0, freq * 2.0) * 0.25 + worley(p * freq * 4.0, freq * 4.0) * 0.125;
}
void main() {
  vec3 p = vec3(gl_FragCoord.xy / ${NOISE_RES}.0, uZ);
  float pf = clamp(perlinFbm(p, 4.0) * 1.1 + 0.5, 0.0, 1.0);
  float w4 = worleyFbm(p, 4.0);
  float pw = w4 + pf * (1.0 - w4);          // remap(perlin, 0, 1, worley, 1)
  pw = pw * 0.55 + pf * 0.45;
  gl_FragColor = vec4(pw, w4, worleyFbm(p, 8.0), worleyFbm(p, 16.0));
}`;

const sliceFrag = /* glsl */`
precision highp sampler3D;
uniform sampler3D uTex;
uniform float uZ;
void main() { gl_FragColor = texture(uTex, vec3(gl_FragCoord.xy / ${NOISE_RES}.0, uZ)); }`;

const quadVert = /* glsl */`void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function generateNoise(renderer) {
  const N = NOISE_RES;
  const rt = new THREE.WebGL3DRenderTarget(N, N, N, { depthBuffer: false });
  const tex = rt.texture;
  tex.format = THREE.RGBAFormat; tex.type = THREE.UnsignedByteType;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  const mat = new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: genFrag, uniforms: { uZ: { value: 0 } }, depthTest: false, depthWrite: false });
  const quad = new FullScreenQuad(mat);
  const prev = renderer.getRenderTarget();
  for (let z = 0; z < N; z++) {
    mat.uniforms.uZ.value = (z + 0.5) / N;
    renderer.setRenderTarget(rt, z);
    quad.render(renderer);
  }
  // read back a few slices to build an equalisation CDF for the R channel
  const srt = new THREE.WebGLRenderTarget(N, N, { depthBuffer: false });
  const smat = new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: sliceFrag, uniforms: { uTex: { value: tex }, uZ: { value: 0 } }, depthTest: false, depthWrite: false });
  quad.material = smat;
  const hist = new Float64Array(256), buf = new Uint8Array(N * N * 4);
  let total = 0;
  for (let k = 0; k < 8; k++) {
    smat.uniforms.uZ.value = (k * 16 + 3.5) / N;
    renderer.setRenderTarget(srt);
    quad.render(renderer);
    renderer.readRenderTargetPixels(srt, 0, 0, N, N, buf);
    for (let i = 0; i < buf.length; i += 4) { hist[buf[i]]++; total++; }
  }
  renderer.setRenderTarget(prev);
  const cdf = new Uint8Array(256);
  let acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; cdf[i] = Math.round(Math.min(1, (acc - hist[i] * 0.5) / Math.max(total, 1)) * 255); }
  const cdfTex = new THREE.DataTexture(cdf, 256, 1, THREE.RedFormat, THREE.UnsignedByteType);
  cdfTex.minFilter = cdfTex.magFilter = THREE.LinearFilter;
  cdfTex.wrapS = cdfTex.wrapT = THREE.ClampToEdgeWrapping;
  cdfTex.needsUpdate = true;
  quad.dispose(); mat.dispose(); smat.dispose(); srt.dispose();
  return { tex, cdfTex, rt };
}

/* ---------------- cloud raymarch GLSL (shared by screen pass and env capture) ---------------- */
// Requires SKY_PARS before it (uses skyRadiance for aerial perspective).
export const CLOUD_GLSL = /* glsl */`
precision highp sampler3D;
uniform sampler3D uNoise;
uniform sampler2D uCdf;
uniform vec3 uCamPos;
uniform vec3 uLightDir;
uniform vec3 uLightRad;
uniform vec3 uAmbTop;
uniform vec3 uAmbBot;
uniform float uCoverage;
uniform float uDensity;
uniform float uBase;
uniform float uTop;
uniform float uHaze;
uniform vec3 uWindOff;
uniform vec4 uFlashPos;
const float CR_E = 6360000.0;
vec2 cRsi(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return vec2(-1e9);
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}
float cHg(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
}
float cEq(float v) { return texture(uCdf, vec2(v, 0.5)).r; }
float cloudCov(vec2 xz) {
  float w = cEq(texture(uNoise, vec3((xz + uWindOff.xz * 0.6) * 0.00004, 0.37)).r);
  float spread = 0.15 + 0.55 * (1.0 - uCoverage);
  return clamp(uCoverage + (w - 0.5) * spread, 0.02, 1.0);
}
float cHeightGrad(float hf) {
  return smoothstep(0.0, 0.1, hf) * (1.0 - smoothstep(0.4, 1.0, hf));
}
float cloudShape(vec3 p, float hf, float cov) {
  vec4 n = texture(uNoise, (p + uWindOff) * 0.0002);
  float e = cEq(n.r) * mix(0.75, 1.0, n.g);
  float s = e * cHeightGrad(hf) - (1.0 - cov);
  return clamp(s / max(cov, 0.05), 0.0, 1.0);
}
float cloudDensity(vec3 p, float hf, float cov, bool detail) {
  float s = cloudShape(p, hf, cov);
  if (s <= 0.0 || !detail) return s;
  vec3 dn = texture(uNoise, (p + uWindOff * 1.4) * 0.0014).gba;
  float df = dn.x * 0.625 + dn.y * 0.25 + dn.z * 0.125;
  df = mix(1.0 - df, df, clamp(hf * 3.0, 0.0, 1.0));
  float k = df * 0.4;
  return max((s - k) / (1.0 - k), 0.0);
}
vec4 marchClouds(vec3 rd, float jit, int steps, int lsteps, bool detail) {
  float h0 = uCamPos.y;
  vec3 ro = vec3(0.0, CR_E + h0, 0.0);
  float rb = CR_E + uBase, rt = CR_E + uTop;
  vec2 ib = cRsi(ro, rd, rb);
  vec2 it = cRsi(ro, rd, rt);
  float t0, t1;
  if (h0 < uBase) {
    if (ib.y <= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
    t0 = ib.y; t1 = it.y;
  } else if (h0 < uTop) {
    t0 = 0.0; t1 = ib.x > 0.0 ? ib.x : it.y;
  } else {
    if (it.x <= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
    t0 = it.x; t1 = ib.x > 0.0 ? ib.x : it.y;
  }
  if (t0 > 70000.0) return vec4(0.0, 0.0, 0.0, 1.0);
  t1 = min(t1, t0 + 22000.0);
  float len = t1 - t0;
  int n = int(clamp(len / 55.0, 20.0, float(steps)));
  float dt = len / float(n);
  float t = t0 + dt * jit;
  vec3 center = vec3(uCamPos.x, -CR_E, uCamPos.z);
  float cosT = dot(rd, uLightDir);
  float ph = mix(cHg(cosT, 0.78), cHg(cosT, -0.25), 0.3);
  float msPh = 0.6 + 0.4 * (cHg(cosT, 0.4) * 3.0);
  float thick = uTop - uBase;
  float T = 1.0;
  vec3 S = vec3(0.0);
  float tw = 0.0, ws = 0.0;
  for (int i = 0; i < 160; i++) {
    if (i >= n || T < 0.01) break;
    vec3 p = uCamPos + rd * t;
    float hf = (length(p - center) - CR_E - uBase) / thick;
    if (hf >= 0.0 && hf <= 1.0) {
      float cov = cloudCov(p.xz);
      float dens = cloudDensity(p, hf, cov, detail && t < 30000.0);
      if (dens > 0.003) {
        float sig = dens * uDensity * 0.035;
        float od = 0.0;
        float ls = 45.0;
        vec3 lp = p;
        for (int j = 0; j < 8; j++) {
          if (j >= lsteps) break;
          lp += uLightDir * ls;
          float lhf = (length(lp - center) - CR_E - uBase) / thick;
          if (lhf > 1.0) break;
          od += cloudShape(lp, clamp(lhf, 0.0, 1.0), cov) * ls;
          ls *= 1.9;
        }
        float odS = od * uDensity * 0.035;
        float powder = 1.0 - 0.65 * exp(-sig * 90.0);
        float sun = exp(-odS) * ph * powder + 0.2 * exp(-odS * 0.12) * msPh;
        vec3 amb = mix(uAmbBot, uAmbTop, hf) * mix(1.0, 0.3 + 0.7 * hf, uCoverage);
        vec3 lin = uLightRad * sun + amb;
        if (uFlashPos.w > 0.0) lin += vec3(0.75, 0.8, 1.0) * uFlashPos.w * exp(-length(p - uFlashPos.xyz) / 700.0);
        float tr = exp(-sig * dt);
        float a = T * (1.0 - tr);
        S += lin * a;
        tw += t * a; ws += a;
        T *= tr;
      }
    }
    t += dt;
  }
  if (ws > 0.0) {
    float fade = exp(-(tw / ws) / uHaze);
    S = mix(skyRadiance(rd) * (1.0 - T), S, fade);
  }
  return vec4(S, T);
}
`;

const marchFrag = /* glsl */`
${SKY_PARS}
${CLOUD_GLSL}
uniform mat4 uInvVP;
uniform vec2 uRes;
uniform float uFrame;
uniform int uSteps;
uniform int uLSteps;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec4 w = uInvVP * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize(w.xyz / w.w);
  vec2 px = gl_FragCoord.xy + vec2(5.588238, 3.7) * mod(uFrame, 64.0);
  float jit = fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
  if (rd.y < -0.01 && uCamPos.y < uBase) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  gl_FragColor = marchClouds(rd, jit, uSteps, uLSteps, true);
}`;

const resolveFrag = /* glsl */`
uniform sampler2D uCur;
uniform sampler2D uHist;
uniform mat4 uInvVP;
uniform mat4 uPrevVP;
uniform vec2 uRes;
uniform float uBlend;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec4 cur = texture(uCur, uv);
  vec4 mn = cur, mx = cur;
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++) {
    vec4 s = texture(uCur, uv + vec2(float(x), float(y)) / uRes);
    mn = min(mn, s); mx = max(mx, s);
  }
  vec4 w = uInvVP * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize(w.xyz / w.w);
  vec4 pc = uPrevVP * vec4(rd, 0.0);
  float blend = 0.0;
  vec4 hist = cur;
  if (pc.w > 0.0) {
    vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
    if (puv.x > 0.0 && puv.x < 1.0 && puv.y > 0.0 && puv.y < 1.0) {
      vec4 ext = (mx - mn) * 0.25;
      hist = clamp(texture(uHist, puv), mn - ext, mx + ext);
      blend = uBlend;
    }
  }
  gl_FragColor = mix(cur, hist, blend);
}`;

export class Clouds {
  constructor(renderer, skyShared) {
    this.renderer = renderer;
    const { tex, cdfTex } = generateNoise(renderer);
    this.noise = tex;
    this.windOff = new THREE.Vector3(Math.random() * 1e4, 0, Math.random() * 1e4);
    this.uniforms = {
      uNoise: { value: tex }, uCdf: { value: cdfTex },
      uCamPos: { value: new THREE.Vector3() },
      uLightDir: { value: new THREE.Vector3(0, 1, 0) }, uLightRad: { value: new THREE.Vector3(3, 3, 3) },
      uAmbTop: { value: new THREE.Vector3(0.2, 0.25, 0.3) }, uAmbBot: { value: new THREE.Vector3(0.05, 0.06, 0.07) },
      uCoverage: { value: 0.3 }, uDensity: { value: 1 }, uBase: { value: 1500 }, uTop: { value: 2800 }, uHaze: { value: 30000 },
      uWindOff: { value: this.windOff }, uFlashPos: { value: new THREE.Vector4() },
    };
    this.scale = 0.5; this.steps = 56; this.lsteps = 6;
    const rtOpt = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.rtCur = new THREE.WebGLRenderTarget(4, 4, rtOpt);
    this.rtHist = [new THREE.WebGLRenderTarget(4, 4, rtOpt), new THREE.WebGLRenderTarget(4, 4, rtOpt)];
    this.histIdx = 0;
    this.invVP = new THREE.Matrix4(); this.prevVP = new THREE.Matrix4(); this.vp = new THREE.Matrix4();
    this.res = new THREE.Vector2(4, 4);
    this.frame = 0;
    this.marchMat = new THREE.ShaderMaterial({
      vertexShader: quadVert, fragmentShader: marchFrag, depthTest: false, depthWrite: false,
      uniforms: { ...skyShared, ...this.uniforms, uInvVP: { value: this.invVP }, uRes: { value: this.res }, uFrame: { value: 0 }, uSteps: { value: this.steps }, uLSteps: { value: this.lsteps } },
    });
    this.resolveMat = new THREE.ShaderMaterial({
      vertexShader: quadVert, fragmentShader: resolveFrag, depthTest: false, depthWrite: false,
      uniforms: { uCur: { value: this.rtCur.texture }, uHist: { value: null }, uInvVP: { value: this.invVP }, uPrevVP: { value: this.prevVP }, uRes: { value: this.res }, uBlend: { value: 0.9 } },
    });
    this.quad = new FullScreenQuad(this.marchMat);
    this.valid = false;
  }

  get texture() { return this.rtHist[this.histIdx].texture; }

  setQuality(scale, steps, lsteps) {
    this.scale = scale; this.steps = steps; this.lsteps = lsteps;
    this.marchMat.uniforms.uSteps.value = steps; this.marchMat.uniforms.uLSteps.value = lsteps;
    if (this._w) this.resize(this._w, this._h);
  }

  resize(w, h) { // drawing-buffer pixels
    this._w = w; this._h = h;
    const cw = Math.max(16, Math.round(w * this.scale)), ch = Math.max(16, Math.round(h * this.scale));
    this.rtCur.setSize(cw, ch); this.rtHist[0].setSize(cw, ch); this.rtHist[1].setSize(cw, ch);
    this.res.set(cw, ch);
    this.valid = false;
  }

  update(dt, w, sky) {
    const u = this.uniforms;
    // wind drift (m/s) + slow shape evolution; dt is scaled by game time speed
    const wa = w.windAngle, ws = 18 + w.wind * 1.4;
    this.windOff.x += Math.cos(wa) * ws * dt; this.windOff.z += Math.sin(wa) * ws * dt; this.windOff.y += dt * 4.0;
    u.uCoverage.value = w.clouds; u.uDensity.value = w.density;
    u.uBase.value = w.cloudBase; u.uTop.value = w.cloudTop;
    u.uHaze.value = THREE.MathUtils.clamp(30000 * (0.00022 / Math.max(w.fog, 1e-5)), 1200, 40000);
    const fp = w.flashPos;
    u.uFlashPos.value.set(fp.x, fp.y, fp.z, w.flash * 14);
    sky.fillCloudLighting(u, w);
  }

  render(renderer, camera) {
    const u = this.uniforms;
    u.uCamPos.value.copy(camera.position);
    // rotation-only view-projection (clouds are effectively at infinity)
    const rot = new THREE.Matrix4().extractRotation(camera.matrixWorldInverse);
    this.vp.multiplyMatrices(camera.projectionMatrix, rot);
    this.invVP.copy(this.vp).invert();
    this.frame++;
    this.marchMat.uniforms.uFrame.value = this.frame;
    const prev = renderer.getRenderTarget();
    this.quad.material = this.marchMat;
    renderer.setRenderTarget(this.rtCur);
    this.quad.render(renderer);
    const src = this.rtHist[this.histIdx], dst = this.rtHist[1 - this.histIdx];
    this.resolveMat.uniforms.uHist.value = src.texture;
    this.resolveMat.uniforms.uBlend.value = this.valid ? 0.88 : 0;
    this.quad.material = this.resolveMat;
    renderer.setRenderTarget(dst);
    this.quad.render(renderer);
    renderer.setRenderTarget(prev);
    this.histIdx = 1 - this.histIdx;
    this.prevVP.copy(this.vp);
    this.valid = true;
  }
}
