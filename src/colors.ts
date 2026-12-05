import * as THREE from 'three/webgpu';

// Every colour lives as a custom property on :root (src/styles/base/_root.scss).
// critical.scss is linked in <head> before the module script, so the tokens are
// in place before any of this runs.

export type RGB = [number, number, number];

/** A colour token as written in :root, ready for a 2D canvas. */
export function cssColor(name: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!value) throw new Error(`The colour ${name} is not declared in :root.`);
  return value;
}

function channels(name: string): [number, number, number, number] {
  const value = cssColor(name);
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value);
  if (hex) {
    let digits = hex[1]!;
    if (digits.length <= 4) digits = [...digits].map((digit) => digit + digit).join('');
    if (digits.length === 6 || digits.length === 8) {
      const pair = (at: number) => parseInt(digits.slice(at, at + 2), 16) / 255;
      return [pair(0), pair(2), pair(4), digits.length === 8 ? pair(6) : 1];
    }
  }
  const call = /^rgba?\(([^)]*)\)$/i.exec(value);
  if (call) {
    const parts = call[1]!.split(/[\s,/]+/).filter(Boolean);
    const read = (part: string, scale: number) =>
      part.endsWith('%') ? parseFloat(part) / 100 : parseFloat(part) / scale;
    if (parts.length === 3 || parts.length === 4) {
      const result: [number, number, number, number] = [
        read(parts[0]!, 255),
        read(parts[1]!, 255),
        read(parts[2]!, 255),
        parts[3] ? read(parts[3], 1) : 1,
      ];
      if (result.every(Number.isFinite)) return result;
    }
  }
  throw new Error(`The colour ${name} (${value}) should be a hex or rgb() value.`);
}

/** A colour token as sRGB channels from 0 to 1, for painting textures by hand. */
export function rgb(name: string): RGB {
  const [r, g, b] = channels(name);
  return [r, g, b];
}

/** A colour token as a three.js colour. */
export function threeColor(name: string): THREE.Color {
  const [r, g, b] = channels(name);
  return new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
}
