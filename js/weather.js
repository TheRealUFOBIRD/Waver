import * as THREE from 'three';

export const PRESETS = {
  Sunny:        { clouds: 0.15, overcast: 0.0,  darkness: 0.0,  rain: 0.0, wind: 4,  waves: 0.6, lightning: 0,   fog: 0.0010 },
  Clouded:      { clouds: 0.85, overcast: 0.6,  darkness: 0.1,  rain: 0.0, wind: 7,  waves: 0.9, lightning: 0,   fog: 0.0016 },
  Mixed:        { clouds: 0.5,  overcast: 0.25, darkness: 0.0,  rain: 0.0, wind: 6,  waves: 0.8, lightning: 0,   fog: 0.0013 },
  Rainy:        { clouds: 0.95, overcast: 0.8,  darkness: 0.25, rain: 0.5, wind: 9,  waves: 1.1, lightning: 0,   fog: 0.0028 },
  Stormy:       { clouds: 1.0,  overcast: 0.9,  darkness: 0.45, rain: 0.8, wind: 16, waves: 1.9, lightning: 0.1, fog: 0.0036 },
  Thunderstorm: { clouds: 1.0,  overcast: 0.95, darkness: 0.6,  rain: 1.0, wind: 20, waves: 2.2, lightning: 1,   fog: 0.0040 },
  Hurricane:    { clouds: 1.0,  overcast: 1.0,  darkness: 0.7,  rain: 1.5, wind: 45, waves: 3.3, lightning: 0.5, fog: 0.0065 },
};
const KEYS = ['clouds', 'overcast', 'darkness', 'rain', 'wind', 'waves', 'lightning', 'fog'];

const rainVert = /* glsl */`
uniform float uTime, uSpeed; uniform vec3 uCenter; uniform vec2 uSlant;
attribute float aEnd;
varying float vA;
void main() {
  vec3 p = position;
  float fall = uTime * uSpeed;
  vec3 w;
  w.y = uCenter.y + mod(p.y - fall, 60.0) - 25.0;
  vec2 drift = uSlant * uTime * 0.8;
  w.x = uCenter.x + mod(p.x + drift.x - uCenter.x, 80.0) - 40.0;
  w.z = uCenter.z + mod(p.z + drift.y - uCenter.z, 80.0) - 40.0;
  w.xz -= aEnd * uSlant * 0.06;
  w.y += aEnd * 1.4;
  vA = 1.0 - aEnd * 0.7;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;
const rainFrag = /* glsl */`
uniform float uOpacity; uniform vec3 uColor; varying float vA;
void main(){ gl_FragColor = vec4(uColor, uOpacity * vA); }`;

export class Weather {
  constructor(scene) {
    this.scene = scene;
    this.name = 'Sunny';
    this.target = { ...PRESETS.Sunny };
    this.state = { ...PRESETS.Sunny, flash: 0, windAngle: 0.6 };
    this.waveOverride = 1;
    this.windOverride = null;
    this.transition = 0.25;
    this._lightTimer = 5;
    this._flashT = 0;

    // rain: line segments around camera
    const COUNT = 9000;
    const pos = new Float32Array(COUNT * 6), end = new Float32Array(COUNT * 2);
    for (let i = 0; i < COUNT; i++) {
      const x = Math.random() * 80 - 40, y = Math.random() * 60, z = Math.random() * 80 - 40;
      pos.set([x, y, z, x, y, z], i * 6);
      end[i * 2] = 0; end[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
    this.rainU = {
      uTime: { value: 0 }, uSpeed: { value: 28 }, uCenter: { value: new THREE.Vector3() },
      uSlant: { value: new THREE.Vector2() }, uOpacity: { value: 0 }, uColor: { value: new THREE.Color(0xaab4bf) },
    };
    this.rain = new THREE.LineSegments(g, new THREE.ShaderMaterial({
      vertexShader: rainVert, fragmentShader: rainFrag, uniforms: this.rainU, transparent: true, depthWrite: false,
    }));
    this.rain.frustumCulled = false;
    this.rainCount = COUNT;
    scene.add(this.rain);

    // lightning bolt
    this.bolt = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xe8ecff, transparent: true, fog: false }));
    this.bolt.visible = false;
    this.bolt.frustumCulled = false;
    scene.add(this.bolt);
  }

  set(name, instant = false) {
    if (!PRESETS[name]) return;
    this.name = name;
    this.target = { ...PRESETS[name] };
    if (instant) KEYS.forEach((k) => (this.state[k] = this.target[k]));
  }

  _strike(center) {
    const a = Math.random() * Math.PI * 2, r = 250 + Math.random() * 700;
    let x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r, y = 420;
    const pts = [new THREE.Vector3(x, y, z)];
    while (y > 0) {
      y -= 15 + Math.random() * 25; x += (Math.random() - 0.5) * 40; z += (Math.random() - 0.5) * 40;
      pts.push(new THREE.Vector3(x, Math.max(y, 0), z));
    }
    this.bolt.geometry.dispose();
    this.bolt.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    this.bolt.visible = true;
    this._flashT = 0.35;
  }

  update(dt, camera) {
    const s = this.state, t = this.target;
    const k = 1 - Math.exp(-dt * this.transition);
    KEYS.forEach((key) => (s[key] += (t[key] - s[key]) * k));
    if (this.windOverride !== null) s.wind += (this.windOverride - s.wind) * k * 4;
    this.waveScale = s.waves * this.waveOverride * (0.85 + s.wind / 90);

    // lightning
    this._lightTimer -= dt;
    if (s.lightning > 0.05 && this._lightTimer <= 0) {
      this._strike(camera.position);
      this._lightTimer = (2 + Math.random() * 10) / s.lightning;
    }
    if (this._flashT > 0) {
      this._flashT -= dt;
      const f = Math.max(this._flashT, 0) / 0.35;
      s.flash = f * (0.6 + 0.4 * Math.sin(this._flashT * 90)) * Math.min(1, s.lightning + 0.4);
      this.bolt.material.opacity = f;
      if (this._flashT <= 0) this.bolt.visible = false;
    } else s.flash = 0;

    // rain
    const ru = this.rainU;
    ru.uTime.value += dt;
    ru.uCenter.value.copy(camera.position);
    ru.uSlant.value.set(Math.cos(s.windAngle), Math.sin(s.windAngle)).multiplyScalar(s.wind);
    ru.uSpeed.value = 28 + s.wind * 0.3;
    ru.uOpacity.value = Math.min(s.rain, 1) * 0.45;
    this.rain.visible = s.rain > 0.02;
    this.rain.geometry.setDrawRange(0, Math.floor(Math.min(s.rain / 1.5, 1) * this.rainCount) * 2);
  }
}
