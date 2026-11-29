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
          <div class="set-row"><span>Render scale</span><button class="abtn set-toggle" data-s="scale">Auto</button></div>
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
  const S = (() => { try { return Object.assign({ aa: 'fxaa', ao: true, scale: 'auto' }, JSON.parse(localStorage.getItem('waver.settings') || '{}')); } catch { return { aa: 'fxaa', ao: true, scale: 'auto' }; } })();
  const syncSet = () => { m.querySelectorAll('[data-s]').forEach(b => { const v = S[b.dataset.s]; b.textContent = typeof v === 'boolean' ? (v ? 'On' : 'Off') : b.dataset.s === 'scale' ? (v === 'auto' ? 'Auto' : Math.round(v * 100) + '%') : (AA_LABEL[v] || v); b.classList.toggle('on', v !== 'off' && v !== false); }); opts.onSettings && opts.onSettings({ ...S }); };
  m.addEventListener('click', e => {
    const t = e.target.closest('[data-s]');
    if (t) { const key = t.dataset.s; if (key === 'scale') { const SC = ['auto', 1, 0.85, 0.7, 0.5]; S.scale = SC[(SC.indexOf(S.scale) + 1) % SC.length]; } else if (key === 'aa') { const i = AA_MODES.indexOf(S.aa); S.aa = AA_MODES[(i + 1) % AA_MODES.length]; } else S[key] = !S[key]; try { localStorage.setItem('waver.settings', JSON.stringify(S)); } catch {} syncSet(); t.blur(); return; }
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
    <div class="compass panel"><div class="strip">${ticks.join('')}</div><div class="marker"></div><div class="ship-mark" title="Bow heading"></div><div class="cdeg">000°</div></div>
    <div class="panel hud-bridge">
      <div class="bridge-cell"><div class="bridge-cap">Helm</div><svg class="g-wheel" viewBox="0 0 100 100" aria-label="Rudder">
  <g class="wheel-rot">
    <g class="w-spokes"><line x1="50.0" y1="38.0" x2="50.0" y2="6.0"/><line x1="58.5" y1="41.5" x2="81.1" y2="18.9"/><line x1="62.0" y1="50.0" x2="94.0" y2="50.0"/><line x1="58.5" y1="58.5" x2="81.1" y2="81.1"/><line x1="50.0" y1="62.0" x2="50.0" y2="94.0"/><line x1="41.5" y1="58.5" x2="18.9" y2="81.1"/><line x1="38.0" y1="50.0" x2="6.0" y2="50.0"/><line x1="41.5" y1="41.5" x2="18.9" y2="18.9"/></g>
    <circle class="w-rim" cx="50" cy="50" r="32"/><circle class="w-rim2" cx="50" cy="50" r="27"/>
    <g class="w-knobs"><circle cx="50.0" cy="4.0" r="4.2"/><circle cx="82.5" cy="17.5" r="4.2"/><circle cx="96.0" cy="50.0" r="4.2"/><circle cx="82.5" cy="82.5" r="4.2"/><circle cx="50.0" cy="96.0" r="4.2"/><circle cx="17.5" cy="82.5" r="4.2"/><circle cx="4.0" cy="50.0" r="4.2"/><circle cx="17.5" cy="17.5" r="4.2"/></g>
    <circle class="w-hub" cx="50" cy="50" r="10"/><circle class="w-hub2" cx="50" cy="50" r="4"/>
    <path class="w-mark" d="M50 6 l3.5 6 h-7z"/>
  </g>
</svg></div>
      <div class="bridge-cell tele-cell"><div class="bridge-cap">Engine</div><svg class="g-tele" viewBox="0 0 120 74" aria-label="Engine order telegraph">
  <path class="t-face" d="M4.21 66.88 A56 56 0 1 1 115.79 66.88 L60 62 Z"/>
  <path class="t-ast" d="M8.00 62.00 A52 52 0 0 1 58.19 10.03"/><path class="t-ahd" d="M61.81 10.03 A52 52 0 0 1 112.00 62.00"/>
  <g class="t-ticks"><line x1="16.7" y1="54.4" x2="8.8" y2="53.0"/><line x1="31.7" y1="28.3" x2="26.6" y2="22.2"/><line x1="60.0" y1="18.0" x2="60.0" y2="10.0"/><line x1="88.3" y1="28.3" x2="93.4" y2="22.2"/><line x1="103.3" y1="54.4" x2="111.2" y2="53.0"/></g><g class="t-lab"><text x="25.5" y="58.4" class="astern">FULL</text><text x="37.5" y="37.7" class="astern">HALF</text><text x="60.0" y="29.5" class="stop">STOP</text><text x="82.5" y="37.7" class="ahead">HALF</text><text x="94.5" y="58.4" class="ahead">FULL</text></g>
  <text x="22" y="72" class="t-cap">ASTERN</text><text x="98" y="72" class="t-cap">AHEAD</text>
  <g class="t-needle"><path d="M60 62 L57.5 58 L60 16 L62.5 58 Z"/></g>
  <circle class="t-hub" cx="60" cy="62" r="6"/>
</svg><div class="t-order">STOP</div></div>
      <div class="bridge-cell"><div class="bridge-cap">Log</div><svg class="g-speed" viewBox="0 0 100 100" aria-label="Speed">
  <circle class="s-bezel" cx="50" cy="50" r="48"/><circle class="s-face" cx="50" cy="50" r="44"/>
  <path class="s-red" d="M90.78 54.29 A41 41 0 0 1 85.51 70.50"/>
  <g class="s-ticks"><line class="maj" x1="18.8" y1="68.0" x2="12.8" y2="71.5"/><line class="" x1="12.9" y1="62.1" x2="9.1" y2="63.3"/><line class="" x1="11.2" y1="54.1" x2="7.2" y2="54.5"/><line class="" x1="11.2" y1="45.9" x2="7.2" y2="45.5"/><line class="" x1="12.9" y1="37.9" x2="9.1" y2="36.7"/><line class="maj" x1="18.8" y1="32.0" x2="12.8" y2="28.5"/><line class="" x1="21.0" y1="23.9" x2="18.0" y2="21.2"/><line class="" x1="27.1" y1="18.4" x2="24.7" y2="15.2"/><line class="" x1="34.1" y1="14.4" x2="32.5" y2="10.7"/><line class="" x1="41.9" y1="11.9" x2="41.1" y2="7.9"/><line class="maj" x1="50.0" y1="14.0" x2="50.0" y2="7.0"/><line class="" x1="58.1" y1="11.9" x2="58.9" y2="7.9"/><line class="" x1="65.9" y1="14.4" x2="67.5" y2="10.7"/><line class="" x1="72.9" y1="18.4" x2="75.3" y2="15.2"/><line class="" x1="79.0" y1="23.9" x2="82.0" y2="21.2"/><line class="maj" x1="81.2" y1="32.0" x2="87.2" y2="28.5"/><line class="" x1="87.1" y1="37.9" x2="90.9" y2="36.7"/><line class="" x1="88.8" y1="45.9" x2="92.8" y2="45.5"/><line class="" x1="88.8" y1="54.1" x2="92.8" y2="54.5"/><line class="" x1="87.1" y1="62.1" x2="90.9" y2="63.3"/><line class="maj" x1="81.2" y1="68.0" x2="87.2" y2="71.5"/></g><g class="s-lab"><text x="25.8" y="67.0">0</text><text x="25.8" y="39.0">5</text><text x="50.0" y="25.0">10</text><text x="74.2" y="39.0">15</text><text x="74.2" y="67.0">20</text></g>
  <text class="s-val" x="50" y="72">0.0</text><text class="s-unit" x="50" y="81">KNOTS</text>
  <g class="s-needle"><path d="M50 50 L48 52 L50 12 L52 52 Z"/></g>
  <circle class="s-hub" cx="50" cy="50" r="4.5"/>
</svg></div>
    </div>
    <div class="hud-hint"><kbd>#</kbd> Admin</div>`;
  document.body.appendChild(h);
  E.hud = h;
  E.clock = h.querySelector('.clock'); E.dn = h.querySelector('.dn-icon');
  E.wname = h.querySelector('.wname'); E.wtext = h.querySelector('.wtext'); E.warrow = h.querySelector('.warrow');
  E.strip = h.querySelector('.strip'); E.cdeg = h.querySelector('.cdeg');
  E.wheel = h.querySelector('.wheel-rot'); E.tNeedle = h.querySelector('.t-needle'); E.tOrder = h.querySelector('.t-order');
  E.sNeedle = h.querySelector('.s-needle'); E.sVal = h.querySelector('.s-val'); E.shipMark = h.querySelector('.ship-mark');
}

function buildAdmin() {
  const a = el('div', 'admin panel');
  const ws = opts.weathers || ['Sunny', 'Clouded', 'Mixed', 'Rainy', 'Stormy', 'Thunderstorm', 'Hurricane'];
  a.innerHTML = `
    <div class="admin-head"><h2>Admin</h2><button class="x" data-c="close" title="Close">&times;</button></div>
    <section class="perf"><h4>Performance</h4>
      <div class="perf-row"><span class="pf-fps">--</span><span class="pf-unit">FPS</span><span class="pf-ms">-- ms</span></div>
      <div class="perf-stats"><span>Scale <b class="pf-scale">--</b></span><span>Quality <b class="pf-q">--</b></span><span>Draws <b class="pf-calls">--</b></span><span>Tris <b class="pf-tris">--</b></span></div>
    </section>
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
  E.pf = { fps: q('.pf-fps'), ms: q('.pf-ms'), scale: q('.pf-scale'), q: q('.pf-q'), calls: q('.pf-calls'), tris: q('.pf-tris') };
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
  // per-frame helm wheel (rudder -1..1, positive = port/left)
  setHelm(rudder) {
    if (!E.wheel) return;
    const a = Math.round(-rudder * 1600) / 10;
    if (a !== E.wheelA) { E.wheelA = a; E.wheel.style.transform = `rotate(${a}deg)`; }
  },
  // per-frame compass (camera view direction) + bow marker
  setCompass(camHeading, shipHeading) {
    if (!E.strip) return;
    const hd = ((camHeading % 360) + 360) % 360, r = Math.round(hd * 4) / 4;
    if (r !== lastHead) {
      lastHead = r;
      E.strip.style.transform = `translateX(${-r * PX}px)`;
      E.cdeg.textContent = String(Math.round(hd) % 360).padStart(3, '0') + '°';
    }
    if (shipHeading != null) {
      let rel = ((shipHeading - hd + 540) % 360) - 180;
      const lim = 170;
      E.shipMark.style.transform = `translateX(${(Math.max(-lim, Math.min(lim, rel * PX))).toFixed(1)}px)`;
      E.shipMark.classList.toggle('edge', Math.abs(rel * PX) > lim);
    }
  },
  updateHUD(d) {
    if (!E.hud || !d) return;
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
    if (d.speed != null) {
      const kn = Math.abs(d.speed);
      E.sVal.textContent = kn.toFixed(1);
      E.sNeedle.setAttribute('transform', `rotate(${(-120 + Math.min(kn, 21) * 12).toFixed(1)} 50 50)`);
    }
    if (d.throttle != null) {
      const t = Math.max(-0.5, Math.min(1, d.throttle));
      const ang = t >= 0 ? t * 80 : (t / 0.5) * 80;
      E.tNeedle.setAttribute('transform', `rotate(${ang.toFixed(1)} 60 62)`);
      const ord = t > 0.7 ? 'FULL AHEAD' : t > 0.3 ? 'HALF AHEAD' : t > 0.04 ? 'SLOW AHEAD' : t < -0.35 ? 'FULL ASTERN' : t < -0.04 ? 'HALF ASTERN' : 'STOP';
      if (E.tOrder.textContent !== ord) { E.tOrder.textContent = ord; E.tOrder.className = 't-order ' + (t > 0.04 ? 'ahead' : t < -0.04 ? 'astern' : ''); }
    }
    if (d.perf && E.pf && E.admin && E.admin.classList.contains('open')) {
      const p = d.perf, f = Math.round(p.fps);
      E.pf.fps.textContent = f; E.pf.fps.className = 'pf-fps ' + (f >= 55 ? 'good' : f >= 35 ? 'ok' : 'bad');
      E.pf.ms.textContent = p.ms.toFixed(1) + ' ms';
      E.pf.scale.textContent = Math.round(p.scale * 100) + '%';
      E.pf.q.textContent = ['Low', 'Medium', 'High'][p.q] ?? p.q;
      E.pf.calls.textContent = p.calls;
      E.pf.tris.textContent = (p.tris / 1e6).toFixed(2) + 'M';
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
