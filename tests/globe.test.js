import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { decodeLand, fitGlobeScale, globeSurface, rotateGlobeVector, setupInteractiveGlobe } from "../public/js/interactive-globe.js";

const land = await readFile(new URL("../public/data/land.txt", import.meta.url), "utf8");

test("every coastline stays within a quarter pixel of the source on a 1200px globe", async () => {
  const source = await readFile(new URL("../public/data/ne_110m_land.geojson", import.meta.url), "utf8");
  const rings = JSON.parse(source).features.flatMap(({ geometry }) => geometry.coordinates);
  const decoded = decodeLand(land);
  assert.equal(decoded.length, rings.length);
  rings.forEach((ring, i) => {
    const points = ring.slice(1).filter(([, lat]) => lat !== -90);
    assert.equal(decoded[i].length, points.length);
    points.forEach(([lon, lat], j) => {
      const a = lat * Math.PI / 180;
      const b = lon * Math.PI / 180;
      const [x, y, z] = decoded[i][j];
      // Rotation preserves this distance and projection can only reduce it.
      const error = Math.hypot(x - Math.cos(a) * Math.cos(b), y - Math.sin(a), z + Math.cos(a) * Math.sin(b));
      assert.ok(error * 600 < 0.25, `ring ${i}, point ${j}`);
    });
  });
});

test("globe zoom fits both the available height and width", () => {
  assert.equal(fitGlobeScale(1.55, 252, 381.125, 482.8), 381.125 / 252);
  assert.equal(fitGlobeScale(1.55, 252, 500, 370.8), 370.8 / 252);
  assert.equal(fitGlobeScale(1.85, 210, 500, 242), 242 / 210);
});

test("pinch zoom preserves native detail and bounds the backing store throughout a pan", () => {
  const size = 373.796875;
  const rect = { left: 9.5, top: -21.75 };
  for (const scale of [1.01, 1.75, 4, 8, 20]) {
    const width = 393 / scale;
    const height = 630 / scale;
    const density = 3 * scale;
    const full = Math.round(size * density);
    let previous;
    for (let t = 0.001; t < 1; t += 0.025) {
      const left = (size + width) * t - width;
      const top = size - (size + height) * t;
      const viewport = { scale, width, height, offsetLeft: rect.left + left, offsetTop: rect.top + top };
      const surface = globeSurface(size, 3, viewport, rect);
      assert.equal(surface.size, full);
      assert.equal(surface.dpr, density);
      assert.ok(surface.width <= 393 * 3 + 256 && surface.height <= 630 * 3 + 256);
      if (previous) {
        assert.equal(surface.width, previous.width);
        assert.equal(surface.height, previous.height);
      }
      previous = surface;
      const { x, y } = surface;
      assert.ok(x <= Math.max(0, left * density) && y <= Math.max(0, top * density));
      assert.ok(x + surface.width >= Math.min(full, (left + width) * density));
      assert.ok(y + surface.height >= Math.min(full, (top + height) * density));
    }
  }
});

test("mathematical globe rotation preserves the sphere", () => {
  for (const yaw of [-Math.PI, -0.4, 0, Math.PI]) {
    for (const pitch of [-1.3, 0, 1.3]) {
      const rotated = rotateGlobeVector([0.6, 0.8, 0], yaw, pitch);
      assert.ok(Math.abs(Math.hypot(...rotated) - 1) < 1e-12);
    }
  }
});

const mountGlobe = async (t, viewport = {}) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "/data/land.txt");
    return new Response(land);
  });
  const events = new Map();
  const attributes = new Map();
  const queries = new Map();
  const frames = new Set();
  const context = {
    save() {}, restore() {}, translate() {}, scale() {}, clearRect() {},
    moveTo() {}, beginPath() {}, closePath() {}, arc() {}, stroke() {}, fill() {},
    lines: 0,
    lineTo() { this.lines += 1; },
  };
  const frame = {
    querySelector: () => frame,
    getBoundingClientRect: () => ({ width: 251.75, top: 0, bottom: 500, left: 0, right: 251.75 }),
    getAnimations: () => [],
    style: { setProperty() {} },
    classList: { toggle() {} },
  };
  const canvas = { getContext: () => context, style: {} };
  const globe = {
    closest: () => frame,
    querySelector: () => canvas,
    getBoundingClientRect: frame.getBoundingClientRect,
    blur() {},
    setPointerCapture() {},
    hasPointerCapture: () => false,
    style: frame.style,
    setAttribute: (name, value) => attributes.set(name, value),
    addEventListener: (name, listener) => events.set(name, listener),
  };
  const classList = { add() {}, remove() {} };
  globalThis.document = { querySelector: () => globe, documentElement: {}, body: { classList }, addEventListener() {} };
  globalThis.window = {
    devicePixelRatio: 3,
    visualViewport: Object.assign(new EventTarget(), { scale: 1, width: 393, height: 630, offsetLeft: 0, offsetTop: 0 }, viewport),
    matchMedia: (query) => {
      const media = { matches: query.includes("max-width"), addEventListener(_, fn) { this.change = fn; } };
      queries.set(query, media);
      return media;
    },
    requestAnimationFrame: (callback) => {
      frames.add(callback);
      return callback;
    },
    cancelAnimationFrame: (callback) => frames.delete(callback),
    addEventListener() {},
    setTimeout() {},
  };
  globalThis.MutationObserver = class { observe() {} };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "0" });
  t.after(() => {
    for (const name of ["document", "window", "MutationObserver", "getComputedStyle"]) delete globalThis[name];
  });
  setupInteractiveGlobe();
  await setImmediate();
  const tick = (time) => {
    const pending = [...frames];
    frames.clear();
    pending.forEach((callback) => callback(time));
  };
  return { globe, canvas, events, attributes, context, queries, frames, tick };
};

test("the globe paints at native pixel density on load and every supplied frame", async (t) => {
  const { canvas, context, queries, tick, frames } = await mountGlobe(t);
  assert.equal(canvas.width, 755);
  assert.equal(canvas.height, canvas.width);
  for (const time of [1, 5, 9]) {
    assert.ok(context.lines > 1000);
    context.lines = 0;
    tick(time);
  }
  assert.ok(context.lines > 1000);
  window.devicePixelRatio = 4;
  tick(13);
  assert.equal(canvas.width, 1007);
  const motion = queries.get("(prefers-reduced-motion: reduce)");
  motion.matches = true;
  motion.change();
  window.devicePixelRatio = 2;
  queries.get("(resolution: 3dppx)").change();
  tick(17);
  assert.equal(canvas.width, 504);
  assert.ok(queries.has("(resolution: 2dppx)"));
  assert.equal(frames.size, 0);
});

test("restoring a zoomed page paints the complete offscreen globe before the first pan", async (t) => {
  const { canvas, context, tick, frames } = await mountGlobe(t, { scale: 4, width: 98.25, height: 157.5, offsetTop: 300 });
  assert.equal(canvas.width, 755);
  assert.equal(canvas.height, 755);
  assert.ok(context.lines > 1000);
  tick(10);
  assert.equal(frames.size, 0);
  window.visualViewport.offsetTop = 40;
  window.visualViewport.dispatchEvent(new Event("scroll"));
  tick(20);
  assert.ok(canvas.width > 755 && canvas.width < 3021);
  assert.equal(frames.size, 1);
});

test("a stationary globe reuses the crop within its margin and restores the full view", async (t) => {
  const { canvas, context, queries, frames, tick } = await mountGlobe(t);
  const motion = queries.get("(prefers-reduced-motion: reduce)");
  motion.matches = true;
  motion.change();
  const viewport = window.visualViewport;
  Object.assign(viewport, { scale: 4, width: 98.25, height: 157.5, offsetLeft: 50, offsetTop: 62 });
  viewport.dispatchEvent(new Event("resize"));
  viewport.dispatchEvent(new Event("scroll"));
  assert.equal(frames.size, 1);
  tick(12);
  const first = canvas.style.cssText;
  assert.ok(first);
  assert.equal(frames.size, 0);
  context.lines = 0;
  viewport.offsetLeft += 0.1;
  viewport.dispatchEvent(new Event("scroll"));
  tick(16);
  assert.equal(context.lines, 0);
  viewport.offsetLeft += 80;
  viewport.dispatchEvent(new Event("scroll"));
  tick(20);
  assert.notEqual(canvas.style.cssText, first);
  viewport.scale = 1;
  viewport.dispatchEvent(new Event("resize"));
  tick(28);
  assert.equal(canvas.width, 755);
  assert.equal(canvas.style.cssText, "");
  assert.equal(frames.size, 0);
});

test("holding still costs no frames, a drag paints once per frame, and pinch cancellation avoids a tap", async (t) => {
  const { canvas, events, context, tick, frames } = await mountGlobe(t);
  const pointer = { button: 0, pointerId: 1, clientX: 50, clientY: 10, preventDefault() {} };
  events.get("pointerdown")(pointer);
  tick(5);
  assert.equal(frames.size, 0);
  context.lines = 0;
  for (let x = 51; x <= 55; x++) events.get("pointermove")({ ...pointer, clientX: x });
  assert.equal(context.lines, 0);
  tick(10);
  assert.ok(context.lines > 1000);
  assert.equal(frames.size, 0);
  events.get("pointerdown")({ ...pointer, pointerId: 2, isPrimary: false });
  events.get("pointercancel")({ ...pointer, type: "pointercancel" });
  tick(15);
  assert.equal(canvas.width, 755);
  assert.equal(frames.size, 1);
});

test("globe forms cycle locally and keyboard reset preserves browser shortcuts", async (t) => {
  const { globe, events, attributes } = await mountGlobe(t);
  assert.equal(globe.tabIndex, 0);
  const mode = () => attributes.get("aria-label").split(" ")[0];
  const key = (value, options = {}) => {
    let prevented = false;
    events.get("keydown")({ key: value, preventDefault() { prevented = true; }, ...options });
    return prevented;
  };
  assert.equal(mode(), "earth");
  events.get("dblclick")({ preventDefault() {} });
  assert.equal(mode(), "wireframe");
  assert.equal(key("m", { ctrlKey: true }), false);
  assert.equal(key("m", { repeat: true }), true);
  assert.equal(mode(), "wireframe");
  for (const expected of ["points", "orbits", "earth"]) {
    assert.equal(key("M"), true);
    assert.equal(mode(), expected);
  }
  key("m");
  key("Escape");
  assert.equal(mode(), "earth");
  assert.equal(key("ArrowLeft"), true);
  assert.equal(key("Tab"), false);
});
