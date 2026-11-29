import * as THREE from 'three';

// clouds = coverage (0..1), cloudBase/cloudTop in metres, density = extinction multiplier.
export const PRESETS = {
  Sunny:        { clouds: 0.2,  overcast: 0.0,  darkness: 0.0,  rain: 0.0, wind: 4,  waves: 0.6, lightning: 0,   fog: 0.00022, cloudBase: 1500, cloudTop: 2700, density: 0.8 },
  Clouded:      { clouds: 0.72, overcast: 0.55, darkness: 0.1,  rain: 0.0, wind: 7,  waves: 0.9, lightning: 0,   fog: 0.0004,  cloudBase: 1200, cloudTop: 3100, density: 1.0 },
  Mixed:        { clouds: 0.45, overcast: 0.2,  darkness: 0.0,  rain: 0.0, wind: 6,  waves: 0.8, lightning: 0,   fog: 0.0003,  cloudBase: 1400, cloudTop: 3300, density: 0.9 },
  Rainy:        { clouds: 0.9,  overcast: 0.8,  darkness: 0.3,  rain: 0.5, wind: 9,  waves: 1.1, lightning: 0,   fog: 0.0011,  cloudBase: 900,  cloudTop: 3200, density: 1.3 },
  Stormy:       { clouds: 1.0,  overcast: 0.92, darkness: 0.55, rain: 0.8, wind: 16, waves: 1.9, lightning: 0.1, fog: 0.0018,  cloudBase: 700,  cloudTop: 3400, density: 1.6 },
  Thunderstorm: { clouds: 1.0,  overcast: 0.96, darkness: 0.7,  rain: 1.0, wind: 20, waves: 2.2, lightning: 1,   fog: 0.0022,  cloudBase: 600,  cloudTop: 3600, density: 1.9 },
  Hurricane:    { clouds: 1.0,  overcast: 1.0,  darkness: 0.8,  rain: 1.5, wind: 45, waves: 3.3, lightning: 0.5, fog: 0.0045,  cloudBase: 350,  cloudTop: 3000, density: 2.2 },
};
const KEYS = ['clouds', 'overcast', 'darkness', 'rain', 'wind', 'waves', 'lightning', 'fog', 'cloudBase', 'cloudTop', 'density'];

/* ---------------- rain streaks (instanced, camera-facing, velocity-stretched) ---------------- */
const rainVert = /* glsl */`
uniform float uTime;
uniform vec3 uCenter;
uniform vec3 uVel;
uniform vec3 uBox;
uniform float uLen;
attribute vec4 aSeed;
varying vec2 vQ;
varying float vA;
void main() {
  vec3 vel = uVel * (0.85 + 0.3 * aSeed.w);
  vec3 wp = uCenter + (fract((aSeed.xyz * uBox + vel * uTime - uCenter) / uBox) - 0.5) * uBox;
  vec3 axis = vel * uLen;
  vec3 toCam = cameraPosition - wp;
  float dist = length(toCam);
  vec3 side = normalize(cross(axis, toCam));
  float width = max(0.0045, dist * 0.0011);
  vec3 p = wp + axis * (position.y - 0.5) + side * position.x * width;
  vQ = position.xy;
  vA = smoothstep(0.5, 2.5, dist) * (1.0 - smoothstep(uBox.x * 0.3, uBox.x * 0.5, dist)) * min(1.0, 0.007 / width);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const rainFrag = /* glsl */`
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vQ;
varying float vA;
void main() {
  float a = (1.0 - vQ.x * vQ.x) * smoothstep(0.0, 0.25, vQ.y) * (1.0 - smoothstep(0.75, 1.0, vQ.y));
  gl_FragColor = vec4(uColor * uOpacity * a * vA, uOpacity * a * vA);
}`;

/* ---------------- distant rain sheets ---------------- */
const sheetVert = /* glsl */`
uniform vec2 uShear;
varying vec2 vUv;
varying vec3 vW;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  w.xz += uShear * uv.y;
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const sheetFrag = /* glsl */`
uniform float uTime;
uniform float uAmount;
uniform float uFreq;
uniform vec3 uColor;
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float pnoise(vec2 p, float per) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = h21(vec2(mod(i.x, per), i.y)), b = h21(vec2(mod(i.x + 1.0, per), i.y));
  float c = h21(vec2(mod(i.x, per), i.y + 1.0)), d = h21(vec2(mod(i.x + 1.0, per), i.y + 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
varying vec2 vUv;
varying vec3 vW;
void main() {
  float streak = pnoise(vec2(vUv.x * uFreq, vUv.y * 5.0 + uTime * 2.2), uFreq);
  float bands = pnoise(vec2(vUv.x * 14.0 + uTime * 0.04, uTime * 0.07), 14.0);
  float a = uAmount * (0.15 + 0.6 * bands * bands) * (0.55 + 0.45 * streak);
  a *= smoothstep(0.0, 0.05, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
  gl_FragColor = vec4(uColor * a, a);
}`;

/* ---------------- spray / spindrift blown off crests ---------------- */
const sprayVert = /* glsl */`
uniform float uOceanTime;
uniform float uAmt;
uniform float uWind;
uniform float uAmpSum;
uniform vec2 uWindDir;
uniform vec3 uCenter;
uniform vec4 uWaves[8];
attribute vec4 aSeed;
varying vec2 vUv;
varying float vA;
void main() {
  float life = 2.0 + aSeed.w * 1.6;
  float tt = uOceanTime + aSeed.w * 37.0;
  float cyc = floor(tt / life);
  float age = fract(tt / life);
  vec2 jit = fract(sin(vec2(cyc * 12.9898 + aSeed.x * 78.233, cyc * 39.346 + aSeed.y * 11.135)) * 43758.5453);
  vec2 box = vec2(150.0);
  vec2 base = (aSeed.xy + jit) * box;
  vec2 sp = uCenter.xz + (fract((base - uCenter.xz) / box) - 0.5) * box;
  float t0 = uOceanTime - age * life;
  vec3 d = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    vec4 w = uWaves[i];
    float c = sqrt(9.8 / w.z);
    float f = w.z * (dot(w.xy, sp) - c * t0);
    d.x += 0.7 * w.w * w.x * cos(f);
    d.z += 0.7 * w.w * w.y * cos(f);
    d.y += w.w * sin(f);
  }
  float crest = smoothstep(0.42, 0.75, d.y / max(uAmpSum, 0.01));
  float ta = age * life;
  vec3 wp = vec3(sp.x + d.x, d.y, sp.y + d.z);
  wp.xz += uWindDir * uWind * 0.5 * ta;
  wp.y += (1.0 + uWind * 0.03) * ta - 0.45 * ta * ta;
  float size = (0.5 + aSeed.z * 1.1) * (1.0 + ta * 1.4) * (0.6 + uWind * 0.02);
  vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  wp += (camR * position.x + camU * position.y) * size;
  vUv = position.xy;
  vA = crest * uAmt * (1.0 - age) * smoothstep(0.0, 0.08, age) * (1.0 - smoothstep(55.0, 75.0, length(wp.xz - uCenter.xz)));
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;
const sprayFrag = /* glsl */`
uniform vec3 uColor;
varying vec2 vUv;
varying float vA;
void main() {
  float a = exp(-dot(vUv, vUv) * 3.0) * vA * 0.32;
  gl_FragColor = vec4(uColor * a, a);
}`;

/* ---------------- lightning bolt ribbons ---------------- */
const boltVert = /* glsl */`
attribute vec3 aB;
attribute vec2 aC;
attribute float aW;
varying float vS;
void main() {
  vec3 P = mix(position, aB, aC.x);
  vec3 side = normalize(cross(aB - position, cameraPosition - P));
  P += side * aC.y * aW;
  vS = aC.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.0);
}`;
const boltFrag = /* glsl */`
uniform vec3 uColor;
varying float vS;
void main() {
  float c = 1.0 - abs(vS);
  gl_FragColor = vec4(uColor * c * c, 1.0);
}`;

function quadInstanced(count, seedFn) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const s = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) seedFn(s, i * 4);
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(s, 4));
  g.instanceCount = count;
  return g;
}

export class Weather {
  constructor(scene) {
    this.scene = scene;
    this.name = 'Sunny';
    this.target = { ...PRESETS.Sunny };
    this.state = { ...PRESETS.Sunny, flash: 0, windAngle: 0.6, flashPos: new THREE.Vector3(0, 1500, 0) };
    this.waveOverride = 1;
    this.windOverride = null;
    this.transition = 0.25;
    this.waveScale = 1;
    this._lightTimer = 5;
    this._flashT = 0; this._flashDur = 0.4; this._pulses = [];
    this.light = { sky: new THREE.Vector3(0.3, 0.3, 0.3), sun: new THREE.Vector3(), sunDir: new THREE.Vector3(0, 1, 0), fog: new THREE.Color() };
    const blend = { transparent: true, depthWrite: false, premultipliedAlpha: true, fog: false };

    // rain
    this.rainCount = 26000;
    const rg = quadInstanced(this.rainCount, (s, k) => { s[k] = Math.random(); s[k + 1] = Math.random(); s[k + 2] = Math.random(); s[k + 3] = Math.random(); });
    rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.rainU = {
      uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uVel: { value: new THREE.Vector3(0, -9, 0) },
      uBox: { value: new THREE.Vector3(56, 34, 56) }, uLen: { value: 0.05 }, uColor: { value: new THREE.Color() }, uOpacity: { value: 0 },
    };
    this.rain = new THREE.Mesh(rg, new THREE.ShaderMaterial({ vertexShader: rainVert, fragmentShader: rainFrag, uniforms: this.rainU, ...blend }));
    this.rain.frustumCulled = false; this.rain.renderOrder = 20;
    scene.add(this.rain);

    // distant rain sheets (two shells)
    this.sheets = [];
    for (const [r, freq] of [[95, 260], [260, 140]]) {
      const geo = new THREE.CylinderGeometry(r, r, 320, 64, 1, true);
      geo.translate(0, 160, 0);
      const u = { uTime: { value: 0 }, uAmount: { value: 0 }, uFreq: { value: freq }, uColor: { value: new THREE.Color() }, uShear: { value: new THREE.Vector2() } };
      const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: sheetVert, fragmentShader: sheetFrag, uniforms: u, side: THREE.BackSide, ...blend }));
      m.frustumCulled = false; m.renderOrder = 15;
      m.userData.u = u;
      scene.add(m); this.sheets.push(m);
    }

    // spray
    this.sprayCount = 3500;
    const sg = quadInstanced(this.sprayCount, (s, k) => { s[k] = Math.random(); s[k + 1] = Math.random(); s[k + 2] = Math.random(); s[k + 3] = Math.random(); });
    sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.sprayU = {
      uOceanTime: { value: 0 }, uAmt: { value: 0 }, uWind: { value: 0 }, uAmpSum: { value: 1 }, uWindDir: { value: new THREE.Vector2(1, 0) },
      uCenter: { value: new THREE.Vector3() }, uWaves: { value: [] }, uColor: { value: new THREE.Color() },
    };
    this.spray = new THREE.Mesh(sg, new THREE.ShaderMaterial({ vertexShader: sprayVert, fragmentShader: sprayFrag, uniforms: this.sprayU, ...blend }));
    this.spray.frustumCulled = false; this.spray.renderOrder = 18; this.spray.visible = false;
    scene.add(this.spray);

    // lightning bolt
    this.boltU = { uColor: { value: new THREE.Color() } };
    this.bolt = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
      vertexShader: boltVert, fragmentShader: boltFrag, uniforms: this.boltU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }));
    this.bolt.visible = false; this.bolt.frustumCulled = false; this.bolt.renderOrder = 25;
    scene.add(this.bolt);
  }

  get meshes() { return [this.rain, this.spray, ...this.sheets]; }

  set(name, instant = false) {
    if (!PRESETS[name]) return;
    this.name = name;
    this.target = { ...PRESETS[name] };
    if (instant) KEYS.forEach((k) => (this.state[k] = this.target[k]));
  }

  _buildBolt(top) {
    const segs = [];
    const branch = (a, b, w, depth) => {
      let pts = [a, b];
      for (let it = 0; it < 7; it++) {
        const np = [pts[0]];
        for (let i = 1; i < pts.length; i++) {
          const p0 = pts[i - 1], p1 = pts[i], len = p0.distanceTo(p1);
          const mid = p0.clone().lerp(p1, 0.5).add(new THREE.Vector3((Math.random() - 0.5) * len * 0.45, (Math.random() - 0.5) * len * 0.15, (Math.random() - 0.5) * len * 0.45));
          np.push(mid, p1);
        }
        pts = np;
      }
      for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1], pts[i], w]);
      if (depth > 0) {
        const nb = 2 + Math.floor(Math.random() * 3);
        for (let k = 0; k < nb; k++) {
          const s = pts[Math.floor(Math.random() * pts.length * 0.7)];
          const l = a.distanceTo(b) * (0.15 + Math.random() * 0.3);
          const e = s.clone().add(new THREE.Vector3((Math.random() - 0.5) * l, -l * (0.6 + Math.random() * 0.4), (Math.random() - 0.5) * l));
          e.y = Math.max(e.y, 0);
          branch(s, e, w * 0.45, depth - 1);
        }
      }
    };
    const ground = top.clone(); ground.y = 0; ground.x += (Math.random() - 0.5) * 200; ground.z += (Math.random() - 0.5) * 200;
    branch(top, ground, 3.2, 2);
    const n = segs.length, A = new Float32Array(n * 12), B = new Float32Array(n * 12), C = new Float32Array(n * 8), W = new Float32Array(n * 4), I = [];
    segs.forEach(([a, b, w], i) => {
      for (let v = 0; v < 4; v++) {
        A.set([a.x, a.y, a.z], (i * 4 + v) * 3); B.set([b.x, b.y, b.z], (i * 4 + v) * 3);
        W[i * 4 + v] = w;
      }
      C.set([0, -1, 0, 1, 1, 1, 1, -1], i * 8);
      const o = i * 4; I.push(o, o + 1, o + 2, o, o + 2, o + 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(A, 3));
    g.setAttribute('aB', new THREE.BufferAttribute(B, 3));
    g.setAttribute('aC', new THREE.BufferAttribute(C, 2));
    g.setAttribute('aW', new THREE.BufferAttribute(W, 1));
    g.setIndex(I);
    this.bolt.geometry.dispose();
    this.bolt.geometry = g;
  }

  _strike(center) {
    const s = this.state;
    const a = Math.random() * Math.PI * 2, r = 300 + Math.random() * 1600;
    const x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r;
    const withBolt = Math.random() < 0.55;
    s.flashPos.set(x, s.cloudBase + 200 + Math.random() * 600, z);
    if (withBolt) {
      this._buildBolt(new THREE.Vector3(x, s.cloudBase + 80, z));
      this.bolt.visible = true;
      this._boltDist = r;
    }
    this._flashDur = 0.35 + Math.random() * 0.35;
    this._flashT = this._flashDur;
    this._pulses = Array.from({ length: 2 + Math.floor(Math.random() * 3) }, () => Math.random());
  }

  update(dt, camera, ocean) {
    const s = this.state, t = this.target;
    const k = 1 - Math.exp(-dt * this.transition);
    KEYS.forEach((key) => (s[key] += (t[key] - s[key]) * k));
    if (this.windOverride !== null) s.wind += (this.windOverride - s.wind) * k * 4;
    this.waveScale = s.waves * this.waveOverride * (0.85 + s.wind / 90);
    const L = this.light;

    // lightning
    this._lightTimer -= dt;
    if (s.lightning > 0.05 && this._lightTimer <= 0) {
      this._strike(camera.position);
      this._lightTimer = (1.5 + Math.random() * 9) / s.lightning;
    }
    if (this._flashT > 0) {
      this._flashT -= dt;
      const ph = 1 - Math.max(this._flashT, 0) / this._flashDur;
      let f = 0;
      this._pulses.forEach((p, i) => { const c = (i + p * 0.5) / (this._pulses.length + 0.5); f = Math.max(f, Math.exp(-Math.pow((ph - c) * 14, 2))); });
      s.flash = f * Math.min(1, s.lightning + 0.4);
      const fogAtt = Math.exp(-Math.pow((this._boltDist || 500) * s.fog * 0.7, 2));
      this.boltU.uColor.value.setRGB(0.85, 0.9, 1.0).multiplyScalar(90 * (0.3 + f) * fogAtt);
      if (this._flashT <= 0) { this.bolt.visible = false; s.flash = 0; }
    } else s.flash = 0;

    // rain
    const ru = this.rainU, wx = Math.cos(s.windAngle), wz = Math.sin(s.windAngle);
    ru.uTime.value += dt;
    ru.uCenter.value.copy(camera.position);
    const horiz = s.wind * 0.85;
    ru.uVel.value.set(wx * horiz, -(8.5 + s.wind * 0.08), wz * horiz);
    ru.uColor.value.setRGB(L.sky.x, L.sky.y, L.sky.z).multiplyScalar(0.55 / Math.PI).addScalar(s.flash * 0.6);
    ru.uOpacity.value = Math.min(s.rain, 1) * 0.55;
    this.rain.visible = s.rain > 0.02;
    this.rain.geometry.instanceCount = Math.floor(Math.min(s.rain / 1.5, 1) * this.rainCount);

    for (const m of this.sheets) {
      const u = m.userData.u;
      m.position.set(camera.position.x, 0, camera.position.z);
      u.uTime.value += dt;
      u.uAmount.value = THREE.MathUtils.clamp((s.rain - 0.1) * 0.5, 0, 0.55);
      u.uColor.value.copy(L.fog).multiplyScalar(1.15).addScalar(s.flash * 0.3);
      u.uShear.value.set(wx, wz).multiplyScalar(s.wind * 4.5);
      m.visible = s.rain > 0.12;
    }

    // spray / spindrift
    const amt = THREE.MathUtils.smoothstep(s.wind, 11, 30);
    this.spray.visible = amt > 0.01 && !!ocean;
    if (ocean && this.spray.visible) {
      const su = this.sprayU;
      su.uOceanTime.value = ocean.time; su.uAmt.value = amt; su.uWind.value = s.wind; su.uAmpSum.value = ocean.ampSum;
      su.uWindDir.value.set(wx, wz); su.uCenter.value.copy(camera.position); su.uWaves.value = ocean.waves;
      const sunD = Math.max(L.sunDir.y, 0);
      su.uColor.value.setRGB(L.sun.x * sunD + L.sky.x, L.sun.y * sunD + L.sky.y, L.sun.z * sunD + L.sky.z).multiplyScalar(0.8 / Math.PI).addScalar(s.flash * 0.5);
    }
  }
}
