import { setupActivityPulse } from "../activity-pulse.js?v=20261222";

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// The finite board has dead edges, just like the rectangular contribution graph.
export function nextGeneration(cells, width, height) {
  return cells.map((alive, index) => {
    if (alive === null) return null; // Calendar positions without a date stay outside the board.
    const x = index % width;
    const y = Math.floor(index / width);
    let neighbors = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        neighbors += cells[(y + dy) * width + x + dx] ? 1 : 0;
      }
    }
    return neighbors === 3 || Boolean(alive && neighbors === 2);
  });
}

export function raceWpm(value, sentence, elapsedMs) {
  // A first keystroke is not enough elapsed time for a meaningful speed.
  if (!Number.isFinite(elapsedMs) || elapsedMs < 1000) return 0;
  const correct = [...value].filter((letter, index) => letter === sentence[index]).length;
  return (correct / 5) * (60_000 / elapsedMs);
}

export function ghostPosition(elapsedMs, pace, length) {
  return Math.min(length, Math.max(0, Math.floor(elapsedMs / 60_000 * pace * 5)));
}

function setAttribute(node, key, value) {
  const next = value === null ? null : String(value);
  if (node.getAttribute(key) === next) return;
  if (next === null) node.removeAttribute(key);
  else node.setAttribute(key, next);
}

// Match cells by position so a refresh can reuse them even when the dates shift.
function updateChart(svg, root, days, width, height) {
  svg.removeAttribute("data-start");
  setAttribute(svg, "width", width);
  setAttribute(svg, "height", height);
  setAttribute(svg, "viewBox", `0 0 ${width} ${height}`);
  const existing = new Map();
  for (const rect of svg.querySelectorAll("rect")) {
    existing.set(`${rect.getAttribute("x")},${rect.getAttribute("y")}`, rect);
  }
  for (const day of days.values()) {
    const position = `${day.x},${day.y}`;
    const rect = existing.get(position) ?? document.createElementNS(svg.namespaceURI, "rect");
    existing.delete(position);
    for (const key of ["x", "y", "width", "height"]) setAttribute(rect, key, day[key]);
    setAttribute(rect, "data-score", day.score);
    setAttribute(rect, "data-date", day.date);
    setAttribute(rect, "data-count", day.count);
    if (!rect.parentElement) svg.append(rect);
    day.rect = rect;
  }
  for (const unused of existing.values()) unused.remove();

  // Never insert remote SVG nodes or copy arbitrary attributes.
  const labels = [...svg.querySelectorAll("text")];
  for (const label of root.querySelectorAll("text")) {
    const text = label.textContent.trim();
    const x = Number(label.getAttribute("x"));
    const y = Number(label.getAttribute("y"));
    if (!/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|Mon|Wed|Fri)$/.test(text)
        || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > width || y < 0 || y > height) continue;
    const node = labels.shift() ?? document.createElementNS(svg.namespaceURI, "text");
    if (node.textContent !== text) node.textContent = text;
    setAttribute(node, "x", x);
    setAttribute(node, "y", y);
    setAttribute(node, "class", /^(Mon|Wed|Fri)$/.test(text) ? "day-label" : "month-label");
    if (!node.parentElement) svg.append(node);
  }
  for (const unused of labels) unused.remove();
}

function createLifeBoard(svg, source) {
  const parsed = source === undefined ? null : new DOMParser().parseFromString(source, "image/svg+xml");
  const root = parsed?.documentElement ?? svg;
  const width = Number(root.getAttribute("width"));
  const height = Number(root.getAttribute("height"));
  // Only the bundled cells are guaranteed to be consecutive, in UTC date order.
  const start = parsed ? null : root.getAttribute("data-start");
  const startTime = start && Date.parse(start);
  const rects = root.querySelectorAll(start ? "rect" : "rect[data-date][data-score]");
  if (root.localName !== "svg" || parsed?.querySelector("parsererror")
      || !Number.isFinite(width) || width <= 0 || width > 2048
      || !Number.isFinite(height) || height <= 0 || height > 512
      || rects.length < 300 || rects.length > 378) throw new Error("Invalid contribution graph");

  const entries = Array.from(rects, (rect, index) => {
    const x = Number(rect.getAttribute("x"));
    const y = Number(rect.getAttribute("y"));
    const w = Number(rect.getAttribute("width"));
    const h = Number(rect.getAttribute("height"));
    const score = Number(rect.getAttribute("data-score"));
    const timestamp = start ? startTime + index * 86_400_000 : null;
    const date = start ? new Date(timestamp).toISOString().slice(0, 10) : rect.getAttribute("data-date");
    const rawCount = rect.getAttribute("data-count") ?? (start ? "0" : null);
    const count = /^\d+$/.test(rawCount) ? Number(rawCount) : NaN;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(score) || score < 0 || score > 4
        || !(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height)) {
      throw new Error("Invalid contribution cell");
    }
    return {
      rect, x, y, width: w, height: h, score, date,
      count: Number.isSafeInteger(count) ? count : null,
      time: timestamp ?? Date.parse(date + "T00:00:00Z"),
    };
  });
  const columns = [...new Set(entries.map((day) => day.x))].sort((a, b) => a - b);
  const rows = [...new Set(entries.map((day) => day.y))].sort((a, b) => a - b);
  if (columns.length > 54 || rows.length !== 7) throw new Error("Invalid contribution grid");
  const seed = Array(columns.length * rows.length).fill(null);
  const days = new Map();
  for (const day of entries) {
    day.index = rows.indexOf(day.y) * columns.length + columns.indexOf(day.x);
    if (days.has(day.index)) throw new Error("Duplicate contribution cell");
    days.set(day.index, day);
    seed[day.index] = day.score > 0;
  }
  // Validate the entire snapshot before changing the displayed board.
  if (parsed) updateChart(svg, root, days, width, height);
  return { svg, days, seed, width: columns.length, height: rows.length };
}

function setupLife({ refreshContributions, pulse }) {
  const svg = document.querySelector("#github-heatmap");
  if (!svg) return;
  const wrap = svg.parentElement;
  const label = pulse
    ? "Activity calendar. Tap a day or use the arrow keys for details. Double-tap or press Enter to play Game of Life."
    : "GitHub contributions. Activate to bring them to life.";
  wrap.classList.toggle("activity-pulse", pulse);
  const activity = pulse ? setupActivityPulse(wrap) : null;
  let board;
  let generation = 0;
  let cells;
  let timer;
  let loading;
  let snapshotDay;
  let pointerType;
  const snapshotKey = "portfolio-contributions-v3";
  const today = () => new Date().toISOString().slice(0, 10);
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "button");

  function updateControls() {
    const playing = generation > 0;
    wrap.setAttribute("aria-label", playing ? "Contributions playing Game of Life. Activate to restore." : label);
    wrap.setAttribute("aria-pressed", String(playing));
  }
  updateControls();

  let displayedSource;
  function showSnapshot(source) {
    if (board && source === displayedSource) return;
    const refreshing = Boolean(board);
    board = createLifeBoard(svg, source);
    displayedSource = source;
    if (refreshing) svg.classList.add("is-refreshing");
    activity?.setBoard(board);
    if (refreshing) {
      // Commit new scores immediately, then restore the normal theme and Life transitions.
      svg.getBoundingClientRect();
      svg.classList.remove("is-refreshing");
    }
  }
  try {
    const saved = localStorage.getItem(snapshotKey);
    if (saved) showSnapshot(saved);
  } catch {
    // Invalid or unavailable storage must not prevent a fresh load.
  }
  if (!board) showSnapshot();

  function reset() {
    activity?.dismiss();
    loading?.abort();
    loading = null;
    clearTimeout(timer);
    generation = 0;
    board.svg.classList.remove("is-living");
    updateControls();
    if (snapshotDay !== today()) prepare();
  }
  function step() {
    cells = nextGeneration(cells, board.width, board.height);
    generation++;
    board.svg.classList.add("is-living");
    for (const day of board.days.values()) day.rect.classList.toggle("is-alive", cells[day.index]);
    timer = setTimeout(generation >= 36 || reducedMotion() ? reset : step,
      generation >= 36 || reducedMotion() ? 1500 : 160);
  }
  async function prepare() {
    if (!refreshContributions || loading || generation || document.hidden) return;
    if (snapshotDay !== today()) {
      const controller = new AbortController();
      const requestedDay = today();
      loading = controller;
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch("/api/contributions", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Contribution graph unavailable");
        const source = await response.text();
        if (controller.signal.aborted || document.hidden) return;
        showSnapshot(source);
        snapshotDay = requestedDay;
        try { localStorage.setItem(snapshotKey, source); } catch { /* Storage is optional. */ }
      } catch {
        // Keep the displayed snapshot usable and let the next interaction retry.
        return;
      } finally {
        clearTimeout(timeout);
        if (loading === controller) {
          loading = null;
        }
      }
    }
  }
  function activate() {
    if (generation) { reset(); return; }
    // Play the displayed snapshot, including while its replacement is loading.
    loading?.abort();
    loading = null;
    activity?.dismiss();
    cells = activity?.seed() ?? board.seed;
    step();
    updateControls();
  }
  prepare();
  wrap.addEventListener("pointerdown", (event) => { pointerType = event.pointerType; });
  wrap.addEventListener("click", (event) => {
    if (activity) {
      event.stopPropagation();
      // WebKit can report a mouse click after a touch pointerdown.
      const touch = event.pointerType === "touch" || (event.detail > 0 && pointerType === "touch");
      pointerType = null;
      if (touch && !activity.tap(event)) return;
    }
    activate();
  });
  wrap.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); }
    if (event.key === "Escape") reset();
  });
  document.addEventListener("visibilitychange", () => document.hidden ? reset() : prepare());
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", reset);
  return activity;
}

function setupTyping() {
  const pb = document.querySelector("#monkeytype-pb");
  const copy = pb?.closest(".stats-copy");
  if (!copy) return;
  const sentence = "make simple things feel extraordinary";
  let active = false;
  function attach() {
    const chip = pb.querySelector(".stat-value");
    if (!chip || chip.tagName === "BUTTON") return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = chip.className;
    button.textContent = chip.textContent;
    button.setAttribute("aria-label", `${chip.textContent}. Race this typing pace`);
    button.addEventListener("click", () => open(button));
    chip.replaceWith(button);
  }
  new MutationObserver(attach).observe(pb, { childList: true, subtree: true });
  attach();

  function open(button) {
    const pace = Number.parseFloat(button.textContent.replaceAll(",", ""));
    if (active || !Number.isFinite(pace) || pace <= 0) return;
    active = true;
    const original = [...copy.childNodes];
    const originalHeight = copy.style.minHeight;
    copy.style.minHeight = `${copy.getBoundingClientRect().height}px`;
    const race = document.createElement("div");
    race.className = "tiny-race";
    race.innerHTML = `<div class="tiny-race-line"><span class="tiny-race-prompt" aria-hidden="true"></span><input class="tiny-race-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" /><i class="tiny-race-ghost" aria-hidden="true" hidden></i></div><p class="tiny-race-result"></p>`;
    const input = race.querySelector("input");
    input.setAttribute("aria-label", `Type: ${sentence}. Escape closes the race.`);
    input.setAttribute("autocorrect", "off");
    input.maxLength = sentence.length;
    const prompt = race.querySelector(".tiny-race-prompt");
    const letters = [...sentence].map((letter) => {
      const span = document.createElement("span");
      span.textContent = letter;
      prompt.append(span);
      return span;
    });
    const result = race.querySelector(".tiny-race-result");
    result.textContent = `Start typing · ghost ${Math.round(pace)} wpm`;
    const ghost = race.querySelector(".tiny-race-ghost");
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let start = null;
    let finished = false;
    let frame;
    let restoreTimer;
    let lastGhost = -1;
    const resize = new ResizeObserver(() => { lastGhost = -1; });
    resize.observe(prompt);
    function close(focus = false) {
      if (!active) return;
      active = false;
      cancelAnimationFrame(frame);
      clearTimeout(restoreTimer);
      resize.disconnect();
      motion.removeEventListener("change", motionChange);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("visibilitychange", visibility);
      copy.replaceChildren(...original);
      copy.style.minHeight = originalHeight;
      if (focus) button.focus({ preventScroll: true });
    }
    function outside(event) { if (!copy.contains(event.target)) close(); }
    function visibility() { if (document.hidden) close(); }
    function motionChange() { close(document.activeElement === input); }
    function update(now) {
      const elapsed = now - start;
      const index = ghostPosition(elapsed, pace, sentence.length);
      if (!motion.matches && index !== lastGhost) {
        const rect = letters[Math.min(index, letters.length - 1)].getBoundingClientRect();
        const bounds = prompt.getBoundingClientRect();
        ghost.style.left = `${(index === letters.length ? rect.right : rect.left) - bounds.left}px`;
        ghost.style.top = `${rect.top - bounds.top}px`;
        ghost.style.height = `${rect.height}px`;
        ghost.hidden = false;
        lastGhost = index;
      }
      const text = elapsed < 1000 ? `Typing · ghost ${Math.round(pace)} wpm`
        : `${Math.round(raceWpm(input.value, sentence, elapsed))} wpm · ghost ${Math.round(pace)}`;
      if (result.textContent !== text) result.textContent = text;
    }
    function updateSelection() {
      const start = input.selectionStart ?? 0;
      const end = input.selectionEnd ?? start;
      letters.forEach((span, index) => {
        span.classList.toggle("is-current", !finished && index === Math.min(start, letters.length - 1));
        span.classList.toggle("is-end", start === letters.length && index === letters.length - 1);
        span.classList.toggle("is-selected", index >= start && index < end);
      });
    }
    function tick(now) {
      if (!active || finished) return;
      update(now);
      frame = requestAnimationFrame(tick);
    }
    input.addEventListener("input", (event) => {
      if (event.isComposing || finished) return;
      if (start === null && input.value) {
        start = performance.now();
        if (!motion.matches) frame = requestAnimationFrame(tick);
      }
      letters.forEach((span, index) => {
        span.className = index < input.value.length ? input.value[index] === sentence[index] ? "is-correct" : "is-wrong" : "";
      });
      updateSelection();
      if (start !== null) update(performance.now());
      if (input.value === sentence) {
        finished = true;
        cancelAnimationFrame(frame);
        input.readOnly = true;
        updateSelection();
        result.setAttribute("role", "status");
        const wpm = Math.round(raceWpm(sentence, sentence, performance.now() - start));
        result.textContent = `${wpm} wpm · Boris ${Math.round(pace)}${wpm > pace ? " · caught the ghost" : ""}`;
        restoreTimer = setTimeout(() => close(document.activeElement === input), 4000);
      }
    });
    ["selectionchange", "select", "keyup", "click"].forEach((event) => input.addEventListener(event, updateSelection));
    input.addEventListener("paste", (event) => event.preventDefault());
    input.addEventListener("drop", (event) => event.preventDefault());
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); close(true); }
    });
    race.addEventListener("focusout", (event) => {
      if (!race.contains(event.relatedTarget)) close();
    });
    motion.addEventListener("change", motionChange);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("visibilitychange", visibility);
    copy.replaceChildren(race);
    input.focus({ preventScroll: true });
    updateSelection();
  }
}

export function setupStatsEggs({ refreshContributions = true, pulse = false } = {}) {
  const activity = setupLife({ refreshContributions, pulse });
  setupTyping();
  return activity;
}
