import * as THREE from 'three';

const G = 9.8;
// buoyancy sample points (local x = right, z = back): bow, stern, port, starboard
const PTS = [[0, -3.2], [0, 3.0], [-1.2, 0], [1.2, 0]];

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

    this.pitch = THREE.MathUtils.clamp(this.pitch, -0.6, 0.6);
    this.roll = THREE.MathUtils.clamp(this.roll, -0.7, 0.7);
    this.mesh.position.copy(this.pos);
    this.mesh.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');
  }
}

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
