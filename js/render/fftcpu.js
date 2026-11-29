// Waver — CPU replica of the FFT ocean's dominant wave modes (no GPU readback, no stalls).
// Rebuilds the exact same spectrum as SPECTRUM_FRAG in fftocean.js (same pcg3d hash + JONSWAP),
// keeps the strongest modes of the large cascades and sums them directly for height queries.
const TAU = Math.PI * 2, G = 9.81;

function pcg3d(x, y, z) {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  y = (Math.imul(y, 1664525) + 1013904223) >>> 0;
  z = (Math.imul(z, 1664525) + 1013904223) >>> 0;
  x = (x + Math.imul(y, z)) >>> 0; y = (y + Math.imul(z, x)) >>> 0; z = (z + Math.imul(x, y)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0; y = (y ^ (y >>> 16)) >>> 0; z = (z ^ (z >>> 16)) >>> 0;
  x = (x + Math.imul(y, z)) >>> 0; y = (y + Math.imul(z, x)) >>> 0;
  return [x, y];
}
function gauss2(ix, iy, c, seed) {
  const [hx, hy] = pcg3d(ix >>> 0, iy >>> 0, (Math.imul(c, 7919) + seed) >>> 0);
  const ux = ((hx >>> 8) + 0.5) / 16777216, uy = ((hy >>> 8) + 0.5) / 16777216;
  const r = Math.sqrt(-2 * Math.log(ux));
  return [r * Math.cos(TAU * uy), r * Math.sin(TAU * uy)];
}
function lgam(x) { return (x - 0.5) * Math.log(x) - x + 0.9189385 + 1 / (12 * x) - 1 / (360 * x * x * x); }
function spreadQ(s) { return Math.exp((2 * s - 1) * 0.6931472 - 1.1447299 + 2 * lgam(s + 1) - lgam(2 * s + 1)); }
function wrapA(a) { return a - TAU * Math.floor((a + Math.PI) / TAU); }
function jonswap(w, wp, gamma) {
  const sig = w <= wp ? 0.07 : 0.09, d = (w - wp) / (sig * wp);
  let q = wp / w; q *= q;
  return G * G / Math.pow(w, 5) * Math.exp(-1.25 * q * q) * Math.pow(gamma, Math.exp(-0.5 * d * d));
}

export class FFTCpu {
  constructor(fft, { maxModes = 320 } = {}) { this.fft = fft; this.maxModes = maxModes; this.n = 0; this.sign = 1; }

  specK(kx, kz, p, depth, cut) {
    const km = Math.hypot(kx, kz);
    const th = Math.tanh(Math.min(km * depth, 20)), w = Math.sqrt(G * km * th);
    const dwdk = G * (th + km * depth * (1 - th * th)) / (2 * w);
    const ang = Math.atan2(kz, kx), r = w / p.wp;
    let s = r < 1 ? p.sp * Math.pow(r, 5) : p.sp * Math.pow(r, -2.5);
    s = Math.min(30, Math.max(0.6, s));
    const Dw = spreadQ(s) * Math.pow(Math.abs(Math.cos(0.5 * wrapA(ang - p.windAngle))), 2 * s);
    const Ds = spreadQ(p.swellS) * Math.pow(Math.abs(Math.cos(0.5 * wrapA(ang - p.swellAngle))), 2 * p.swellS);
    const S = p.windNorm * jonswap(w, p.wp, p.windGamma) * Dw + p.swellNorm * jonswap(w, p.swp, p.swellGamma) * Ds;
    return S * dwdk / km * Math.exp(-km * km * cut * cut);
  }

  // rebuild the mode list (call whenever the GPU spectrum is regenerated)
  rebuild(p) {
    const f = this.fft, N = f.size, depth = f.depth, cut = f.cutoff, seed = f.seed >>> 0;
    const C = Math.min(f.cpuCascades || 2, f.cascades.length);
    const modes = [];
    for (let c = 0; c < C; c++) {
      const cas = f.cascades[c], L = cas.L, dk = TAU / L;
      const nMax = Math.min(N / 2 - 1, Math.ceil(Math.min(cas.kHi, 1e9) / dk) + 1);
      for (let nz = -nMax; nz <= nMax; nz++) for (let nx = -nMax; nx <= nMax; nx++) {
        const kx = nx * dk, kz = nz * dk, km = Math.hypot(kx, kz);
        if (km < 1e-6 || km < cas.kLo || km >= cas.kHi) continue;
        const idx = (nx + N) % N, idz = (nz + N) % N, idmx = (N - idx) % N, idmz = (N - idz) % N;
        const gk = c * 1048576 + idz * N + idx;
        let gg = this._gc && this._gc.get(gk);
        if (!gg) { gg = [gauss2(idx, idz, c, seed), gauss2(idmx, idmz, c, seed)]; (this._gc || (this._gc = new Map())).set(gk, gg); }
        let g = gg[0], gm = gg[1];
        if (c === 0 && Math.max(Math.abs(nx), Math.abs(nz)) <= 12) {
          const a = Math.hypot(g[0], g[1]) || 1e-9, b = Math.hypot(gm[0], gm[1]) || 1e-9;
          g = [g[0] / a * Math.SQRT2, g[1] / a * Math.SQRT2]; gm = [gm[0] / b * Math.SQRT2, gm[1] / b * Math.SQRT2];
        }
        const a0 = Math.sqrt(this.specK(kx, kz, p, depth, cut) * dk * dk * 0.25);
        const am = Math.sqrt(this.specK(-kx, -kz, p, depth, cut) * dk * dk * 0.25);
        const h0r = g[0] * a0, h0i = g[1] * a0, hmr = gm[0] * am, hmi = -gm[1] * am;   // s.xy, s.zw
        const w = Math.sqrt(G * km * Math.tanh(Math.min(km * depth, 20)));
        modes.push({ kx, kz, km, h0r, h0i, hmr, hmi, w, e: h0r * h0r + h0i * h0i + hmr * hmr + hmi * hmi });
      }
    }
    modes.sort((a, b) => b.e - a.e);
    const M = Math.min(this.maxModes, modes.length);
    this.n = M;
    this.kx = new Float32Array(M); this.kz = new Float32Array(M); this.knx = new Float32Array(M); this.knz = new Float32Array(M);
    this.h0r = new Float32Array(M); this.h0i = new Float32Array(M); this.hmr = new Float32Array(M); this.hmi = new Float32Array(M);
    this.wq = new Float32Array(M);
    this.Hr = new Float32Array(M); this.Hi = new Float32Array(M);
    for (let i = 0; i < M; i++) {
      const m = modes[i];
      this.kx[i] = m.kx; this.kz[i] = m.kz; this.knx[i] = m.kx / m.km; this.knz[i] = m.kz / m.km;
      this.h0r[i] = m.h0r; this.h0i[i] = m.h0i; this.hmr[i] = m.hmr; this.hmi[i] = m.hmi; this.wq[i] = m.w;
    }
  }

  // time-evolved complex amplitudes H(k,t) (same quantised phase as EVOLVE_FRAG)
  evolve(timeFrac, w0, amp, lambda) {
    this.lambda = lambda;
    for (let i = 0; i < this.n; i++) {
      const ph = TAU * ((Math.floor(this.wq[i] / w0) * timeFrac) % 1);
      const c = Math.cos(ph), s = Math.sin(ph);
      // h0*e^{-i ph} + conj(h0(-k))*e^{i ph}
      const ar = this.h0r[i] * c + this.h0i[i] * s, ai = this.h0i[i] * c - this.h0r[i] * s;
      const br = this.hmr[i] * c - this.hmi[i] * s, bi = this.hmr[i] * s + this.hmi[i] * c;
      this.Hr[i] = (ar + br) * amp; this.Hi[i] = (ai + bi) * amp;
    }
  }

  // displacement (dx, h, dz) and slopes at undisplaced position (x, z)
  sample(x, z, out) {
    let h = 0, dx = 0, dz = 0, sx = 0, sz = 0;
    const sg = this.sign, lam = this.lambda ?? 1;
    for (let i = 0; i < this.n; i++) {
      const ph = sg * (this.kx[i] * x + this.kz[i] * z), c = Math.cos(ph), s = Math.sin(ph);
      const re = this.Hr[i] * c - this.Hi[i] * s, im = this.Hr[i] * s + this.Hi[i] * c;   // H e^{i k.x}
      h += re;
      dx -= im * this.knx[i] * sg; dz -= im * this.knz[i] * sg;                           // Re(i H kn e^{ikx})
      sx -= im * this.kx[i] * sg; sz -= im * this.kz[i] * sg;
    }
    out.h = h; out.dx = dx * lam; out.dz = dz * lam; out.sx = sx; out.sz = sz;
    return out;
  }

  // surface height at world (x, z): invert the horizontal displacement
  heightAt(x, z) {
    const o = this._o || (this._o = {});
    let px = x, pz = z;
    for (let i = 0; i < 2; i++) { this.sample(px, pz, o); px = x - o.dx; pz = z - o.dz; }
    return this.sample(px, pz, o).h;
  }
  slopeAt(x, z, out) {
    const o = this._o || (this._o = {});
    let px = x, pz = z;
    for (let i = 0; i < 2; i++) { this.sample(px, pz, o); px = x - o.dx; pz = z - o.dz; }
    this.sample(px, pz, o);
    out.x = o.sx; out.y = o.sz; out.foam = 0;
    return out;
  }
}
