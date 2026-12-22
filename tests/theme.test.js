import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { initEntryInteractions, setupTheme } from "../public/js/theme.js";

test("the theme is applied before CSS or modules load", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const head = html.slice(0, html.indexOf('<link rel="stylesheet"'));
  const script = head.match(/<script>([\s\S]*?)<\/script>/)[1];
  const initial = (dark, storage) => {
    const dataset = {};
    runInNewContext(script, {
      document: { documentElement: { dataset } },
      matchMedia: () => ({ matches: dark }),
      localStorage: storage,
    });
    return dataset;
  };
  const blocked = { getItem() { throw new Error("Storage blocked"); } };
  assert.deepEqual(initial(false, blocked), { theme: "light" });
  assert.deepEqual(initial(true, blocked), { theme: "dark" });
  const saved = { "portfolio-theme-override": "dark", "portfolio-burgundy": "true" };
  assert.deepEqual(initial(false, { getItem: key => saved[key] }), { theme: "dark", colorScheme: "burgundy" });
  assert.deepEqual(initial(false, { getItem: () => "invalid" }), { theme: "light" });
});

function visit() {
  const root = { dataset: {}, classList: { add() {} } };
  const home = new EventTarget();
  const toggle = Object.assign(new EventTarget(), { classList: { toggle() {} }, setAttribute() {} });
  const system = Object.assign(new EventTarget(), { matches: false });
  globalThis.document = {
    documentElement: root,
    querySelector: (selector) => selector === ".logo-slot" ? home : toggle,
  };
  globalThis.window = { matchMedia: () => system, requestAnimationFrame: (callback) => callback() };
  return { root, home, toggle, system, setBrand: setupTheme() };
}

function activate(home, times) {
  for (let index = 0; index < times; index += 1) home.dispatchEvent(new Event("click"));
}

test("switching light/dark mode preserves the selected brand", (t) => {
  const root = { dataset: {}, classList: { add() {} } };
  const attributes = new Map();
  const storage = new Map();
  let click;
  let stopped = false;
  const button = {
    classList: { toggle() {} },
    setAttribute: (key, value) => attributes.set(key, value),
    addEventListener: (_, listener) => { click = listener; },
  };
  globalThis.document = { documentElement: root, querySelector: (selector) => selector === "#theme-toggle" ? button : null };
  globalThis.window = {
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    requestAnimationFrame: (callback) => callback(),
  };
  globalThis.localStorage = {
    getItem: (key) => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.localStorage;
  });

  const setBrand = setupTheme();
  setBrand("amazon");
  click({ stopPropagation() { stopped = true; } });

  assert.deepEqual(root.dataset, { theme: "light", colorScheme: "amazon" });
  assert.equal(stopped, true, "mode switch must not reach the outside-click reset");
  assert.equal(attributes.get("aria-label"), "Switch to dark mode");
  assert.equal(storage.get("portfolio-theme-override"), "light");
  setBrand(null);
  assert.deepEqual(root.dataset, { theme: "light" });
});

test("ten name activations toggle burgundy and persist it across visits and mode changes", (t) => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.localStorage;
  });
  let page = visit();
  activate(page.home, 9);
  assert.equal(page.root.dataset.colorScheme, undefined);
  assert.equal(storage.has("portfolio-burgundy"), false);
  activate(page.home, 1);
  assert.equal(page.root.dataset.colorScheme, "burgundy");
  assert.equal(storage.get("portfolio-burgundy"), "true");

  page = visit();
  assert.deepEqual(page.root.dataset, { theme: "light", colorScheme: "burgundy" });
  page.toggle.dispatchEvent(new Event("click"));
  assert.deepEqual(page.root.dataset, { theme: "dark", colorScheme: "burgundy" });
  page.system.dispatchEvent(new Event("change"));
  assert.deepEqual(page.root.dataset, { theme: "light", colorScheme: "burgundy" });
  page.setBrand("amazon");
  assert.equal(page.root.dataset.colorScheme, "amazon");
  page.setBrand(null);
  assert.equal(page.root.dataset.colorScheme, "burgundy", "clearing a brand returns to the saved palette");

  activate(page.home, 9);
  assert.equal(page.root.dataset.colorScheme, "burgundy");
  activate(page.home, 1);
  assert.equal(page.root.dataset.colorScheme, undefined);
  assert.equal(storage.has("portfolio-burgundy"), false);
  page = visit();
  assert.equal(page.root.dataset.colorScheme, undefined);
});

test("theme controls work in memory when storage access or operations throw", (t) => {
  const blocked = () => { throw new Error("Storage blocked"); };
  t.after(() => {
    delete globalThis.localStorage;
    delete globalThis.document;
    delete globalThis.window;
  });
  for (const descriptor of [
    { get: blocked },
    { value: { getItem: blocked, setItem: blocked, removeItem: blocked } },
  ]) {
    Object.defineProperty(globalThis, "localStorage", { ...descriptor, configurable: true });
    const { root, home, toggle, system } = visit();
    assert.equal(root.dataset.theme, "light");
    toggle.dispatchEvent(new Event("click"));
    activate(home, 10);
    assert.deepEqual(root.dataset, { theme: "dark", colorScheme: "burgundy" });
    system.dispatchEvent(new Event("change"));
    activate(home, 10);
    assert.deepEqual(root.dataset, { theme: "light" });
  }
});

test("entry selection toggles, switches, and clears with matching pressed states", (t) => {
  let click;
  let selectedBrand;
  const selection = { isCollapsed: true };
  const entries = ["uoft", "amazon", "uoft", "helmholtz"].map((colorScheme) => ({
    dataset: { colorScheme },
    active: false,
    pressed: "false",
  }));
  for (const entry of entries) {
    entry.classList = {
      add() { entry.active = true; },
      remove() { entry.active = false; },
    };
    entry.querySelector = () => ({ setAttribute: (_, value) => { entry.pressed = value; } });
  }
  globalThis.document = {
    querySelector: () => entries.find((entry) => entry.active),
    addEventListener: (_, listener) => { click = listener; },
    getSelection: () => selection,
  };
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  t.after(() => { delete globalThis.document; delete globalThis.window; });
  initEntryInteractions((brand) => { selectedBrand = brand; });
  const select = (entry) => click({ target: { closest: () => entry } });
  for (const entry of entries) {
    select(entry);
    assert.equal(selectedBrand, entry.dataset.colorScheme);
    assert.equal(entries.filter((item) => item.active && item.pressed === "true").length, 1);
  }
  select(entries.at(-1));
  assert.equal(selectedBrand, null);
  select(entries[0]);
  const clickOutside = () => click({ detail: 1, target: { closest: () => null } });
  selection.isCollapsed = false;
  clickOutside();
  assert.equal(selectedBrand, "uoft", "a drag selection should keep the active palette");
  assert.equal(entries[0].pressed, "true");
  selection.isCollapsed = true;
  clickOutside();
  assert.ok(entries.every((entry) => !entry.active && entry.pressed === "false"));
  assert.equal(selectedBrand, null);
});
