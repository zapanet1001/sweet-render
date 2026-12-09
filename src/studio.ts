import * as THREE from 'three/webgpu';
import { cssColor, threeColor } from './colors.ts';

export function createBackdrop(): THREE.Mesh {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas is unavailable');
  context.fillStyle = cssColor('--ink');
  context.fillRect(0, 0, 1024, 1024);

  const glow = context.createRadialGradient(512, 600, 10, 512, 610, 640);
  glow.addColorStop(0, cssColor('--glow-core'));
  glow.addColorStop(0.22, cssColor('--glow-mid'));
  glow.addColorStop(0.5, cssColor('--glow-outer'));
  glow.addColorStop(1, cssColor('--ink-0'));
  context.fillStyle = glow;
  context.fillRect(0, 0, 1024, 1024);

  const vignette = context.createRadialGradient(512, 540, 160, 512, 520, 760);
  vignette.addColorStop(0, cssColor('--shadow-0'));
  vignette.addColorStop(1, cssColor('--shadow-58'));
  context.fillStyle = vignette;
  context.fillRect(0, 0, 1024, 1024);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: texture,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.name = 'backdrop';
  return mesh;
}

export function frameBackdrop(backdrop: THREE.Mesh, camera: THREE.PerspectiveCamera, distance = 8): void {
  backdrop.position.set(0, 0, -distance);
  const height = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * distance;
  backdrop.scale.set(height * camera.aspect, height, 1);
}

export function addLights(scene: THREE.Scene): void {
  // Low afternoon sun: one hard, golden key raking in from the upper left and
  // slightly behind, with a cool sky and little fill so the shadow side and
  // the sugar cracks fall off deep, like late light through a window.
  const hemisphere = new THREE.HemisphereLight(threeColor('--light-sky'), threeColor('--light-ground'), 0.42);
  scene.add(hemisphere);

  const key = new THREE.DirectionalLight(threeColor('--light-key'), 3.4);
  key.position.set(-5.4, 4.3, -1.6);
  scene.add(key);

  // Cool bounce on the shadow side, just enough to keep it from going black.
  const fill = new THREE.DirectionalLight(threeColor('--light-fill'), 0.24);
  fill.position.set(4.2, 2.2, 3.6);
  scene.add(fill);

  const front = new THREE.DirectionalLight(threeColor('--light-front'), 0.18);
  front.position.set(0.2, 1.4, 8);
  scene.add(front);

  // Same sun skimming the far rim.
  const rim = new THREE.DirectionalLight(threeColor('--light-rim'), 0.55);
  rim.position.set(-2.4, 2.2, -5);
  scene.add(rim);

  // A touch from above so the deepest cracks keep a little detail.
  const top = new THREE.DirectionalLight(threeColor('--light-top'), 0.2);
  top.position.set(0.3, 9, 0.8);
  scene.add(top);
}

function studioPanel(color: THREE.Color, width: number, height: number, x: number, y: number, z: number): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ color }),
  );
  mesh.position.set(x, y, z);
  mesh.lookAt(0, 0.2, 0);
  return mesh;
}

export function createEnvironment(renderer: THREE.WebGPURenderer): THREE.Texture | null {
  const studio = new THREE.Scene();
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(16, 16, 16),
    new THREE.MeshBasicMaterial({ color: threeColor('--studio-room'), side: THREE.BackSide }),
  );
  studio.add(room);
  studio.add(studioPanel(threeColor('--studio-panel-top'), 7, 3.2, 0, 5.2, 1.5));
  studio.add(studioPanel(threeColor('--studio-panel-left'), 3.2, 3.2, -3.6, 2.4, 3.2));
  studio.add(studioPanel(threeColor('--studio-panel-warm'), 3.4, 2.4, 3.1, 1.6, -3.4));
  studio.add(studioPanel(threeColor('--studio-panel-floor'), 8, 2.4, 0, -3.4, 1));

  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const target = pmrem.fromScene(studio, 0.05, 0.1, 40, { size: 256 });
    pmrem.dispose();
    studio.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
        else material.dispose();
      }
    });
    return target.texture;
  } catch (error) {
    console.warn('Studio reflections were left off.', error);
    return null;
  }
}

export type Motes = {
  points: THREE.Points;
  update: (time: number, reducedMotion: boolean) => void;
};

export function createMotes(): Motes {
  const count = 28;
  const positions = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const seeds = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = (Math.random() - 0.5) * 4.2;
    positions[i * 3 + 1] = Math.random() * 1.8;
    positions[i * 3 + 2] = (Math.random() - 0.5) * 3.2;
    uvs[i * 2] = 0.5;
    uvs[i * 2 + 1] = 0.5;
    seeds[i] = Math.random() * Math.PI * 2;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas is unavailable');
  const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, cssColor('--white'));
  gradient.addColorStop(0.45, cssColor('--white-28'));
  gradient.addColorStop(1, cssColor('--white-0'));
  context.fillStyle = gradient;
  context.fillRect(0, 0, 64, 64);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;

  const points = new THREE.Points(
    geometry,
    new THREE.PointsMaterial({
      map,
      color: threeColor('--mote'),
      size: 0.055,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    }),
  );
  points.name = 'cinnamon-motes';
  points.frustumCulled = false;

  return {
    points,
    update(time: number, reducedMotion: boolean) {
      points.visible = !reducedMotion;
      if (reducedMotion) return;
      const attribute = geometry.getAttribute('position');
      if (!(attribute instanceof THREE.BufferAttribute)) return;
      for (let i = 0; i < count; i += 1) {
        const drift = (time * 0.045 + seeds[i]!) % 1;
        attribute.setY(i, drift * 1.9 - 0.15);
        attribute.setX(i, Math.sin(time * 0.15 + seeds[i]!) * 0.18 + (seeds[i]! - Math.PI) * 0.55);
      }
      attribute.needsUpdate = true;
    },
  };
}
