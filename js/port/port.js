// Waver — the harbour village: a small Nordic fishing port on the flat shore strip (x∈[-32,32], z∈[95,125], y=2).
// Stone quay + slipway, timber pier with T-head, painted board houses, boathouse (naust), net shed, fish stall,
// breakwater, moored faering boats, mooring/navigation buoys, lamp posts, props, colliders for the boat.
// PBR textures/models: Poly Haven (CC0) — see assets/textures/CREDITS.md.
//
// Collider format (world space, XZ plane matters; y is informational):
//   { center: Vector3, half: Vector3 (local half extents), yaw: number (rotation about +Y, same as Object3D.rotation.y),
//     min: Vector3, max: Vector3 (enclosing world AABB, for broad phase) }
import * as THREE from 'three';
import { tex, pbr, parallax } from '../textures.js';
import { instancedProp, propMaterial } from './props.js';

const WORLD_VARY_VERT = /* glsl */`
{
  vec4 wpp = vec4(transformed, 1.0); vec3 wpn = objectNormal;
  #ifdef USE_INSTANCING
    wpp = instanceMatrix * wpp; wpn = mat3(instanceMatrix) * wpn;
  #endif
  vWP = (modelMatrix * wpp).xyz; vWN = normalize(mat3(modelMatrix) * wpn);
}
`;

export function buildPort(H) {
  const { M, mk, Box, Cyl, segGeo, scaleUV, projUV, bake, rng, islandHeight, glassMat, lampGlass, lin, V3, patch, rockGeo,
    makeBarrel, makeCrate, ropeCoil, fishBoxes, hangingNet } = H;
  const g = new THREE.Group(); g.name = 'port';
  const lights = [], colliders = [];
  const R = rng(4242);
  const GY = 2.0;          // shore strip / quay top height
  const DY = 1.95;         // pier deck height
  const PC = {};           // port material cache
  const once = (k, f) => PC[k] || (PC[k] = f());
  const std = (o) => new THREE.MeshStandardMaterial(o);

  /* ---------------- materials ---------------- */
  // weathering: tonal variation, rain streaks, ground dirt splash, wet/algae band at the waterline
  const weather = (m, { ground = GY + 0.4, dirt = 0.75, wet = 0, streak = 0.18, dirtCol = 0x2e2a22 } = {}) => patch(m, 'portWeather', {
    uniforms: { uPwG: { value: ground }, uPwDirt: { value: dirt }, uPwWet: { value: wet }, uPwStreak: { value: streak }, uPwDirtC: { value: new THREE.Color(dirtCol) } },
    vertPars: 'varying vec3 vWP; varying vec3 vWN;', vertMain: WORLD_VARY_VERT,
    fragPars: 'varying vec3 vWP; varying vec3 vWN; uniform float uPwG; uniform float uPwDirt; uniform float uPwWet; uniform float uPwStreak; uniform vec3 uPwDirtC;',
    afterMap: `
      float pwH = vWP.y - uPwG;
      float pwN = wNoise(vWP.xz * 1.3 + vWP.y * 0.7);
      float pwDirt = (1.0 - smoothstep(-0.05, 0.45 + pwN * 0.7, pwH)) * uPwDirt;
      float pwS = wNoise(vec2((vWP.x + vWP.z) * 2.7, vWP.y * 0.16)) * 0.7 + wNoise(vec2((vWP.x - vWP.z) * 9.0, vWP.y * 0.5)) * 0.3;
      float pwBig = wFbm(vWP.xz * 0.13 + vec2(vWP.y * 0.09));
      vec3 pwC = diffuseColor.rgb * (0.82 + 0.36 * pwBig);
      pwC *= 1.0 - smoothstep(0.5, 0.92, pwS) * uPwStreak;
      pwC = mix(pwC, uPwDirtC * (0.55 + 0.7 * wNoise(vWP.xz * 7.0 + vWP.y * 3.0)), pwDirt);
      float pwWet = (1.0 - smoothstep(-0.25, 0.85 + (pwN - 0.5) * 0.7, vWP.y)) * uPwWet;
      pwC *= mix(1.0, 0.5, pwWet);
      pwC = mix(pwC, pwC * vec3(0.55, 0.78, 0.42), pwWet * smoothstep(-0.6, 0.4, vWP.y) * (0.5 + 0.5 * pwN));
      diffuseColor.rgb = pwC;`,
    afterRough: 'roughnessFactor = mix(roughnessFactor, 1.0, pwDirt * 0.6); roughnessFactor = mix(roughnessFactor, 0.22, pwWet * 0.85);',
  });
  // painted vertical board siding (tint = paint colour, linear multipliers on a white painted-plank albedo)
  const siding = (k, color, o = {}) => once('sd_' + k, () => parallax(weather(std({
    ...pbr('distressed_painted_planks'), aoMap: tex('distressed_painted_planks_ao.jpg'), aoMapIntensity: 0.8, color, roughness: 1, metalness: 0,
  }), o), tex('distressed_painted_planks_disp.jpg'), 0.012, 'pomSiding'));
  const roofMat = (set, color) => once('rf_' + set, () => parallax(weather(std({ ...pbr(set), color, roughness: 1, metalness: 0 }), { dirt: 0, streak: 0.12 }),
    tex(set + '_disp.jpg'), 0.035, 'pomRoof'));
  const stone = (k = 'st', color = lin(0.85, 0.83, 0.8), o = {}) => once('stn_' + k, () => parallax(weather(std({ ...pbr('stone_wall_03'), color, roughness: 1, metalness: 0 }),
    { dirt: 0.35, streak: 0.1, ...o }), tex('stone_wall_03_disp.jpg'), 0.03, 'pomStone'));
  const roadMats = {};
  const road = (U, V) => roadMats[U + 'x' + V] || (roadMats[U + 'x' + V] = patch(std({
    ...pbr('gravel_road'), color: lin(0.8, 0.8, 0.8), roughness: 1, metalness: 0, alphaTest: 0.5,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }), 'portRoad', {
    uniforms: { uExt: { value: new THREE.Vector2(U, V) } },
    vertPars: 'varying vec3 vWP; varying vec3 vWN;', vertMain: WORLD_VARY_VERT,
    fragPars: 'varying vec3 vWP; varying vec3 vWN; uniform vec2 uExt;',
    afterMap: `vec2 rdU = vMapUv; float rdE = min(min(rdU.x, uExt.x - rdU.x), min(rdU.y, uExt.y - rdU.y));
      float rdN = wFbm(vWP.xz * 0.8) - 0.5 + (wNoise(vWP.xz * 4.0) - 0.5) * 0.4;
      diffuseColor.a = smoothstep(0.02, 0.12, rdE + rdN * 0.3);
      diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15))), diffuseColor.rgb, 0.35) * vec3(0.98, 0.98, 1.02);
      diffuseColor.rgb *= mix(0.72, 1.0, smoothstep(0.0, 0.5, rdE + rdN * 0.2)) * (0.85 + 0.3 * wNoise(vWP.xz * 0.35));`,
  }));

  const C = {
    red: siding('red', lin(0.5, 0.075, 0.055)),
    ochre: siding('ochre', lin(0.95, 0.56, 0.2)),
    white: siding('white', lin(1.3, 1.32, 1.36)),
    blue: siding('blue', lin(0.42, 0.55, 0.62)),
    green: siding('green', lin(0.45, 0.55, 0.42)),
    tar: siding('tar', lin(0.13, 0.115, 0.1)),
    trim: siding('trim', lin(1.4, 1.42, 1.45), { dirt: 0.3, streak: 0.1 }),
    doorG: siding('doorG', lin(0.1, 0.2, 0.13)),
    doorB: siding('doorB', lin(0.1, 0.17, 0.3)),
    doorR: siding('doorR', lin(0.28, 0.045, 0.035)),
    slate: roofMat('roof_slates_02', lin(0.8, 0.82, 0.85)),
    clay: roofMat('clay_roof_tiles_02', lin(0.85, 0.72, 0.65)),
    iron: M.roofIron(),
    stone: stone(),
    quayTop: stone('quayTop', lin(0.72, 0.7, 0.66), { dirt: 0, streak: 0 }),
    quayWall: stone('quayWall', lin(0.75, 0.74, 0.72), { dirt: 0, wet: 1, streak: 0.25, ground: -10 }),
    cap: stone('cap', lin(1.0, 0.98, 0.94), { dirt: 0, streak: 0 }),
    dock: M.dock(), dark: M.darkWood(), piling: M.piling(), steel: M.steel(),
    iron2: M.paint('portIron', 0x1b1d1f, 0.45, 0.6),
    gutter: M.paint('gutter', 0x2a2c2d, 0.25, 0.7),
    hullWhite: siding('hullW', lin(1.1, 1.08, 1.0), { dirt: 0, wet: 1, ground: -10 }),
    hullGreen: siding('hullG', lin(0.2, 0.36, 0.26), { dirt: 0, wet: 1, ground: -10 }),
    hullBlue: siding('hullB', lin(0.22, 0.34, 0.55), { dirt: 0, wet: 1, ground: -10 }),
    hullTar: siding('hullT', lin(0.16, 0.13, 0.1), { dirt: 0, wet: 1, ground: -10 }),
  };
  const winLit = glassMat(0xffa850, 0);          // shared lit-window material (LAST lampMaterials entry)
  const winDark = M.darkGlass();
  const lampMat = lampGlass(0xffb060, 0);        // lamp-post / wall-lantern glass

  /* ---------------- colliders ---------------- */
  const addCollider = (cx, cz, hx, hz, yaw = 0, cy = 0, hy = 3) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const ex = Math.abs(c) * hx + Math.abs(s) * hz, ez = Math.abs(s) * hx + Math.abs(c) * hz;
    colliders.push({ center: V3(cx, cy, cz), half: V3(hx, hy, hz), yaw, min: V3(cx - ex, cy - hy, cz - ez), max: V3(cx + ex, cy + hy, cz + ez) });
  };

  /* ---------------- generic building parts ---------------- */
  const sUV = 2.0;   // siding metres per texture tile
  /** Gable roof with ridge along local x, eaves at ±d/2, wall top at Y0. Returns ridge rise. */
  function roofOn(o, w, d, Y0, p, roof, trim, wall, { ov = 0.45, gov = 0.32, gutter = false, uv = 2.2, swap = false } = {}) {
    const rh = (d / 2) * Math.tan(p);
    if (wall) {
      const sh = new THREE.Shape(); sh.moveTo(-d / 2, 0); sh.lineTo(d / 2, 0); sh.lineTo(0, rh); sh.closePath();
      const gg = new THREE.ExtrudeGeometry(sh, { depth: w, bevelEnabled: false }).translate(0, 0, -w / 2).rotateY(Math.PI / 2);
      o.add(mk(projUV(gg, sUV, false, R()), wall, 0, Y0, 0));
    }
    const run = d / 2 + ov, sl = run / Math.cos(p) + 0.02, t = 0.09, wr = w + 2 * gov;
    for (const s of [-1, 1]) {
      const geo = Box(wr, t, sl, uv, swap, R(), R());
      if (s > 0) scaleUV(geo, 1, -1);
      const nz = s * Math.sin(p), ny = Math.cos(p);
      const mz = s * run / 2, my = Y0 + rh - run * Math.tan(p) / 2;
      o.add(mk(geo, roof, 0, my + ny * t / 2, mz + nz * t / 2, s * p, 0, 0));
      // barge boards at both gable ends
      for (const e of [-1, 1]) o.add(mk(Box(0.05, 0.22, sl + 0.04, 2), trim, e * (wr / 2 + 0.01), my - ny * 0.04, mz - nz * 0.04, s * p, 0, 0));
      // fascia + gutter + ridge cap
      const ey = Y0 + rh - run * Math.tan(p);
      o.add(mk(Box(wr, 0.2, 0.04, 2), trim, 0, ey - 0.02, s * (run + 0.02)));
      if (gutter) {
        o.add(mk(Cyl(0.065, 0.065, wr, 8, 0.5, true).rotateZ(Math.PI / 2), C.gutter, 0, ey - 0.12, s * (run + 0.1)));
        o.add(mk(Cyl(0.04, 0.04, ey - 0.12, 8), C.gutter, (w / 2 - 0.15) * (s > 0 ? 1 : -1), (ey - 0.12) / 2, s * (d / 2 + 0.06)));
      }
      o.add(mk(Box(wr + 0.02, 0.035, 0.24, 1), C.iron2, 0, Y0 + rh + t / Math.cos(p) + 0.005 - 0.11 * Math.tan(p), s * 0.11, s * p, 0, 0));
    }
    return rh;
  }

  // a window on a wall: face f(+z) b(-z) r(+x) l(-x); a = position along the wall, y = centre height (house-local)
  function windowAt(o, w, d, face, a, y, ww = 0.8, wh = 1.1, lit = R() < 0.62) {
    const q = new THREE.Group();
    const P = { f: [a, d / 2, 0], b: [-a, -d / 2, Math.PI], r: [w / 2, -a, Math.PI / 2], l: [-w / 2, a, -Math.PI / 2] }[face];
    if (face === 'r' || face === 'l') q.position.set(P[0], y, P[1]); else q.position.set(P[0], y, P[1]);
    q.rotation.y = P[2];
    const gl = mk(Box(ww, wh, 0.03), lit ? winLit : winDark, 0, 0, 0.01); gl.castShadow = false; q.add(gl);
    const T = C.trim;
    q.add(mk(Box(ww + 0.18, 0.09, 0.1), T, 0, wh / 2 + 0.045, 0.04), mk(Box(ww + 0.18, 0.09, 0.1), T, 0, -wh / 2 - 0.045, 0.04));
    q.add(mk(Box(0.09, wh, 0.1), T, -ww / 2 - 0.045, 0, 0.04), mk(Box(0.09, wh, 0.1), T, ww / 2 + 0.045, 0, 0.04));
    q.add(mk(Box(0.045, wh, 0.05), T, 0, 0, 0.03), mk(Box(ww, 0.045, 0.05), T, 0, wh * 0.18, 0.03));
    q.add(mk(Box(ww + 0.3, 0.05, 0.17), T, 0, -wh / 2 - 0.1, 0.08));
    q.add(mk(Box(ww + 0.3, 0.12, 0.07), T, 0, wh / 2 + 0.15, 0.05), mk(Box(ww + 0.4, 0.035, 0.13), T, 0, wh / 2 + 0.225, 0.065));
    o.add(q);
  }

  function doorAt(o, w, d, face, a, F, { mat = C.doorG, dw = 0.95, dh = 2.05, steps = true, lantern = true, canopy = false, barn = false } = {}) {
    const q = new THREE.Group();
    const P = { f: [a, d / 2, 0], b: [-a, -d / 2, Math.PI], r: [w / 2, -a, Math.PI / 2], l: [-w / 2, a, -Math.PI / 2] }[face];
    q.position.set(P[0], F, P[1]); q.rotation.y = P[2];
    const T = C.trim;
    if (barn) {
      for (const s of [-1, 1]) {
        q.add(mk(Box(dw / 2 - 0.02, dh, 0.07, 2, false, R()), mat, s * dw / 4, dh / 2, 0.02));
        const L = Math.hypot(dw / 2 - 0.2, dh - 0.5), ang = Math.atan2(dw / 2 - 0.2, dh - 0.5);
        q.add(mk(Box(0.14, L, 0.04, 2), mat, s * dw / 4, dh / 2, 0.075, 0, 0, s * ang));
        for (const yy of [0.25, dh - 0.25]) q.add(mk(Box(dw / 2 - 0.1, 0.14, 0.04, 2), mat, s * dw / 4, yy, 0.075));
        q.add(mk(Box(0.5, 0.05, 0.02), C.iron2, s * (dw / 2 - 0.3), dh - 0.4, 0.1), mk(Box(0.5, 0.05, 0.02), C.iron2, s * (dw / 2 - 0.3), 0.45, 0.1));
      }
      q.add(mk(Box(dw + 0.3, 0.16, 0.12), T, 0, dh + 0.08, 0.04));
      for (const s of [-1, 1]) q.add(mk(Box(0.14, dh, 0.12), T, s * (dw / 2 + 0.07), dh / 2, 0.04));
    } else {
      q.add(mk(Box(dw, dh, 0.06, 2, false, R()), mat, 0, dh / 2, 0.0));
      for (const yy of [0.5, 1.5]) q.add(mk(Box(dw - 0.2, 0.6, 0.03), mat, 0, yy, 0.04));
      for (const s of [-1, 1]) q.add(mk(Box(0.11, dh + 0.06, 0.1), T, s * (dw / 2 + 0.055), dh / 2, 0.03));
      q.add(mk(Box(dw + 0.34, 0.14, 0.1), T, 0, dh + 0.1, 0.03), mk(Box(dw + 0.44, 0.04, 0.15), T, 0, dh + 0.19, 0.05));
      q.add(mk(new THREE.SphereGeometry(0.035, 8, 6), C.steel, dw / 2 - 0.12, 1.0, 0.07));
      if (steps && F > 0.15) {
        q.add(mk(Box(dw + 0.8, F / 2, 1.0, 1.5), C.stone, 0, -F + F / 4, 0.5));
        q.add(mk(Box(dw + 0.5, F / 2, 0.5, 1.5), C.stone, 0, -F / 4, 0.25));
      }
    }
    if (lantern) {
      const lx = dw / 2 + 0.38;
      const lg = mk(Box(0.13, 0.2, 0.13), lampMat, lx, dh - 0.05, 0.16); lg.castShadow = false; q.add(lg);
      q.add(mk(new THREE.ConeGeometry(0.12, 0.09, 4).rotateY(Math.PI / 4), C.iron2, lx, dh + 0.1, 0.16));
      q.add(mk(Box(0.15, 0.03, 0.15), C.iron2, lx, dh - 0.16, 0.16), mk(Box(0.04, 0.04, 0.12), C.iron2, lx, dh + 0.02, 0.07));
    }
    if (canopy) {
      const cw = dw + 0.9;
      q.add(mk(Box(cw, 0.07, 1.15, 1.6, false), C.slate, 0, dh + 0.5, 0.56, 0.32, 0, 0));
      q.add(mk(Box(cw, 0.14, 0.04), T, 0, dh + 0.3, 1.12));
      for (const s of [-1, 1]) q.add(mk(segGeo(V3(s * cw * 0.42, dh - 0.25, 0.03), V3(s * cw * 0.42, dh + 0.42, 0.9), 0.035, 0.035, 4), T));
    }
    o.add(q);
  }

  /** Painted board house. Ridge along local x; front (door side) = local +z. */
  function house(o) {
    const q = new THREE.Group();
    const { w, d, eave, pitch, wall, roof } = o, F = o.F ?? 0.4, Y0 = F + eave;
    if (o.found !== false) q.add(mk(Box(w + 0.24, F + 0.45, d + 0.24, 2.2, false, R(), R()), C.stone, 0, (F - 0.45) / 2, 0));
    q.add(mk(Box(w, eave, d, sUV, false, R(), 0), wall, 0, F + eave / 2, 0));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) q.add(mk(Box(0.15, eave, 0.15, sUV), C.trim, sx * w / 2, F + eave / 2, sz * d / 2));
    q.add(mk(Box(w + 0.05, 0.16, d + 0.05, sUV), C.trim, 0, F + 0.08, 0));
    if (eave > 4) q.add(mk(Box(w + 0.05, 0.12, d + 0.05, sUV), C.trim, 0, F + eave * 0.5, 0));  // storey band
    const rh = roofOn(q, w, d, Y0, pitch, roof, C.trim, wall, { gutter: o.gutter !== false, ov: o.ov ?? 0.45, swap: roof === C.iron });
    for (const wd of o.windows || []) windowAt(q, w, d, ...wd);
    for (const dd of o.doors || []) doorAt(q, w, d, dd[0], dd[1], F, dd[2] || {});
    if (o.chimney) {
      const [cx, cz] = o.chimney, top = Y0 + rh + 0.75, base = Y0 + rh - Math.abs(cz) * Math.tan(pitch) - 0.6, ch = top - base;
      q.add(mk(Box(0.62, ch, 0.62, 1.4), C.stone, cx, base + ch / 2, cz));
      q.add(mk(Box(0.76, 0.1, 0.76, 1.4), M.concrete(), cx, top + 0.05, cz));
      q.add(mk(Cyl(0.11, 0.13, 0.32, 10), C.iron2, cx, top + 0.25, cz));
    }
    // gable windows (attic) for 1.5-storey houses
    if (o.attic) for (const e of [-1, 1]) windowAt(q, w, d, e > 0 ? 'r' : 'l', 0, Y0 + rh * 0.38, 0.62, 0.8);
    q.position.set(o.x, o.y ?? GY, o.z); q.rotation.y = o.ry || 0;
    g.add(q);
    return q;
  }

  function picketFence(x0, x1, z, gate = null, ry = 0, cx = 0, cz = 0) {
    const q = new THREE.Group(), T = C.trim, L = x1 - x0;
    for (let x = x0; x <= x1 + 1e-3; x += 0.13) {
      if (gate && x > gate[0] && x < gate[1]) continue;
      const hh = 0.95 + (R() - 0.5) * 0.04;
      q.add(mk(Box(0.075, hh, 0.022), T, x, hh / 2, 0, 0, 0, (R() - 0.5) * 0.04));
    }
    for (const y of [0.25, 0.75]) {
      if (gate) { q.add(mk(Box(gate[0] - x0, 0.07, 0.045), T, (x0 + gate[0]) / 2, y, -0.03)); q.add(mk(Box(x1 - gate[1], 0.07, 0.045), T, (gate[1] + x1) / 2, y, -0.03)); }
      else q.add(mk(Box(L, 0.07, 0.045), T, (x0 + x1) / 2, y, -0.03));
    }
    for (let x = x0; x <= x1 + 1e-3; x += L / Math.max(1, Math.round(L / 2.2))) q.add(mk(Box(0.1, 1.1, 0.1), T, x, 0.5, -0.06));
    q.position.set(cx, GY, cz + z); q.rotation.y = ry;
    g.add(q);
  }

  /* ================= quay, slipway, ground ================= */
  const QX0 = -19.6, QX1 = 27, QZ0 = 115.6, QZ1 = 121.6;
  {
    const qw = QX1 - QX0, qd = QZ1 - QZ0, qx = (QX0 + QX1) / 2, qz = (QZ0 + QZ1) / 2, bot = -3.5;
    const top = mk(Box(qw, 0.3, qd, 2.6, false, 0.3, 0.7), C.quayTop, qx, GY - 0.15, qz); g.add(top);
    g.add(mk(Box(qw, GY - 0.3 - bot, 0.6, 2.6), C.quayWall, qx, (GY - 0.3 + bot) / 2, QZ1 - 0.3));
    g.add(mk(Box(0.6, GY - 0.3 - bot, qd - 0.6, 2.6), C.quayWall, QX1 - 0.3, (GY - 0.3 + bot) / 2, qz - 0.3));
    g.add(mk(Box(0.6, GY - 0.3 - bot, qd - 0.6, 2.6), C.quayWall, QX0 + 0.3, (GY - 0.3 + bot) / 2, qz - 0.3));
    // granite capstones along the front edge (skip the pier gap)
    for (let x = QX0 + 0.55; x < QX1 - 0.5; x += 1.12) {
      if (Math.abs(x) < 1.9) continue;
      g.add(mk(Box(1.08, 0.28, 0.8, 1.6, false, R(), R()), C.cap, x, GY - 0.1 + (R() - 0.5) * 0.02, QZ1 - 0.4, 0, (R() - 0.5) * 0.02, 0));
    }
    for (let z = QZ0 + 0.55; z < QZ1 - 0.9; z += 1.12) g.add(mk(Box(0.8, 0.28, 1.08, 1.6, false, R(), R()), C.cap, QX1 - 0.4, GY - 0.1, z));
    addCollider(qx, qz, qw / 2, qd / 2);
    // tyre fenders hanging on the quay face
    const tyre = new THREE.TorusGeometry(0.32, 0.13, 10, 22);
    for (const x of [-14, -8, 5, 11, 17, 23]) {
      g.add(mk(tyre, M.rubber(), x, GY - 1.0, QZ1 + 0.12, 0, 0, 0));
      g.add(mk(Cyl(0.016, 0.016, 0.7, 5), M.rope(), x, GY - 0.45, QZ1 + 0.1));
    }
    // iron ladders into the water
    for (const x of [-4.5, 14]) {
      for (const s of [-0.25, 0.25]) g.add(mk(Cyl(0.025, 0.025, 4.2, 8), C.iron2, x + s, GY - 1.9, QZ1 + 0.1));
      for (let k = 0; k < 12; k++) g.add(mk(Cyl(0.018, 0.018, 0.5, 6).rotateZ(Math.PI / 2), C.iron2, x, GY - 3.6 + k * 0.32, QZ1 + 0.1));
      for (const s of [-0.25, 0.25]) g.add(mk(new THREE.TorusGeometry(0.25, 0.022, 6, 12, Math.PI).rotateY(Math.PI / 2), C.iron2, x + s, GY, QZ1 - 0.15));
    }
  }
  // slipway (concrete ramp with timber rails) in front of the boathouse
  const SLX = -23, SLA = Math.atan2(3.6, 13), SLZ0 = 117.2;
  {
    const L = Math.hypot(13, 3.6), mz = SLZ0 + 6.5, my = GY - 1.8;
    const n = [Math.cos(SLA), Math.sin(SLA)];
    const ramp = mk(Box(5.2, 0.5, L, 2.4), stone('slip', lin(0.62, 0.61, 0.58), { dirt: 0, wet: 1, ground: -10, streak: 0 }), SLX, my - n[0] * 0.25, mz - n[1] * 0.25, SLA, 0, 0);
    g.add(ramp);
    for (const s of [-1, 1]) g.add(mk(Box(0.22, 0.14, L, 2), C.dark, SLX + s * 0.9, my + n[0] * 0.07, mz + n[1] * 0.07, SLA, 0, 0));
    for (const s of [-1, 1]) g.add(mk(Box(0.5, GY + 3.5, 6, 2.6), C.quayWall, SLX + s * 2.85, (GY - 3.5) / 2, SLZ0 + 3.4));
    addCollider(SLX, SLZ0 + 4.5, 3.1, 4.6);
  }
  // gravel road + plaza (ragged alpha edges)
  const roadRect = (x0, x1, z0, z1, s = 3.2) => {
    const U = (x1 - x0) / s, V = (z1 - z0) / s;
    const geo = scaleUV(new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2), U, V);
    const m = mk(geo, road(U, V), (x0 + x1) / 2, GY + 0.025, (z0 + z1) / 2); m.castShadow = false; g.add(m);
  };
  roadRect(-31, 31, 105.4, 110.6);
  roadRect(-7, 17, 109.8, 115.9);
  for (const [x, z0] of [[-24, 103.2], [-14.5, 103.0], [-4.3, 103.9], [4.8, 103.3], [14.7, 103.8], [24, 103.0]]) roadRect(x - 0.85, x + 0.85, z0, 105.9, 1.6);

  /* ================= pier + T-head ================= */
  const PZ0 = QZ1, PZ1 = 170.2, TX = 7.4, TZ0 = 170.1, TZ1 = 176.3;
  {
    const dock = C.dock, dark = C.dark;
    for (let z = PZ0 - 0.4; z < PZ1; z += 0.5) {
      const len = Math.min(0.5, PZ1 - z);
      g.add(mk(Box(3.3, 0.08, len - 0.012, 2, true, R(), R()), dock, (R() - 0.5) * 0.05, DY - 0.04 + (R() - 0.5) * 0.015, z + len / 2, (R() - 0.5) * 0.01, (R() - 0.5) * 0.008, (R() - 0.5) * 0.008));
    }
    for (let x = -TX; x < TX - 0.01; x += 0.5) g.add(mk(Box(0.488, 0.08, TZ1 - TZ0, 2, false, R(), R()), dock, x + 0.25, DY - 0.04 + (R() - 0.5) * 0.015, (TZ0 + TZ1) / 2, (R() - 0.5) * 0.006, 0, (R() - 0.5) * 0.008));
    // edge kerbs, stringers, joists
    for (const x of [-1.72, 1.72]) g.add(mk(Box(0.14, 0.32, PZ1 - PZ0 + 0.4, 2), dark, x, DY - 0.14, (PZ0 + PZ1) / 2 - 0.2));
    for (const x of [-1.2, 0, 1.2]) g.add(mk(Box(0.2, 0.28, PZ1 - PZ0, 2), dark, x, DY - 0.22, (PZ0 + PZ1) / 2));
    for (const z of [TZ0 + 0.1, (TZ0 + TZ1) / 2, TZ1 - 0.1]) g.add(mk(Box(TX * 2, 0.28, 0.22, 2), dark, 0, DY - 0.22, z));
    for (const z of [TZ0 - 0.05, TZ1 + 0.06]) g.add(mk(Box(TX * 2 + 0.3, 0.34, 0.14, 2), dark, 0, DY - 0.13, z));
    for (const x of [-TX - 0.07, TX + 0.07]) g.add(mk(Box(0.14, 0.34, TZ1 - TZ0 + 0.25, 2), dark, x, DY - 0.13, (TZ0 + TZ1) / 2));
    // wheel guard on the T-head seaward edge
    g.add(mk(Box(TX * 2 - 1, 0.18, 0.2, 2), dark, 0, DY + 0.09, TZ1 - 0.15));
    for (let z = PZ0 + 1.5; z < PZ1; z += 2) g.add(mk(Box(3.4, 0.2, 0.18, 2), dark, 0, DY - 0.42, z));
    // pilings down to the seabed
    const posts = [];
    for (let z = PZ0 + 2.5; z <= 168.5; z += 3.5) posts.push([-1.6, z], [1.6, z]);
    for (let x = -TX + 0.2; x <= TX - 0.1; x += 2.4) posts.push([x, TZ0 + 0.05], [x, TZ1 - 0.02], [x, (TZ0 + TZ1) / 2]);
    for (const [x, z] of posts) {
      const bottom = Math.min(-2.5, islandHeight(x, z) - 0.6), top = DY + 0.1, hgt = top - bottom;
      g.add(mk(Cyl(0.17, 0.21, hgt, 10, 1.2), C.piling, x, bottom + hgt / 2, z, (R() - 0.5) * 0.03, R() * 3, (R() - 0.5) * 0.03));
    }
    for (let z = PZ0 + 2.5; z < 166; z += 7) {
      g.add(mk(segGeo(V3(-1.6, -1.4, z), V3(1.6, DY - 0.45, z + 3.5), 0.065, 0.065, 6), dark));
      g.add(mk(segGeo(V3(1.6, -1.4, z + 3.5), V3(-1.6, DY - 0.45, z + 7), 0.065, 0.065, 6), dark));
      for (const s of [-1, 1]) g.add(mk(Box(0.1, 0.24, 3.6, 2), dark, s * 1.78, DY - 0.75, z + 1.75));
    }
    // ladders
    for (const [x, z, ry] of [[1.82, 148, 0], [-1.82, 158, 0], [3, TZ1 + 0.15, Math.PI / 2]]) {
      const q = new THREE.Group();
      for (const s of [-0.22, 0.22]) q.add(mk(Cyl(0.024, 0.024, 3.6, 8), C.steel, 0, DY - 1.6, s));
      for (let k = 0; k < 10; k++) q.add(mk(Cyl(0.017, 0.017, 0.44, 6).rotateX(Math.PI / 2), C.steel, 0, DY - 3.2 + k * 0.32, 0));
      q.position.set(x, 0, z); q.rotation.y = ry; g.add(q);
    }
    addCollider(0, (PZ0 + PZ1) / 2, 1.95, (PZ1 - PZ0) / 2);
    addCollider(0, (TZ0 + TZ1) / 2, TX + 0.3, (TZ1 - TZ0) / 2 + 0.15);
  }
  // bollards (pier + quay)
  const bolPts = [[0.001, 0], [0.2, 0], [0.19, 0.04], [0.13, 0.08], [0.12, 0.34], [0.15, 0.4], [0.21, 0.45], [0.21, 0.52], [0.16, 0.56], [0.001, 0.57]].map(([r, y]) => new THREE.Vector2(r, y));
  const bolGeo = scaleUV(new THREE.LatheGeometry(bolPts, 18), 1.5, 0.6), bolMat = M.paint('bollard', 0x151719, 0.5, 0.6);
  for (const [x, y, z] of [[-1.35, DY, 138], [1.35, DY, 131], [-1.35, DY, 152.5], [1.35, DY, 162], [-6.6, DY, 175.6], [6.6, DY, 175.6], [-6.6, DY, 170.8], [6.6, DY, 170.8], [0, DY, 175.6],
    [-12, GY, 121], [-6, GY, 121], [8, GY, 121], [20, GY, 121], [26.3, GY, 117.5]]) g.add(mk(bolGeo, bolMat, x, y, z));
  // tyre fenders on the pier
  {
    const tyre = new THREE.TorusGeometry(0.3, 0.12, 10, 20);
    for (const [x, z] of [[-1.85, 137], [-1.85, 153], [1.85, 133], [1.85, 145], [-1.85, 166], [1.85, 160], [-TX - 0.2, 173.2], [TX + 0.2, 173.2]]) {
      const side = Math.abs(x) < 3;
      g.add(mk(tyre, M.rubber(), x, DY - 0.8, z, 0, side ? Math.PI / 2 : 0, 0));
      g.add(mk(Cyl(0.015, 0.015, 0.55, 5), M.rope(), x, DY - 0.35, z));
    }
    for (const x of [-4.5, -1.5, 1.5, 4.5]) { g.add(mk(tyre, M.rubber(), x, DY - 0.8, TZ1 + 0.22)); g.add(mk(Cyl(0.015, 0.015, 0.55, 5), M.rope(), x, DY - 0.35, TZ1 + 0.2)); }
  }

  /* ================= houses ================= */
  const S = Math.PI / 180;
  house({ x: -24, z: 99.6, ry: 0.03, w: 7.6, d: 5.6, eave: 3.0, pitch: 40 * S, wall: C.red, roof: C.clay, attic: true, chimney: [1.5, 0.35],
    windows: [['f', -2.4, 1.85], ['f', 2.3, 1.85], ['b', 0, 1.85], ['b', 2.4, 1.85], ['r', 0, 1.85]], doors: [['f', 0, { mat: C.doorG, canopy: true }]] });
  house({ x: -14.5, z: 99.2, ry: -0.02, w: 6.6, d: 6.0, eave: 5.4, pitch: 34 * S, wall: C.white, roof: C.slate, chimney: [-1.2, -0.3],
    windows: [['f', -2.0, 1.75], ['f', 1.9, 1.75], ['f', -2.0, 4.4], ['f', 0, 4.4], ['f', 1.9, 4.4], ['r', -1.2, 1.75], ['r', 1.2, 4.4], ['l', 0.8, 4.4], ['b', 0, 4.4], ['b', -1.6, 1.75]],
    doors: [['f', 0, { mat: C.doorB }]] });
  house({ x: -5.5, z: 100.6, ry: 0.05, w: 5.6, d: 5.0, eave: 2.9, pitch: 42 * S, wall: C.ochre, roof: C.slate, attic: true, chimney: [0.9, -0.3],
    windows: [['f', -1.5, 1.8], ['b', 0.8, 1.8], ['l', 0, 1.8]], doors: [['f', 1.2, { mat: C.doorR, canopy: true }]] });
  house({ x: 4.5, z: 99.6, ry: -0.04, w: 7.2, d: 5.8, eave: 5.2, pitch: 36 * S, wall: C.blue, roof: C.clay, chimney: [0.2, 0.3],
    windows: [['f', -2.5, 1.75], ['f', 2.4, 1.75], ['f', -2.5, 4.3], ['f', -0.6, 4.3], ['f', 1.3, 4.3], ['f', 2.9, 4.3], ['r', 0, 1.75], ['r', 0, 4.3], ['l', -1, 4.3], ['b', 1, 1.75], ['b', -1, 4.3]],
    doors: [['f', 0.3, { mat: C.doorG }]] });
  house({ x: 14.5, z: 100.5, ry: 0.06, w: 6.0, d: 5.0, eave: 3.1, pitch: 41 * S, wall: C.red, roof: C.slate, attic: true, chimney: [-1.4, 0.3],
    windows: [['f', -1.6, 1.85], ['f', 1.9, 1.85], ['l', 0, 1.85], ['b', 0, 1.85]], doors: [['f', 0.2, { mat: C.doorG, canopy: true }]] });
  house({ x: 24, z: 99.2, ry: -0.07, w: 7.0, d: 6.0, eave: 5.4, pitch: 33 * S, wall: C.white, roof: C.clay, chimney: [1.6, -0.3],
    windows: [['f', -2.3, 1.75], ['f', 2.3, 1.75], ['f', -2.3, 4.4], ['f', 0, 4.4], ['f', 2.3, 4.4], ['l', 0, 1.75], ['l', 0, 4.4], ['r', 1, 4.4], ['b', 0, 1.75]],
    doors: [['f', 0, { mat: C.doorR }]] });
  // back row (slightly up the slope: sit on a taller stone plinth)
  for (const [x, z, wall, roof, ry] of [[-19, 90.5, C.ochre, C.slate, 0.1], [-2, 90, C.white, C.clay, -0.06], [10, 90.8, C.red, C.slate, 0.04], [20.5, 91, C.green, C.clay, -0.1]]) {
    const hs = [[-3.3, -2.8], [3.3, -2.8], [-3.3, 2.8], [3.3, 2.8], [0, 3.6]].map(([dx, dz]) => islandHeight(x + dx, z + dz));
    const lo = Math.min(...hs), hi = Math.max(...hs), F = hi - lo + 0.45;
    house({ x, z, y: lo - 0.05, ry, w: 6.0, d: 5.0, eave: 3.0, pitch: 40 * S, wall, roof, attic: true, chimney: [-1.3, 0.3], F,
      windows: [['f', -1.6, F + 1.4], ['f', 1.7, F + 1.4], ['b', 0, F + 1.4]], doors: [['f', 0.1, { mat: C.doorB }]] });
  }
  // picket fences / gardens
  picketFence(-27.6, -20.4, 104.6, [-24.6, -23.4]);
  picketFence(-8.1, -2.9, 104.4, [-4.9, -3.7]);
  picketFence(11.6, 17.4, 104.4, [14.0, 15.4]);

  /* ================= boathouse (naust), net shed, fish stall ================= */
  {
    // naust: gable faces the slipway (local +x -> world +z)
    const q = house({ x: SLX, z: 114.0, ry: -Math.PI / 2, w: 6.8, d: 5.6, eave: 2.6, pitch: 38 * S, wall: C.red, roof: C.iron, F: 0.12, found: false, gutter: false, ov: 0.35,
      windows: [['l', 0, 3.2, 0.7, 0.6], ['f', -1.5, 1.6, 0.7, 0.6], ['b', 1.5, 1.6, 0.7, 0.6]],
      doors: [['r', 0, { barn: true, dw: 3.6, dh: 2.4, mat: C.red, lantern: true }]] });
    q.add(mk(Box(7.0, 0.25, 5.8, 2), C.stone, 0, 0.0, 0));
    // net shed (black tar boards, corrugated roof)
    house({ x: 20.5, z: 113.0, ry: 0.02, w: 6.4, d: 4.6, eave: 2.7, pitch: 30 * S, wall: C.tar, roof: C.iron, F: 0.15, gutter: false, ov: 0.35,
      windows: [['l', 0, 1.6, 0.7, 0.6], ['b', 0, 1.6, 0.7, 0.6]], doors: [['f', -0.6, { barn: true, dw: 2.6, dh: 2.3, mat: C.tar }]] });
    // fish stall: counter, posts, lean-to roof, sign
    const st = new THREE.Group();
    st.add(mk(Box(3.6, 0.95, 1.0, 2), C.white, 0, 0.475, 0));
    st.add(mk(Box(3.8, 0.06, 1.15, 2), C.dock, 0, 0.98, 0.02));
    for (const [px, pz, ph] of [[-1.8, -0.55, 2.8], [1.8, -0.55, 2.8], [-1.8, 0.75, 2.35], [1.8, 0.75, 2.35]]) st.add(mk(Box(0.12, ph, 0.12, 2), C.trim, px, ph / 2, pz));
    st.add(mk(Box(4.3, 0.08, 1.9, 1.6, true), C.iron, 0, 2.62, 0.1, 0.24, 0, 0));
    st.add(mk(Box(3.6, 2.0, 0.08, 2), C.white, 0, 1.8, -0.62));
    const ice = M.plastic('ice', 0xdfe8ec);
    for (let k = 0; k < 4; k++) { const b = fishBoxes(1, 0xe6e4dc); b.position.set(-1.25 + k * 0.83, 1.01, 0.05); st.add(b); st.add(mk(Box(0.72, 0.04, 0.42), ice, -1.25 + k * 0.83, 1.25, 0.05)); }
    const sign = signMat('FISK', '#e9e3d2', '#1d3046');
    st.add(mk(new THREE.BoxGeometry(2.4, 0.55, 0.06), sign, 0, 2.95, 0.98, 0.0, 0, 0));
    st.add(mk(Box(2.5, 0.08, 0.1), C.dark, 0, 3.25, 0.98), mk(Box(2.5, 0.08, 0.1), C.dark, 0, 2.65, 0.98));
    st.position.set(9, GY, 113.6); st.rotation.y = 0.04; g.add(st);
    // naust sign
    const ns = mk(new THREE.BoxGeometry(1.8, 0.42, 0.05), signMat('NAUST', '#d8cfb8', '#5a1410'), SLX, GY + 3.2, 117.47); g.add(ns);
  }

  /* ================= crane, net rack, firewood ================= */
  {
    const yellow = M.paint('crane', 0xb88a1c, 0.5, 0.4);
    const crane = new THREE.Group();
    crane.add(mk(Box(1.6, 0.4, 1.6, 2), M.concrete(), 0, 0.2, 0));
    crane.add(mk(Cyl(0.2, 0.26, 5.6, 16, 1.5), yellow, 0, 3.2, 0));
    crane.add(mk(Box(0.8, 0.7, 0.9, 1.5), yellow, 0, 5.8, -0.15));
    const tipZ = 7.1 * Math.cos(0.3), tipY = 5.9 + 7.1 * Math.sin(0.3);
    for (const s of [-1, 1]) crane.add(mk(segGeo(V3(s * 0.18, 5.9, 0.2), V3(s * 0.05, tipY, tipZ), 0.06, 0.05, 6), yellow));
    for (let k = 0; k < 7; k++) {
      const t0 = k / 7, t1 = (k + 1) / 7, P = (t, s) => V3(s * (0.18 - 0.13 * t), 5.9 + (tipY - 5.9) * t, 0.2 + (tipZ - 0.2) * t);
      crane.add(mk(segGeo(P(t0, -1), P(t1, 1), 0.02, 0.02, 4), yellow));
    }
    crane.add(mk(segGeo(V3(0, 6.2, -0.5), V3(0, tipY + 0.1, tipZ), 0.012, 0.012, 4), C.steel));
    crane.add(mk(segGeo(V3(0, tipY, tipZ), V3(0, 2.4, tipZ), 0.01, 0.01, 4), M.paint('cable', 0x222222, 0, 0.8)));
    crane.add(mk(Box(0.18, 0.3, 0.12), yellow, 0, 2.4, tipZ));
    crane.add(mk(new THREE.TorusGeometry(0.12, 0.025, 6, 12, Math.PI * 1.4), C.steel, 0, 2.15, tipZ, 0, 0, Math.PI * 0.8));
    crane.position.set(4.6, GY, 120.3); crane.rotation.y = 0.5; g.add(crane);
    // net rack next to the net shed
    const rack = new THREE.Group();
    for (const x of [-2.4, 0, 2.4]) rack.add(mk(Cyl(0.08, 0.1, 3, 8, 1.5), C.dark, x, 1.5, 0));
    rack.add(mk(Box(5.2, 0.12, 0.12, 2), C.dark, 0, 2.9, 0));
    const net = hangingNet(4.6, 2.3, 3); net.position.set(0, 1.7, 0.06); rack.add(net);
    rack.position.set(29.3, GY, 113.6); rack.rotation.y = -1.5; g.add(rack);
    const pile = hangingNet(2.2, 1.6, 9); pile.rotation.set(-Math.PI / 2 + 0.25, 0, 0.3); pile.position.set(16.2, GY + 0.18, 117.6); g.add(pile);
    // firewood stack against the white house
    const logs = [];
    for (let row = 0; row < 7; row++) for (let k = 0; k < 24; k++) {
      const z = 97.0 + k * 0.17 + (row % 2) * 0.085, y = GY + 0.1 + row * 0.155;
      logs.push([-18.25 + (R() - 0.5) * 0.06, y, z, 0.07 + R() * 0.02, R()]);
    }
    const logGeo = Cyl(1, 1, 0.5, 7, 0.5).rotateZ(Math.PI / 2);
    const lm = new THREE.InstancedMesh(logGeo, M.bark(), logs.length), o3 = new THREE.Object3D();
    logs.forEach(([x, y, z, r, rr], i) => { o3.position.set(x, y, z); o3.rotation.set(rr * 6, 0, 0); o3.scale.set(1, r, r); o3.updateMatrix(); lm.setMatrixAt(i, o3.matrix); });
    lm.castShadow = lm.receiveShadow = true; g.add(lm);
    g.add(mk(Box(0.75, 0.06, 4.4, 1.6, true), C.iron, -18.3, GY + 1.3, 99.0, 0, 0, 0.2));
  }

  /* ================= boats ================= */
  const boats = [];
  /** Nordic double-ended clinker rowing boat (faering). Origin at deck level centre; keel ~ -D. */
  function faering(L, B, D, hull, seed) {
    const q = new THREE.Group(), NS = 28, NR = 20;
    const pos = [], uv = [], idx = [];
    const shape = (u) => {
      const e = Math.sin(Math.PI * u);
      return { b: 0.5 * B * Math.pow(e, 0.6), top: 0.32 * D * Math.pow(2 * u - 1, 2) * 1.6, dep: D * (0.25 + 0.75 * Math.pow(e, 0.45)) };
    };
    for (let i = 0; i <= NS; i++) {
      const u = i / NS, z = (u - 0.5) * L, { b, top, dep } = shape(u);
      for (let j = 0; j <= NR; j++) {
        const v = j / NR * 2 - 1, a = v * Math.PI / 2, strake = (Math.abs(j - NR / 2) % 2) * 0.012;
        const x = Math.sin(a) * (b + strake * Math.sign(v)), y = top - dep * Math.pow(Math.cos(a), 0.75) - strake * 0.3;
        pos.push(x, y, z); uv.push(v * 1.6, z / 1.8);
      }
    }
    for (let i = 0; i < NS; i++) for (let j = 0; j < NR; j++) {
      const a = i * (NR + 1) + j, b2 = a + NR + 1;
      idx.push(a, b2, a + 1, a + 1, b2, b2 + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx); geo.computeVertexNormals();
    hull.side = THREE.DoubleSide;
    q.add(mk(geo, hull));
    for (const s of [-1, 1]) {
      const pts = [];
      for (let i = 1; i < NS; i++) { const u = i / NS, sh = shape(u); pts.push(V3(s * sh.b, sh.top + 0.02, (u - 0.5) * L)); }
      q.add(mk(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.035, 5), C.dark));
    }
    for (const e of [-1, 1]) q.add(mk(segGeo(V3(0, -D * 0.3, e * L * 0.47), V3(0, 0.32 * D * 1.6 + 0.12, e * L * 0.505), 0.04, 0.035, 5), C.dark));
    for (const u of [0.36, 0.62]) { const sh = shape(u); q.add(mk(Box(sh.b * 2 - 0.06, 0.04, 0.22, 1), C.dock, 0, sh.top - 0.22, (u - 0.5) * L)); }
    q.add(mk(Box(B * 0.32, 0.025, L * 0.6, 1), C.dock, 0, -D * 0.78, 0));
    const r2 = rng(seed);
    for (const s of [-1, 1]) q.add(mk(Cyl(0.025, 0.025, L * 0.75, 6).rotateX(Math.PI / 2), C.dock, s * B * 0.18, -D * 0.6 + 0.08, (r2() - 0.5) * 0.3, 0, s * 0.06, 0));
    return q;
  }
  const mooredBoat = (x, z, ry, L, B, D, hull, seed, bob = true) => {
    const q = faering(L, B, D, hull, seed);
    bake(q); q.traverse((o) => { if (o.isMesh) o.userData.keep = true; });
    q.position.set(x, D * 0.55, z); q.rotation.y = ry;
    if (bob) {
      const ph = seed * 1.7, base = q.position.y, hullMesh = q.children.find((c) => c.isMesh);
      if (hullMesh) hullMesh.onBeforeRender = () => {
        const t = performance.now() / 1000;
        q.position.y = base + Math.sin(t * 0.9 + ph) * 0.05;
        q.rotation.z = Math.sin(t * 0.7 + ph * 2) * 0.035; q.rotation.x = Math.sin(t * 0.55 + ph) * 0.015;
      };
    }
    g.add(q); boats.push(q);
    addCollider(x, z, B / 2 + 0.15, L / 2 + 0.1, ry);
    return q;
  };
  mooredBoat(-3.0, 140, 0.03, 5.2, 1.55, 0.6, C.hullWhite, 1);
  mooredBoat(-3.1, 156, -0.02, 4.6, 1.45, 0.55, C.hullGreen, 2);
  mooredBoat(-5.0, 168.2, Math.PI / 2 + 0.04, 5.6, 1.7, 0.65, C.hullBlue, 3);
  mooredBoat(3.1, 128.5, 0.05, 4.4, 1.4, 0.55, C.hullTar, 4);
  // mooring lines (slack catenaries to the bollards / pier)
  const line = (a, b, sag = 0.35) => {
    const pts = []; for (let k = 0; k <= 10; k++) { const t = k / 10, p = V3().lerpVectors(a, b, t); p.y -= Math.sin(Math.PI * t) * sag; pts.push(p); }
    g.add(mk(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.016, 4), M.rope()));
  };
  line(V3(-3.0, 0.75, 137.5), V3(-1.35, DY + 0.5, 138)); line(V3(-3.0, 0.75, 142.6), V3(-1.75, DY, 144));
  line(V3(-3.1, 0.7, 158.2), V3(-1.35, DY + 0.5, 152.5), 0.6); line(V3(-2.5, 0.7, 170.2 - 2.0), V3(-1.75, DY, 169.5), 0.2);
  line(V3(3.1, 0.7, 126.4), V3(1.35, DY + 0.5, 131), 0.5);
  // boat hauled up on the slipway + one upside-down on trestles by the naust
  {
    const L = Math.hypot(13, 3.6), z = SLZ0 + 3.4, t = (z - SLZ0) / 13, y = GY - t * 3.6;
    const q = faering(4.8, 1.5, 0.6, C.hullWhite, 7); q.position.set(SLX, y + 0.75, z); q.rotation.set(SLA, 0, 0.05); g.add(q);
    for (const s of [-1, 1]) g.add(mk(Box(0.15, 0.4, 0.9), C.dark, SLX + s * 0.55, y + 0.12, z, SLA, 0, 0));
    const u = faering(4.2, 1.35, 0.55, C.hullGreen, 8); u.rotation.set(0, 0.5, Math.PI); u.position.set(-15.5, GY + 0.95, 113.8); g.add(u);
    for (const e of [-1, 1]) {
      const tr = new THREE.Group();
      tr.add(mk(Box(1.3, 0.08, 0.12), C.dark, 0, 0.62, 0));
      for (const s of [-1, 1]) tr.add(mk(Box(0.07, 0.68, 0.07), C.dark, s * 0.5, 0.31, 0, 0, 0, s * 0.12));
      tr.position.set(-15.5 + Math.sin(0.5) * e * 1.3, GY, 113.8 + Math.cos(0.5) * e * 1.3); tr.rotation.y = 0.5; g.add(tr);
    }
    void L;
  }

  /* ================= breakwater ================= */
  {
    const P = [V3(-62, 0, 127), V3(-53, 0, 141), V3(-43, 0, 155), V3(-32, 0, 165), V3(-22.5, 0, 170.5)];
    const geos = rockGeo ? [rockGeo(901, 3), rockGeo(902, 3), rockGeo(903, 3)] : [new THREE.IcosahedronGeometry(1, 2)];
    const lists = geos.map(() => []);
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1], len = a.distanceTo(b), dir = V3().subVectors(b, a).normalize(), nrm = V3(dir.z, 0, -dir.x);
      let any = false;
      for (let s = 0; s < len; s += 1.9) {
        const c = V3().copy(a).addScaledVector(dir, s);
        const hb = islandHeight(c.x, c.z);
        if (hb > 1.2) continue;
        any = true;
        for (const off of [-2.6, -0.9, 0.9, 2.6]) {
          const p = V3().copy(c).addScaledVector(nrm, off + (R() - 0.5) * 0.8).addScaledVector(dir, (R() - 0.5) * 0.9);
          const inner = Math.abs(off) < 1.5, sc = inner ? 1.5 + R() * 0.9 : 1.2 + R() * 0.8;
          lists[(R() * geos.length) | 0].push([p.x, (inner ? 0.35 : -0.55) + R() * 0.45, p.z, R() * 6.28, sc, (R() - 0.5) * 1.1, (R() - 0.5) * 1.1]);
        }
        const bed = Math.min(-0.8, islandHeight(c.x, c.z));
        lists[(R() * geos.length) | 0].push([c.x, bed * 0.5 - 0.4, c.z, R() * 6.28, 2.6 + R() * 0.6, 0, 0]);
      }
      if (any) addCollider((a.x + b.x) / 2, (a.z + b.z) / 2, 3.4, len / 2 + 0.6, Math.atan2(b.x - a.x, b.z - a.z));
    }
    const o3 = new THREE.Object3D();
    geos.forEach((geo, k) => {
      const L = lists[k]; if (!L.length) return;
      const im = new THREE.InstancedMesh(geo, M.rockSea(), L.length);
      L.forEach(([x, y, z, ry, s, rx, rz], i) => { o3.position.set(x, y, z); o3.rotation.set(rx, ry, rz); o3.scale.set(s * (0.9 + R() * 0.3), s * (0.7 + R() * 0.3), s); o3.updateMatrix(); im.setMatrixAt(i, o3.matrix); });
      im.castShadow = im.receiveShadow = true; g.add(im);
    });
  }

  /* ================= buoys ================= */
  const buoyMat = propMaterial('ocean_buoy', { emissive: true });
  {
    const marks = [[-19.0, 174.5, 1.5], [23, 183, 1.4]];
    const bm = instancedProp('ocean_buoy', marks.map(([x, z, s]) => [x, 0.81 * s - 0.55, z, R() * 6, s]), { emissive: true });
    g.add(bm);
    for (const [x, z, s] of marks) addCollider(x, z, 0.6 * s, 0.6 * s);
    // mooring buoys
    const bmat = M.plastic('mbuoy', 0xd2561e), wmat = M.plastic('mbuoyW', 0xe6e2d8);
    for (const [x, z] of [[-11, 147], [-14.5, 159], [-9.5, 133]]) {
      g.add(mk(new THREE.SphereGeometry(0.42, 18, 12), bmat, x, 0.12, z));
      g.add(mk(new THREE.TorusGeometry(0.42, 0.04, 6, 20).rotateX(Math.PI / 2), wmat, x, 0.14, z));
      g.add(mk(new THREE.TorusGeometry(0.07, 0.015, 5, 10), C.steel, x, 0.58, z));
      addCollider(x, z, 0.5, 0.5);
    }
  }

  /* ================= props ================= */
  {
    // glTF props (instanced)
    g.add(instancedProp('barrel_03', [[18.2, GY, 115.8, 0.3, 1], [18.85, GY, 116.2, 1.2, 1], [18.4, GY, 116.75, 2.1, 1], [24.6, GY, 115.4, 0.5, 1], [-17.9, GY, 116.4, 0.2, 1],
      [-6.4, DY, 172.2, 0.7, 1], [12.8, GY, 117.0, 1.1, 1], [19.0, GY + 0.93, 116.3, 2.6, 1]]));
    g.add(instancedProp('wooden_crate_01', [[-9.5, GY, 117.0, 0.2, 1.35], [-9.4, GY + 0.46, 117.05, 0.25, 1.35], [-8.4, GY, 117.3, -0.15, 1.35], [6.5, DY, 174.2, 1.5, 1.3],
      [11.8, GY, 115.9, 0.05, 1.35], [-16.9, GY, 103.3, 0.3, 1.2], [22.5, GY, 117.3, 0.1, 1.35]]));
    g.add(instancedProp('wooden_bucket_01', [[-8.9, GY, 118.2, 0.3, 1.2], [1.1, DY, 166, 1, 1.2], [10.8, GY, 114.4, 2.2, 1.2], [-19.0, GY, 115.0, 0.7, 1.2], [-3.3, GY, 104.0, 0.2, 1.1]]));
    g.add(instancedProp('painted_wooden_bench', [[-12.4, GY, 103.1, 0, 1.15], [3.0, DY, 175.4, 0, 1.15], [21.6, GY, 103.6, 0, 1.15], [-1.2, GY, 116.4, Math.PI, 1.15]], { metal: 0 }));
    g.add(instancedProp('lifebuoy', [[1.86, DY + 0.95, 134, Math.PI / 2, 1], [-3.5, DY + 0.95, TZ1 + 0.08, 0, 1], [-10.5, GY + 0.95, QZ1 - 0.05, 0, 1]]));
    // lifebuoy boards
    for (const [x, y, z, ry] of [[1.78, DY, 134, Math.PI / 2], [-3.5, DY, TZ1 - 0.02, 0], [-10.5, GY, QZ1 - 0.15, 0]]) {
      const q = new THREE.Group();
      q.add(mk(Box(0.12, 1.75, 0.12, 2), C.dark, 0, 0.875, -0.1));
      q.add(mk(Box(0.95, 0.95, 0.04, 2), C.white, 0, 1.05, -0.03));
      q.add(mk(Box(0.06, 0.06, 0.12), C.steel, 0, 1.38, 0.04));
      q.position.set(x, y, z); q.rotation.y = ry; g.add(q);
    }
    // procedural wooden barrels / crates / fish boxes / rope / lobster pots
    for (const [x, y, z, c] of [[-4, GY, 117.6], [-3.4, GY, 118.3], [21.8, GY, 115.6], [-0.8, DY, 158], [-19.3, GY, 111.6], [-18.7, GY, 112.3], [7.4, GY, 116.4]]) {
      const b = makeBarrel('wood', c); b.position.set(x, y + 0.45, z); b.rotation.y = R() * 3; g.add(b);
    }
    for (const [x, y, z, sz] of [[-6.0, GY, 117.2, 1], [-6.2, GY + 1, 117.3, 0.8], [-7.2, GY, 117.9, 0.9], [0.65, DY, 164.5, 0.8], [-5.5, DY, 174.4, 1],
      [15.6, GY, 116.0, 1.1], [16.7, GY, 116.4, 0.8], [-2.2, GY, 112.0, 0.9], [16.4, GY, 111.6, 0.9]]) {
      const c = makeCrate(sz, R); c.position.set(x, y + sz / 2, z); c.rotation.y = R() * 1.5; g.add(c);
    }
    for (const [x, y, z] of [[-0.75, DY, 124.5], [0.8, DY, 151], [3.6, DY, 172.6], [-2.8, GY, 118.9], [9.8, GY, 120.4], [-5.4, DY, 171.6]]) { const r = ropeCoil(); r.position.set(x, y, z); g.add(r); }
    for (const [x, y, z, n, c] of [[-4.5, DY, 172.8, 3, 0x2a5c8f], [8.0, GY, 115.6, 4, 0xc8c2b0], [-0.6, GY, 113.6, 2, 0x2a5c8f], [5.8, DY, 172.0, 2, 0xb04a22], [1.2, GY, 117.4, 3, 0xb04a22]]) {
      const f = fishBoxes(n, c); f.position.set(x, y, z); f.rotation.y = R() * 0.6; g.add(f);
    }
    // lobster pots: timber base, half-round net, hoops
    const pot = (x, y, z, ry) => {
      const q = new THREE.Group();
      q.add(mk(Box(0.9, 0.04, 0.58, 1), C.dark, 0, 0.02, 0));
      const net = mk(new THREE.CylinderGeometry(0.28, 0.28, 0.88, 14, 1, true, -Math.PI / 2, Math.PI).rotateZ(Math.PI / 2), M.net(), 0, 0.04, 0);
      scaleUV(net.geometry, 5, 5); q.add(net);
      for (const xx of [-0.4, 0, 0.4]) q.add(mk(new THREE.TorusGeometry(0.28, 0.012, 4, 14, Math.PI).rotateY(Math.PI / 2), C.dark, xx, 0.04, 0));
      q.position.set(x, y, z); q.rotation.y = ry; g.add(q);
    };
    let k = 0;
    for (const [bx, bz] of [[-12.5, 117.8], [13.8, 118.3]]) for (let row = 0; row < 3; row++) for (let c = 0; c < 3 - row; c++) pot(bx + c * 0.95 + row * 0.47, GY + row * 0.33, bz + (k++ % 2) * 0.05, (R() - 0.5) * 0.1);
  }

  /* ================= lamp posts ================= */
  {
    const postMat = M.paint('lamppost', 0x1a1c1e, 0.3, 0.6);
    const postGeo = scaleUV(new THREE.LatheGeometry([[0.001, 0], [0.13, 0], [0.13, 0.25], [0.08, 0.35], [0.06, 1.2], [0.045, 3.3], [0.001, 3.3]].map(([r, y]) => new THREE.Vector2(r, y)), 16), 1, 2);
    const lamp = (x, y, z, ry, withLight) => {
      const o = new THREE.Group();
      o.add(mk(postGeo, postMat));
      o.add(mk(segGeo(V3(0, 3.1, 0), V3(0.45, 3.2, 0), 0.025, 0.02, 6), postMat));
      o.add(mk(segGeo(V3(0, 2.75, 0), V3(0.3, 3.15, 0), 0.015, 0.015, 5), postMat));
      const gl = mk(Cyl(0.15, 0.11, 0.32, 12), lampMat, 0.45, 2.98, 0); gl.castShadow = false; o.add(gl);
      o.add(mk(new THREE.ConeGeometry(0.24, 0.16, 16), postMat, 0.45, 3.2, 0));
      o.add(mk(Cyl(0.13, 0.13, 0.04, 12), postMat, 0.45, 2.81, 0));
      if (withLight) { const L = new THREE.PointLight(0xffb060, 0, 25, 2); L.position.set(0.45, 2.85, 0); o.add(L); lights.push(L); }
      o.position.set(x, y, z); o.rotation.y = ry; g.add(o);
    };
    lamp(-1.5, DY, 146, 0, true); lamp(6.9, DY, 175.9, Math.PI / 2 + 0.6, true); lamp(10.5, GY, 120.9, -Math.PI / 2, true); lamp(-8, GY, 110.9, Math.PI / 2, true);
    lamp(1.5, DY, 130, Math.PI, false); lamp(1.5, DY, 162, Math.PI, false); lamp(-6.9, DY, 175.9, Math.PI / 2 - 0.6, false);
    lamp(9, GY, 105.1, -Math.PI / 2, false); lamp(-20, GY, 105.1, -Math.PI / 2, false); lamp(27.5, GY, 110.9, Math.PI / 2, false); lamp(-15, GY, 120.9, -Math.PI / 2, false);
  }

  bake(g);
  // lampMaterials: main sets emissiveIntensity n*12 for all and n*5 for the LAST entry (shared lit-window glass)
  g.userData.lampMaterials = [lampMat, buoyMat, winLit];
  g.userData.boats = boats;
  return { group: g, lights, colliders };

  /* ---------------- helpers (hoisted) ---------------- */
  function signMat(text, bg, fg) {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    const cx = cv.getContext('2d');
    cx.fillStyle = bg; cx.fillRect(0, 0, 512, 128);
    for (let i = 0; i < 2200; i++) { cx.fillStyle = `rgba(60,45,30,${Math.random() * 0.08})`; cx.fillRect(Math.random() * 512, Math.random() * 128, 1 + Math.random() * 30, 1); }
    cx.strokeStyle = fg; cx.lineWidth = 6; cx.strokeRect(10, 10, 492, 108);
    cx.fillStyle = fg; cx.font = 'bold 76px Georgia, "Times New Roman", serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
    cx.fillText(text, 256, 68);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    return std({ map: t, roughness: 0.85, metalness: 0 });
  }
}
