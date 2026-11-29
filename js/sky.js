import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { ATMOS_GLSL, SKY_PARS, SUN_E, MOON_E, transmittanceJS, skyRadianceJS } from './render/atmosphere.js';
import { CLOUD_GLSL } from './render/clouds.js';

const LUT_W = 256, LUT_H = 128;
const quadVert = /* glsl */`void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const lutFrag = /* glsl */`
${ATMOS_GLSL}
uniform vec3 uSun;
uniform float uCamH;
void main() {
  vec2 uv = gl_FragCoord.xy / vec2(${LUT_W}.0, ${LUT_H}.0);
  float rel = uv.x * uv.x * PI;
  float vv = uv.y * 2.0 - 1.0;
  float el = sign(vv) * vv * vv * 0.5 * PI;
  float az = atan(uSun.z, uSun.x + 1e-7) + rel;
  vec3 d = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
  gl_FragColor = vec4(atmosphere(d, uSun, uCamH, ${SUN_E.toFixed(3)}), 1.0);
}`;

const domeVert = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;

const COMMON = /* glsl */`
vec3 hh33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}`;

const domeFrag = /* glsl */`
${SKY_PARS}
${COMMON}
uniform sampler2D uClouds;
uniform vec2 uScreen;
uniform vec3 uSunDisk;
uniform vec3 uMoonDisk;
uniform float uStarVis;
uniform float uTime;
uniform float uFlash;
uniform mat3 uStarRot;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec3 col = skyRadiance(d);
  float above = smoothstep(-0.004, 0.002, d.y);
  // sun disk with limb darkening
  float sa = sqrt(2.0 * max(1.0 - dot(d, uSunDir), 0.0));
  float sDisk = 1.0 - smoothstep(0.0046, 0.0052, sa);
  float limb = sqrt(max(1.0 - (sa / 0.0049) * (sa / 0.0049), 0.0));
  col += uSunDisk * sDisk * (0.35 + 0.65 * limb) * above * (1.0 - uOvercast);
  // moon
  float ma = sqrt(2.0 * max(1.0 - dot(d, uMoonDir), 0.0));
  if (ma < 0.006) {
    vec3 mt = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
    vec3 mb = cross(mt, uMoonDir);
    vec2 mp = vec2(dot(d - uMoonDir, mt), dot(d - uMoonDir, mb)) / 0.0052;
    float maria = smoothstep(0.55, 0.95, 0.5 + 0.5 * sin(mp.x * 4.1 + 1.3) * sin(mp.y * 3.3 - 0.7) + 0.25 * sin(mp.x * 9.0 - mp.y * 7.0)) * 0.3;
    float mDisk = 1.0 - smoothstep(0.0049, 0.0055, ma);
    col += uMoonDisk * mDisk * (1.0 - maria) * above * (1.0 - uOvercast);
  }
  // stars
  if (uStarVis > 0.001 && d.y > 0.0) {
    vec3 sd = uStarRot * d;
    vec3 cell = floor(sd * 260.0);
    vec3 h = hh33(cell);
    if (h.x > 0.965) {
      vec3 sp = normalize(cell + 0.25 + 0.5 * hh33(cell + 17.0));
      float ang = length(cross(sd, sp)) * 260.0 / 0.32;
      float mag = pow(h.y, 6.0) * 1.6 + 0.04;
      float tw = 0.75 + 0.25 * sin(uTime * (2.0 + 4.0 * h.z) + h.y * 60.0);
      vec3 sc = mix(vec3(1.0, 0.85, 0.7), vec3(0.75, 0.85, 1.0), h.z);
      col += sc * mag * tw * exp(-ang * ang * 6.0) * uStarVis * smoothstep(0.0, 0.2, d.y);
    }
  }
  vec4 cl = texture(uClouds, gl_FragCoord.xy / uScreen);
  col = col * cl.a + cl.rgb;
  col += vec3(0.5, 0.55, 0.75) * uFlash * 0.05 * (1.0 - cl.a);
  gl_FragColor = vec4(col, 1.0);
}`;

const envFrag = /* glsl */`
${SKY_PARS}
${CLOUD_GLSL}
uniform vec3 uSeaCol;
uniform float uFlash;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec3 col;
  if (d.y >= 0.0) {
    col = skyRadiance(d);
    vec4 cl = marchClouds(d, 0.5, 40, 4, false);
    col = col * cl.a + cl.rgb;
  } else {
    vec3 hor = skyRadiance(normalize(vec3(d.x, 0.0, d.z) + vec3(0.0, 0.001, 0.0)));
    // sea below: reflected sky (strong at grazing angles) + upwelling water colour
    float fr = 0.02 + 0.98 * pow(1.0 - clamp(-d.y, 0.0, 1.0), 5.0);
    vec3 below = uSeaCol + hor * mix(0.22, 0.9, fr);
    col = mix(below, hor, smoothstep(-0.05, 0.0, d.y));
  }
  col += vec3(0.5, 0.55, 0.75) * uFlash * 0.4;
  gl_FragColor = vec4(col, 1.0);
}`;

const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export class Sky {
  constructor(scene, renderer, camera) {
    this.scene = scene; this.renderer = renderer; this.camera = camera;
    this.time = 0;

    // ---- sky-view LUT ----
    this.lutRT = new THREE.WebGLRenderTarget(LUT_W, LUT_H, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping });
    this.lutMat = new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: lutFrag, uniforms: { uSun: { value: new THREE.Vector3(0, 1, 0) }, uCamH: { value: 2 } }, depthTest: false, depthWrite: false });
    this.lutQuad = new FullScreenQuad(this.lutMat);

    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.moonDir = new THREE.Vector3(0, -1, 0);
    this.shared = {
      uSkyLUT: { value: this.lutRT.texture },
      uSunDir: { value: this.sunDir }, uMoonDir: { value: this.moonDir },
      uMoonSky: { value: new THREE.Vector3() }, uAirglow: { value: new THREE.Vector3(0.0006, 0.0009, 0.0018) },
      uDeckRad: { value: new THREE.Vector3() }, uOvercast: { value: 0 },
    };

    // ---- light outputs (scene units, linear) ----
    this.sunIrr = new THREE.Vector3(); this.moonIrr = new THREE.Vector3(); this.skyIrr = new THREE.Vector3();
    this.fogColor = new THREE.Color(); this.night = 0; this.exposure = 1; this.ambient = 1;
    this.sunStrength = 1; this.moonStrength = 0;
    this._P = { sunDir: this.sunDir, moonDir: this.moonDir, moonSky: [0, 0, 0], airglow: [0.0006, 0.0009, 0.0018], deck: [0, 0, 0], overcast: 0, camH: 2 };
    this._tSun = [0, 0, 0]; this._tSunC = [0, 0, 0]; this._tMoon = [0, 0, 0]; this._tmp = [0, 0, 0];

    scene.fog = new THREE.FogExp2(0x000000, 0.0003);

    // ---- CSM sun/moon light ----
    this.csm = new CSM({
      maxFar: 700, cascades: 3, mode: 'practical', parent: scene, shadowMapSize: 2048,
      lightDirection: new THREE.Vector3(-1, -1, -1).normalize(), camera, lightNear: 1, lightFar: 4000, lightMargin: 400, lightIntensity: 3,
    });
    this.csm.fade = true;
    for (const l of this.csm.lights) { l.shadow.bias = -0.00025; l.shadow.normalBias = 0.06; }
    this._setup = new WeakSet();

    this.flashLight = new THREE.DirectionalLight(0xc8d0ff, 0);
    this.flashLight.position.set(100, 300, -50);
    scene.add(this.flashLight, this.flashLight.target);
  }

  // called once clouds exist
  attachClouds(clouds) {
    this.clouds = clouds;
    this.domeU = {
      ...this.shared,
      uClouds: { value: clouds.texture }, uScreen: { value: new THREE.Vector2(1, 1) },
      uSunDisk: { value: new THREE.Vector3() }, uMoonDisk: { value: new THREE.Vector3() },
      uStarVis: { value: 0 }, uTime: { value: 0 }, uFlash: { value: 0 }, uStarRot: { value: new THREE.Matrix3() },
    };
    const mat = new THREE.ShaderMaterial({ vertexShader: domeVert, fragmentShader: domeFrag, uniforms: this.domeU, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(4000, 64, 32), mat);
    this.dome.renderOrder = -1000;
    this.dome.frustumCulled = false;
    this.scene.add(this.dome);

    // ---- environment capture ----
    this.envU = { ...this.shared, ...clouds.uniforms, uSeaCol: { value: new THREE.Vector3() }, uFlash: { value: 0 } };
    this.envScene = new THREE.Scene();
    const envMat = new THREE.ShaderMaterial({ vertexShader: domeVert, fragmentShader: envFrag, uniforms: this.envU, side: THREE.BackSide, depthWrite: false, depthTest: false });
    this.envDome = new THREE.Mesh(new THREE.SphereGeometry(100, 48, 24), envMat);
    this.envDome.frustumCulled = false;
    this.envScene.add(this.envDome);
    this.envSize = 128;
    this.cubeRT = new THREE.WebGLCubeRenderTarget(this.envSize, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    this.cubeCam = new THREE.CubeCamera(1, 1000, this.cubeRT);
    this.envScene.add(this.cubeCam);
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmremRT = null;
    this._envTimer = 99; this._envSun = new THREE.Vector3(); this._envW = '';
  }

  // Register materials for cascaded shadows (call for every new object tree).
  setupMaterials(root) {
    root.traverse((o) => {
      if (!o.isMesh && !o.isInstancedMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || this._setup.has(m) || !(m.isMeshStandardMaterial || m.isMeshPhongMaterial || m.isMeshLambertMaterial)) continue;
        this._setup.add(m);
        const prev = m.onBeforeCompile;
        this.csm.setupMaterial(m);
        const csmFn = m.onBeforeCompile;
        if (prev && prev !== THREE.Material.prototype.onBeforeCompile) m.onBeforeCompile = (s, r) => { prev.call(m, s, r); csmFn.call(m, s, r); };
        m.needsUpdate = true;
      }
    });
  }

  resize() { this.csm.updateFrustums(); }

  // fills the cloud lighting uniforms (called by Clouds.update)
  fillCloudLighting(u, w) {
    const useSun = this._cloudSun >= this._cloudMoon;
    u.uLightDir.value.copy(useSun ? this.sunDir : this.moonDir);
    const t = useSun ? this._tSunC : this._tMoon, E = useSun ? SUN_E : MOON_E * 1.0;
    const dim = (1 - 0.75 * w.darkness);
    u.uLightRad.value.set(t[0] * E * dim, t[1] * E * dim, t[2] * E * dim);
    const z = this._zen, dk = this._P.deck;
    const ad = 1 - 0.7 * w.darkness;
    u.uAmbTop.value.set(z[0] * ad, z[1] * ad, z[2] * ad);
    u.uAmbBot.value.set(dk[0] * 0.5 + this.seaBounce[0], dk[1] * 0.5 + this.seaBounce[1], dk[2] * 0.5 + this.seaBounce[2]);
  }

  update(dt, hours, weather, camera) {
    const w = weather.state;
    this.time += dt;
    const th = ((hours - 6) / 24) * Math.PI * 2;
    this.sunDir.set(Math.cos(th), Math.sin(th), 0.35).normalize();
    this.moonDir.set(-Math.cos(th), -Math.sin(th) * 0.9 + 0.1, -0.3).normalize();
    const e = this.sunDir.y;
    const camH = THREE.MathUtils.clamp(camera.position.y, 1, 4000);
    const P = this._P; P.camH = camH;

    transmittanceJS(this.sunDir, camH, this._tSun);
    transmittanceJS(this.sunDir, (w.cloudBase + w.cloudTop) * 0.5, this._tSunC);
    transmittanceJS(this.moonDir, camH, this._tMoon);
    const tS = this._tSun, tC = this._tSunC, tM = this._tMoon;
    this.night = 1 - THREE.MathUtils.smoothstep(e, -0.12, 0.03);
    this._cloudSun = SUN_E * lum(tC);
    this._cloudMoon = MOON_E * lum(tM);

    // overcast deck radiance (light diffusing through the cloud layer)
    const dark = Math.pow(1 - w.darkness, 1.6);
    const ctop = Math.max(e + 0.04, 0), mtop = Math.max(this.moonDir.y + 0.04, 0);
    for (let c = 0; c < 3; c++) {
      const tint = [0.94, 0.97, 1.02][c];
      const sunPart = SUN_E * (tC[c] * 0.4 + lum(tC) * 0.6) * Math.pow(ctop, 0.7) * 0.075;
      const moonPart = MOON_E * tM[c] * Math.pow(mtop, 0.7) * 0.075;
      P.deck[c] = (sunPart + moonPart) * dark * tint + P.airglow[c] * 0.5;
      P.moonSky[c] = MOON_E * tM[c] * [0.02, 0.035, 0.07][c] * Math.min(1, mtop * 6);
    }
    P.overcast = THREE.MathUtils.clamp(w.overcast, 0, 1) * 0.96;
    const S = this.shared;
    S.uMoonSky.value.fromArray(P.moonSky);
    S.uDeckRad.value.fromArray(P.deck);
    S.uOvercast.value = P.overcast;

    // bake LUT
    this.lutMat.uniforms.uSun.value.copy(this.sunDir);
    this.lutMat.uniforms.uCamH.value = camH;
    const r = this.renderer, prevRT = r.getRenderTarget();
    r.setRenderTarget(this.lutRT); this.lutQuad.render(r); r.setRenderTarget(prevRT);

    // sky samples for irradiance / fog
    const zen = skyRadianceJS({ x: 0, y: 1, z: 0 }, P, [0, 0, 0]);
    this._zen = zen;
    const camDir = new THREE.Vector3(); camera.getWorldDirection(camDir);
    const ca = Math.atan2(camDir.z, camDir.x);
    const hA = skyRadianceJS({ x: Math.cos(ca) * 0.94, y: 0.34, z: Math.sin(ca) * 0.94 }, P, [0, 0, 0]);
    const hB = skyRadianceJS({ x: -Math.cos(ca) * 0.94, y: 0.34, z: -Math.sin(ca) * 0.94 }, P, [0, 0, 0]);
    const fog = skyRadianceJS({ x: Math.cos(ca), y: 0.015, z: Math.sin(ca) }, P, [0, 0, 0]);
    this.skyIrr.set(
      Math.PI * (zen[0] * 0.4 + (hA[0] + hB[0]) * 0.3),
      Math.PI * (zen[1] * 0.4 + (hA[1] + hB[1]) * 0.3),
      Math.PI * (zen[2] * 0.4 + (hA[2] + hB[2]) * 0.3));
    this.fogColor.setRGB(fog[0], fog[1], fog[2]);
    this.scene.fog.color.copy(this.fogColor);
    this.scene.fog.density = w.fog;

    // direct light at sea level (dimmed by clouds)
    const cloudDim = (1 - THREE.MathUtils.clamp(w.overcast, 0, 1) * 0.93) * (1 - w.darkness * 0.5);
    this.sunIrr.set(tS[0], tS[1], tS[2]).multiplyScalar(SUN_E * cloudDim);
    this.moonIrr.set(tM[0] * 0.75, tM[1] * 0.85, tM[2] * 1.1).multiplyScalar(MOON_E * cloudDim);
    const sunL = lum(this.sunIrr.toArray(this._tmp)), moonL = lum(this.moonIrr.toArray(this._tmp));
    const useSun = sunL >= moonL;
    const L = useSun ? this.sunIrr : this.moonIrr, I = Math.max(useSun ? sunL : moonL, 1e-6);
    const dir = useSun ? this.sunDir : this.moonDir;
    this.csm.lightDirection.copy(dir).negate();
    for (const l of this.csm.lights) { l.color.setRGB(L.x / I, L.y / I, L.z / I); l.intensity = dir.y > -0.02 ? I : 0; }
    camera.updateMatrixWorld();
    this.csm.update();

    this.seaBounce = [this.sunIrr.x * 0.012 + this.skyIrr.x * 0.01, this.sunIrr.y * 0.015 + this.skyIrr.y * 0.012, this.sunIrr.z * 0.017 + this.skyIrr.z * 0.014];

    // auto exposure from estimated scene illuminance
    const Eavg = I * (0.3 + 0.4 * Math.max(dir.y, 0)) + lum(this.skyIrr.toArray(this._tmp));
    const target = THREE.MathUtils.clamp(Math.pow(2.9 / Math.max(Eavg, 1e-4), 0.36), 0.45, 4.6);
    this.exposure += (target - this.exposure) * (1 - Math.exp(-dt * 1.2));

    // legacy scalars (HUD / misc)
    this.ambient = THREE.MathUtils.clamp(Eavg / 2.9, 0, 1);
    this.sunStrength = sunL / SUN_E; this.moonStrength = moonL / MOON_E;

    // flash light
    this.flashLight.intensity = w.flash * 2.2;
    if (w.flash > 0) { this.flashLight.position.copy(w.flashPos); this.flashLight.target.position.copy(camera.position); }

    if (this.dome) {
      const d = this.domeU;
      this.dome.position.copy(camera.position);
      d.uClouds.value = this.clouds.texture;
      d.uSunDisk.value.set(tS[0], tS[1], tS[2]).multiplyScalar(45);
      d.uMoonDisk.value.set(tM[0], tM[1], tM[2]).multiplyScalar(0.9 * Math.min(1, Math.max(this.moonDir.y + 0.03, 0) * 20));
      d.uStarVis.value = THREE.MathUtils.smoothstep(this.night, 0.4, 1) * (1 - THREE.MathUtils.clamp(w.overcast, 0, 1));
      d.uTime.value = this.time; d.uFlash.value = w.flash;
      const sr = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(0.2, 0.75, 0.63).normalize(), (hours / 24) * Math.PI * 2);
      d.uStarRot.value.setFromMatrix4(sr);
      this._updateEnv(dt, w, camera);
    }
  }

  _updateEnv(dt, w, camera) {
    const eu = this.envU;
    const Ein = this.sunIrr.clone().multiplyScalar(Math.max(this.sunDir.y, 0)).add(this.skyIrr);
    eu.uSeaCol.value.set(Ein.x * 0.0015, Ein.y * 0.008, Ein.z * 0.012);
    eu.uFlash.value = 0;
    this._envTimer += dt;
    const key = `${w.clouds.toFixed(2)}|${w.darkness.toFixed(2)}|${w.cloudBase.toFixed(0)}`;
    const moved = this._envSun.angleTo(this.sunDir) > 0.01;
    if (this._envTimer < 1.2 && !moved && key === this._envW) return;
    if (this._envTimer < 0.25) return;
    this._envTimer = 0; this._envW = key; this._envSun.copy(this.sunDir);
    this.cubeCam.position.set(0, 0, 0);
    this.cubeCam.update(this.renderer, this.envScene);
    this.pmremRT = this.pmrem.fromCubemap(this.cubeRT.texture, this.pmremRT);
    this.scene.environment = this.pmremRT.texture;
  }

  get envCube() { return this.cubeRT ? this.cubeRT.texture : null; }
  get envMaxLod() { return Math.log2(this.envSize); }
}
