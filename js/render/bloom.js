import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// Physically based bloom (13-tap downsample + 3x3 tent upsample mip chain,
// as used in modern engines). Round, energy-conserving, no box artifacts.
const vert = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const downFrag = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uTexel;     // source texel size
uniform float uFirst;    // 1 on first level: threshold + Karis average
uniform float uThreshold, uKnee;
varying vec2 vUv;
vec3 s(vec2 o) { return texture(tSrc, vUv + o * uTexel).rgb; }
float karis(vec3 c) { return 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722))); }
vec3 prefilter(vec3 c) {
  float br = max(c.r, max(c.g, c.b));
  float rq = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  rq = rq * rq / (4.0 * uKnee + 1e-4);
  return c * max(rq, br - uThreshold) / max(br, 1e-4);
}
void main() {
  vec3 a = s(vec2(-2, 2)), b = s(vec2(0, 2)), c = s(vec2(2, 2));
  vec3 d = s(vec2(-2, 0)), e = s(vec2(0, 0)), f = s(vec2(2, 0));
  vec3 g = s(vec2(-2, -2)), h = s(vec2(0, -2)), i = s(vec2(2, -2));
  vec3 j = s(vec2(-1, 1)), k = s(vec2(1, 1)), l = s(vec2(-1, -1)), m = s(vec2(1, -1));
  vec3 col;
  if (uFirst > 0.5) {
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
    float w0 = karis(g0), w1 = karis(g1), w2 = karis(g2), w3 = karis(g3), w4 = karis(g4);
    col = (g0 * w0 * 0.125 + g1 * w1 * 0.125 + g2 * w2 * 0.125 + g3 * w3 * 0.125 + g4 * w4 * 0.5)
        / (w0 * 0.125 + w1 * 0.125 + w2 * 0.125 + w3 * 0.125 + w4 * 0.5);
    col = prefilter(col);
  } else {
    col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}`;

const upFrag = /* glsl */`
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uRadius;
varying vec2 vUv;
void main() {
  vec2 r = uTexel * uRadius;
  vec3 c = texture(tSrc, vUv).rgb * 4.0;
  c += (texture(tSrc, vUv + vec2(-r.x, 0.0)).rgb + texture(tSrc, vUv + vec2(r.x, 0.0)).rgb
      + texture(tSrc, vUv + vec2(0.0, -r.y)).rgb + texture(tSrc, vUv + vec2(0.0, r.y)).rgb) * 2.0;
  c += texture(tSrc, vUv + vec2(-r.x, -r.y)).rgb + texture(tSrc, vUv + vec2(r.x, -r.y)).rgb
     + texture(tSrc, vUv + vec2(-r.x, r.y)).rgb + texture(tSrc, vUv + vec2(r.x, r.y)).rgb;
  gl_FragColor = vec4(c / 16.0, 1.0);
}`;

const compFrag = /* glsl */`
uniform sampler2D tDiffuse;
uniform sampler2D tBloom;
uniform float uStrength;
varying vec2 vUv;
void main() {
  vec4 c = texture(tDiffuse, vUv);
  gl_FragColor = vec4(c.rgb + texture(tBloom, vUv).rgb * uStrength, c.a);
}`;

export class BloomPass extends Pass {
  constructor({ levels = 6, strength = 0.06, threshold = 1, knee = 0.6 } = {}) {
    super();
    this.needsSwap = true;
    this.strength = strength; this.threshold = threshold; this.knee = knee;
    this.mips = [];
    for (let i = 0; i < levels; i++) this.mips.push(new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }));
    this.down = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: downFrag, depthTest: false, depthWrite: false,
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 }, uThreshold: { value: 1 }, uKnee: { value: 0.5 } } });
    this.up = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: upFrag, depthTest: false, depthWrite: false,
      blending: THREE.AdditiveBlending, transparent: true,
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uRadius: { value: 1 } } });
    this.comp = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: compFrag, depthTest: false, depthWrite: false,
      uniforms: { tDiffuse: { value: null }, tBloom: { value: this.mips[0].texture }, uStrength: { value: strength } } });
    this.quad = new FullScreenQuad(this.down);
  }
  setSize(w, h) {
    let mw = w, mh = h;
    for (const rt of this.mips) { mw = Math.max(2, mw >> 1); mh = Math.max(2, mh >> 1); rt.setSize(mw, mh); }
  }
  render(renderer, writeBuffer, readBuffer) {
    const q = this.quad, d = this.down.uniforms, u = this.up.uniforms;
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    // downsample chain
    q.material = this.down;
    d.uThreshold.value = this.threshold; d.uKnee.value = Math.max(this.threshold * this.knee, 1e-4);
    let src = readBuffer.texture, sw = readBuffer.width, sh = readBuffer.height;
    for (let i = 0; i < this.mips.length; i++) {
      d.tSrc.value = src; d.uTexel.value.set(1 / sw, 1 / sh); d.uFirst.value = i === 0 ? 1 : 0;
      renderer.setRenderTarget(this.mips[i]); renderer.clear(); q.render(renderer);
      src = this.mips[i].texture; sw = this.mips[i].width; sh = this.mips[i].height;
    }
    // upsample chain (additive into the next larger mip)
    q.material = this.up;
    for (let i = this.mips.length - 1; i > 0; i--) {
      const s = this.mips[i];
      u.tSrc.value = s.texture; u.uTexel.value.set(1 / s.width, 1 / s.height);
      renderer.setRenderTarget(this.mips[i - 1]); q.render(renderer);
    }
    // composite
    q.material = this.comp;
    this.comp.uniforms.tDiffuse.value = readBuffer.texture;
    this.comp.uniforms.uStrength.value = this.strength;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    renderer.clear();
    q.render(renderer);
    renderer.autoClear = prevAuto;
  }
}
