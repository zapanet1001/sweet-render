export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clamp(x: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, x));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function hash21(ix: number, iy: number): number {
  let n = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

export function valueNoise(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = x - x0;
  const ty = y - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const a = hash21(x0, y0);
  const b = hash21(x0 + 1, y0);
  const c = hash21(x0, y0 + 1);
  const d = hash21(x0 + 1, y0 + 1);
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
}

export function fbm(x: number, y: number, octaves = 4): number {
  let value = 0;
  let amplitude = 0.5;
  let frequency = 1;
  let total = 0;
  for (let i = 0; i < octaves; i += 1) {
    value += amplitude * valueNoise(x * frequency, y * frequency);
    total += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return value / total;
}

function cellPoint(cx: number, cy: number, jitter: number): [number, number] {
  return [cx + 0.5 + (hash21(cx, cy) - 0.5) * jitter, cy + 0.5 + (hash21(cx + 101, cy + 57) - 0.5) * jitter];
}

/**
 * Voronoi with the true distance to the nearest cell border (not F2 - F1), so a
 * crack drawn from it keeps an even width however the cells are shaped.
 * `soft` blends the distances to every border (a smooth minimum, radius
 * `softness`), so a shape built on it is rounded instead of creased where two
 * borders are equally near. `round` is the same with a much tighter radius
 * (`rounding`): it follows `border` except where cracks meet, where it fills
 * the corner in with a small curve instead of a sharp point.
 */
export function voronoiBorder(
  x: number,
  y: number,
  jitter = 0.9,
  softness = 0.12,
  rounding = 0.035,
): { border: number; soft: number; round: number; id: number } {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let best = 8;
  let nx = 0;
  let ny = 0;
  let ncx = 0;
  let ncy = 0;
  for (let j = -1; j <= 1; j += 1) {
    for (let i = -1; i <= 1; i += 1) {
      const [px, py] = cellPoint(ix + i, iy + j, jitter);
      const d = (px - x) ** 2 + (py - y) ** 2;
      if (d < best) {
        best = d;
        nx = px;
        ny = py;
        ncx = ix + i;
        ncy = iy + j;
      }
    }
  }
  let border = 8;
  let blend = 0;
  let tight = 0;
  for (let j = -2; j <= 2; j += 1) {
    for (let i = -2; i <= 2; i += 1) {
      if (i === 0 && j === 0) continue;
      const [px, py] = cellPoint(ncx + i, ncy + j, jitter);
      const ex = px - nx;
      const ey = py - ny;
      const length = Math.hypot(ex, ey);
      if (length < 1e-5) continue;
      const mx = (nx + px) * 0.5 - x;
      const my = (ny + py) * 0.5 - y;
      const distance = (mx * ex + my * ey) / length;
      border = Math.min(border, distance);
      blend += Math.exp(-distance / softness);
      tight += Math.exp(-distance / rounding);
    }
  }
  const soft = blend > 0 ? -softness * Math.log(blend) : border;
  const round = tight > 0 ? -rounding * Math.log(tight) : border;
  return { border, soft, round, id: Math.imul(ncx, 73856093) ^ Math.imul(ncy, 19349663) };
}
