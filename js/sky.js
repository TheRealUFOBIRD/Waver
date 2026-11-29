import * as THREE from 'three';

const vert = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;

const frag = /* glsl */`
uniform vec3 uZenith, uHorizon, uSunDir, uMoonDir, uSunCol, uCloudLit, uCloudDark;
uniform float uTime, uCoverage, uNight, uFlash, uCloudSpeed, uSunVis;
uniform vec2 uWind;
varying vec3 vDir;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float hash3(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), u.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), u.x), u.y);
}
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 6; i++){ v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; } return v; }
void main() {
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  vec3 col = mix(uHorizon, uZenith, pow(h, 0.5));
  if (d.y < 0.0) col = uHorizon * (1.0 + d.y * 0.3);

  // sun
  float sd = max(dot(d, uSunDir), 0.0);
  col += uSunCol * (pow(sd, 6.0) * 0.25 + pow(sd, 64.0) * 0.4) * uSunVis;
  col += uSunCol * smoothstep(0.9993, 0.9997, sd) * 8.0 * uSunVis;
  // moon
  float md = max(dot(d, uMoonDir), 0.0);
  col += vec3(0.75, 0.8, 0.95) * (smoothstep(0.9990, 0.9994, md) * 2.0 + pow(md, 40.0) * 0.08) * uNight;
  // stars
  vec3 sp = floor(d * 380.0);
  float st = hash3(sp);
  float tw = 0.6 + 0.4 * sin(uTime * 3.0 + st * 80.0);
  col += vec3(step(0.9975, st) * tw * uNight * smoothstep(0.0, 0.25, d.y) * (1.0 - uCoverage));

  // clouds (projected plane)
  if (d.y > 0.0) {
    vec2 uv = d.xz / (d.y + 0.12) * 1.6 + uWind * uTime * uCloudSpeed;
    float n = fbm(uv);
    float n2 = fbm(uv * 2.5 + 4.0);
    float cov = uCoverage;
    float c = smoothstep(1.0 - cov - 0.05, 1.0 - cov + 0.35, n * 0.8 + n2 * 0.3);
    float shade = clamp((n2 - 0.3) * 1.5, 0.0, 1.0);
    vec3 cc = mix(uCloudLit, uCloudDark, shade * 0.7 + cov * 0.3);
    cc += uSunCol * pow(sd, 8.0) * 0.4 * uSunVis * (1.0 - shade);
    float fade = smoothstep(0.0, 0.18, d.y);
    col = mix(col, cc, c * fade * 0.95);
  }
  col += vec3(0.6, 0.65, 0.9) * uFlash * 0.9;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const C = (h) => new THREE.Color(h);
// Palette keyed by sun elevation (sin of altitude).
const KEYS = [
  { e: -0.30, zen: C(0x03060d), hor: C(0x0a121c), sun: C(0x000000), light: 0.0 },
  { e: -0.10, zen: C(0x0c1428), hor: C(0x2a2a40), sun: C(0x3a2030), light: 0.0 },
  { e: 0.00, zen: C(0x2a3d66), hor: C(0xc57a5a), sun: C(0xff7a40), light: 0.25 },
  { e: 0.10, zen: C(0x3a5f8e), hor: C(0xe0a880), sun: C(0xffb070), light: 0.7 },
  { e: 0.35, zen: C(0x3a72aa), hor: C(0xa8c2cf), sun: C(0xfff0d8), light: 1.0 },
  { e: 1.00, zen: C(0x2f68a8), hor: C(0x9fbccb), sun: C(0xfff6e8), light: 1.1 },
];

function samplePalette(e, out) {
  let i = 0;
  while (i < KEYS.length - 2 && e > KEYS[i + 1].e) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const t = THREE.MathUtils.clamp((e - a.e) / (b.e - a.e), 0, 1);
  out.zen.copy(a.zen).lerp(b.zen, t);
  out.hor.copy(a.hor).lerp(b.hor, t);
  out.sun.copy(a.sun).lerp(b.sun, t);
  out.light = THREE.MathUtils.lerp(a.light, b.light, t);
  return out;
}

export class Sky {
  constructor(scene) {
    this.scene = scene;
    this.uniforms = {
      uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3() }, uMoonDir: { value: new THREE.Vector3() },
      uSunCol: { value: new THREE.Color() }, uCloudLit: { value: new THREE.Color() }, uCloudDark: { value: new THREE.Color() },
      uTime: { value: 0 }, uCoverage: { value: 0.2 }, uNight: { value: 0 }, uFlash: { value: 0 },
      uCloudSpeed: { value: 0.004 }, uSunVis: { value: 1 }, uWind: { value: new THREE.Vector2(1, 0) },
    };
    const mat = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, uniforms: this.uniforms, side: THREE.BackSide, depthWrite: false, fog: false });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(4500, 48, 24), mat);
    this.dome.renderOrder = -1;
    this.dome.frustumCulled = false;
    scene.add(this.dome);

    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -70; sc.right = sc.top = 70; sc.near = 1; sc.far = 400;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.05;
    scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x223030, 0.6);
    scene.add(this.hemi);
    this.flashLight = new THREE.DirectionalLight(0xc8d0ff, 0);
    this.flashLight.position.set(100, 300, -50);
    scene.add(this.flashLight);

    this.pal = { zen: new THREE.Color(), hor: new THREE.Color(), sun: new THREE.Color(), light: 0 };
    this.sunDir = new THREE.Vector3();
    this.moonDir = new THREE.Vector3();
    this.fogColor = new THREE.Color();
    scene.fog = new THREE.FogExp2(0x000000, 0.0015);
  }

  // hours 0..24, w = current weather state, focus = point to center shadows on
  update(dt, hours, w, focus, camera) {
    const u = this.uniforms;
    u.uTime.value += dt;
    const th = ((hours - 6) / 24) * Math.PI * 2;
    this.sunDir.set(Math.cos(th), Math.sin(th), 0.35).normalize();
    this.moonDir.set(-Math.cos(th), -Math.sin(th) * 0.9 + 0.1, -0.3).normalize();
    const e = this.sunDir.y;
    const p = samplePalette(e, this.pal);
    const night = THREE.MathUtils.smoothstep(-e, -0.02, 0.2);
    this.night = night;

    // weather greys out the sky
    const oc = w.overcast;
    const grey = new THREE.Color(0x7d878d).multiplyScalar(0.15 + 0.85 * Math.max(p.light, 0.05));
    const darkGrey = grey.clone().multiplyScalar(1 - w.darkness);
    u.uZenith.value.copy(p.zen).lerp(darkGrey, oc * 0.9);
    u.uHorizon.value.copy(p.hor).lerp(darkGrey.clone().multiplyScalar(1.15), oc * 0.85);
    u.uSunCol.value.copy(p.sun);
    u.uSunDir.value.copy(this.sunDir);
    u.uMoonDir.value.copy(this.moonDir);
    u.uSunVis.value = 1 - oc * 0.9;
    u.uNight.value = night;
    u.uCoverage.value = w.clouds;
    u.uFlash.value = w.flash;
    u.uWind.value.set(Math.cos(w.windAngle), Math.sin(w.windAngle));
    u.uCloudSpeed.value = 0.002 + w.wind * 0.0004;
    const dayB = Math.max(p.light, 0.03);
    u.uCloudLit.value.copy(p.hor).lerp(new THREE.Color(0xf0f0ee), 0.5).multiplyScalar(dayB * (1 - w.darkness * 0.7) + 0.02);
    u.uCloudDark.value.copy(u.uCloudLit.value).multiplyScalar(0.45);

    // lights
    const sunUp = e > -0.05;
    const dir = sunUp ? this.sunDir : this.moonDir;
    this.sun.position.copy(focus).addScaledVector(dir, 200);
    this.sun.target.position.copy(focus);
    if (sunUp) {
      this.sun.color.copy(p.sun);
      this.sun.intensity = 2.6 * Math.max(p.light, 0) * (1 - oc * 0.8);
    } else {
      this.sun.color.set(0x8090c0);
      this.sun.intensity = 0.25 * night * (1 - oc * 0.85);
    }
    this.hemi.color.copy(u.uZenith.value).lerp(new THREE.Color(0xffffff), 0.3);
    this.hemi.groundColor.set(0x1a2224);
    this.hemi.intensity = 0.35 + dayB * 0.9 * (1 - w.darkness * 0.5);
    if (night > 0.5) this.hemi.intensity = Math.max(this.hemi.intensity, 0.25);
    this.flashLight.intensity = w.flash * 3;

    this.fogColor.copy(u.uHorizon.value).multiplyScalar(0.92);
    this.scene.fog.color.copy(this.fogColor);
    this.scene.fog.density = w.fog;
    this.dome.position.copy(camera.position);

    // brightness scalar for water / custom shaders
    this.ambient = (0.08 + 0.92 * Math.min(dayB, 1)) * (1 - oc * 0.55) * (1 - w.darkness * 0.4) + night * 0.04;
    this.sunStrength = sunUp ? Math.max(p.light, 0) * (1 - oc * 0.95) : 0;
    this.moonStrength = night * (1 - oc * 0.9);
  }
}
