import './styles/main.scss';
import * as THREE from 'three/webgpu';
import { threeColor } from './colors.ts';
import { createCookie } from './cookie.ts';
import { createFallingCrumbs } from './crumbs.ts';
import { PLATE_WELL_Y } from './metrics.ts';
import { createPlate } from './plate.ts';
import { addLights, createBackdrop, createEnvironment, createMotes, frameBackdrop } from './studio.ts';

const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reducedMotion = motionQuery.matches;
motionQuery.addEventListener('change', () => {
  reducedMotion = motionQuery.matches;
});

const pointer = { x: 0, y: 0 };
const smoothPointer = { x: 0, y: 0 };
const angular = new THREE.Vector3();
const spinAxis = new THREE.Vector3();
const spinQuat = new THREE.Quaternion();
const upAxis = new THREE.Vector3(0, 1, 0);
const samplePoint = new THREE.Vector3();
const homeQuat = new THREE.Quaternion();

let dragging = false;
let returning = false;
let movedThisFrame = false;
let idleFor = 4;
let clearance = 0;
let lastPointerX = 0;
let lastPointerY = 0;
let lastPointerTime = 0;
// Double-tap detection, done by hand because touch browsers do not
// reliably send dblclick.
let downX = 0;
let downY = 0;
let downTime = 0;
let lastTapTime = 0;
let lastTapX = 0;
let lastTapY = 0;
let chomp = 0;
let finished = false;
let vanish = 1;

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

async function preferWebGL(): Promise<boolean> {
  const gpu = navigator.gpu;
  if (!gpu) return true;
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return true;
    const info = adapter.info as { architecture?: string; description?: string } | undefined;
    const architecture = info?.architecture?.toLowerCase() ?? '';
    const description = info?.description?.toLowerCase() ?? '';
    return (
      architecture.includes('swiftshader') ||
      description.includes('swiftshader') ||
      description.includes('llvmpipe')
    );
  } catch {
    return true;
  }
}

function fail(message: string): void {
  const loader = document.querySelector('#loader');
  const text = loader?.querySelector('p');
  if (text) text.textContent = message;
  loader?.classList.add('is-error');
}

function mountGrain(): void {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  const grain = document.querySelector<HTMLElement>('#grain');
  if (!context || !grain) return;
  const image = context.createImageData(128, 128);
  for (let i = 0; i < image.data.length; i += 4) {
    const noise = 90 + Math.random() * 165;
    image.data[i] = noise;
    image.data[i + 1] = noise;
    image.data[i + 2] = noise;
    image.data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  grain.style.backgroundImage = `url(${canvas.toDataURL()})`;
}

function applySpin(axis: THREE.Vector3, angle: number, target: THREE.Quaternion): void {
  if (angle === 0) return;
  spinQuat.setFromAxisAngle(axis, angle);
  target.premultiply(spinQuat);
}

async function main(): Promise<void> {
  mountGrain();
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

  const view = document.querySelector('#view');
  const badge = document.querySelector('#badge');
  if (!view || !badge) {
    fail('The page is missing its stage.');
    return;
  }

  const renderer = new THREE.WebGPURenderer({
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
    forceWebGL: await preferWebGL(),
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(threeColor('--ink'), 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.onError = (info) => {
    const detail = info as unknown as { api?: string; type?: string; message?: string };
    const text = detail?.message ? `${detail.api ?? ''} ${detail.type ?? ''}: ${detail.message}` : String(info);
    console.error('Renderer error:', text);
  };

  try {
    await renderer.init();
  } catch (error) {
    console.error(error);
    fail('This browser could not start a 3D view.');
    return;
  }

  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  const wholeLabel =
    'A snickerdoodle on a plate. Drag to rotate it, or use the arrow keys. Double-tap or press Escape to set it back down.';
  canvas.setAttribute('aria-label', wholeLabel);
  view.appendChild(canvas);

  const backend = renderer.backend as { isWebGPUBackend?: boolean };
  badge.textContent = backend.isWebGPUBackend ? 'WebGPU' : 'WebGL';

  const scene = new THREE.Scene();
  scene.environmentIntensity = 0.5;
  const environment = createEnvironment(renderer);
  if (environment) scene.environment = environment;

  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 80);
  const backdrop = createBackdrop();
  camera.add(backdrop);
  scene.add(camera);
  addLights(scene);

  let cookie: ReturnType<typeof createCookie>;
  let plate: ReturnType<typeof createPlate>;
  try {
    cookie = createCookie();
    plate = createPlate();
  } catch (error) {
    console.error(error);
    fail('The cookie could not be baked.');
    return;
  }

  const anisotropy = renderer.getMaxAnisotropy();
  for (const texture of [...cookie.textures, ...plate.textures]) {
    texture.anisotropy = anisotropy;
  }

  const stage = new THREE.Group();
  stage.name = 'stage';
  const spin = new THREE.Group();
  spin.name = 'spin';
  spin.add(cookie.object);
  spin.quaternion.setFromEuler(new THREE.Euler(0, -0.62, 0));
  homeQuat.copy(spin.quaternion);
  const fallingCrumbs = createFallingCrumbs();
  stage.add(plate.object, spin, fallingCrumbs.mesh);
  scene.add(stage);

  const motes = createMotes();
  scene.add(motes.points);

  const frameCamera = () => {
    const width = window.innerWidth;
    const height = Math.max(window.innerHeight, 1);
    const aspect = width / height;
    const distance = aspect < 0.72 ? 9.4 : aspect < 1 ? 8.1 : 6.6;
    camera.aspect = aspect;
    camera.position.set(0.18, distance * 0.72, distance);
    camera.lookAt(0, 0.28, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    frameBackdrop(backdrop, camera);
    renderer.setSize(width, height, false);
  };
  frameCamera();
  window.addEventListener('resize', frameCamera);

  const setPointer = (event: PointerEvent) => {
    pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
    pointer.y = (event.clientY / window.innerHeight) * 2 - 1;
  };

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragging = true;
    returning = false;
    idleFor = 0;
    movedThisFrame = true;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    lastPointerTime = performance.now();
    downX = event.clientX;
    downY = event.clientY;
    downTime = lastPointerTime;
    angular.set(0, 0, 0);
    setPointer(event);
    canvas.setPointerCapture(event.pointerId);
    document.body.classList.add('is-dragging');
  });

  canvas.addEventListener('pointermove', (event) => {
    setPointer(event);
    if (!dragging) return;
    const now = performance.now();
    const dt = Math.max(0.008, (now - lastPointerTime) / 1000);
    const dx = event.clientX - lastPointerX;
    const dy = event.clientY - lastPointerY;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    lastPointerTime = now;
    const sensitivity = 3.5 / window.innerHeight;
    const angle = Math.hypot(dx, dy) * sensitivity;
    if (angle === 0) return;
    spinAxis.set(dy, -dx, 0).normalize();
    applySpin(spinAxis, angle, spin.quaternion);
    angular.copy(spinAxis).multiplyScalar(Math.min(angle / dt, 7));
    movedThisFrame = true;
    idleFor = 0;
    returning = false;
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('is-dragging');
  };
  canvas.addEventListener('pointerup', (event) => {
    if (!dragging) return;
    endDrag();
    const now = performance.now();
    // A tap barely moves and is short; a quick flick to spin is neither.
    const isTap =
      Math.hypot(event.clientX - downX, event.clientY - downY) < 10 && now - downTime < 250;
    if (!isTap) {
      lastTapTime = 0;
      return;
    }
    const isDoubleTap =
      now - lastTapTime < 300 &&
      Math.hypot(event.clientX - lastTapX, event.clientY - lastTapY) < 40;
    if (isDoubleTap) {
      returning = true;
      angular.set(0, 0, 0);
      lastTapTime = 0;
    } else {
      lastTapTime = now;
      lastTapX = event.clientX;
      lastTapY = event.clientY;
    }
  });
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  window.addEventListener('pointerout', (event) => {
    if (!event.relatedTarget && !dragging) {
      pointer.x = 0;
      pointer.y = 0;
    }
  });

  window.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 2.2 : 1.15;
    if (event.key === 'ArrowLeft') angular.y += step;
    else if (event.key === 'ArrowRight') angular.y -= step;
    else if (event.key === 'ArrowUp') angular.x += step;
    else if (event.key === 'ArrowDown') angular.x -= step;
    else if (event.key === 'Escape') {
      returning = true;
      angular.set(0, 0, 0);
      return;
    } else return;
    event.preventDefault();
    returning = false;
    idleFor = 0;
  });

  const eatButton = document.querySelector<HTMLButtonElement>('.eat-me');
  const eatLabel = eatButton?.textContent ?? 'Eat Me';
  eatButton?.addEventListener('click', () => {
    if (finished) {
      // Bake another: rebuild a whole cookie and let it grow back onto the plate.
      cookie.reset();
      cookie.object.visible = true;
      fallingCrumbs.clear(reducedMotion);
      finished = false;
      chomp = 0;
      eatButton.textContent = eatLabel;
      canvas.setAttribute('aria-label', wholeLabel);
      return;
    }
    // Where the crumbs break off, moved from the cookie's space into the plate's.
    cookie.object.updateWorldMatrix(true, false);
    stage.updateWorldMatrix(true, false);
    const { left, crumbs } = cookie.bite();
    for (const point of crumbs) stage.worldToLocal(point.applyMatrix4(cookie.object.matrixWorld));
    fallingCrumbs.spawn(crumbs, reducedMotion);
    chomp = 1;
    if (left > 0) return;
    finished = true;
    // Let the owner know someone ate it all. Fire and forget: the page never waits on it.
    if (!navigator.sendBeacon?.('/api/finished')) {
      fetch('/api/finished', { method: 'POST', keepalive: true }).catch(() => {});
    }
    eatButton.textContent = 'Mmmm, another?';
    canvas.setAttribute('aria-label', 'An empty plate, with only a few crumbs where the snickerdoodle was.');
  });

  try {
    await renderer.compileAsync(scene, camera);
  } catch (error) {
    console.warn('Shader warmup was skipped.', error);
  }

  document.body.classList.add('is-ready');

  // Scroll progress from the hero (0) to the footer filling the screen (1).
  const hero = document.querySelector<HTMLElement>('.hero');
  let covered = false;
  let scrollQueued = false;
  const updateScroll = () => {
    scrollQueued = false;
    const progress = Math.min(1, Math.max(0, window.scrollY / Math.max(window.innerHeight, 1)));
    hero?.style.setProperty('--p', progress.toFixed(4));
    covered = progress >= 0.999;
  };
  const queueScroll = () => {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(updateScroll);
  };
  window.addEventListener('scroll', queueScroll, { passive: true });
  window.addEventListener('resize', queueScroll);
  updateScroll();

  let last = performance.now();
  const baseLift = PLATE_WELL_Y + 0.012;

  const tick = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const time = now / 1000;

    smoothPointer.x = damp(smoothPointer.x, pointer.x, 6.5, dt);
    smoothPointer.y = damp(smoothPointer.y, pointer.y, 6.5, dt);
    const idleMix = reducedMotion || dragging ? 0 : 1;
    const swayX = -smoothPointer.y * 0.09 + (idleMix ? Math.sin(time * 0.41) * 0.012 : 0);
    const swayY = smoothPointer.x * 0.15 + (idleMix ? Math.cos(time * 0.29) * 0.014 : 0);
    stage.rotation.x = swayX;
    stage.rotation.y = swayY;
    stage.position.x = smoothPointer.x * 0.1;
    stage.position.y = -smoothPointer.y * 0.045;

    if (dragging && !movedThisFrame) angular.multiplyScalar(Math.exp(-8 * dt));
    movedThisFrame = false;

    if (returning) {
      spin.quaternion.slerp(homeQuat, 1 - Math.exp(-3.4 * dt));
      angular.set(0, 0, 0);
      if (spin.quaternion.angleTo(homeQuat) < 0.008) {
        spin.quaternion.copy(homeQuat);
        returning = false;
      }
    } else {
      const speed = angular.length();
      if (speed > 1e-4) {
        spinAxis.copy(angular).multiplyScalar(1 / speed);
        applySpin(spinAxis, speed * dt, spin.quaternion);
        angular.multiplyScalar(Math.exp(-1.65 * dt));
        if (angular.lengthSq() < 1e-6) angular.set(0, 0, 0);
      }
      if (!dragging) idleFor += dt;
      if (!reducedMotion && !dragging && idleFor > 2.4 && angular.length() < 0.1) {
        applySpin(upAxis, 0.16 * dt, spin.quaternion);
      }
    }

    if (chomp > 0) chomp = Math.max(0, chomp - dt * 3.2);
    if (finished && vanish > 0) {
      vanish = reducedMotion ? 0 : Math.max(0, vanish - dt * 2.4);
      if (vanish === 0) cookie.object.visible = false;
    } else if (!finished && vanish < 1) {
      vanish = reducedMotion ? 1 : Math.min(1, vanish + dt * 2.4);
    }
    const squash = reducedMotion ? 0 : Math.sin(chomp * Math.PI) * 0.06;
    const shrink = vanish * vanish * (3 - 2 * vanish);
    cookie.object.scale.set((1 + squash * 0.5) * shrink, (1 - squash) * shrink, (1 + squash * 0.5) * shrink);

    const bob = reducedMotion ? 0 : (Math.sin(time * 0.95) * 0.5 + 0.5) * 0.014;
    spin.position.y = baseLift + bob;
    spin.updateMatrix();
    let minY = Infinity;
    for (const sample of cookie.samples) {
      samplePoint.copy(sample).applyMatrix4(spin.matrix);
      if (samplePoint.y < minY) minY = samplePoint.y;
    }
    const needed = Math.max(0, baseLift - minY);
    clearance = needed > clearance ? needed : damp(clearance, needed, 7, dt);
    spin.position.y = baseLift + bob + clearance;

    const air = Math.min(1, clearance / 1.05);
    plate.shadow.scale.setScalar((1 + air * 0.38) * shrink);
    plate.shadowMaterial.opacity = (0.58 - air * 0.4 - bob * 4) * shrink;
    motes.update(time, reducedMotion);
    fallingCrumbs.update(dt);

    // No need to draw the cookie while the footer hides it completely.
    if (!covered) renderer.render(scene, camera);
    requestAnimationFrame(tick);
  };

  requestAnimationFrame(tick);
}

void main();
