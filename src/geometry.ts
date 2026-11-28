import * as THREE from 'three/webgpu';

const scratchA = new THREE.Vector3();
const scratchB = new THREE.Vector3();

export function flipWinding(geometry: THREE.BufferGeometry): void {
  const index = geometry.getIndex();
  if (!index) return;
  for (let i = 0; i < index.count; i += 3) {
    const first = index.getX(i);
    const third = index.getX(i + 2);
    index.setX(i, third);
    index.setX(i + 2, first);
  }
  index.needsUpdate = true;
}

export function orientNormals(
  geometry: THREE.BufferGeometry,
  axis: 'x' | 'y' | 'z',
  toward: 1 | -1,
): void {
  geometry.computeVertexNormals();
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  if (!(position instanceof THREE.BufferAttribute) || !(normal instanceof THREE.BufferAttribute)) return;

  const component = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  let best = 0;
  let bestValue = toward > 0 ? -Infinity : Infinity;
  for (let i = 0; i < position.count; i += 1) {
    const value = position.getComponent(i, component);
    if (toward > 0 ? value > bestValue : value < bestValue) {
      bestValue = value;
      best = i;
    }
  }
  if (normal.getComponent(best, component) * toward < 0) {
    flipWinding(geometry);
    geometry.computeVertexNormals();
  }
}

export function weldColumns(
  geometry: THREE.BufferGeometry,
  start: number,
  rows: number,
  columns: number,
): void {
  const normal = geometry.getAttribute('normal');
  if (!(normal instanceof THREE.BufferAttribute)) return;
  for (let row = 0; row < rows; row += 1) {
    const a = start + row * columns;
    const b = a + columns - 1;
    scratchA.fromBufferAttribute(normal, a);
    scratchB.fromBufferAttribute(normal, b);
    scratchA.add(scratchB);
    if (scratchA.lengthSq() > 1e-8) scratchA.normalize();
    normal.setXYZ(a, scratchA.x, scratchA.y, scratchA.z);
    normal.setXYZ(b, scratchA.x, scratchA.y, scratchA.z);
  }
  normal.needsUpdate = true;
}

export function averageNormals(
  first: THREE.BufferGeometry,
  firstStart: number,
  second: THREE.BufferGeometry,
  secondStart: number,
  count: number,
): void {
  const aNormals = first.getAttribute('normal');
  const bNormals = second.getAttribute('normal');
  if (!(aNormals instanceof THREE.BufferAttribute) || !(bNormals instanceof THREE.BufferAttribute)) return;
  for (let i = 0; i < count; i += 1) {
    scratchA.fromBufferAttribute(aNormals, firstStart + i);
    scratchB.fromBufferAttribute(bNormals, secondStart + i);
    scratchA.add(scratchB);
    if (scratchA.lengthSq() > 1e-8) scratchA.normalize();
    aNormals.setXYZ(firstStart + i, scratchA.x, scratchA.y, scratchA.z);
    bNormals.setXYZ(secondStart + i, scratchA.x, scratchA.y, scratchA.z);
  }
  aNormals.needsUpdate = true;
  bNormals.needsUpdate = true;
}
