# Snickerdoodle

A cinnamon-sugar cookie on a stoneware plate, drawn in the browser with Three.js. It renders with WebGPU on a hardware GPU, and with WebGL when WebGPU is unavailable or only a software adapter is present.

Drag the cookie to spin it. It keeps a little momentum when you let go, and it lifts clear of the plate if you turn it onto its side. Moving the pointer tilts the whole setting a few degrees, so the cookie leans with you. It also rests, breathes, and turns slowly on its own. Double-tap (or double-click), or press Escape, to set it flat again. The arrow keys turn it too.

## Run locally

```bash
npm install
npm run dev
```

Then open http://127.0.0.1:4732.

## Production build

```bash
npm run build
npm run preview
```
