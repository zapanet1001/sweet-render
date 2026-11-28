import * as THREE from 'three/webgpu';

export function byte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 255;
  return Math.round(value * 255);
}

export function makeImage(size: number): {
  canvas: HTMLCanvasElement;
  data: Uint8ClampedArray;
  commit: () => void;
} {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('2D canvas is unavailable');
  const image = context.createImageData(size, size);
  return {
    canvas,
    data: image.data,
    commit: () => context.putImageData(image, 0, 0),
  };
}

export function makeTexture(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace,
): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = colorSpace;
  texture.flipY = false;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
