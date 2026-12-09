import * as THREE from 'three/webgpu';
import { cssColor, rgb, threeColor } from './colors.ts';
import { orientNormals } from './geometry.ts';
import { byte, makeImage, makeTexture } from './image.ts';
import { PLATE_OUTER_RADIUS, PLATE_WELL_RADIUS, PLATE_WELL_Y } from './metrics.ts';
import { fbm, hash21, lerp } from './noise.ts';

export function plateTop(radius: number): number {
  if (radius <= PLATE_WELL_RADIUS) return PLATE_WELL_Y;
  const t = (radius - PLATE_WELL_RADIUS) / (PLATE_OUTER_RADIUS - PLATE_WELL_RADIUS);
  return PLATE_WELL_Y + Math.sin(Math.min(t, 1) * Math.PI) * 0.14;
}

function plateBottom(radius: number): number {
  const foot = Math.exp(-((radius - 1.26) ** 2) / 0.045) * 0.02;
  return 0.01 + radius * 0.007 - foot;
}

function buildPlateGeometry(): THREE.LatheGeometry {
  const points: THREE.Vector2[] = [];
  const steps = 60;
  for (let i = 0; i <= steps; i += 1) {
    const radius = (i / steps) * PLATE_OUTER_RADIUS;
    points.push(new THREE.Vector2(radius, plateTop(radius)));
  }
  const lipY = plateTop(PLATE_OUTER_RADIUS);
  const underY = plateBottom(PLATE_OUTER_RADIUS);
  for (let i = 1; i <= 8; i += 1) {
    const angle = (i / 8) * Math.PI;
    points.push(
      new THREE.Vector2(
        PLATE_OUTER_RADIUS + Math.sin(angle) * 0.028,
        lerp(lipY, underY, (1 - Math.cos(angle)) / 2),
      ),
    );
  }
  for (let i = 1; i <= 40; i += 1) {
    const radius = PLATE_OUTER_RADIUS * (1 - i / 40);
    points.push(new THREE.Vector2(radius, plateBottom(radius)));
  }
  return new THREE.LatheGeometry(points, 140);
}

function plateRoughness(): THREE.CanvasTexture {
  const size = 256;
  const image = makeImage(size);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const noise = fbm(px * 0.08, py * 0.08, 3);
      const speck = hash21(px, py) > 0.96 ? 0.15 : 0;
      const value = byte(0.72 + noise * 0.28 - speck);
      const index = (py * size + px) * 4;
      image.data[index] = value;
      image.data[index + 1] = value;
      image.data[index + 2] = value;
      image.data[index + 3] = 255;
    }
  }
  image.commit();
  const texture = makeTexture(image.canvas, THREE.NoColorSpace);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(5, 2);
  return texture;
}

function shadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas is unavailable');
  const gradient = context.createRadialGradient(256, 256, 16, 256, 256, 256);
  // Hard sun: the shadow holds its darkness almost to the edge, then drops off fast.
  gradient.addColorStop(0, cssColor('--cookie-shadow-78'));
  gradient.addColorStop(0.8, cssColor('--cookie-shadow-78'));
  gradient.addColorStop(0.9, cssColor('--cookie-shadow-36'));
  gradient.addColorStop(1, cssColor('--cookie-shadow-0'));
  context.fillStyle = gradient;
  context.fillRect(0, 0, 512, 512);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function dustTexture(): THREE.CanvasTexture {
  const size = 768;
  const image = makeImage(size);
  const [red, green, blue] = rgb('--plate-dust');
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const u = (px + 0.5) / size - 0.5;
      const v = (py + 0.5) / size - 0.5;
      const dist = Math.hypot(u, v) * 2;
      const noise = fbm(u * 18 + 3, v * 18, 3);
      const band = Math.exp(-((dist - 0.86) ** 2) / 0.012) * (0.35 + noise * 0.9);
      const speck = hash21(px, py) > 0.92 ? 0.45 : 0;
      const alpha = Math.max(0, Math.min(1, (band + speck) * (dist < 1 ? 1 : 0)));
      const index = (py * size + px) * 4;
      image.data[index] = byte(red);
      image.data[index + 1] = byte(green);
      image.data[index + 2] = byte(blue);
      image.data[index + 3] = byte(alpha);
    }
  }
  image.commit();
  return makeTexture(image.canvas, THREE.SRGBColorSpace);
}

/** Crumb shades, tinting crumbMaterial() per instance. */
export function crumbShades(): THREE.Color[] {
  return [1, 2, 3, 4, 5].map((shade) => threeColor(`--crumb-shade-${shade}`));
}

export function crumbMaterial(): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color: threeColor('--crumb'),
    roughness: 0.74,
    metalness: 0,
    envMapIntensity: 0.35,
  });
  material.diffuseRoughness = 0.4;
  return material;
}

function createCrumbs(): THREE.InstancedMesh {
  const count = 11;
  const geometry = new THREE.SphereGeometry(1, 10, 8);
  const mesh = new THREE.InstancedMesh(geometry, crumbMaterial(), count);
  mesh.name = 'crumbs';
  const dummy = new THREE.Object3D();
  const shades = crumbShades();
  let seed = 17;
  const random = () => {
    seed = Math.imul(seed ^ (seed >>> 15), 0x6d2b79f5);
    return ((seed ^ (seed >>> 13)) >>> 0) / 4294967295;
  };
  for (let i = 0; i < count; i += 1) {
    const theta = random() * Math.PI * 2;
    const radius = 1.26 + random() * 0.16;
    const width = 0.028 + random() * 0.034;
    const height = width * (0.38 + random() * 0.2);
    dummy.position.set(Math.cos(theta) * radius, PLATE_WELL_Y + height * 0.85, Math.sin(theta) * radius);
    dummy.scale.set(width, height, width * (0.75 + random() * 0.5));
    dummy.rotation.set(random() * 0.6, random() * Math.PI, random() * 0.6);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, shades[i % shades.length]!);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}

export type PlateModel = {
  object: THREE.Group;
  shadow: THREE.Mesh;
  shadowMaterial: THREE.MeshBasicMaterial;
  textures: THREE.Texture[];
};

export function createPlate(): PlateModel {
  const roughness = plateRoughness();
  const geometry = buildPlateGeometry();
  orientNormals(geometry, 'y', 1);
  geometry.computeBoundingSphere();

  const material = new THREE.MeshPhysicalMaterial({
    color: threeColor('--plate'),
    roughness: 0.7,
    roughnessMap: roughness,
    metalness: 0,
    clearcoat: 0.24,
    clearcoatRoughness: 0.42,
    envMapIntensity: 0.72,
    specularIntensity: 0.62,
    specularColor: threeColor('--plate-specular'),
    sheenColor: threeColor('--plate-sheen'),
    sheenRoughness: 0.86,
    ior: 1.48,
  });
  material.sheen = 0.1;

  const plate = new THREE.Mesh(geometry, material);
  plate.name = 'plate';

  const shadowMaterial = new THREE.MeshBasicMaterial({
    map: shadowTexture(),
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    opacity: 0.55,
  });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 2.7), shadowMaterial);
  shadow.rotation.x = -Math.PI / 2;
  // Thrown down and to the right, away from the low key light.
  shadow.position.set(0.24, PLATE_WELL_Y + 0.006, 0.1);
  shadow.renderOrder = 1;
  shadow.name = 'cookie-shadow';

  const dustMap = dustTexture();
  const dust = new THREE.Mesh(
    new THREE.PlaneGeometry(2.8, 2.8),
    new THREE.MeshBasicMaterial({
      map: dustMap,
      transparent: true,
      depthWrite: false,
      toneMapped: true,
      opacity: 0.55,
    }),
  );
  dust.rotation.x = -Math.PI / 2;
  dust.position.y = PLATE_WELL_Y + 0.009;
  dust.renderOrder = 2;
  dust.name = 'cinnamon-dust';

  const crumbs = createCrumbs();
  const object = new THREE.Group();
  object.name = 'plate-setting';
  object.add(plate, shadow, dust, crumbs);

  return {
    object,
    shadow,
    shadowMaterial,
    textures: [roughness, shadowMaterial.map, dustMap].filter((texture): texture is THREE.Texture => texture !== null),
  };
}
