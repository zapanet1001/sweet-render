import * as THREE from 'three/webgpu';
import { rgb, threeColor, type RGB } from './colors.ts';
import { averageNormals, orientNormals, weldColumns } from './geometry.ts';
import { byte, makeImage, makeTexture } from './image.ts';
import { COOKIE_RADIUS, UV_SPAN } from './metrics.ts';
import { fbm, lerp, smoothstep, hash21, voronoi } from './noise.ts';

const SEGMENTS = 240;
const TOP_RINGS = 92;
const SIDE_RINGS = 20;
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
    bottomCenter: rgb('--bottom-center'),
    bottomEdge: rgb('--bottom-edge'),
    flour: rgb('--flour'),
  };
}

type Point = { x: number; y: number; z: number };
type Crack = { crack: number; id: number };

function mix3(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function toLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function mul3(color: RGB, scale: number): RGB {
  return [color[0] * scale, color[1] * scale, color[2] * scale];
}

export function outlineRadius(theta: number): number {
  return (
    COOKIE_RADIUS *
    (1 +
      0.02 * Math.sin(theta * 2 + 0.5) +
      0.012 * Math.sin(theta * 5 + 1.4) +
      0.006 * Math.sin(theta * 8 + 0.2))
  );
}

function angleDistance(a: number, b: number): number {
  let distance = Math.abs(a - b) % (Math.PI * 2);
  if (distance > Math.PI) distance = Math.PI * 2 - distance;
  return distance;
}

function radialCrack(x: number, z: number): number {
  const radius = Math.hypot(x, z);
  const rNorm = radius / COOKIE_RADIUS;
  if (rNorm < 0.05) return 0;
  let theta = Math.atan2(z, x);
  theta += (fbm(x * 1.35 + 2, z * 1.35, 2) - 0.5) * 0.95;
  const along = smoothstep(0.1, 0.42, rNorm) * (1 - smoothstep(0.8, 0.99, rNorm));
  let value = 0;
  for (let i = 0; i < 6; i += 1) {
    const angle = (i / 6) * Math.PI * 2 + 0.4;
    const width = 0.2 + 0.07 * Math.sin(i * 2.1 + 0.6);
    const gap = angleDistance(theta, angle);
    value = Math.max(value, smoothstep(width, width * 0.22, gap) * along);
  }
  return value;
}

function bigCrack(x: number, z: number): Crack {
  const warpX = (fbm(x * 1.4 + 2.2, z * 1.4, 3) - 0.5) * 0.62;
  const warpZ = (fbm(x * 1.4 + 7.4, z * 1.4 + 3.1, 3) - 0.5) * 0.62;
  const cell = voronoi((x + warpX) * 4.1, (z + warpZ) * 4.1);
  const plates = smoothstep(0.12, 0.018, cell.edge);
  const rays = radialCrack(x, z);
  return { crack: Math.min(1, Math.max(plates, rays * 0.48)), id: cell.id };
}

function fineCrack(x: number, z: number): number {
  const cell = voronoi(x * 6.6 + 8.2, z * 6.6 + 1.6);
  return smoothstep(0.15, 0.025, cell.edge);
}

function topHeight(x: number, z: number, rNorm: number): number {
  const dome = 0.27 + 0.16 * Math.pow(Math.cos(Math.min(rNorm, 1) * Math.PI * 0.5), 0.85);
  const wave = (fbm(x * 1.55 + 1.7, z * 1.55, 3) - 0.5) * 0.038 * (1 - rNorm * rNorm);
  const { crack } = bigCrack(x, z);
  const fade = 1 - smoothstep(0.74, 0.98, rNorm);
  const depth = 0.028 + 0.016 * fbm(x * 0.85 + 3, z * 0.85, 2);
  return dome + wave - Math.pow(crack, 0.82) * depth * fade;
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
  const k = t * t * (3 - 2 * t);
  const cut = smoothstep(0.004, 0.04, biteDepth(theta));
  const crumble = (fbm(edge.x * 7 + t * 3, edge.z * 7, 2) - 0.5) * 0.06 * cut;
  const radial = 1 + (Math.sin(t * Math.PI) * 0.05 - t * 0.02) * (1 - cut) + crumble;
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

function sugarSpeck(x: number, z: number): number {
  const coarse = Math.pow(hash21(Math.floor(x * 22 + 4), Math.floor(z * 22 + 9)), 8);
  const fine = Math.pow(hash21(Math.floor(x * 41), Math.floor(z * 41)), 18);
  return Math.max(fine, coarse * 0.55);
}

function cinnamonDust(x: number, z: number): number {
  const dust = hash21(Math.floor(x * 48 + 3), Math.floor(z * 48 + 11));
  return dust > 0.9 ? (dust - 0.9) / 0.1 : 0;
}

function shadeTop(x: number, z: number): { color: RGB; rough: number } {
  const radius = Math.hypot(x, z);
  const theta = Math.atan2(z, x);
  const rNorm = radius / Math.max(0.0001, outlineRadius(theta));
  const { crack, id } = bigCrack(x, z);
  const fine = fineCrack(x, z) * (1 - smoothstep(0.9, 1.04, rNorm));
  const cell = (Math.abs(id) % 1000) / 1000;

  let color = mix3(paint.sugarLight, paint.sugarMid, 0.32 + 0.45 * fbm(x * 3.1, z * 3.1, 3));
  color = mix3(color, paint.sugarDeep, (cell - 0.35) * 0.28);
  color = mix3(color, paint.edgeBrown, smoothstep(0.5, 1, rNorm) * 0.9);
  color = mix3(color, paint.sideBrown, smoothstep(0.9, 1.06, rNorm));

  const dough = mix3(paint.dough, paint.doughDeep, 0.45);
  color = mix3(color, dough, Math.min(1, crack * 0.72 + fine * 0.38));
  color = mul3(color, lerp(0.8, 1, 1 - crack * 0.72));
  color = mul3(color, 0.94 + fbm(x * 34, z * 34, 2) * 0.1);

  const speck = sugarSpeck(x, z);
  const dust = cinnamonDust(x, z);
  const sugarMask = (1 - crack * 0.85) * (1 - smoothstep(0.9, 1.04, rNorm));
  color = mix3(color, paint.crystal, speck * sugarMask);
  color = mix3(color, paint.cinnamon, dust * 0.62 * sugarMask);

  let rough = lerp(0.9, 0.98, crack);
  rough = lerp(rough, 0.2, speck * sugarMask);
  rough = lerp(rough, 0.96, dust * 0.45 * sugarMask);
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
  const grain = fbm(x * 26 + 4, z * 26, 3);
  const crystal = sugarSpeck(x, z);
  const { crack } = bigCrack(x, z);
  return (grain * 0.18 + crystal * 0.9 - crack * 0.7 - fineCrack(x, z) * 0.35) * mask;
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
      const strength = 0.32;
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
  material.sheen = vertexColors ? 0.1 : 0.24;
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
