import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { decodeLand, geoToVector, loadLand, refineLand } from "../public/js/globe-land.js";
import { fitGlobeScale, globeSurface, rotateGlobeVector, setupInteractiveGlobe } from "../public/js/interactive-globe.js";

const readMap = id => readFile(new URL(`../public/data/earth/${id}.bin`, import.meta.url));
const land = await readMap("world");

// Intersect a parallel with the actual decoded rings. Each crossing toggles
// the fill, so islands inside lakes must toggle the land back on.
const containsLand = (rings, lat, lon) => {
  const y = Math.sin(lat * Math.PI / 180);
  const longitude = ([x, , z]) => Math.atan2(-z, x) * 180 / Math.PI;
  let land = false;
  for (const ring of rings) {
    let a = ring.at(-1);
    for (const b of ring) {
      if ((a[1] > y) !== (b[1] > y)) {
        const t = (y - a[1]) / (b[1] - a[1]);
        if (longitude(a) * (1 - t) + longitude(b) * t > lon) land = !land;
      }
      a = b;
    }
  }
  return land;
};

const checkLakes = (rings) => {
  for (const [name, lat, lon] of [
    ["Superior", 47.7, -88], ["Michigan", 43.5, -87], ["Huron", 44.6, -82.4],
    ["Erie", 42.2, -81.2], ["Ontario", 43.65, -77.8], ["Victoria", -1, 33],
    ["Caspian Sea", 42, 51],
  ]) assert.equal(containsLand(rings, lat, lon), false, name);
  assert.equal(containsLand(rings, 43.4, -80.5), true, "southern Ontario");
  assert.equal(containsLand(rings, 44.5, -84.6), true, "Michigan");
};

test("the small map includes all five Great Lakes and fits the old compressed byte budget", () => {
  assert.ok(land.length < 8401);
  checkLakes(decodeLand(land).rings);
});

test("regional detail replaces each overview vertex exactly once and restores islands in lakes", async () => {
  const { rings, regions } = decodeLand(await readMap("zoom"));
  checkLakes(rings);
  const tiles = [];
  for (const { id, blocks } of regions) {
    const bytes = await readMap(id);
    assert.equal(bytes.length, blocks.at(-1).end);
    for (const { start, end } of blocks) tiles.push(decodeLand(bytes.subarray(start, end), true));
  }
  const spans = tiles.flatMap(tile => tile.spans).sort((a, b) => a.start - b.start);
  let index = 0;
  for (const span of spans) {
    assert.equal(span.start, index);
    index += span.count;
  }
  assert.equal(index, rings.reduce((n, ring) => n + ring.length, 0));
  const detail = refineLand(rings, tiles);
  checkLakes(detail);
  assert.ok(containsLand(detail, 45.8, -82.2), "Manitoulin Island");
  assert.ok(!containsLand(detail, 0, 0), "no placeholder island in the Atlantic");
});

test("only magnification loads detail and missing regions keep the overview usable", async (t) => {
  const zoom = await readMap("zoom");
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(url);
    if (url.endsWith("/world.bin")) return new Response(land);
    if (url.endsWith("/zoom.bin")) return new Response(zoom);
    return new Response(null, { status: 404 });
  });
  let paints = 0;
  const map = await loadLand(() => paints++);
  const project = point => rotateGlobeVector(point, -0.4, 0.05);
  const [x, y] = project(geoToVector(43.65, -79.38));
  const scene = radius => ({ radius, width: 800, height: 800, cx: 400 - x * radius, cy: 400 + y * radius });
  const world = map(scene(360), project);
  assert.equal(requests.length, 1);
  assert.equal(map(scene(1800), project), world);
  await setImmediate();
  assert.equal(paints, 1);
  const overview = map(scene(1800), project);
  assert.ok(overview.length > world.length);
  assert.equal(requests.length, 2);
  assert.equal(map(scene(50000), project), overview);
  await setImmediate();
  assert.equal(map(scene(50000), project), overview);
  assert.ok(requests.length > 2 && requests.length < 12);
  assert.equal(new Set(requests).size, requests.length);
  assert.equal(map(scene(360), project), world);
});

test("deep zoom only refines the visible area and revisiting it reuses the downloads", async (t) => {
  const requests = new Map();
  t.mock.method(globalThis, "fetch", async (url) => {
    const id = url.split("/").at(-1).split(".")[0];
    assert.ok(!requests.has(id));
    const bytes = readMap(id);
    requests.set(id, bytes);
    return new Response(await bytes);
  });
  const settle = async () => {
    await Promise.all(requests.values());
    await setImmediate();
  };
  const map = await loadLand(() => {});
  const project = point => rotateGlobeVector(point, -0.4, 0.05);
  const [x, y] = project(geoToVector(45.8, -82.2));
  const radius = 50000;
  const scene = { radius, width: 800, height: 800, cx: 400 - x * radius, cy: 400 + y * radius };
  map(scene, project);
  await settle();
  const overview = map(scene, project);
  await settle();
  const detail = map(scene, project);
  assert.ok(detail.length > overview.length && detail.length < 3000);
  assert.ok(containsLand(detail, 45.8, -82.2));
  assert.equal(map(scene, project), detail);
  const count = requests.size;
  map({ radius: 300 }, project);
  assert.equal(map(scene, project).length, detail.length);
  assert.equal(requests.size, count);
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
    if (url === "/data/earth/world.bin") return new Response(land);
    return new Response(null, { status: 404 });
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
