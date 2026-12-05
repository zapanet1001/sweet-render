import * as THREE from 'three/webgpu';
import { COOKIE_RADIUS, PLATE_OUTER_RADIUS } from './metrics.ts';
import { crumbMaterial, crumbShades, plateTop } from './plate.ts';

const POOL = 160;
const GRAVITY = 7.5;

type Crumb = {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  rotation: THREE.Euler;
  tumble: THREE.Vector3;
  size: THREE.Vector3;
  resting: boolean;
};

export type FallingCrumbs = {
  mesh: THREE.InstancedMesh;
  /** Drops crumbs from points given in the parent's (plate) space. */
  spawn: (points: THREE.Vector3[], reducedMotion: boolean) => void;
  /** Sweeps every crumb off the plate. */
  clear: (reducedMotion: boolean) => void;
  update: (dt: number) => void;
};

export function createFallingCrumbs(): FallingCrumbs {
  const geometry = new THREE.IcosahedronGeometry(1, 1);
  const mesh = new THREE.InstancedMesh(geometry, crumbMaterial(), POOL);
  mesh.name = 'falling-crumbs';
  mesh.count = 0;
  mesh.frustumCulled = false;

  const crumbs: Crumb[] = [];
  const dummy = new THREE.Object3D();
  const shades = crumbShades();
  let next = 0;
  let sweep = 1;
  let sweeping = false;
  let dirty = false;

  const groundAt = (crumb: Crumb) =>
    plateTop(Math.hypot(crumb.position.x, crumb.position.z)) + crumb.size.y * 0.85;

  const spawn = (points: THREE.Vector3[], reducedMotion: boolean) => {
    if (sweeping) {
      // A new bite while the old crumbs are still being swept: finish the sweep now.
      sweeping = false;
      sweep = 1;
      crumbs.length = 0;
      next = 0;
    }
    for (const point of points) {
      const width = 0.014 + Math.random() * 0.03;
      const crumb: Crumb = {
        position: point.clone(),
        velocity: new THREE.Vector3(),
        rotation: new THREE.Euler(Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3),
        tumble: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(18),
        size: new THREE.Vector3(width, width * (0.45 + Math.random() * 0.35), width * (0.7 + Math.random() * 0.6)),
        resting: false,
      };

      // Aim each crumb for a spot on the plate just past the cookie's edge,
      // roughly below where it broke off.
      let angle = Math.atan2(point.z, point.x);
      if (Math.hypot(point.x, point.z) < 0.05) angle = Math.random() * Math.PI * 2;
      angle += (Math.random() - 0.5) * 0.35;
      const reach = Math.max(Math.hypot(point.x, point.z), COOKIE_RADIUS * 1.08) + 0.04 + Math.random() * 0.32;
      const landR = Math.min(reach, PLATE_OUTER_RADIUS - 0.12);
      const landX = Math.cos(angle) * landR;
      const landZ = Math.sin(angle) * landR;

      if (reducedMotion) {
        crumb.position.set(landX, 0, landZ);
        crumb.position.y = groundAt(crumb);
        crumb.rotation.set((Math.random() - 0.5) * 0.4, Math.random() * 6.3, (Math.random() - 0.5) * 0.4);
        crumb.resting = true;
      } else {
        const ground = plateTop(landR) + crumb.size.y * 0.85;
        if (point.y < ground + 0.02) crumb.position.y = ground + 0.02;
        const drop = crumb.position.y - ground;
        const lift = 0.35 + Math.random() * 0.7;
        const flight = (lift + Math.sqrt(lift * lift + 2 * GRAVITY * drop)) / GRAVITY;
        crumb.velocity.set((landX - point.x) / flight, lift, (landZ - point.z) / flight);
      }

      const slot = next % POOL;
      crumbs[slot] = crumb;
      mesh.setColorAt(slot, shades[Math.floor(Math.random() * shades.length)]!);
      next += 1;
    }
    mesh.count = Math.min(next, POOL);
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    dirty = true;
  };

  const clear = (reducedMotion: boolean) => {
    if (!crumbs.length) return;
    if (reducedMotion) {
      crumbs.length = 0;
      next = 0;
      mesh.count = 0;
      return;
    }
    sweeping = true;
  };

  const update = (dt: number) => {
    if (sweeping) {
      sweep = Math.max(0, sweep - dt * 3);
      dirty = true;
      if (sweep === 0) {
        sweeping = false;
        sweep = 1;
        crumbs.length = 0;
        next = 0;
        mesh.count = 0;
        return;
      }
    }

    for (const crumb of crumbs) {
      if (crumb.resting) continue;
      dirty = true;
      crumb.velocity.y -= GRAVITY * dt;
      crumb.position.addScaledVector(crumb.velocity, dt);
      crumb.rotation.x += crumb.tumble.x * dt;
      crumb.rotation.y += crumb.tumble.y * dt;
      crumb.rotation.z += crumb.tumble.z * dt;

      const radius = Math.hypot(crumb.position.x, crumb.position.z);
      const limit = PLATE_OUTER_RADIUS - 0.1;
      if (radius > limit) {
        crumb.position.x *= limit / radius;
        crumb.position.z *= limit / radius;
        crumb.velocity.x *= -0.3;
        crumb.velocity.z *= -0.3;
      }

      const ground = groundAt(crumb);
      if (crumb.position.y > ground) continue;
      crumb.position.y = ground;
      if (crumb.velocity.y < -0.6) {
        // One small hop, losing most of the energy and the spin.
        crumb.velocity.y *= -0.28;
        crumb.velocity.x *= 0.45;
        crumb.velocity.z *= 0.45;
        crumb.tumble.multiplyScalar(0.4);
      } else {
        crumb.velocity.set(0, 0, 0);
        // Topple onto the flattest side so it sits on the plate.
        crumb.rotation.x = (Math.random() - 0.5) * 0.4;
        crumb.rotation.z = (Math.random() - 0.5) * 0.4;
        crumb.resting = true;
      }
    }

    if (!dirty) return;
    dirty = false;
    const shrink = sweep * sweep;
    crumbs.forEach((crumb, i) => {
      dummy.position.copy(crumb.position);
      dummy.rotation.copy(crumb.rotation);
      dummy.scale.copy(crumb.size).multiplyScalar(shrink);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };

  return { mesh, spawn, clear, update };
}
