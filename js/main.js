import * as THREE from 'three';
import { Ocean } from './ocean.js';
import { createSeabed } from './seabed.js';
import { GrassField } from './grassfield.js';
import { updateLOD, addCull } from './lod.js';
import { updateVegetationLod, bakeImpostors } from './nature/vegetation.js';
import { Sky } from './sky.js';
import { Weather, PRESETS } from './weather.js';
import { GameTime } from './time.js';
import { Boat, Floater } from './boat.js';
import { grassDensity, islandHeight, createIsland, createPort, createBoatModel, createSpawnable, preloadTextures } from './models.js';
import { UI } from './ui.js';
import { Clouds } from './render/clouds.js';
import { Post } from './render/post.js';

// ---------- quality ----------
let settings = { aa: 'fxaa', ao: true, scale: 'auto' };
const QUALITY = [
  { cloudScale: 0.3, steps: 36, lsteps: 4, refl: false, reflScale: 0.35, msaa: 0 },
  { cloudScale: 0.35, steps: 40, lsteps: 4, refl: true, reflScale: 0.3, msaa: 0 },
  { cloudScale: 0.46, steps: 54, lsteps: 5, refl: true, reflScale: 0.34, msaa: 2 },
];
const qParam = new URLSearchParams(location.search).get('quality');
let qLevel = { low: 0, medium: 1, high: 2 }[qParam] ?? 2;
const autoQuality = qParam == null;

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
// internal resolution: never above 1 CSS px (hi-dpi screens would cost 2-4x), scaled down dynamically when slow
const MAX_PR = Math.min(devicePixelRatio, 1);
let renderScale = 1;
renderer.setPixelRatio(MAX_PR);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.3, 12000);
camera.position.set(0, 60, 500);

const time = new GameTime(7);
const weather = new Weather(scene);
const sky = new Sky(scene, renderer, camera);
// fake one-bounce GI: sunlight reflected off the sea lights shaded sides and undersides
const bounce = new THREE.DirectionalLight(0xffffff, 0);
const skyFill = new THREE.HemisphereLight(0xffffff, 0xffffff, 0);
scene.add(bounce, bounce.target, skyFill);
let clouds, post;
const vegSmall = [], vegAll = [];
let shadowFrame = 0, reflFrame = 0, drsSlow = 0, drsFast = 0, drsDownAt = -1e9;
let grass = null, ocean, boat, port, island;
const floaters = [], statics = [], lamps = [];
let mode = 'loading', freeCam = false, headlightOn = false;
const bufSize = new THREE.Vector2();

function setRenderScale(s) {
  s = THREE.MathUtils.clamp(Math.round(s * 100) / 100, 0.5, 1);
  if (s === renderScale && renderer.getPixelRatio() === MAX_PR * s) return;
  renderScale = s;
  renderer.setPixelRatio(MAX_PR * s);
  onResize();
}
function applyQuality() {
  const q = QUALITY[qLevel];
  if (clouds) clouds.setQuality(q.cloudScale, q.steps, q.lsteps);
  if (ocean) { ocean.reflOn = q.refl; ocean.reflScale = q.reflScale; ocean.refrScale = q.refl ? 0.6 : 0.4; }
  onResize();
}
function onResize() {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  renderer.getDrawingBufferSize(bufSize);
  if (post) post.setSize(innerWidth, innerHeight);
  if (clouds) clouds.resize(bufSize.x, bufSize.y);
  if (ocean) ocean.resize(bufSize.x, bufSize.y);
  if (sky.domeU) sky.domeU.uScreen.value.copy(bufSize);
  sky.resize();
}
addEventListener('resize', onResize);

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
  sky.setupMaterials(obj);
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
    onSettings(s) { settings = s; if (post) { post.setAA(s.aa); post.setAO(s.ao !== false); } if (s.scale !== 'auto' && s.scale != null) setRenderScale(+s.scale); },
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
  UI.setLoading(0.05, 'Forming the clouds…'); await tick();
  clouds = new Clouds(renderer, sky.shared);
  sky.attachClouds(clouds);
  post = new Post(renderer, scene, camera, { msaa: QUALITY[qLevel].msaa });
  post.setAA(settings.aa); post.setAO(settings.ao !== false);
  UI.setLoading(0.15, 'Shaping the island…'); await tick();
  island = createIsland(); scene.add(island);
  { const sb = createSeabed(islandHeight); scene.add(sb); for (const c of sb.children) if (c.isInstancedMesh) addCull(c, 520, new THREE.Vector3(0, 0, 0)); }
  grass = new GrassField(scene, islandHeight, grassDensity);
  // performance: only large things (trees, big rocks, buildings) cast shadows; vegetation is skipped in water passes
  vegSmall.length = 0; vegAll.length = 0;
  island.traverse((o) => {
    if (!o.isMesh || o.name === 'terrain') return;
    if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
    const r = o.geometry.boundingSphere.radius;
    if (o.isInstancedMesh) { vegAll.push(o); if (r < 2.5) { vegSmall.push(o); o.castShadow = false; } }
  });
  UI.setLoading(0.45, 'Building the harbour…'); await tick();
  port = createPort(); scene.add(port.group);
  UI.setLoading(0.6, 'Filling the ocean…'); await tick();
  ocean = new Ocean(scene, islandHeight, { shared: sky.shared, renderer });
  UI.setLoading(0.8, 'Rigging the boat…'); await tick();
  const model = createBoatModel(); scene.add(model);
  boat = new Boat(model, ocean, islandHeight);
  boat.colliders = port.colliders || [];
  boat.place(...SPAWN.port);
  const hl = model.userData.headlight; if (hl) { hl.decay = 2; hl.distance = 160; hl.angle = 0.42; hl.penumbra = 0.5; }
  UI.setLoading(0.9, 'Loading textures…'); await tick();
  try { await preloadTextures(); } catch (e) { console.warn('texture preload', e); }
  bakeImpostors(renderer);   // billboard trees: bake once all textures are loaded
  // lamps reflected by the water
  port.lights.forEach((l) => lamps.push(l));
  if (island.userData.lampLight) lamps.push(island.userData.lampLight);
  if (model.userData.lantern) lamps.push(model.userData.lantern);
  sky.setupMaterials(scene);
  applyQuality();
  UI.setLoading(1, 'Ready'); await tick();
  renderer.compile(scene, camera);
  window.__waver = { ocean, sky, post, weather, renderer, scene, camera, time, cam, fly, toggleFreeCam, get grass() { return grass; } };
  UI.hideLoading(); UI.showMenu();
  mode = 'menu';
}

// ---------- loop ----------
const clock = new THREE.Clock();
const tmpV = new THREE.Vector3();
const lampTmp = Array.from({ length: 64 }, () => ({ pos: new THREE.Vector3(), color: new THREE.Color(), intensity: 0, d: 0 }));
function nightLights(n) {
  if (port) {
    port.lights.forEach((l) => { l.intensity = n * 22; l.decay = 2; l.distance = 32; });
    (port.group.userData.lampMaterials || []).forEach((m, i, a) => (m.emissiveIntensity = n * (i === a.length - 1 ? 5 : 12)));
  }
  if (island) {
    const u = island.userData;
    if (u.lampLight) { u.lampLight.intensity = n * 320; u.lampLight.decay = 2; u.lampLight.distance = 260; }
    if (u.lampMaterial) u.lampMaterial.emissiveIntensity = n * 30;
  }
  const u = boat.mesh.userData;
  if (u.lantern) { u.lantern.intensity = n * 9; u.lantern.decay = 2; }
  if (u.lanternMaterial) u.lanternMaterial.emissiveIntensity = n * 6;
  if (u.headlight) u.headlight.intensity = headlightOn ? 450 : 0;
  if (u.windowMaterial) u.windowMaterial.emissiveIntensity = 0.03 + n * 1.0;
}
function updateLamps() {
  let k = 0;
  for (const l of lamps) {
    if (l.intensity <= 0 || k >= lampTmp.length) continue;
    const t = lampTmp[k++];
    l.getWorldPosition(t.pos); t.color.copy(l.color); t.intensity = l.intensity;
    t.d = t.pos.distanceToSquared(camera.position) / Math.max(l.intensity, 1e-3);
  }
  const list = lampTmp.slice(0, k).sort((a, b) => a.d - b.d);
  ocean.setLamps(list);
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

// rain makes surfaces darker and glossier
let wetness = 0, wetApplied = -1;
function applyWetness(dt, rain) {
  wetness += (THREE.MathUtils.clamp(rain * 1.4, 0, 1) - wetness) * Math.min(1, dt * 0.15);
  if (Math.abs(wetness - wetApplied) < 0.02) return;
  wetApplied = wetness;
  scene.traverse((o) => {
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const mt of mats) {
      if (!mt.isMeshStandardMaterial || mt.transmission > 0 || mt.transparent) continue;
      const b = mt.userData.dry || (mt.userData.dry = { r: mt.roughness, c: mt.color.clone() });
      mt.roughness = b.r * (1 - 0.6 * wetness) + 0.04 * wetness;
      mt.color.copy(b.c).multiplyScalar(1 - 0.28 * wetness);
    }
  });
}
const _camDir = new THREE.Vector3();
// frame stats for the admin panel (renderer.info accumulates over all passes of a frame)
let fpsEma = 60, lastFrameT = performance.now(), lastCalls = 0, lastTris = 0;
renderer.info.autoReset = false;
let hudT = 0, perfT = 0, perfN = 0, perfSum = 0, sweepT = 0;
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.1);
  time.update(dt);
  const L = weather.light;
  L.sky.copy(sky.skyIrr); L.sun.copy(sky.sunIrr); L.sunDir.copy(sky.sunDir); L.fog.copy(sky.fogColor);
  weather.update(dt, camera, ocean);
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
  camera.updateMatrixWorld();

  sky.update(dt, time.hours, weather, camera);
  {
    const f = mode === 'play' && boat ? boat.pos : camera.position, s = sky.sunDir;
    bounce.target.position.set(f.x, 0, f.z);
    // diffuse sea bounce arrives from below on the side facing away from the sun
    bounce.position.set(f.x - s.x * 100, -45, f.z - s.z * 100);
    const si = sky.sunIrr, sk = sky.skyIrr;
    // water reflects roughly 8-20 percent (more at low sun), plus diffuse skylight bouncing up
    const refl = (0.07 + 0.06 * (1 - Math.min(1, Math.max(s.y, 0) * 2))) * Math.max(s.y, 0.0) * 2.5;
    bounce.color.setRGB(si.x * refl + sk.x * 0.25, si.y * refl + sk.y * 0.3, si.z * refl + sk.z * 0.32);
    const bl = Math.max(bounce.color.r, bounce.color.g, bounce.color.b);
    if (bl > 0) bounce.color.multiplyScalar(1 / bl);
    bounce.intensity = bl;
    // soft sky fill so shadowed sides keep the sky colour
    skyFill.color.setRGB(sk.x, sk.y, sk.z);
    skyFill.groundColor.setRGB(sk.x * 0.5 + si.x * 0.04, sk.y * 0.55 + si.y * 0.04, sk.z * 0.6 + si.z * 0.04);
    const fl = Math.max(sk.x, sk.y, sk.z, 1e-6);
    skyFill.color.multiplyScalar(1 / fl); skyFill.groundColor.multiplyScalar(1 / fl);
    skyFill.intensity = fl * 0.8;
  }
  clouds.update(dt * THREE.MathUtils.clamp(time.speed, 1, 120), w, sky);
  clouds.render(renderer, camera);
  ocean.setLighting(sky, weather);
  ocean.updateWake(dt, boat);
  nightLights(sky.night);
  updateLamps();

  // safety net: register any new materials for cascaded shadows
  if ((sweepT += dt) > 2) { sweepT = 0; sky.setupMaterials(scene); }
  applyWetness(dt, weather.state.rain || 0);

  if (mode === 'play') {
    camera.getWorldDirection(_camDir);
    UI.setCompass(Math.atan2(_camDir.x, -_camDir.z) * 180 / Math.PI, boat.heading);
    UI.setHelm(boat.rudder);
  }
  updateLOD(camera);
  updateVegetationLod(camera);
  hudT += dt;
  if (mode === 'play' && hudT > 0.1) {
    hudT = 0;
    UI.updateHUD({
      day: time.day, time: time.hours, label: time.label, waveScale: weather.waveOverride, freeCam, isNight: sky.night > 0.5,
      weather: weather.name, wind: w.wind, windDir: ((90 + w.windAngle * 180 / Math.PI) % 360 + 360) % 360,
      speed: boat.speed * 1.944, throttle: boat.throttle, rudder: boat.rudder, timeSpeed: time.speed,
      perf: { fps: fpsEma, ms: 1000 / Math.max(fpsEma, 1), scale: renderScale, q: qLevel, calls: lastCalls, tris: lastTris },
    });
  }

  // shadows once per frame (shared by the reflection and main pass)
  renderer.shadowMap.needsUpdate = true;
  const reflDone = ocean.renderReflection(renderer, scene, camera, [ocean.mesh, sky.dome, weather.bolt, ...weather.meshes, ...(grass ? grass.meshes : []), ...vegSmall]);
  if (reflDone) renderer.shadowMap.needsUpdate = false;
  if (grass) grass.update(dt, camera, w.wind, w.windAngle);
  ocean.renderRefraction(renderer, scene, camera, [ocean.mesh, weather.bolt, ...weather.meshes, ...(grass ? grass.meshes : []), ...vegAll]);
  renderer.shadowMap.needsUpdate = false;
  { const sunUp = THREE.MathUtils.smoothstep(sky.sunDir.y, -0.02, 0.08); post.ssao.setSun(sky.sunDir, sky.sunIrr, 0.22 * sunUp * (1 - Math.min(1, weather.state.overcast || 0))); }
  post.render(dt, sky.exposure);
  {
    const now = performance.now(), fdt = Math.max(now - lastFrameT, 0.1);
    lastFrameT = now;
    fpsEma += (1000 / fdt - fpsEma) * 0.05;
    lastCalls = renderer.info.render.calls; lastTris = renderer.info.render.triangles;
    renderer.info.reset();
  }

  // dynamic resolution (Settings > Render scale = Auto): target ~60 fps, then drop quality presets as a last resort
  perfT += dt; perfSum += dt; perfN++;
  if (perfT > 1.5) {
    const avg = perfSum / perfN;
    if ((settings.scale ?? 'auto') === 'auto' && clock.elapsedTime > 5 && mode !== 'loading') {
      // hysteresis: only react to a sustained trend, and never scale back up soon after scaling down
      drsSlow = avg > 1 / 50 ? drsSlow + 1 : 0;
      drsFast = avg < 1 / 90 ? drsFast + 1 : 0;
      const sinceDown = clock.elapsedTime - drsDownAt;
      if (drsSlow >= 2 && renderScale > 0.55) { setRenderScale(renderScale - 0.1); drsSlow = 0; drsDownAt = clock.elapsedTime; }
      else if (drsFast >= 4 && sinceDown > 20 && renderScale < 1) { setRenderScale(renderScale + 0.05); drsFast = 0; }
      else if (avg > 1 / 40 && renderScale <= 0.55 && autoQuality && qLevel > 0) { qLevel--; applyQuality(); console.info('Waver: quality ->', qLevel); }
    }
    perfT = perfSum = perfN = 0;
  }
}

boot().then(loop).catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;top:0;left:0;color:#f88;z-index:9999;padding:12px">${e.stack || e}</pre>`); });
