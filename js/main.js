import * as THREE from 'three';
import { Ocean } from './ocean.js';
import { Sky } from './sky.js';
import { Weather, PRESETS } from './weather.js';
import { GameTime } from './time.js';
import { Boat, Floater } from './boat.js';
import { islandHeight, createIsland, createPort, createBoatModel, createSpawnable } from './models.js';
import { UI } from './ui.js';

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.3, 10000);
camera.position.set(0, 60, 500);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const time = new GameTime(7);
const weather = new Weather(scene);
const sky = new Sky(scene);
let ocean, boat, port, island;
const floaters = [], statics = [];
let mode = 'loading', freeCam = false, headlightOn = false;

const SPAWN = { port: [10, 150, Math.PI], north: [0, -300, Math.PI], sea: [420, 380, 0.8] };

// ---------- camera control ----------
const cam = { yaw: Math.PI, pitch: 0.28, dist: 22, target: new THREE.Vector3(), menuAngle: 0 };
const fly = { pos: new THREE.Vector3(), yaw: 0, pitch: -0.2 };
const keys = {};
let dragging = false, lastX = 0, lastY = 0;
canvas.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
addEventListener('pointerup', () => (dragging = false));
addEventListener('pointermove', (e) => {
  if (!dragging || mode !== 'play') return;
  const dx = (e.clientX - lastX) * 0.005, dy = (e.clientY - lastY) * 0.005;
  lastX = e.clientX; lastY = e.clientY;
  if (freeCam) { fly.yaw -= dx; fly.pitch = THREE.MathUtils.clamp(fly.pitch - dy, -1.5, 1.5); }
  else { cam.yaw -= dx; cam.pitch = THREE.MathUtils.clamp(cam.pitch + dy, -0.1, 1.4); }
});
canvas.addEventListener('wheel', (e) => { cam.dist = THREE.MathUtils.clamp(cam.dist * (1 + Math.sign(e.deltaY) * 0.1), 7, 120); }, { passive: true });

function setKey(e, down) {
  keys[e.code] = down;
  if (!boat) return;
  const i = boat.input;
  i.fwd = keys.KeyW || keys.ArrowUp; i.back = keys.KeyS || keys.ArrowDown;
  i.left = keys.KeyA || keys.ArrowLeft; i.right = keys.KeyD || keys.ArrowRight;
}
addEventListener('keydown', (e) => {
  if (e.key === '#' || e.code === 'Backslash' && e.key === '#') { if (mode === 'play') UI.toggleAdmin(); e.preventDefault(); return; }
  if (e.code === 'Escape') {
    if (UI.isAdminOpen()) UI.toggleAdmin();
    else if (mode === 'play') { mode = 'menu'; UI.hideHUD(); UI.showMenu(); }
    return;
  }
  if (e.code === 'KeyL' && mode === 'play') { headlightOn = !headlightOn; UI.toast(headlightOn ? 'Headlight on' : 'Headlight off'); }
  setKey(e, true);
});
addEventListener('keyup', (e) => setKey(e, false));
addEventListener('blur', () => { for (const k in keys) keys[k] = false; if (boat) Object.keys(boat.input).forEach((k) => (boat.input[k] = false)); });

// ---------- admin actions ----------
function spawn(type) {
  if (!boat) return;
  const obj = createSpawnable(type);
  const fx = -Math.sin(boat.yaw), fz = -Math.cos(boat.yaw);
  const x = boat.pos.x + fx * 25, z = boat.pos.z + fz * 25;
  scene.add(obj);
  if (obj.userData.floats) floaters.push(new Floater(obj, ocean, x, z));
  else {
    obj.position.set(x, type === 'wreck' ? -0.9 : -2, z);
    obj.rotation.y = Math.random() * 6;
    statics.push({ obj, x, z, r: obj.userData.size || 4 });
  }
  UI.toast(`Spawned ${type}`);
}
function teleport(where) {
  const s = SPAWN[where]; if (!s || !boat) return;
  if (freeCam) toggleFreeCam();
  boat.place(s[0], s[1], s[2]);
  cam.yaw = s[2]; cam.target.copy(boat.pos);
  UI.toast(`Teleported: ${where}`);
}
function toggleFreeCam() {
  freeCam = !freeCam;
  if (freeCam) {
    fly.pos.copy(camera.position);
    const d = new THREE.Vector3(); camera.getWorldDirection(d);
    fly.yaw = Math.atan2(-d.x, -d.z); fly.pitch = Math.asin(d.y);
  }
  if (boat) boat.enabled = !freeCam;
  UI.toast(freeCam ? 'Free cam: WASD, Q/E, Shift' : 'Free cam off');
}

// ---------- boot ----------
const tick = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
async function boot() {
  UI.init({
    weathers: Object.keys(PRESETS),
    onPlay() {
      mode = 'play'; UI.hideMenu(); UI.showHUD();
      cam.target.copy(boat.pos); cam.yaw = boat.yaw;
    },
    onAdmin: {
      setWeather: (n) => { weather.set(n); weather.transition = 0.5; UI.toast(`Weather → ${n}`); },
      setTime: (h) => time.setHours(h),
      setTimeSpeed: (m) => { time.speed = m; },
      spawn, teleport, toggleFreeCam,
      setWaveScale: (v) => { weather.waveOverride = v; },
      setWind: (v) => { weather.windOverride = v; },
    },
  });
  UI.setLoading(0.1, 'Shaping the island…'); await tick();
  island = createIsland(); scene.add(island);
  UI.setLoading(0.45, 'Building the harbour…'); await tick();
  port = createPort(); scene.add(port.group);
  UI.setLoading(0.65, 'Filling the ocean…'); await tick();
  ocean = new Ocean(scene, islandHeight);
  UI.setLoading(0.85, 'Rigging the boat…'); await tick();
  const model = createBoatModel(); scene.add(model);
  boat = new Boat(model, ocean, islandHeight);
  boat.place(...SPAWN.port);
  const hl = model.userData.headlight; if (hl) { hl.decay = 1; hl.distance = 120; hl.angle = 0.45; hl.penumbra = 0.5; }
  UI.setLoading(1, 'Ready'); await tick();
  renderer.compile(scene, camera);
  UI.hideLoading(); UI.showMenu();
  mode = 'menu';
}

// ---------- loop ----------
const clock = new THREE.Clock();
const tmpV = new THREE.Vector3();
let lighthouse = null;
function nightLights(n) {
  if (port) {
    port.lights.forEach((l) => { l.intensity = n * 30; l.decay = 1.6; });
    (port.group.userData.lampMaterials || []).forEach((m) => (m.emissiveIntensity = 0.2 + n * 3));
  }
  if (island) {
    if (lighthouse === null) { lighthouse = island.userData.lampLight || false; }
    if (lighthouse) lighthouse.intensity = n * 60;
  }
  const u = boat.mesh.userData;
  if (u.lantern) { u.lantern.intensity = n * 12; u.lantern.decay = 1.5; }
  if (u.headlight) u.headlight.intensity = headlightOn ? 80 : 0;
  if (u.windowMaterial) u.windowMaterial.emissiveIntensity = 0.1 + n * 2.5;
}

function updateCamera(dt) {
  if (mode === 'menu' || mode === 'loading') {
    cam.menuAngle += dt * 0.025;
    const a = cam.menuAngle;
    camera.position.set(Math.sin(a) * 420, 55, Math.cos(a) * 420);
    camera.lookAt(0, 15, 0);
    return;
  }
  if (freeCam) {
    const sp = (keys.ShiftLeft ? 80 : 20) * dt;
    const f = new THREE.Vector3(-Math.sin(fly.yaw) * Math.cos(fly.pitch), Math.sin(fly.pitch), -Math.cos(fly.yaw) * Math.cos(fly.pitch));
    const r = new THREE.Vector3(Math.cos(fly.yaw), 0, -Math.sin(fly.yaw));
    if (keys.KeyW) fly.pos.addScaledVector(f, sp);
    if (keys.KeyS) fly.pos.addScaledVector(f, -sp);
    if (keys.KeyD) fly.pos.addScaledVector(r, sp);
    if (keys.KeyA) fly.pos.addScaledVector(r, -sp);
    if (keys.KeyE) fly.pos.y += sp;
    if (keys.KeyQ) fly.pos.y -= sp;
    camera.position.copy(fly.pos);
    camera.lookAt(tmpV.copy(fly.pos).add(f));
    return;
  }
  cam.target.lerp(tmpV.set(boat.pos.x, boat.pos.y * 0.5 + 2.2, boat.pos.z), 1 - Math.exp(-dt * 6));
  const cp = Math.cos(cam.pitch);
  camera.position.set(
    cam.target.x + Math.sin(cam.yaw) * cp * cam.dist,
    cam.target.y + Math.sin(cam.pitch) * cam.dist,
    cam.target.z + Math.cos(cam.yaw) * cp * cam.dist);
  const wh = ocean.heightAt(camera.position.x, camera.position.z) + 0.8;
  if (camera.position.y < wh) camera.position.y = wh;
  camera.lookAt(cam.target);
}

let hudT = 0;
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.1);
  if (mode === 'loading') { renderer.render(scene, camera); return; }
  time.update(dt);
  weather.update(dt, camera);
  const w = weather.state;
  ocean.scale = weather.waveScale;
  ocean.windAngle = w.windAngle;
  ocean.update(dt, camera);
  boat.update(dt, w.wind, w.windAngle);
  for (const s of statics) {
    const dx = boat.pos.x - s.x, dz = boat.pos.z - s.z, d = Math.hypot(dx, dz), min = s.r + 2.5;
    if (d < min && d > 0.01) {
      boat.pos.x = s.x + (dx / d) * min; boat.pos.z = s.z + (dz / d) * min;
      const vn = (boat.vel.x * dx + boat.vel.z * dz) / d;
      if (vn < 0) { boat.vel.x -= (dx / d) * vn * 1.4; boat.vel.z -= (dz / d) * vn * 1.4; }
    }
  }
  for (const f of floaters) f.update(dt, w.wind, w.windAngle, islandHeight);
  updateCamera(dt);
  sky.update(dt, time.hours, w, mode === 'play' ? boat.pos : tmpV.set(0, 0, 0), camera);
  if (mode !== 'play') { sky.sun.shadow.camera.left = sky.sun.shadow.camera.bottom = -70; }

  const u = ocean.uniforms;
  u.uSunDir.value.copy(sky.sunDir); u.uMoonDir.value.copy(sky.moonDir);
  u.uSunCol.value.copy(sky.uniforms.uSunCol.value);
  u.uZenith.value.copy(sky.uniforms.uZenith.value); u.uHorizon.value.copy(sky.uniforms.uHorizon.value);
  u.uAmbient.value = sky.ambient; u.uSunStrength.value = sky.sunStrength; u.uMoonStrength.value = sky.moonStrength;
  u.uFlash.value = w.flash;
  u.uFoamAmt.value = THREE.MathUtils.clamp(0.15 + weather.waveScale * 0.35, 0, 1.2);
  u.uRipple.value = 0.12 + w.wind * 0.006 + w.rain * 0.08;
  nightLights(sky.night);

  hudT += dt;
  if (mode === 'play' && hudT > 0.1) {
    hudT = 0;
    UI.updateHUD({
      day: time.day, time: time.hours, label: time.label, waveScale: weather.waveOverride, freeCam, isNight: sky.night > 0.5,
      weather: weather.name, wind: w.wind, windDir: ((90 + w.windAngle * 180 / Math.PI) % 360 + 360) % 360,
      heading: boat.heading, speed: boat.speed * 1.944, throttle: boat.throttle, timeSpeed: time.speed,
    });
  }
  renderer.render(scene, camera);
}

boot().then(loop).catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;top:0;left:0;color:#f88;z-index:9999;padding:12px">${e.stack || e}</pre>`); });
