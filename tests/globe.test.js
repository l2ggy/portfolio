import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { decodeLand, geoToVector, loadLand, refineLand } from "../public/js/globe-land.js";
import { fitGlobeScale, globeMarkers, globeSurface, rotateGlobeVector, setupInteractiveGlobe } from "../public/js/interactive-globe.js";

const readMap = id => readFile(new URL(`../public/data/earth/${id}.bin`, import.meta.url));
const land = await readMap("world");
const zoomLand = await readMap("zoom");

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
  const { rings, regions } = decodeLand(zoomLand);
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

test("the small globe loads only the world map and missing regions keep the overview usable", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(url);
    if (url.endsWith("/world.bin")) return new Response(land);
    if (url.endsWith("/zoom.bin")) return new Response(zoomLand);
    return new Response(null, { status: 404 });
  });
  let paints = 0;
  const { ringsFor: map } = await loadLand(() => paints++);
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
  assert.equal(map(scene(360), project, true), overview);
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
  const { ringsFor: map } = await loadLand(() => {});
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

test("one dot per city and country combines visits and keeps the Toronto home pin", () => {
  const locations = [
    { city: "Toronto", country: "CA", lat: 43.71, lon: -79.4, count: 20 },
    { city: "London", country: "CA", lat: 42.98, lon: -81.23, count: 7 },
    { city: "London", country: "GB", lat: 51.5, lon: -0.12, count: 5 },
    { city: " LONDON ", country: "ca", lat: 42.95, lon: -81.34, count: 3 },
    { city: "Toronto", country: "CA", lat: 43.65, lon: -79.38, count: 2 },
  ];
  const markers = globeMarkers(locations);
  assert.equal(markers.length, 3);
  assert.deepEqual(markers.map(m => [m.city, m.country, m.count]), [
    ["London", "CA", 10], ["London", "GB", 5], ["Toronto", "CA", 22],
  ]);
  assert.deepEqual(markers[0].vector, geoToVector(42.98, -81.23));
  assert.equal(markers[2].isHome, true);
  assert.deepEqual(markers[2].vector, geoToVector(43.65, -79.38));
});

test("incomplete location labels stay separate", () => {
  const markers = globeMarkers([
    { city: null, country: "CA", lat: 44, lon: -79 },
    { city: null, country: "CA", lat: 45, lon: -73 },
    { city: "London", country: null, lat: 51, lon: null },
  ]);
  assert.equal(markers.length, 3); // Two unnamed points and home.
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
    if (url === "/data/earth/zoom.bin") return new Response(zoomLand);
    return new Response(null, { status: 404 });
  });
  const events = new Map();
  const attributes = new Map();
  const queries = new Map();
  const frames = new Set();
  const context = {
    save() {}, restore() {}, translate() {}, scale() {},
    clearRect() { this.sphere = this.rim = this.dot = null; },
    moveTo() {}, beginPath() {}, closePath() {}, stroke() {},
    coastFills: 0,
    fill(rule) { if (rule === "evenodd") this.coastFills++; },
    arc(x, y, radius) {
      if (radius > 1 && radius < 100) this.dot = { x, y, radius };
      if (radius > 100) {
        if (this.sphere) this.rim = { x, y, radius };
        else this.sphere = { x, y, radius };
      }
    },
    lines: 0,
    lineTo() { this.lines += 1; },
  };
  const frame = {
    querySelector: () => frame,
    getBoundingClientRect: () => ({ width: 251.75, top: 0, bottom: 500, left: 0, right: 251.75 }),
    append() {},
    getAnimations: () => [],
    style: { setProperty() {} },
    classList: { toggle() {} },
  };
  const label = { hidden: true, style: frame.style, offsetWidth: 100, offsetHeight: 36 };
  const view = Object.assign(new EventTarget(), {
    open: false,
    clientWidth: 393,
    clientHeight: 630,
    querySelector: () => label,
    prepend() {},
    showModal() { this.open = true; },
    close() {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    },
  });
  const bounds = () => view.open ? { width: 393, height: 630, left: 0, top: 0 } : frame.getBoundingClientRect();
  const canvas = {
    getContext: () => context, getBoundingClientRect: bounds, style: {},
    animate: () => ({ finish() {} }),
  };
  const globe = {
    closest: () => frame,
    querySelector: () => canvas,
    getBoundingClientRect: bounds,
    focus() {},
    blur() {},
    setPointerCapture() {},
    hasPointerCapture: () => false,
    style: frame.style,
    setAttribute: (name, value) => attributes.set(name, value),
    addEventListener: (name, listener) => events.set(name, listener),
  };
  const classList = { add() {}, remove() {} };
  globalThis.document = {
    querySelector: (selector) => selector === ".globe-view" ? view : globe,
    documentElement: {}, body: { classList }, addEventListener() {},
  };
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
    setTimeout,
  };
  globalThis.MutationObserver = class { observe() {} };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "0" });
  t.after(() => {
    for (const name of ["document", "window", "MutationObserver", "getComputedStyle"]) delete globalThis[name];
  });
  const setMarkers = setupInteractiveGlobe();
  await setImmediate();
  const tick = (time) => {
    const pending = [...frames];
    frames.clear();
    pending.forEach((callback) => callback(time));
  };
  return { globe, canvas, events, attributes, context, queries, frames, tick, view, label, setMarkers };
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

test("the same swipe coasts equally across input rates and stopping before release cancels momentum", async (t) => {
  const swipe = async (samples, pause = 0) => {
    let drift;
    await t.test(`${samples} samples, ${pause} ms pause`, async (t) => {
      const { events, tick, context } = await mountGlobe(t);
      events.get("keydown")({ key: "Enter", preventDefault() {} });
      tick(1);
      const fire = (type, step, timeStamp) => events.get(type)({
        type, timeStamp, pointerType: "touch", pointerId: 1, button: 0,
        clientX: 120 + 96 * step / samples, clientY: 180, preventDefault() {},
      });
      fire("pointerdown", 0, 0);
      for (let i = 1; i <= samples; i++) fire("pointermove", i, i * 100 / samples);
      tick(100);
      const start = context.dot.x;
      fire("pointerup", samples, 100 + pause);
      tick(110 + pause);
      tick(127 + pause);
      drift = context.dot.x - start;
    });
    return drift;
  };
  const drift = await swipe(6);
  assert.ok(drift > 0);
  assert.ok(Math.abs(drift - await swipe(12)) < 1e-6);
  assert.ok(Math.abs(await swipe(6, 120)) < 1, "only the slow automatic rotation resumes");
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

test("a hold loads the finer coastline before the first full-screen frame at 1×", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { events, context, tick, view } = await mountGlobe(t);
  const small = context.lines;
  assert.equal(fetch.mock.callCount(), 1);
  events.get("pointerdown")({ button: 0, pointerId: 1, pointerType: "touch", clientX: 120, clientY: 120 });
  await setImmediate();
  assert.equal(fetch.mock.calls[1].arguments[0], "/data/earth/zoom.bin");
  assert.equal(view.open, false);
  t.mock.timers.tick(500);
  context.lines = 0;
  context.coastFills = 0;
  tick(10);
  assert.ok(view.open);
  assert.ok(context.lines > small);
  assert.equal(context.coastFills, 1, "rasterize the detailed shoreline only once");
  assert.equal(fetch.mock.callCount(), 2);
  view.close();
  context.lines = 0;
  tick(20);
  assert.equal(context.lines, small);
});

test("only a stationary hold expands the globe and its release does not trigger mobile zoom", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { events, view, canvas, tick } = await mountGlobe(t);
  const pointer = { pointerId: 1, pointerType: "touch", button: 0, clientX: 126, clientY: 126, preventDefault() {} };
  const fire = (type, changes) => events.get(type)({ ...pointer, type, ...changes });
  fire("pointerdown");
  fire("pointermove", { clientX: 150 });
  t.mock.timers.tick(600);
  assert.equal(view.open, false);
  fire("pointerup");
  fire("pointerdown");
  fire("pointercancel");
  t.mock.timers.tick(600);
  assert.equal(view.open, false);
  fire("pointerdown");
  t.mock.timers.tick(499);
  assert.equal(view.open, false);
  t.mock.timers.tick(1);
  assert.equal(view.open, true);
  fire("pointerup");
  tick(10);
  assert.equal(canvas.width, 1179);
  view.close();
  tick(20);
  assert.equal(canvas.width, 755);
});

test("hover and tap select only drawn dots and pause rotation until dismissed", async (t) => {
  const { setMarkers, events, frames, label, tick } = await mountGlobe(t);
  setMarkers([
    { lat: 43.84, lon: -79.5, city: "Vaughan", country: "CA" },
    { lat: 48.14, lon: 11.58, city: "Munich", country: "DE" },
    { lat: 0, lon: 120, city: "Hidden", country: "XX" },
  ]);
  events.get("keydown")({ key: "Enter", preventDefault() {} });
  tick(10);
  const point = (lat, lon, pointerType) => {
    const [x, y] = rotateGlobeVector(geoToVector(lat, lon), -0.4, 0.05);
    return { pointerId: 1, button: 0, pointerType, clientX: 196.5 + 393 * .44 * x, clientY: 315 - 393 * .44 * y };
  };
  events.get("pointermove")(point(0, 120, "mouse"));
  assert.equal(label.hidden, true);
  events.get("pointermove")(point(48.14, 11.58, "mouse"));
  tick(20);
  assert.equal(label.textContent, "Munich, Germany");
  assert.equal(label.hidden, false);
  assert.equal(frames.size, 0);
  events.get("pointerleave")({ pointerType: "mouse" });
  assert.equal(label.hidden, true);
  assert.equal(frames.size, 1);
  const tap = point(43.84, -79.5, "touch"); // Vaughan is under Toronto's home dot at 1×.
  events.get("pointerdown")(tap);
  events.get("pointerup")({ ...tap, type: "pointerup" });
  events.get("pointerleave")(tap);
  assert.equal(label.textContent, "Toronto, Canada");
  assert.equal(label.hidden, false);
});

test("wheel zoom anchors the selected city and keeps dots and canvas at their original size", async (t) => {
  const { events, view, canvas, context, frames, tick, label } = await mountGlobe(t);
  assert.deepEqual(context.rim, context.sphere);
  events.get("keydown")({ key: "Enter", preventDefault() {} });
  tick(1);
  const { x, y, radius } = context.dot;
  const initial = context.sphere;
  assert.deepEqual(context.rim, initial);
  const pointer = { clientX: x / 3, clientY: y / 3, pointerId: 1, pointerType: "mouse" };
  const wheel = (deltaY) => {
    const event = Object.assign(new Event("wheel", { cancelable: true }), pointer, { deltaY, deltaMode: 0 });
    view.dispatchEvent(event);
    assert.ok(event.defaultPrevented);
  };
  wheel(-10000);
  events.get("pointermove")(pointer);
  assert.equal(label.hidden, true, "old hit targets expire before the next frame");
  tick(2);
  assert.ok(fetch.mock.calls.some(({ arguments: [url] }) => url === "/data/earth/zoom.bin"));
  assert.equal(frames.size, 0);
  assert.deepEqual(context.sphere, { ...initial, radius: initial.radius * 512 });
  assert.deepEqual(context.rim, context.sphere);
  assert.equal(context.dot.radius, radius);
  assert.ok(Math.hypot(context.dot.x - x, context.dot.y - y) < 0.01);
  assert.deepEqual([canvas.width, canvas.height], [1179, 1890]);
  events.get("pointermove")(pointer);
  assert.equal(label.textContent, "Toronto, Canada");
  tick(2.5);
  wheel(-100);
  assert.equal(label.hidden, false, "extra scrolling at the limit keeps the selected dot");
  assert.equal(frames.size, 0);
  wheel(10000);
  tick(3);
  assert.equal(label.hidden, true);
  assert.deepEqual(context.sphere, initial);
  assert.ok(Math.hypot(context.dot.x - x, context.dot.y - y) < 0.01);
  assert.equal(frames.size, 1);
});

test("zooming near the rim is reversible and scrolling outside it preserves the orientation", async (t) => {
  const { events, view, context, tick } = await mountGlobe(t);
  events.get("keydown")({ key: "Enter", preventDefault() {} });
  tick(1);
  const start = context.sphere;
  const point = context.dot;
  const wheel = (x, factor, time) => {
    view.dispatchEvent(Object.assign(new Event("wheel"), {
      clientX: x, clientY: start.y / 3, deltaY: -Math.log(factor) / 0.003,
    }));
    tick(time);
    assert.deepEqual(context.rim, context.sphere);
  };
  const nearEdge = (start.x - start.radius * 0.97) / 3;
  wheel(nearEdge, 1.2, 2);
  assert.ok(context.dot.x > point.x);
  wheel(nearEdge, 1 / 1.2, 3);
  assert.deepEqual(context.sphere, start);
  assert.ok(Math.hypot(context.dot.x - point.x, context.dot.y - point.y) < 0.01);
  wheel(0, 1.05, 4);
  assert.ok(Math.abs(context.dot.y - start.y - 1.05 * (point.y - start.y)) < 0.01);
});

test("dragging and arrow keys rotate around a fixed center at every zoom", async (t) => {
  const { events, context, tick, attributes } = await mountGlobe(t);
  const key = key => events.get("keydown")({ key, preventDefault() {} });
  key("Enter");
  tick(1);
  assert.doesNotMatch(attributes.get("aria-label"), /pan/);
  const center = context.sphere;
  const pointer = { button: 0, pointerId: 1, pointerType: "mouse", clientX: 160, clientY: 315, preventDefault() {} };
  for (const step of ["+", "0"]) {
    key(step);
    tick(10);
    const sphere = context.sphere;
    assert.equal(sphere.x, center.x);
    assert.equal(sphere.y, center.y);
    const before = context.dot;
    events.get("pointerdown")(pointer);
    events.get("pointermove")({ ...pointer, clientX: 180, clientY: 325 });
    tick(20);
    events.get("pointerup")({ ...pointer, type: "pointerup" });
    assert.deepEqual(context.sphere, sphere);
    assert.ok(context.dot.x > before.x && context.dot.y > before.y);
    const after = context.dot;
    key("ArrowLeft");
    tick(30);
    assert.deepEqual(context.sphere, sphere);
    assert.ok(context.dot.x < after.x);
  }
});

test("pinching keeps the globe centered and the remaining finger rotates without tapping", async (t) => {
  const { events, view, context, label, tick } = await mountGlobe(t);
  const open = () => events.get("keydown")({ key: "Enter", preventDefault() {} });
  const fire = (type, pointerId, clientX) => events.get(type)({
    type, pointerId, pointerType: "touch", isPrimary: pointerId === 1, button: 0,
    clientX, clientY: 315, preventDefault() {},
  });
  open();
  tick(1);
  const start = context.sphere;
  fire("pointerdown", 1, 130);
  fire("pointerdown", 2, 230);
  fire("pointermove", 1, 80);
  fire("pointermove", 2, 280);
  tick(2);
  const enlarged = { ...start, radius: start.radius * 2 };
  assert.deepEqual(context.sphere, enlarged);
  fire("pointerup", 1, 80);
  const beforeDrag = context.dot.x;
  fire("pointermove", 2, 300);
  fire("pointerup", 2, 300);
  tick(3);
  assert.deepEqual(context.sphere, enlarged);
  assert.ok(context.dot.x > beforeDrag);
  assert.equal(label.hidden, true);
  view.close();
  open();
  tick(4);
  assert.deepEqual(context.sphere, start);
});
