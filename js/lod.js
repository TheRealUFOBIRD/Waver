// Waver — generic distance-LOD registry for whole objects (terrain meshes, town props, future islands).
// Instanced vegetation uses its own per-instance crossfade (nature/vegetation.js); this handles objects.
import * as THREE from 'three';

const entries = [];
let last = -1e9;
const HYST = 0.06;   // 6% hysteresis so objects don't toggle at the boundary

/**
 * Register LOD ranges for one location.
 * levels: [{ object, max }] sorted by max ascending; the first level whose max >= distance is shown.
 * Use max = Infinity for the last level. Objects of other levels are hidden.
 */
export function addLOD(center, levels) {
  const e = { center: center.clone(), levels, cur: -1, kind: 'levels' };
  entries.push(e);
  return e;
}

/** Hide `object` beyond `maxDist` metres from `center` (or the object's own world position). */
export function addCull(object, maxDist, center = null) {
  if (!center) { object.updateWorldMatrix(true, false); center = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld); }
  const e = { center: center.clone(), object, max: maxDist, kind: 'cull', vis: true };
  entries.push(e);
  return e;
}

export function updateLOD(camera, force = false) {
  const now = performance.now();
  if (!force && now - last < 100) return;
  last = now;
  const cp = camera.position;
  for (const e of entries) {
    const d = Math.hypot(e.center.x - cp.x, e.center.z - cp.z);
    if (e.kind === 'cull') {
      const lim = e.max * (e.vis ? 1 + HYST : 1 - HYST);
      const v = d < lim;
      if (v !== e.vis) { e.vis = v; e.object.visible = v; }
      continue;
    }
    let k = e.levels.length - 1;
    for (let i = 0; i < e.levels.length; i++) {
      const lim = e.levels[i].max * (i === e.cur ? 1 + HYST : 1 - HYST);
      if (d < lim) { k = i; break; }
    }
    if (k !== e.cur) {
      e.cur = k;
      e.levels.forEach((l, i) => { l.object.visible = i === k; });
    }
  }
}
