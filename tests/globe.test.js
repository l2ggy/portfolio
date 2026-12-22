import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { decodeLand, fitGlobeScale, rotateGlobeVector, setupInteractiveGlobe } from "../public/js/interactive-globe.js";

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

test("mathematical globe rotation preserves the sphere", () => {
  for (const yaw of [-Math.PI, -0.4, 0, Math.PI]) {
    for (const pitch of [-1.3, 0, 1.3]) {
      const rotated = rotateGlobeVector([0.6, 0.8, 0], yaw, pitch);
      assert.ok(Math.abs(Math.hypot(...rotated) - 1) < 1e-12);
    }
  }
});

const mountGlobe = async (t) => {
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
  const globe = {
    closest: () => frame,
    getContext: () => context,
    style: frame.style,
    setAttribute: (name, value) => attributes.set(name, value),
    addEventListener: (name, listener) => events.set(name, listener),
  };
  globalThis.document = { querySelector: () => globe, documentElement: {}, addEventListener() {} };
  globalThis.window = {
    devicePixelRatio: 3,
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
  return { globe, events, attributes, context, queries, frames, tick };
};

test("the globe paints at native pixel density on load and every supplied frame", async (t) => {
  const { globe, context, queries, tick, frames } = await mountGlobe(t);
  assert.equal(globe.width, 755);
  assert.equal(globe.height, globe.width);
  for (const time of [1, 5, 9]) {
    assert.ok(context.lines > 1000);
    context.lines = 0;
    tick(time);
  }
  assert.ok(context.lines > 1000);
  window.devicePixelRatio = 4;
  tick(13);
  assert.equal(globe.width, 1007);
  const motion = queries.get("(prefers-reduced-motion: reduce)");
  motion.matches = true;
  motion.change();
  window.devicePixelRatio = 2;
  queries.get("(resolution: 3dppx)").change();
  assert.equal(globe.width, 504);
  assert.ok(queries.has("(resolution: 2dppx)"));
  assert.equal(frames.size, 0);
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
