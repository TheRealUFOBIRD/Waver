import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// Screen-space ambient occlusion + one-bounce indirect light (color bleeding)
// + screen-space sun shafts. Runs on the linear HDR buffer, uses the scene depth.
const quadVert = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const COMMON = /* glsl */`
uniform sampler2D tDepth;
uniform mat4 uInvProj;
uniform mat4 uProj;
vec3 viewPos(vec2 uv) {
  float d = texture(tDepth, uv).x;
  vec4 c = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec4 v = uInvProj * c;
  return v.xyz / v.w;
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

const aoFrag = /* glsl */`
${COMMON}
uniform sampler2D tColor;
uniform vec2 uRes;      // AO target resolution
uniform float uRadius, uFrame, uGIClamp;
varying vec2 vUv;
#define N_SAMPLES 12
void main() {
  float d0 = texture(tDepth, vUv).x;
  if (d0 >= 0.99999) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  vec3 P = viewPos(vUv);
  // robust normal: pick the smaller-gradient neighbours
  vec2 px = 1.0 / uRes;
  vec3 pr = viewPos(vUv + vec2(px.x, 0.0)), pl = viewPos(vUv - vec2(px.x, 0.0));
  vec3 pu = viewPos(vUv + vec2(0.0, px.y)), pd = viewPos(vUv - vec2(0.0, px.y));
  vec3 dx = abs(pr.z - P.z) < abs(P.z - pl.z) ? pr - P : P - pl;
  vec3 dy = abs(pu.z - P.z) < abs(P.z - pd.z) ? pu - P : P - pd;
  vec3 Nv = normalize(cross(dx, dy));
  float dist = -P.z;
  float rPx = uRadius * uProj[1][1] * 0.5 * uRes.y / dist;
  rPx = clamp(rPx, 2.0, 90.0);
  float noise = ign(gl_FragCoord.xy + uFrame * 5.588238);
  float ao = 0.0;
  vec3 gi = vec3(0.0);
  float giW = 0.0;
  for (int i = 0; i < N_SAMPLES; i++) {
    float fi = float(i);
    float ang = (fi + noise) * 2.39996323;
    float r = sqrt((fi + 0.5 + noise * 0.5) / float(N_SAMPLES)) * rPx;
    vec2 suv = vUv + vec2(cos(ang), sin(ang)) * r * px;
    if (suv.x < 0.0 || suv.y < 0.0 || suv.x > 1.0 || suv.y > 1.0) continue;
    vec3 Q = viewPos(suv);
    vec3 v = Q - P;
    float vv = dot(v, v);
    float fall = 1.0 - smoothstep(uRadius * uRadius * 0.4, uRadius * uRadius * 1.6, vv);
    float nd = dot(Nv, v) * inversesqrt(vv + 1e-4);
    ao += max(nd - 0.06, 0.0) * fall;
    // one-bounce: light leaving the nearby surface toward us
    if (nd > 0.05) {
      float w = nd * fall;
      vec3 sc = texture(tColor, suv).rgb;
      sc *= min(1.0, uGIClamp / max(max(sc.r, sc.g), max(sc.b, 1e-4))); // ignore sun glints / lamps
      gi += sc * w;
      giW += w;
    }
  }
  ao = clamp(1.0 - ao * 2.0 / float(N_SAMPLES), 0.0, 1.0);
  ao = mix(ao, 1.0, smoothstep(120.0, 260.0, dist));
  gi = gi / float(N_SAMPLES);
  gi = min(gi, vec3(4.0)) * (1.0 - smoothstep(150.0, 300.0, dist));
  gl_FragColor = vec4(gi, ao);
}`;

const compFrag = /* glsl */`
${COMMON}
uniform sampler2D tDiffuse;
uniform sampler2D tAO;
uniform vec2 uAORes;
uniform float uAOStrength, uGI, uShafts;
uniform vec3 uSunUV;    // xy = sun screen uv, z = visibility
uniform vec3 uSunCol;
uniform float uFrame;
uniform float uMaxLum;
varying vec2 vUv;
float linZ(vec2 uv) { return -viewPos(uv).z; }
void main() {
  vec4 col = texture(tDiffuse, vUv);
  float d0 = texture(tDepth, vUv).x;
  vec3 c = col.rgb;
  if (d0 < 0.99999) {
    // depth-aware 3x3 upsample/blur of the half-res AO+GI
    float z0 = linZ(vUv);
    vec4 acc = vec4(0.0); float wsum = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y)) * 1.5 / uAORes;
      float zs = linZ(vUv + o);
      float w = exp(-abs(zs - z0) / (0.03 * z0 + 0.05)) * (x == 0 && y == 0 ? 2.0 : 1.0);
      acc += texture(tAO, vUv + o) * w; wsum += w;
    }
    acc /= max(wsum, 1e-4);
    float ao = acc.a;
    // AO mostly affects indirect light: protect brightly sunlit pixels a little
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float k = uAOStrength * (1.0 - 0.35 * smoothstep(0.6, 3.0, lum));
    c *= mix(1.0, ao * ao, k);
    // indirect bounce tinted by the receiver's own hue
    vec3 hue = c / max(lum, 1e-3);
    hue = clamp(hue, 0.0, 2.0) / 2.0;
    c += acc.rgb * uGI * mix(vec3(0.5), hue, 0.6) * ao;
  }
  // sun shafts (radial blur of sky pixels toward the sun)
  if (uSunUV.z > 0.001 && uShafts > 0.0) {
    vec2 dir = (uSunUV.xy - vUv);
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uFrame * 0.618);
    const int S = 28;
    vec2 stepv = dir / float(S);
    vec2 uv = vUv + stepv * jit;
    float illum = 0.0, decay = 1.0;
    for (int i = 0; i < S; i++) {
      float sky = step(0.99999, texture(tDepth, uv).x);
      illum += sky * decay;
      decay *= 0.965;
      uv += stepv;
    }
    illum /= float(S);
    float fall = 1.0 - smoothstep(0.0, 0.85, length(dir * vec2(1.6, 1.0)));
    c += uSunCol * illum * fall * uShafts * uSunUV.z;
  }
  // clamp extreme HDR highlights so the bloom kernel cannot form square halos
  float mx = max(max(c.r, c.g), max(c.b, 1e-4));
  c *= min(1.0, uMaxLum / mx);
  gl_FragColor = vec4(c, col.a);
}`;

export class SSAOGIPass extends Pass {
  constructor(camera) {
    super();
    this.camera = camera;
    this.needsSwap = true;
    this.aoRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
    const shared = { tDepth: { value: null }, uInvProj: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() } };
    this.aoMat = new THREE.ShaderMaterial({
      vertexShader: quadVert, fragmentShader: aoFrag, depthTest: false, depthWrite: false,
      uniforms: { ...shared, tColor: { value: null }, uRes: { value: new THREE.Vector2() }, uRadius: { value: 1.6 }, uFrame: { value: 0 }, uGIClamp: { value: 1 } },
    });
    this.compMat = new THREE.ShaderMaterial({
      vertexShader: quadVert, fragmentShader: compFrag, depthTest: false, depthWrite: false,
      uniforms: {
        ...shared, tDiffuse: { value: null }, tAO: { value: this.aoRT.texture }, uAORes: { value: new THREE.Vector2() },
        uAOStrength: { value: 0.85 }, uGI: { value: 0.45 }, uShafts: { value: 0.35 },
        uSunUV: { value: new THREE.Vector3() }, uMaxLum: { value: 20 }, uSunCol: { value: new THREE.Color() }, uFrame: { value: 0 },
      },
    });
    this.quad = new FullScreenQuad(this.aoMat);
    this.aoEnabled = true;
    this._v = new THREE.Vector3();
  }
  setSize(w, h) {
    this.aoRT.setSize(Math.max(4, w >> 1), Math.max(4, h >> 1));
    this.aoMat.uniforms.uRes.value.set(this.aoRT.width, this.aoRT.height);
    this.compMat.uniforms.uAORes.value.set(this.aoRT.width, this.aoRT.height);
  }
  // sunDir: world direction to the sun, sunCol: linear radiance scale
  setSun(sunDir, sunCol, strength) {
    const v = this._v.copy(this.camera.position).addScaledVector(sunDir, 5000).project(this.camera);
    const fwd = new THREE.Vector3(); this.camera.getWorldDirection(fwd);
    const facing = THREE.MathUtils.smoothstep(fwd.dot(sunDir), 0.1, 0.5);
    const onScreen = 1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(v.x), Math.abs(v.y)), 1.0, 1.8);
    const u = this.compMat.uniforms;
    u.uSunUV.value.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, facing * onScreen * strength);
    if (sunCol.isColor) u.uSunCol.value.copy(sunCol); else u.uSunCol.value.setRGB(sunCol.x, sunCol.y, sunCol.z);
  }
  render(renderer, writeBuffer, readBuffer) {
    const depth = readBuffer.depthTexture;
    const cam = this.camera;
    for (const m of [this.aoMat, this.compMat]) {
      m.uniforms.tDepth.value = depth;
      m.uniforms.uProj.value.copy(cam.projectionMatrix);
      m.uniforms.uInvProj.value.copy(cam.projectionMatrixInverse);
      m.uniforms.uFrame.value = 0; // static noise: no frame-to-frame shimmer (no TAA to resolve it)
    }
    const useDepth = !this.taaMode; // TAA pass leaves the depth buffer stale
    const k = this.aoEnabled && useDepth ? 1 : 0;
    this.compMat.uniforms.uShafts.value = useDepth ? 0.35 : 0.0;
    this.compMat.uniforms.uAOStrength.value = 0.85 * k;
    this.compMat.uniforms.uGI.value = 0.45 * k;
    if (k) {
      this.aoMat.uniforms.tColor.value = readBuffer.texture;
      this.quad.material = this.aoMat;
      renderer.setRenderTarget(this.aoRT);
      this.quad.render(renderer);
    }
    this.compMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.quad.material = this.compMat;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}
