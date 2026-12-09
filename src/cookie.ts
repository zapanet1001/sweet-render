import * as THREE from 'three/webgpu';
import { rgb, threeColor, type RGB } from './colors.ts';
import { averageNormals, orientNormals, weldColumns } from './geometry.ts';
import { byte, makeImage, makeTexture } from './image.ts';
import { COOKIE_RADIUS, UV_SPAN } from './metrics.ts';
import { fbm, lerp, smoothstep, hash21, voronoiBorder } from './noise.ts';

const SEGMENTS = 320;
const TOP_RINGS = 140;
const SIDE_RINGS = 32;
const BOTTOM_RINGS = 28;
const COLS = SEGMENTS + 1;
const ALBEDO_SIZE = 1280;
const NORMAL_SIZE = 1024;
const BOTTOM_SIZE = 1024;

// Read from :root when the first cookie is made (see readPaint).
let paint: ReturnType<typeof readPaint>;

function readPaint() {
  return {
    sugarLight: rgb('--sugar-light'),
    sugarMid: rgb('--sugar-mid'),
    sugarDeep: rgb('--sugar-deep'),
    edgeBrown: rgb('--edge-brown'),
    sideBrown: rgb('--side-brown'),
    bakedLight: rgb('--baked-light'),
    bakedDeep: rgb('--baked-deep'),
    dough: rgb('--dough'),
    doughDeep: rgb('--dough-deep'),
    crystal: rgb('--sugar-crystal'),
    cinnamon: rgb('--cinnamon-speck'),
    cinnamonPowder: rgb('--cinnamon-powder'),
    bottomCenter: rgb('--bottom-center'),
    bottomEdge: rgb('--bottom-edge'),
    flour: rgb('--flour'),
  };
}

type Point = { x: number; y: number; z: number };
type Crack = { crack: number; lip: number; puff: number; shoulder: number; id: number };

function mix3(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function toLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function mul3(color: RGB, scale: number): RGB {
  return [color[0] * scale, color[1] * scale, color[2] * scale];
}

// Lumpy dough edge: noise sampled around a circle so it wraps seamlessly at
// theta = 0 / 2π. The billowed part gives rounded bulges with softer, narrower
// creases between them. Tabulated because the outline is queried per texel.
const LUMP_SAMPLES = 2048;
const lumpTable = (() => {
  const table = new Float32Array(LUMP_SAMPLES + 1);
  for (let i = 0; i <= LUMP_SAMPLES; i += 1) {
    const a = (i / LUMP_SAMPLES) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const broad = fbm(c * 2.4 + 11.3, s * 2.4 + 4.7, 3) - 0.5;
    // Smooth |n|: a rounded trough instead of a V, so the side wall doesn't
    // turn sharply away from the light and fall into a near-black crease.
    const n = (fbm(c * 4.1 + 23.9, s * 4.1 + 17.2, 2) - 0.5) * 2;
    const billow = Math.sqrt(n * n + 0.18 * 0.18) - 0.18 - 0.35;
    table[i] = 0.045 * broad + 0.021 * billow;
  }
  return table;
})();

function edgeLumps(theta: number): number {
  const u = ((theta / (Math.PI * 2)) % 1 + 1) % 1;
  const f = u * LUMP_SAMPLES;
  const i = Math.floor(f);
  return lerp(lumpTable[i], lumpTable[i + 1], f - i);
}

export function outlineRadius(theta: number): number {
  return (
    COOKIE_RADIUS *
    (1 +
      0.02 * Math.sin(theta * 2 + 0.5) +
      0.012 * Math.sin(theta * 5 + 1.4) +
      0.006 * Math.sin(theta * 8 + 0.2) +
      edgeLumps(theta))
  );
}

// Cells per world unit: about a dozen sugar plates across the top.
const PLATE_SCALE = 2.05;
// How far in from a crack a plate keeps rising (world units).
const PUFF_REACH = 0.2;

// A quarter-circle-like swell: steep where the plate leaves the crack, flat on top.
function puffProfile(distance: number): number {
  const t = Math.min(1, Math.max(0, distance / PUFF_REACH));
  return Math.sqrt(1 - (1 - t) ** 2.4);
}

/**
 * The sugar crust splits into large, irregular plates separated by thin, wavy
 * cracks. `crack` is the narrow groove itself, `lip` the pale band either side
 * of it. `puff` rises from 0 at a crack to 1 in the middle of a plate, in a
 * rounded, pillowy profile; `shoulder` is the tight roll of a plate's edge just
 * before it drops into the crack.
 */
function bigCrack(x: number, z: number): Crack {
  // Slow warp bends the plate borders into soft curves; fast warp makes them wander.
  const slowX = (fbm(x * 1.1 + 2.2, z * 1.1, 3) - 0.5) * 0.5;
  const slowZ = (fbm(x * 1.1 + 7.4, z * 1.1 + 3.1, 3) - 0.5) * 0.5;
  const fastX = (fbm(x * 5.2 + 11.3, z * 5.2 + 4.7, 2) - 0.5) * 0.04;
  const fastZ = (fbm(x * 5.2 + 1.9, z * 5.2 + 13.6, 2) - 0.5) * 0.04;
  const cell = voronoiBorder((x + slowX + fastX) * PLATE_SCALE, (z + slowZ + fastZ) * PLATE_SCALE);
  // Back to world units, with the crack width breathing a little along its length.
  // `round` rather than `border`, so plate corners are filleted where cracks meet.
  const distance = cell.round / PLATE_SCALE;
  const width = 0.011 * (0.75 + 0.5 * fbm(x * 3.3 + 5.1, z * 3.3 + 2.4, 2));
  const radius = Math.hypot(x, z) / COOKIE_RADIUS;
  const fade = 1 - smoothstep(0.86, 0.99, radius);
  return {
    // A rounded U-shaped groove that eases in from its edges, not a V with a hard floor.
    crack: smoothstep(width * 1.4, 0, distance) ** 1.5 * fade,
    lip: smoothstep(width * 3.6, width * 0.6, distance) * fade,
    puff: 1 - (1 - puffProfile(Math.max(0, cell.soft) / PLATE_SCALE)) * fade,
    shoulder: smoothstep(0.075, 0, distance) * fade,
    id: cell.id,
  };
}

function topHeight(x: number, z: number, rNorm: number): number {
  const r = Math.min(rNorm, 1);
  // The rim rolls over into the side: an extra drop over the outer band so the
  // top slopes down to meet a rounded wall instead of stopping at a ledge.
  const roll = 0.075 * smoothstep(0.66, 1, r) ** 1.6;
  const dome = 0.27 + 0.16 * Math.pow(Math.cos(r * Math.PI * 0.5), 0.85) - roll;
  const wave = (fbm(x * 1.55 + 1.7, z * 1.55, 3) - 0.5) * 0.046 * (1 - rNorm * rNorm);
  const { crack, puff } = bigCrack(x, z);
  // Bigger plates puff up a little more, like dough that had more room to rise.
  // Kept shallow so the cracks sit fairly high: the plates only sink a little into them.
  const depth = 0.017 + 0.007 * fbm(x * 0.85 + 3, z * 0.85, 2);
  return dome + wave + (puff - 1) * depth - crack * 0.0025;
}

type Bite = { angle: number; reach: number; size: number };

// Each bite is a mouth-sized circle centred outside the rim (reach > size keeps the
// centre of the cookie intact, so the outline stays a function of angle).
const BITES: Bite[] = [
  { angle: 0.35, reach: 1.38, size: 0.62 },
  { angle: 2.5, reach: 1.42, size: 0.72 },
  { angle: 4.45, reach: 1.45, size: 0.84 },
  { angle: 1.4, reach: 1.42, size: 0.94 },
  { angle: 5.5, reach: 1.45, size: 1.08 },
  { angle: 3.45, reach: 1.42, size: 1.22 },
];

export const BITE_COUNT = BITES.length + 1;

let eaten: Bite[] = [];

function bittenRadius(theta: number): number {
  const edge = outlineRadius(theta);
  let radius = edge;
  for (const bite of eaten) {
    const reach = bite.reach * COOKIE_RADIUS;
    const size = bite.size * COOKIE_RADIUS;
    const alpha = theta - bite.angle;
    const along = reach * Math.cos(alpha);
    if (along <= 0) continue;
    const across = reach * Math.sin(alpha);
    const disc = size * size - across * across;
    if (disc <= 0) continue;
    let hit = along - Math.sqrt(disc);
    const hitX = Math.cos(theta) * hit;
    const hitZ = Math.sin(theta) * hit;
    const psi = Math.atan2(hitZ - Math.sin(bite.angle) * reach, hitX - Math.cos(bite.angle) * reach);
    const teeth = Math.pow(Math.abs(Math.sin(psi * 8 + bite.angle * 3)), 0.6) * 0.045 * COOKIE_RADIUS;
    const crumbs = (fbm(hitX * 9 + 5, hitZ * 9 + 1, 2) - 0.5) * 0.05 * COOKIE_RADIUS;
    hit = hit - teeth + crumbs;
    const blend = smoothstep(0, (size * 0.3) ** 2, disc);
    radius = Math.min(radius, lerp(edge, hit, blend));
  }
  return Math.max(radius, COOKIE_RADIUS * 0.03);
}

function biteDepth(theta: number): number {
  return eaten.length ? 1 - bittenRadius(theta) / outlineRadius(theta) : 0;
}

function topPoint(theta: number, rNorm: number): Point {
  const radius = bittenRadius(theta) * rNorm;
  const x = Math.cos(theta) * radius;
  const z = Math.sin(theta) * radius;
  return { x, y: topHeight(x, z, radius / outlineRadius(theta)), z };
}

function sidePoint(theta: number, t: number): Point {
  const edge = topPoint(theta, 1);
  const cut = smoothstep(0.004, 0.04, biteDepth(theta));
  // Part linear so the wall leaves the top already heading down, carrying on the
  // rim's slope rather than turning a corner; full smoothstep on a broken edge.
  const k = lerp(t, t * t * (3 - 2 * t), lerp(0.55, 1, cut));
  const crumble = (fbm(edge.x * 7 + t * 3, edge.z * 7, 2) - 0.5) * 0.06 * cut;
  // A full, rounded belly that swells out fast below the rim and tucks back under.
  const belly = Math.pow(Math.sin(t * Math.PI), 0.7) * 0.08 - t * 0.03;
  const radial = 1 + belly * (1 - cut) + crumble;
  return { x: edge.x * radial, y: edge.y * (1 - k), z: edge.z * radial };
}

function bottomPoint(theta: number, rNorm: number): Point {
  const edge = sidePoint(theta, 1);
  const x = edge.x * rNorm;
  const z = edge.z * rNorm;
  const grain = (fbm(x * 3.4 + 4.2, z * 3.4, 2) - 0.5) * 0.006 * (1 - rNorm);
  return { x, y: edge.y + (1 - rNorm) * 0.014 + grain, z };
}

function uvOf(x: number, z: number): [number, number] {
  return [x / UV_SPAN + 0.5, z / UV_SPAN + 0.5];
}

/**
 * Scattered round grains: at most one per grid cell (`cells` per world unit),
 * present in a `density` share of cells, each with a jittered centre, its own
 * radius (in cells) and a slight random stretch so none read as squares or
 * perfect dots. Returns the strongest grain covering the point, 0..1.
 */
function grains(
  x: number,
  z: number,
  cells: number,
  density: number,
  minRadius: number,
  maxRadius: number,
  seed: number,
): number {
  const gx = x * cells + seed;
  const gz = z * cells + seed * 1.7;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  let value = 0;
  for (let j = -1; j <= 1; j += 1) {
    for (let i = -1; i <= 1; i += 1) {
      const cx = ix + i;
      const cz = iz + j;
      if (hash21(cx, cz) < 1 - density) continue;
      const px = cx + 0.5 + (hash21(cx + 31, cz + 17) - 0.5) * 0.8;
      const pz = cz + 0.5 + (hash21(cx + 59, cz + 83) - 0.5) * 0.8;
      const radius = lerp(minRadius, maxRadius, hash21(cx + 7, cz + 73));
      const angle = hash21(cx + 13, cz + 29) * Math.PI;
      const stretch = 1 + hash21(cx + 47, cz + 5) * 0.45;
      const dx = gx - px;
      const dz = gz - pz;
      const along = (dx * Math.cos(angle) + dz * Math.sin(angle)) / stretch;
      const across = -dx * Math.sin(angle) + dz * Math.cos(angle);
      const d = Math.hypot(along, across) / radius;
      if (d >= 1) continue;
      const strength = 0.6 + 0.4 * hash21(cx + 91, cz + 41);
      value = Math.max(value, (1 - smoothstep(0.45, 1, d)) * strength);
    }
  }
  return value;
}

function cinnamonDust(x: number, z: number): number {
  return grains(x, z, 48, 0.24, 0.2, 0.42, 3.7);
}

/**
 * A generous, uneven sifting of ground cinnamon over the top: soft drifts that
 * come and go across the cookie, a little heavier where powder settles into
 * the low ground near cracks, broken up by a fine powdery grain so it reads
 * as dust rather than a stain. Returns coverage, 0..1.
 */
function cinnamonPowder(x: number, z: number, puff: number, rNorm: number): number {
  const drifts = smoothstep(0.02, 0.8, fbm(x * 1.7 + 9.2, z * 1.7 + 4.1, 4));
  const settled = (1 - puff) * 0.45;
  const powder = 0.45 + 0.55 * fbm(x * 92 + 3.3, z * 92 + 8.6, 2);
  const motes = grains(x, z, 110, 0.45, 0.22, 0.48, 6.2);
  const edge = 1 - smoothstep(0.88, 1.02, rNorm);
  const veil = Math.min(1, drifts * 0.9 + settled + 0.42) * powder;
  return Math.min(1, Math.max(veil, motes * (0.4 + drifts * 0.6))) * edge;
}

function shadeTop(x: number, z: number): { color: RGB; rough: number } {
  const radius = Math.hypot(x, z);
  const theta = Math.atan2(z, x);
  const rNorm = radius / Math.max(0.0001, outlineRadius(theta));
  const { crack, lip, puff, id } = bigCrack(x, z);
  const cell = (Math.abs(id) % 1000) / 1000;

  let color = mix3(paint.sugarLight, paint.sugarMid, 0.32 + 0.45 * fbm(x * 3.1, z * 3.1, 3));
  color = mix3(color, paint.sugarDeep, (cell - 0.35) * 0.28);
  color = mix3(color, paint.edgeBrown, smoothstep(0.65, 1, rNorm) * 0.6);
  color = mix3(color, paint.sideBrown, smoothstep(0.9, 1.06, rNorm));

  // Plates darken slightly as they roll into a crack; the crack's lips show pale
  // stretched dough, and only its very bottom is in shadow.
  color = mul3(color, 1 - (1 - puff) * 0.12);
  const paleDough = mix3(paint.dough, paint.crystal, 0.3);
  color = mix3(color, paleDough, lip * 0.75);
  color = mix3(color, paint.doughDeep, crack * 0.35);
  color = mul3(color, 1 - crack * 0.18);
  color = mul3(color, 0.94 + fbm(x * 34, z * 34, 2) * 0.1);

  const dust = cinnamonDust(x, z);
  const topMask = (1 - lip * 0.85) * (1 - smoothstep(0.9, 1.04, rNorm));
  color = mix3(color, paint.cinnamon, dust * 0.62 * topMask);

  // The dusting sits over everything.
  const powder = cinnamonPowder(x, z, puff, rNorm);
  color = mix3(color, paint.cinnamonPowder, powder * 0.85);

  let rough = lerp(0.9, 0.98, lip);
  rough = lerp(rough, 0.96, dust * 0.45 * topMask);
  rough = lerp(rough, 0.99, powder * 0.6);
  rough = lerp(rough, 0.94, smoothstep(0.94, 1.08, rNorm));
  return { color, rough: Math.min(1, Math.max(0, rough)) };
}

function shadeBottom(x: number, z: number): RGB {
  const radius = Math.hypot(x, z);
  const theta = Math.atan2(z, x);
  const rNorm = radius / Math.max(0.0001, outlineRadius(theta));
  let color = mix3(paint.bottomCenter, paint.bottomEdge, smoothstep(0.25, 1, rNorm));
  color = mix3(color, paint.edgeBrown, smoothstep(0.82, 1.02, rNorm) * 0.55);
  color = mul3(color, 0.9 + fbm(x * 4.5 + 2, z * 4.5, 4) * 0.18);
  const flour = hash21(Math.floor(x * 28 + 6), Math.floor(z * 28));
  if (flour > 0.84) color = mix3(color, paint.flour, (flour - 0.84) * 2.2);
  return color;
}

function microHeight(x: number, z: number): number {
  const radius = Math.hypot(x, z);
  const theta = Math.atan2(z, x);
  const rNorm = radius / Math.max(0.0001, outlineRadius(theta));
  if (rNorm > 0.97) return 0;
  const mask = 1 - smoothstep(0.84, 0.97, rNorm);
  const grain = fbm(x * 22 + 4, z * 22, 2);
  const { crack, lip, shoulder } = bigCrack(x, z);
  // The tight, rounded roll of each plate down into its crack: too fine for the
  // mesh, so it lives in the normal map. A little tearing roughens the lip.
  const torn = fbm(x * 40 + 2, z * 40 + 6, 2);
  const roll = -shoulder * shoulder * shoulder * 0.4;
  return (grain * 0.12 + roll + lip * 0.05 * torn - crack * 0.12) * mask;
}

function paintAlbedo(): { albedo: THREE.CanvasTexture; rough: THREE.CanvasTexture } {
  const size = ALBEDO_SIZE;
  const colorImage = makeImage(size);
  const roughImage = makeImage(size);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const u = (px + 0.5) / size;
      const v = (py + 0.5) / size;
      const x = (u - 0.5) * UV_SPAN;
      const z = (v - 0.5) * UV_SPAN;
      const shade = shadeTop(x, z);
      const index = (py * size + px) * 4;
      colorImage.data[index] = byte(shade.color[0]);
      colorImage.data[index + 1] = byte(shade.color[1]);
      colorImage.data[index + 2] = byte(shade.color[2]);
      colorImage.data[index + 3] = 255;
      const roughByte = byte(shade.rough);
      roughImage.data[index] = roughByte;
      roughImage.data[index + 1] = roughByte;
      roughImage.data[index + 2] = roughByte;
      roughImage.data[index + 3] = 255;
    }
  }
  colorImage.commit();
  roughImage.commit();
  return {
    albedo: makeTexture(colorImage.canvas, THREE.SRGBColorSpace),
    rough: makeTexture(roughImage.canvas, THREE.NoColorSpace),
  };
}

function paintNormal(): THREE.CanvasTexture {
  const size = NORMAL_SIZE;
  const image = makeImage(size);
  const epsilon = UV_SPAN / size;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const u = (px + 0.5) / size;
      const v = (py + 0.5) / size;
      const x = (u - 0.5) * UV_SPAN;
      const z = (v - 0.5) * UV_SPAN;
      const dx = (microHeight(x + epsilon, z) - microHeight(x - epsilon, z)) / (2 * epsilon);
      const dz = (microHeight(x, z + epsilon) - microHeight(x, z - epsilon)) / (2 * epsilon);
      const strength = 0.24;
      let nx = -dx * strength;
      let ny = -dz * strength;
      let nz = 1;
      const length = Math.hypot(nx, ny, nz) || 1;
      nx /= length;
      ny /= length;
      nz /= length;
      const index = (py * size + px) * 4;
      image.data[index] = byte(nx * 0.5 + 0.5);
      image.data[index + 1] = byte(ny * 0.5 + 0.5);
      image.data[index + 2] = byte(nz * 0.5 + 0.5);
      image.data[index + 3] = 255;
    }
  }
  image.commit();
  return makeTexture(image.canvas, THREE.NoColorSpace);
}

function paintBottom(): THREE.CanvasTexture {
  const size = BOTTOM_SIZE;
  const image = makeImage(size);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const u = (px + 0.5) / size;
      const v = (py + 0.5) / size;
      const color = shadeBottom((u - 0.5) * UV_SPAN, (v - 0.5) * UV_SPAN);
      const index = (py * size + px) * 4;
      image.data[index] = byte(color[0]);
      image.data[index + 1] = byte(color[1]);
      image.data[index + 2] = byte(color[2]);
      image.data[index + 3] = 255;
    }
  }
  image.commit();
  return makeTexture(image.canvas, THREE.SRGBColorSpace);
}

function pushGridIndices(indices: number[], rows: number, flipped: boolean, offset = 0): void {
  for (let row = 0; row < rows - 1; row += 1) {
    for (let seg = 0; seg < SEGMENTS; seg += 1) {
      const a = offset + row * COLS + seg;
      const b = a + 1;
      const c = a + COLS;
      const d = c + 1;
      if (flipped) indices.push(a, b, c, b, d, c);
      else indices.push(a, c, b, b, c, d);
    }
  }
}

function buildDisc(
  rows: number,
  pointAt: (theta: number, rNorm: number) => Point,
  flipped: boolean,
): { geometry: THREE.BufferGeometry; outerStart: number } {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const center = pointAt(0, 0);
  positions.push(center.x, center.y, center.z);
  uvs.push(0.5, 0.5);

  for (let ring = 1; ring <= rows; ring += 1) {
    const rNorm = ring / rows;
    for (let seg = 0; seg <= SEGMENTS; seg += 1) {
      const theta = (seg / SEGMENTS) * Math.PI * 2;
      const point = pointAt(theta, rNorm);
      positions.push(point.x, point.y, point.z);
      const [u, v] = uvOf(point.x, point.z);
      uvs.push(u, v);
    }
  }

  for (let seg = 0; seg < SEGMENTS; seg += 1) {
    if (flipped) indices.push(0, 1 + seg + 1, 1 + seg);
    else indices.push(0, 1 + seg, 1 + seg + 1);
  }
  pushGridIndices(indices, rows, flipped, 1);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return { geometry, outerStart: 1 + (rows - 1) * COLS };
}

function buildSide(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (let row = 0; row <= SIDE_RINGS; row += 1) {
    const t = row / SIDE_RINGS;
    for (let seg = 0; seg <= SEGMENTS; seg += 1) {
      const theta = (seg / SEGMENTS) * Math.PI * 2;
      const point = sidePoint(theta, t);
      const edge = topPoint(theta, 1);
      const rim = shadeTop(edge.x, edge.z).color;
      const baked = mix3(paint.bakedLight, paint.bakedDeep, t);
      const mottled = 0.94 + fbm(edge.x * 3.4 + t * 2, edge.z * 3.4, 2) * 0.12;
      let mixed = mul3(mix3(rim, baked, smoothstep(0.08, 0.62, t)), mottled);
      const cut = smoothstep(0.004, 0.04, biteDepth(theta));
      if (cut > 0) {
        const pores = 0.86 + fbm(edge.x * 14 + t * 6, edge.z * 14, 2) * 0.22;
        let crumb = mul3(mix3(paint.dough, paint.doughDeep, 0.2 + 0.5 * fbm(edge.x * 6 + t * 3, edge.z * 6, 2)), pores);
        crumb = mix3(crumb, paint.bottomEdge, smoothstep(0.82, 1, t) * 0.7);
        mixed = mix3(mixed, crumb, cut * smoothstep(0.03, 0.2, t));
      }
      positions.push(point.x, point.y, point.z);
      const [u, v] = uvOf(point.x, point.z);
      uvs.push(u, v);
      colors.push(toLinear(mixed[0]), toLinear(mixed[1]), toLinear(mixed[2]));
    }
  }
  pushGridIndices(indices, SIDE_RINGS + 1, false);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  return geometry;
}

function doughMaterial(
  albedo: THREE.CanvasTexture,
  rough: THREE.CanvasTexture,
  normal: THREE.CanvasTexture | null,
  vertexColors: boolean,
): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    map: albedo,
    roughnessMap: rough,
    normalMap: normal,
    normalScale: new THREE.Vector2(0.38, 0.38),
    color: threeColor('--white'),
    roughness: 1,
    metalness: 0,
    envMapIntensity: 0.42,
    specularIntensity: 0.48,
    specularColor: threeColor('--cookie-specular'),
    sheenColor: threeColor('--cookie-sheen'),
    sheenRoughness: 0.84,
    ior: 1.32,
    vertexColors,
  });
  material.sheen = vertexColors ? 0.1 : 0.34;
  material.diffuseRoughness = vertexColors ? 0.35 : 0.58;
  return material;
}

export type CookieModel = {
  object: THREE.Group;
  samples: THREE.Vector3[];
  textures: THREE.Texture[];
  /**
   * Takes the next bite. Returns how many bites are left, and points (in the
   * cookie's own space) along the freshly broken edge where crumbs fall from.
   */
  bite: () => { left: number; crumbs: THREE.Vector3[] };
  /** Bakes a fresh, whole cookie in place of the eaten one. */
  reset: () => void;
};

type Shape = { top: THREE.BufferGeometry; side: THREE.BufferGeometry; bottom: THREE.BufferGeometry; tangents: boolean };

function buildShape(): Shape {
  const top = buildDisc(TOP_RINGS, topPoint, false);
  const bottom = buildDisc(BOTTOM_RINGS, bottomPoint, true);
  const side = buildSide();

  orientNormals(top.geometry, 'y', 1);
  orientNormals(side, 'x', 1);
  orientNormals(bottom.geometry, 'y', -1);
  weldColumns(top.geometry, 1, TOP_RINGS, COLS);
  weldColumns(side, 0, SIDE_RINGS + 1, COLS);
  weldColumns(bottom.geometry, 1, BOTTOM_RINGS, COLS);
  averageNormals(top.geometry, top.outerStart, side, 0, COLS);
  averageNormals(side, SIDE_RINGS * COLS, bottom.geometry, bottom.outerStart, COLS);
  weldColumns(top.geometry, 1, TOP_RINGS, COLS);
  weldColumns(side, 0, SIDE_RINGS + 1, COLS);
  weldColumns(bottom.geometry, 1, BOTTOM_RINGS, COLS);

  let tangents = true;
  try {
    top.geometry.computeTangents();
  } catch (error) {
    console.warn('Sugar normals were left off the cookie.', error);
    tangents = false;
  }

  for (const geometry of [top.geometry, side, bottom.geometry]) {
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
  }
  return { top: top.geometry, side, bottom: bottom.geometry, tangents };
}

function fillSamples(samples: THREE.Vector3[]): void {
  samples.length = 0;
  for (let i = 0; i < 18; i += 1) {
    const theta = (i / 18) * Math.PI * 2;
    for (const rNorm of [0, 0.45, 0.82, 1]) {
      const point = topPoint(theta, rNorm);
      samples.push(new THREE.Vector3(point.x, point.y, point.z));
    }
    for (const t of [0.4, 0.75, 1]) {
      const point = sidePoint(theta, t);
      samples.push(new THREE.Vector3(point.x, point.y, point.z));
    }
  }
}

// Points along the edge a bite just made; with no bite (the last mouthful),
// points scattered over whatever was left of the cookie.
function crumbSpots(bite: Bite | null, count: number): THREE.Vector3[] {
  const spots: THREE.Vector3[] = [];
  let tries = 0;
  while (spots.length < count && tries < count * 20) {
    tries += 1;
    if (!bite) {
      const point = topPoint(Math.random() * Math.PI * 2, Math.sqrt(Math.random()));
      spots.push(new THREE.Vector3(point.x, point.y, point.z));
      continue;
    }
    const span = Math.asin(Math.min(1, bite.size / bite.reach));
    const theta = bite.angle + (Math.random() * 2 - 1) * span;
    if (bittenRadius(theta) > outlineRadius(theta) * 0.985) continue;
    const point = Math.random() < 0.55 ? topPoint(theta, 0.97 + Math.random() * 0.03) : sidePoint(theta, Math.random());
    spots.push(new THREE.Vector3(point.x, point.y, point.z));
  }
  return spots;
}

export function createCookie(): CookieModel {
  paint ??= readPaint();
  eaten = [];
  const { albedo, rough } = paintAlbedo();
  const normal = paintNormal();
  const bottomMap = paintBottom();
  const shape = buildShape();

  const topMaterial = doughMaterial(albedo, rough, normal, false);
  if (!shape.tangents) topMaterial.normalMap = null;

  const sideMaterial = new THREE.MeshPhysicalMaterial({
    color: threeColor('--white'),
    roughness: 0.82,
    metalness: 0,
    envMapIntensity: 0.26,
    specularIntensity: 0.22,
    specularColor: threeColor('--cookie-side-specular'),
    vertexColors: true,
  });
  sideMaterial.diffuseRoughness = 0.4;
  sideMaterial.sheen = 0.08;
  sideMaterial.sheenRoughness = 0.9;
  sideMaterial.sheenColor.copy(threeColor('--cookie-side-sheen'));
  const bottomMaterial = new THREE.MeshPhysicalMaterial({
    map: bottomMap,
    color: threeColor('--white'),
    roughness: 0.82,
    metalness: 0,
    envMapIntensity: 0.28,
    specularIntensity: 0.28,
    specularColor: threeColor('--cookie-bottom-specular'),
  });
  bottomMaterial.diffuseRoughness = 0.32;

  const topMesh = new THREE.Mesh(shape.top, topMaterial);
  const sideMesh = new THREE.Mesh(shape.side, sideMaterial);
  const bottomMesh = new THREE.Mesh(shape.bottom, bottomMaterial);
  topMesh.name = 'cookie-top';
  sideMesh.name = 'cookie-side';
  bottomMesh.name = 'cookie-bottom';

  const object = new THREE.Group();
  object.name = 'snickerdoodle';
  object.add(topMesh, sideMesh, bottomMesh);

  const samples: THREE.Vector3[] = [];
  fillSamples(samples);

  const reshape = () => {
    const next = buildShape();
    for (const [mesh, geometry] of [
      [topMesh, next.top],
      [sideMesh, next.side],
      [bottomMesh, next.bottom],
    ] as const) {
      mesh.geometry.dispose();
      mesh.geometry = geometry;
    }
    fillSamples(samples);
  };

  const bite = () => {
    if (eaten.length >= BITES.length) return { left: 0, crumbs: crumbSpots(null, 10) };
    const taken = BITES[eaten.length]!;
    eaten = BITES.slice(0, eaten.length + 1);
    reshape();
    return { left: BITE_COUNT - eaten.length, crumbs: crumbSpots(taken, Math.round(3.75 + taken.size * 2.25)) };
  };

  const reset = () => {
    eaten = [];
    reshape();
  };

  return { object, samples, textures: [albedo, rough, normal, bottomMap], bite, reset };
}
