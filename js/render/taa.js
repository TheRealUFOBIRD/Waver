// Waver — temporal anti-aliasing: one jittered render per frame, history re-projected with the depth
// buffer (camera motion) and clamped to the current neighbourhood (limits ghosting on moving water/boat).
// Writes the resolved colour back into the read buffer (no swap) so later passes keep a valid depth texture.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const vert = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const resolveFrag = /* glsl */`
uniform sampler2D tCur, tHist, tDepth;
uniform mat4 uInvViewProj, uPrevViewProj;
uniform vec2 uTexel;
uniform float uReset;
varying vec2 vUv;
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 tm(vec3 c) { return c / (1.0 + lum(c)); }          // blend in a tonemapped space (no fireflies)
vec3 itm(vec3 c) { return c / max(1.0 - lum(c), 1e-4); }
// Catmull-Rom history fetch (5 bilinear taps): keeps the history sharp instead of re-blurring it every frame
vec3 histCR(vec2 uv) {
  vec2 res = 1.0 / uTexel;
  vec2 sp = uv * res, tc = floor(sp - 0.5) + 0.5, f = sp - tc;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, tc0 = (tc - 1.0) * uTexel, tc3 = (tc + 2.0) * uTexel, tc12 = (tc + w2 / w12) * uTexel;
  vec3 r = texture2D(tHist, vec2(tc12.x, tc0.y)).rgb * (w12.x * w0.y)
         + texture2D(tHist, vec2(tc0.x, tc12.y)).rgb * (w0.x * w12.y)
         + texture2D(tHist, vec2(tc12.x, tc12.y)).rgb * (w12.x * w12.y)
         + texture2D(tHist, vec2(tc3.x, tc12.y)).rgb * (w3.x * w12.y)
         + texture2D(tHist, vec2(tc12.x, tc3.y)).rgb * (w12.x * w3.y);
  float ws = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return max(r / ws, 0.0);
}
void main() {
  vec3 c = tm(texture2D(tCur, vUv).rgb);
  vec3 mn = c, mx = c, m1 = c, m2 = c * c;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    if (x == 0 && y == 0) continue;
    vec3 s = tm(texture2D(tCur, vUv + vec2(float(x), float(y)) * uTexel).rgb);
    mn = min(mn, s); mx = max(mx, s); m1 += s; m2 += s * s;
  }
  // variance clipping box (tighter than min/max)
  m1 /= 9.0; m2 /= 9.0;
  vec3 sd = sqrt(max(m2 - m1 * m1, 0.0));
  vec3 bmn = max(mn, m1 - sd * 1.25), bmx = min(mx, m1 + sd * 1.25);
  float d = texture2D(tDepth, vUv).x;
  vec4 wp = uInvViewProj * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  wp /= wp.w;
  vec4 pc = uPrevViewProj * wp;
  vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  float valid = step(0.0, puv.x) * step(puv.x, 1.0) * step(0.0, puv.y) * step(puv.y, 1.0) * (1.0 - uReset);
  vec3 h = clamp(tm(histCR(puv)), bmn, bmx);
  float a = mix(1.0, 0.1, valid);
  vec3 res = mix(h, c, a);
  res = max(res + (c - m1) * 0.3, 0.0);             // restore fine detail of the current frame (mild sharpen)
  gl_FragColor = vec4(itm(min(res, vec3(0.999))), 1.0);
}`;

const copyFrag = /* glsl */`
uniform sampler2D tSrc; varying vec2 vUv;
void main() { gl_FragColor = texture2D(tSrc, vUv); }`;

// Halton(2,3) jitter sequence, 8 samples
const HALTON = [];
for (let i = 1; i <= 8; i++) {
  const h = (b) => { let f = 1, r = 0, n = i; while (n > 0) { f /= b; r += f * (n % b); n = Math.floor(n / b); } return r; };
  HALTON.push([(h(2) - 0.5) * 0.85, (h(3) - 0.5) * 0.85]);
}

export class TAAPass extends Pass {
  constructor(camera) {
    super();
    this.camera = camera;
    this.needsSwap = false;
    const opt = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.hist = [new THREE.WebGLRenderTarget(4, 4, opt), new THREE.WebGLRenderTarget(4, 4, opt)];
    this.idx = 0; this.frame = 0; this.reset = true;
    this.prevVP = new THREE.Matrix4(); this.curVP = new THREE.Matrix4();
    this.resolve = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: resolveFrag, depthTest: false, depthWrite: false,
      uniforms: { tCur: { value: null }, tHist: { value: null }, tDepth: { value: null }, uInvViewProj: { value: new THREE.Matrix4() },
        uPrevViewProj: { value: this.prevVP }, uTexel: { value: new THREE.Vector2() }, uReset: { value: 1 } } });
    this.copy = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: copyFrag, depthTest: false, depthWrite: false, uniforms: { tSrc: { value: null } } });
    this.quad = new FullScreenQuad(this.resolve);
  }
  setSize(w, h) { for (const t of this.hist) t.setSize(w, h); this.resolve.uniforms.uTexel.value.set(1 / w, 1 / h); this.reset = true; }

  /** Call before rendering the frame (jitters the projection by a sub-pixel amount). */
  jitter(w, h) {
    const [jx, jy] = HALTON[this.frame++ % HALTON.length];
    this.camera.setViewOffset(w, h, jx, jy, w, h);
  }
  unjitter() { this.camera.clearViewOffset(); }

  render(renderer, writeBuffer, readBuffer) {
    const cam = this.camera, u = this.resolve.uniforms;
    this.curVP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    u.uInvViewProj.value.copy(this.curVP).invert();
    u.tCur.value = readBuffer.texture;
    u.tDepth.value = readBuffer.depthTexture;
    u.tHist.value = this.hist[this.idx].texture;
    u.uReset.value = this.reset ? 1 : 0;
    const out = this.hist[1 - this.idx];
    this.quad.material = this.resolve;
    renderer.setRenderTarget(out); this.quad.render(renderer);
    // write the resolved colour back into the read buffer (keeps its depth texture for later passes)
    this.copy.uniforms.tSrc.value = out.texture;
    this.quad.material = this.copy;
    renderer.setRenderTarget(readBuffer); this.quad.render(renderer);
    this.idx = 1 - this.idx;
    this.prevVP.copy(this.curVP);
    this.reset = false;
  }
}
