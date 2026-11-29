import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { BloomPass } from './bloom.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { TAAPass } from './taa.js';
import { SSAOGIPass } from './ssao.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';

// Display-space finishing: gentle contrast/saturation, vignette, dither (kills sky banding).
const FinalShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uVignette: { value: 0.22 } },
  vertexShader: /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
uniform sampler2D tDiffuse;
uniform float uTime;
uniform float uVignette;
varying vec2 vUv;
void main() {
  vec3 c = texture(tDiffuse, vUv).rgb;
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.18);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, 1.06), 0.0);
  vec2 q = vUv - 0.5;
  c *= 1.0 - uVignette * smoothstep(0.25, 0.85, dot(q, q) * 2.0);
  float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 61.0, vec2(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) / 255.0;
  gl_FragColor = vec4(c, 1.0);
}`,
};

export class Post {
  constructor(renderer, scene, camera, { msaa = 4 } = {}) {
    this.renderer = renderer;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: msaa });
    rt.depthTexture = new THREE.DepthTexture(size.x, size.y, THREE.FloatType);
    this.composer = new EffectComposer(renderer, rt);
    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);
    this.taa = new TAAPass(camera);   // real temporal AA: 1 jittered render + depth-reprojected history
    this.taa.enabled = false;
    this.composer.addPass(this.taa);
    this.ssao = new SSAOGIPass(camera);
    this.composer.addPass(this.ssao);
    this.bloom = new BloomPass({ levels: 6, strength: 0.2, knee: 0.7 });
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.fxaa = new ShaderPass(FXAAShader);
    this.fxaa.enabled = false;
    this.composer.addPass(this.fxaa);
    this.final = new ShaderPass(FinalShader);
    this.composer.addPass(this.final);
  }
  setSize(w, h) { this.composer.setSize(w, h); this._fxaaRes(); }
  setAO(on) { this.ssao.aoEnabled = !!on; }
  _fxaaRes() { const pr = this.renderer.getPixelRatio(); this.fxaa.material.uniforms.resolution.value.set(1 / (innerWidth * pr), 1 / (innerHeight * pr)); }
  setAA(mode) { this.fxaa.enabled = mode === 'fxaa'; if (mode === 'taa' && !this.taa.enabled) this.taa.reset = true; this.taa.enabled = mode === 'taa'; this.renderPass.enabled = true; this.ssao.taaMode = false; this._fxaaRes(); }
  render(dt, exposure) {
    this.renderer.toneMappingExposure = exposure;
    // bloom runs on linear HDR before exposure: keep the threshold constant in display terms
    this.bloom.threshold = 1.4 / exposure;
    this.ssao.compMat.uniforms.uMaxLum.value = 14 / exposure;
    this.ssao.aoMat.uniforms.uGIClamp.value = 0.8 / exposure;
    this.final.uniforms.uTime.value += dt;
    const rt = this.composer.renderTarget1;
    if (this.taa.enabled) this.taa.jitter(rt.width, rt.height);
    this.composer.render(dt);
    if (this.taa.enabled) this.taa.unjitter();
  }
}
