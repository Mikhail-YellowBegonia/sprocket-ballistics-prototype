/**
 * Deterministic fixed-seed PRNG and C2-continuous quintic value noise
 * strictly for procedural visual effects (never used in physics calculations).
 */

export const GLOBAL_VFX_SEED = 0x5a3c19e7;

/** Deterministic Mulberry32 PRNG returning floats in [0, 1). */
export function createRng(seed: number = GLOBAL_VFX_SEED): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** C2-continuous quintic fade curve: 6t^5 - 15t^4 + 10t^3 (zero 1st & 2nd derivatives at 0 and 1). */
function fadeC2(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Deterministic integer lattice hash in [-1, 1]. */
function hash2i(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 2147483648) - 1;
}

/** C2-continuous 2D value noise in [-1, 1]. */
export function noise2D(x: number, y: number, seed: number = GLOBAL_VFX_SEED): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = fadeC2(x - ix);
  const fy = fadeC2(y - iy);

  const v00 = hash2i(ix, iy, seed);
  const v10 = hash2i(ix + 1, iy, seed);
  const v01 = hash2i(ix, iy + 1, seed);
  const v11 = hash2i(ix + 1, iy + 1, seed);

  const nx0 = v00 + fx * (v10 - v00);
  const nx1 = v01 + fx * (v11 - v01);
  return nx0 + fy * (nx1 - nx0);
}

/** 2-octave C2 fractional Brownian motion in roughly [-1, 1]. */
export function fbm2D(x: number, y: number, seed: number = GLOBAL_VFX_SEED): number {
  return 0.67 * noise2D(x, y, seed) + 0.33 * noise2D(x * 2.13, y * 2.13, seed ^ 0x9e3779b9);
}
