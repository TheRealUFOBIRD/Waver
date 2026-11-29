import * as THREE from 'three';

const G = 9.8;
// buoyancy sample points (local x = right, z = back): bow, stern, port, starboard
const PTS = [[0, -3.2], [0, 3.0], [-1.2, 0], [1.2, 0]];
// hull footprint for static collisions: circles along the keel (offset along forward, metres) -> ~7 m x 2.7 m
const HULL_OFF = [-2.15, -0.72, 0.72, 2.15], HULL_R = 1.35;
const HULL_I = 4.7;   // yaw inertia / mass  (~ (L^2 + B^2) / 12)
const BOUNCE = 0.25;

/** Normalised collider: accepts { center, half, yaw } oriented boxes or plain { min, max } AABBs. */
function colliderData(c) {
  if (c._cd) return c._cd;
  let cx, cz, hx, hz, yaw = c.yaw || 0;
  if (c.center && c.half) { cx = c.center.x; cz = c.center.z; hx = c.half.x; hz = c.half.z; }
  else { cx = (c.min.x + c.max.x) / 2; cz = (c.min.z + c.max.z) / 2; hx = (c.max.x - c.min.x) / 2; hz = (c.max.z - c.min.z) / 2; yaw = 0; }
  const co = Math.cos(yaw), si = Math.sin(yaw), ex = Math.abs(co) * hx + Math.abs(si) * hz, ez = Math.abs(si) * hx + Math.abs(co) * hz;
  return (c._cd = { cx, cz, hx, hz, co, si, r: Math.hypot(ex, ez) });
}

export class Boat {
  constructor(model, ocean, terrainFn) {
    this.mesh = model;
    this.ocean = ocean;
    this.terrain = terrainFn;
    this.pos = new THREE.Vector3(0, 0, 0);
    this.vel = new THREE.Vector3();
    this.vy = 0;
    this.yaw = 0; this.yawRate = 0;
    this.pitch = 0; this.pitchVel = 0;
    this.roll = 0; this.rollVel = 0;
    this.throttle = 0; this.rudder = 0;
    this.input = { fwd: false, back: false, left: false, right: false };
    this.enabled = true;
    this.colliders = [];   // static obstacles (see colliderData); set by main: boat.colliders = port.colliders
    this.impact = 0;       // strongest collision impulse of the last update (m/s), e.g. for sfx / camera shake
  }

  place(x, z, yaw) {
    this.pos.set(x, 0, z); this.vel.set(0, 0, 0); this.vy = 0;
    this.yaw = yaw; this.yawRate = 0; this.pitch = this.roll = this.pitchVel = this.rollVel = 0;
    this.throttle = 0;
  }

  get speed() { return Math.hypot(this.vel.x, this.vel.z); }
  get heading() { // 0 = north (-z), clockwise
    return ((-this.yaw * 180) / Math.PI % 360 + 360) % 360;
  }

  update(dt, wind, windAngle) {
    dt = Math.min(dt, 0.05);
    const inp = this.enabled ? this.input : {};
    if (inp.fwd) this.throttle = Math.min(1, this.throttle + dt * 0.6);
    if (inp.back) this.throttle = Math.max(-0.5, this.throttle - dt * 0.6);
    const steer = (inp.left ? 1 : 0) - (inp.right ? 1 : 0);
    this.rudder += (steer - this.rudder) * Math.min(1, dt * 4);

    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const fx = -sy, fz = -cy;        // forward
    const rx = cy, rz = -sy;         // right

    // buoyancy
    const f = PTS.map(([lx, lz]) => {
      const wx = this.pos.x + rx * lx - fx * lz, wz = this.pos.z + rz * lx - fz * lz;
      const h = this.ocean.heightAt(wx, wz);
      let py = this.pos.y;
      if (lz < 0) py += Math.sin(this.pitch) * 3.2; else if (lz > 0) py -= Math.sin(this.pitch) * 3.0;
      if (lx > 0) py += Math.sin(this.roll) * 1.2; else if (lx < 0) py -= Math.sin(this.roll) * 1.2;
      const d = THREE.MathUtils.clamp(h - py + 0.6, 0, 2.2);
      return (d / 0.6) * G;
    });
    const avg = (f[0] + f[1] + f[2] + f[3]) / 4;
    const submerged = avg > 0.1;
    this.vy += (avg - G - this.vy * (submerged ? 2.4 : 0.1)) * dt;
    this.pos.y += this.vy * dt;

    const u = this.vel.x * fx + this.vel.z * fz;       // forward speed
    const lat = this.vel.x * rx + this.vel.z * rz;     // lateral speed
    this.pitchVel += ((f[0] - f[1]) * 0.3 - this.pitchVel * 2.2 - (this.throttle * 0.02)) * dt;
    this.rollVel += ((f[3] - f[2]) * 0.8 - this.rollVel * 1.8 - this.yawRate * u * 0.08) * dt;
    this.pitch += this.pitchVel * dt;
    this.roll += this.rollVel * dt;

    // propulsion & drag (only when in water)
    const grip = submerged ? 1 : 0.15;
    let ax = 0, az = 0;
    const thrust = this.throttle * (this.throttle > 0 ? 3.0 : 1.6) * grip;
    const drag = 0.045 * u * Math.abs(u) + 0.25 * u;
    ax += fx * (thrust - drag) - rx * lat * 1.6 * grip;
    az += fz * (thrust - drag) - rz * lat * 1.6 * grip;
    // wind push
    ax += Math.cos(windAngle) * wind * 0.012; az += Math.sin(windAngle) * wind * 0.012;
    // waves push boat down slopes
    const e = 1.5, h0 = this.ocean.heightAt(this.pos.x, this.pos.z);
    const gx = (this.ocean.heightAt(this.pos.x + e, this.pos.z) - h0) / e;
    const gz = (this.ocean.heightAt(this.pos.x, this.pos.z + e) - h0) / e;
    ax -= gx * G * 0.35; az -= gz * G * 0.35;
    this.vel.x += ax * dt; this.vel.z += az * dt;

    // steering (needs water flow over rudder; a bit of prop wash)
    const flow = u + this.throttle * 1.5;
    this.yawRate += (this.rudder * flow * 0.09 * grip - this.yawRate * 1.6) * dt;
    this.yaw += this.yawRate * dt;

    const nx = this.pos.x + this.vel.x * dt, nz = this.pos.z + this.vel.z * dt;
    // island / seabed collision: check bow and center
    const bowX = nx + fx * 3.4, bowZ = nz + fz * 3.4;
    const hit = Math.max(this.terrain(nx, nz), this.terrain(bowX, bowZ));
    if (hit > -0.7) {
      const tx = this.terrain(nx + 1, nz) - this.terrain(nx - 1, nz);
      const tz = this.terrain(nx, nz + 1) - this.terrain(nx, nz - 1);
      const len = Math.hypot(tx, tz) || 1;
      const ox = -tx / len, oz = -tz / len; // downhill = toward sea
      const into = this.vel.x * -ox + this.vel.z * -oz;
      if (into > 0) { this.vel.x += ox * into * 1.3; this.vel.z += oz * into * 1.3; }
      this.vel.multiplyScalar(0.9);
      this.pos.x += ox * 0.05; this.pos.z += oz * 0.05;
    } else { this.pos.x = nx; this.pos.z = nz; }
    this.collideStatic();

    this.pitch = THREE.MathUtils.clamp(this.pitch, -0.6, 0.6);
    this.roll = THREE.MathUtils.clamp(this.roll, -0.7, 0.7);
    this.mesh.position.copy(this.pos);
    this.mesh.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');
  }
}

/** Push the hull out of static box colliders; reflect + damp velocity into them (small bounce, yaw kick). */
Boat.prototype.collideStatic = function () {
  this.impact = 0;
  if (!this.colliders || !this.colliders.length) return;
  const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), p = this.pos;
  for (let iter = 0; iter < 2; iter++) {
    let any = false;
    for (const c of this.colliders) {
      const d = colliderData(c);
      const ddx = p.x - d.cx, ddz = p.z - d.cz;
      if (ddx * ddx + ddz * ddz > (d.r + 4) * (d.r + 4)) continue;
      for (const off of HULL_OFF) {
        const rx = fx * off, rz = fz * off;
        const dx = p.x + rx - d.cx, dz = p.z + rz - d.cz;
        const lx = dx * d.co - dz * d.si, lz = dx * d.si + dz * d.co;     // world -> box local
        const qx = Math.max(-d.hx, Math.min(d.hx, lx)), qz = Math.max(-d.hz, Math.min(d.hz, lz));
        let nx = lx - qx, nz = lz - qz, pen;
        const dist = Math.hypot(nx, nz);
        if (dist > 1e-6) { if (dist >= HULL_R) continue; pen = HULL_R - dist; nx /= dist; nz /= dist; }
        else {                                                              // circle centre inside the box
          const ox = d.hx - Math.abs(lx), oz = d.hz - Math.abs(lz);
          if (ox < oz) { nx = Math.sign(lx) || 1; nz = 0; pen = ox + HULL_R; } else { nx = 0; nz = Math.sign(lz) || 1; pen = oz + HULL_R; }
        }
        const wnx = nx * d.co + nz * d.si, wnz = -nx * d.si + nz * d.co;  // local -> world normal
        p.x += wnx * pen; p.z += wnz * pen;
        any = true;
        const vx = this.vel.x + this.yawRate * rz, vz = this.vel.z - this.yawRate * rx;
        const vn = vx * wnx + vz * wnz;
        if (vn < 0) {
          const rn = rz * wnx - rx * wnz;
          const J = -(1 + BOUNCE) * vn / (1 + rn * rn / HULL_I);
          this.vel.x += wnx * J; this.vel.z += wnz * J;
          this.yawRate += (J * rn / HULL_I) * 0.6;
          // scraping friction on the tangential component
          const tx = -wnz, tz = wnx, vt = this.vel.x * tx + this.vel.z * tz;
          this.vel.x -= tx * vt * 0.12; this.vel.z -= tz * vt * 0.12;
          this.impact = Math.max(this.impact, J);
          if (J > 1.5) { this.rollVel += (Math.random() - 0.5) * J * 0.06; this.pitchVel -= J * 0.03; }
        }
      }
    }
    if (!any) break;
  }
};

// Simple floating props (crates, barrels, buoys)
export class Floater {
  constructor(obj, ocean, x, z) {
    this.obj = obj; this.ocean = ocean;
    this.pos = new THREE.Vector3(x, 0, z); this.vel = new THREE.Vector3(); this.vy = 0;
    this.r = obj.userData.size || 1;
    this.spin = (Math.random() - 0.5) * 0.3;
    this.obj.rotation.y = Math.random() * 6;
  }
  update(dt, wind, windAngle, terrain) {
    dt = Math.min(dt, 0.05);
    const o = this.ocean, p = this.pos, e = this.r;
    const h = o.heightAt(p.x, p.z);
    const d = THREE.MathUtils.clamp(h - p.y + 0.3, 0, 2);
    this.vy += ((d / 0.3) * G - G - this.vy * 2) * dt;
    p.y += this.vy * dt;
    const hx = o.heightAt(p.x + e, p.z) - o.heightAt(p.x - e, p.z);
    const hz = o.heightAt(p.x, p.z + e) - o.heightAt(p.x, p.z - e);
    this.vel.x += (-hx / (2 * e) * G * 0.4 + Math.cos(windAngle) * wind * 0.004 - this.vel.x * 0.4) * dt;
    this.vel.z += (-hz / (2 * e) * G * 0.4 + Math.sin(windAngle) * wind * 0.004 - this.vel.z * 0.4) * dt;
    if (terrain(p.x + this.vel.x * dt, p.z + this.vel.z * dt) > -0.4) this.vel.multiplyScalar(-0.3);
    p.x += this.vel.x * dt; p.z += this.vel.z * dt;
    this.obj.position.copy(p);
    this.obj.rotation.x = THREE.MathUtils.lerp(this.obj.rotation.x, Math.atan(hz / (2 * e)) , 0.1);
    this.obj.rotation.z = THREE.MathUtils.lerp(this.obj.rotation.z, -Math.atan(hx / (2 * e)), 0.1);
    this.obj.rotation.y += this.spin * dt;
  }
}
