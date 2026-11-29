// Waver — DOM UI (loading, menu, HUD, admin, toasts)
import "./fonts.js";
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const dirName = d => DIRS[Math.round((((d % 360) + 360) % 360) / 45) % 8];
const pad = n => String(n).padStart(2, '0');
const PX = 3; // compass px per degree

const SUN = '<svg viewBox="0 0 24 24" class="ico sun"><circle cx="12" cy="12" r="4.2"/><g>' +
  [0, 45, 90, 135, 180, 225, 270, 315].map(a => `<line x1="12" y1="2.5" x2="12" y2="5.5" transform="rotate(${a} 12 12)"/>`).join('') + '</g></svg>';
const MOON = '<svg viewBox="0 0 24 24" class="ico moon"><path d="M16.5 3.5a8.5 8.5 0 1 0 4 11.6A7 7 0 0 1 16.5 3.5z"/></svg>';

let opts = {}, E = {}, built = false, playing = false, adminOpen = false, lastHud = 0, lastHead = null;
const S = { weather: null, timeSpeed: 1, freeCam: false, drag: { time: false, wave: false, wind: false } };

function ensureLoading() {
  if (E.loading) return;
  const l = el('div', 'loading', `<div class="loading-inner"><div class="title">WAVER</div><div class="bar"><div class="fill"></div></div><div class="ltext">Charting the waters…</div></div>`);
  document.body.appendChild(l);
  E.loading = l; E.lfill = l.querySelector('.fill'); E.ltext = l.querySelector('.ltext');
}

function buildMenu() {
  const m = el('div', 'menu overlay');
  m.innerHTML = `
    <div class="menu-fog"></div>
    <div class="menu-waves"><div class="wave w1"></div><div class="wave w2"></div><div class="wave w3"></div></div>
    <div class="menu-col">
      <div class="menu-title">WAVER</div>
      <div class="menu-rule"></div>
      <div class="menu-tag">The sea remembers.</div>
      <div class="menu-body">
        <div class="menu-buttons">
          <button class="mbtn" data-a="play">Set Sail</button>
          <button class="mbtn" data-a="settings">Settings</button>
          <button class="mbtn" data-a="controls">Controls</button>
        </div>
        <div class="menu-panel panel" data-p="settings">
          <h3>Settings</h3>
          <div class="set-row"><span>Anti-aliasing</span><button class="abtn set-toggle" data-s="aa">FXAA</button></div>
          <div class="set-row"><span>Ambient occlusion &amp; GI</span><button class="abtn set-toggle" data-s="ao">On</button></div>
          <button class="mbtn small" data-a="back">Back</button>
        </div>
        <div class="menu-panel panel" data-p="controls">
          <h3>Controls</h3>
          <dl class="keys">
            <dt><kbd>W</kbd><kbd>S</kbd></dt><dd>Throttle</dd>
            <dt><kbd>A</kbd><kbd>D</kbd></dt><dd>Steer</dd>
            <dt><kbd>Mouse drag</kbd></dt><dd>Orbit camera</dd>
            <dt><kbd>Wheel</kbd></dt><dd>Zoom</dd>
            <dt><kbd>L</kbd></dt><dd>Headlight</dd>
            <dt><kbd>#</kbd></dt><dd>Admin menu</dd>
            <dt><kbd>Esc</kbd></dt><dd>Menu</dd>
          </dl>
          <button class="mbtn small" data-a="back">Back</button>
        </div>
      </div>
    </div>
    <div class="version">v0.1 prototype</div>`;
  document.body.appendChild(m);
  E.menu = m; E.playBtn = m.querySelector('[data-a="play"]');
  const show = p => {
    m.querySelector('.menu-buttons').classList.toggle('gone', !!p);
    m.querySelectorAll('.menu-panel').forEach(x => x.classList.toggle('open', x.dataset.p === p));
  };
  const AA_MODES = ['off', 'fxaa', 'taa'], AA_LABEL = { off: 'Off', fxaa: 'FXAA', taa: 'TAA' };
  const S = (() => { try { return Object.assign({ aa: 'fxaa', ao: true }, JSON.parse(localStorage.getItem('waver.settings') || '{}')); } catch { return { aa: 'fxaa', ao: true }; } })();
  const syncSet = () => { m.querySelectorAll('[data-s]').forEach(b => { const v = S[b.dataset.s]; b.textContent = typeof v === 'boolean' ? (v ? 'On' : 'Off') : (AA_LABEL[v] || v); b.classList.toggle('on', v !== 'off' && v !== false); }); opts.onSettings && opts.onSettings({ ...S }); };
  m.addEventListener('click', e => {
    const t = e.target.closest('[data-s]');
    if (t) { const key = t.dataset.s; if (key === 'aa') { const i = AA_MODES.indexOf(S.aa); S.aa = AA_MODES[(i + 1) % AA_MODES.length]; } else S[key] = !S[key]; try { localStorage.setItem('waver.settings', JSON.stringify(S)); } catch {} syncSet(); t.blur(); return; }
    const b = e.target.closest('[data-a]'); if (!b) return;
    b.blur();
    const a = b.dataset.a;
    if (a === 'play') { show(null); playing = true; opts.onPlay && opts.onPlay(); }
    else if (a === 'back') show(null);
    else show(a);
  });
  E.menuShow = show;
  syncSet();
}

function buildHUD() {
  const h = el('div', 'hud hidden');
  const ticks = [];
  for (let d = -180; d <= 540; d += 15) {
    const n = ((d % 360) + 360) % 360, major = n % 45 === 0;
    ticks.push(`<div class="tick${major ? ' major' : ''}${n === 0 ? ' north' : ''}" style="left:${d * PX}px">${major ? `<span>${DIRS[n / 45]}</span>` : ''}</div>`);
    if (d < 540) ticks.push(`<div class="tick minor" style="left:${(d + 7.5) * PX}px"></div>`);
  }
  h.innerHTML = `
    <div class="panel hud-clock">
      <div class="clock-row"><span class="dn-icon">${SUN}${MOON}</span><span class="clock">Day 1 — 06:00</span></div>
      <div class="hud-sep"></div>
      <div class="weather-row"><span class="wname">—</span><span class="wind"><span class="warrow">&#x2191;</span><span class="wtext">0.0 m/s</span></span></div>
    </div>
    <div class="compass panel"><div class="strip">${ticks.join('')}</div><div class="marker"></div><div class="cdeg">000°</div></div>
    <div class="panel hud-speed">
      <div class="throttle"><div class="tzero"></div><div class="tfill"></div></div>
      <div class="spd"><span class="sval">0.0</span><span class="sunit">kn</span></div>
    </div>
    <div class="hud-hint"><kbd>#</kbd> Admin</div>`;
  document.body.appendChild(h);
  E.hud = h;
  E.clock = h.querySelector('.clock'); E.dn = h.querySelector('.dn-icon');
  E.wname = h.querySelector('.wname'); E.wtext = h.querySelector('.wtext'); E.warrow = h.querySelector('.warrow');
  E.strip = h.querySelector('.strip'); E.cdeg = h.querySelector('.cdeg');
  E.tfill = h.querySelector('.tfill'); E.sval = h.querySelector('.sval');
}

function buildAdmin() {
  const a = el('div', 'admin panel');
  const ws = opts.weathers || ['Sunny', 'Clouded', 'Mixed', 'Rainy', 'Stormy', 'Thunderstorm', 'Hurricane'];
  a.innerHTML = `
    <div class="admin-head"><h2>Admin</h2><button class="x" data-c="close" title="Close">&times;</button></div>
    <section><h4>Weather</h4><div class="grid">${ws.map(w => `<button class="abtn" data-w="${w}">${w}</button>`).join('')}</div></section>
    <section><h4>Time <span class="val" data-v="time">06:00</span></h4>
      <input type="range" min="0" max="24" step="0.1" value="6" data-r="time">
      <div class="row">${[0, 1, 10, 60, 600].map(m => `<button class="abtn${m === 1 ? ' on' : ''}" data-ts="${m}">x${m}</button>`).join('')}</div>
      <div class="note">x1 = 1 game minute per 10 real seconds</div></section>
    <section><h4>Ocean</h4>
      <label>Wave scale <span class="val" data-v="wave">1.00</span></label>
      <input type="range" min="0" max="3" step="0.05" value="1" data-r="wave">
      <label>Wind <span class="val" data-v="wind">8 m/s</span></label>
      <input type="range" min="0" max="60" step="0.5" value="8" data-r="wind"></section>
    <section><h4>Spawn</h4><div class="grid">${['crate', 'barrel', 'buoy', 'rock', 'wreck'].map(t => `<button class="abtn" data-sp="${t}">${t}</button>`).join('')}</div></section>
    <section><h4>Teleport</h4><div class="grid">
      <button class="abtn" data-tp="port">Port</button><button class="abtn" data-tp="north">Island North</button><button class="abtn" data-tp="sea">Open Sea</button></div></section>
    <section><h4>Camera</h4><button class="abtn wide" data-c="freecam">Free Cam: Off</button></section>`;
  document.body.appendChild(a);
  E.admin = a;
  const A = opts.onAdmin || {}, call = (f, ...args) => { if (typeof A[f] === 'function') A[f](...args); };
  const q = s => a.querySelector(s);
  E.av = { time: q('[data-v="time"]'), wave: q('[data-v="wave"]'), wind: q('[data-v="wind"]') };
  E.ar = { time: q('[data-r="time"]'), wave: q('[data-r="wave"]'), wind: q('[data-r="wind"]') };
  E.wbtns = [...a.querySelectorAll('[data-w]')];
  E.tsbtns = [...a.querySelectorAll('[data-ts]')];
  E.fcBtn = q('[data-c="freecam"]');

  // isolate from game input (pointerup/move left alone so engine drags can end)
  ['pointerdown', 'mousedown', 'wheel', 'click', 'dblclick', 'contextmenu', 'touchstart'].forEach(ev =>
    a.addEventListener(ev, e => e.stopPropagation(), { passive: ev !== 'contextmenu' }));
  ['keydown', 'keyup', 'keypress'].forEach(ev => a.addEventListener(ev, e => {
    if (e.key === '#' || e.key === 'Escape') { document.activeElement && document.activeElement.blur(); return; }
    e.stopPropagation();
  }));

  a.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    b.blur();
    if (b.dataset.w) { call('setWeather', b.dataset.w); setActiveWeather(b.dataset.w); }
    else if (b.dataset.ts) { S.timeSpeed = +b.dataset.ts; call('setTimeSpeed', S.timeSpeed); syncTS(); }
    else if (b.dataset.sp) { call('spawn', b.dataset.sp); UI.toast('Spawned ' + b.dataset.sp); }
    else if (b.dataset.tp) { call('teleport', b.dataset.tp); UI.toast('Teleported: ' + b.textContent); }
    else if (b.dataset.c === 'freecam') { S.freeCam = !S.freeCam; call('toggleFreeCam'); syncFC(); }
    else if (b.dataset.c === 'close') UI.toggleAdmin();
  });
  const bindRange = (k, fn, fmt) => {
    const r = E.ar[k];
    r.addEventListener('pointerdown', () => { S.drag[k] = true; });
    const end = () => { S.drag[k] = false; r.blur(); };
    r.addEventListener('pointerup', end); r.addEventListener('pointercancel', end); r.addEventListener('change', end);
    r.addEventListener('input', () => { const v = +r.value; E.av[k].textContent = fmt(v); fn(v); });
  };
  bindRange('time', v => call('setTime', v), fmtTime);
  bindRange('wave', v => call('setWaveScale', v), v => v.toFixed(2));
  bindRange('wind', v => call('setWind', v), v => v.toFixed(1) + ' m/s');
}

function fmtTime(t) { t = ((t % 24) + 24) % 24; const h = Math.floor(t), m = Math.floor((t - h) * 60); return pad(h) + ':' + pad(m); }
function setActiveWeather(w) { S.weather = w; E.wbtns && E.wbtns.forEach(b => b.classList.toggle('on', b.dataset.w === w)); }
function syncTS() { E.tsbtns.forEach(b => b.classList.toggle('on', +b.dataset.ts === S.timeSpeed)); }
function syncFC() { E.fcBtn.textContent = 'Free Cam: ' + (S.freeCam ? 'On' : 'Off'); E.fcBtn.classList.toggle('on', S.freeCam); }

export const UI = {
  init(o) {
    if (built) return; built = true;
    opts = o || {};
    if (!document.querySelector('.vignette')) document.body.appendChild(el('div', 'vignette'));
    ensureLoading(); buildMenu(); buildHUD(); buildAdmin();
    E.toasts = el('div', 'toasts'); document.body.appendChild(E.toasts);
  },
  showMenu() {
    if (!E.menu) return;
    E.menuShow(null);
    E.playBtn.textContent = playing ? 'Resume' : 'Set Sail';
    E.menu.classList.remove('hidden');
  },
  hideMenu() { E.menu && E.menu.classList.add('hidden'); },
  showHUD() { E.hud && E.hud.classList.remove('hidden'); },
  hideHUD() { E.hud && E.hud.classList.add('hidden'); },
  updateHUD(d) {
    if (!E.hud || !d) return;
    if (d.heading != null) {
      const hd = ((d.heading % 360) + 360) % 360, r = Math.round(hd * 4) / 4;
      if (r !== lastHead) { lastHead = r; E.strip.style.transform = `translateX(${-r * PX}px)`; }
    }
    const now = performance.now();
    if (now - lastHud < 100) return;
    lastHud = now;
    if (d.time != null) {
      E.clock.textContent = `Day ${d.day ?? 1} — ${fmtTime(d.time)}`;
      if (!S.drag.time) { E.ar.time.value = d.time; E.av.time.textContent = fmtTime(d.time); }
    }
    E.dn.classList.toggle('night', !!d.isNight);
    if (d.weather != null) { E.wname.textContent = d.weather; if (d.weather !== S.weather) setActiveWeather(d.weather); }
    if (d.wind != null) {
      E.wtext.textContent = `${d.wind.toFixed(1)} m/s ${d.windDir != null ? dirName(d.windDir) : ''}`;
      if (!S.drag.wind) { E.ar.wind.value = d.wind; E.av.wind.textContent = d.wind.toFixed(1) + ' m/s'; }
    }
    if (d.windDir != null) E.warrow.style.transform = `rotate(${d.windDir}deg)`;
    if (d.heading != null) E.cdeg.textContent = String(Math.round(((d.heading % 360) + 360) % 360) % 360).padStart(3, '0') + '°';
    if (d.speed != null) E.sval.textContent = Math.abs(d.speed).toFixed(1);
    if (d.throttle != null) {
      const t = Math.max(-1, Math.min(1, d.throttle));
      E.tfill.style.height = Math.abs(t) * 50 + '%';
      E.tfill.style.bottom = t >= 0 ? '50%' : (50 - Math.abs(t) * 50) + '%';
      E.tfill.classList.toggle('rev', t < 0);
    }
    if (d.waveScale != null && !S.drag.wave) { E.ar.wave.value = d.waveScale; E.av.wave.textContent = (+d.waveScale).toFixed(2); }
    if (d.timeSpeed != null && d.timeSpeed !== S.timeSpeed) { S.timeSpeed = d.timeSpeed; syncTS(); }
    if (d.freeCam != null && !!d.freeCam !== S.freeCam) { S.freeCam = !!d.freeCam; syncFC(); }
  },
  toggleAdmin() {
    if (!E.admin) return adminOpen;
    adminOpen = !adminOpen;
    E.admin.classList.toggle('open', adminOpen);
    if (!adminOpen && E.admin.contains(document.activeElement)) document.activeElement.blur();
    return adminOpen;
  },
  isAdminOpen() { return adminOpen; },
  setLoading(p, text) {
    ensureLoading();
    E.lfill.style.width = Math.max(0, Math.min(1, p || 0)) * 100 + '%';
    if (text != null) E.ltext.textContent = text;
  },
  hideLoading() {
    if (!E.loading) return;
    const l = E.loading;
    l.classList.add('done');
    setTimeout(() => { l.style.display = 'none'; }, 900);
  },
  toast(text) {
    if (!E.toasts) { E.toasts = el('div', 'toasts'); document.body.appendChild(E.toasts); }
    const t = el('div', 'toast panel'); t.textContent = text;
    E.toasts.appendChild(t);
    requestAnimationFrame(() => t.classList.add('show'));
    setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 500); }, 2400);
  }
};
