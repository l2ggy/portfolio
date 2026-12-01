const DAY_MS = 86_400_000;
const dateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});
const countFormat = new Intl.NumberFormat();
const additionalSources = [
  { id: "leetcode", label: "LeetCode", unit: "submission", cap: 6 },
  { id: "codeforces", label: "Codeforces", unit: "accepted", plural: "accepted", cap: 6 },
  { id: "chess", label: "Chess.com", unit: "game", cap: 8 },
];
const MAX_ACTIVITY_DAYS = 400;

function describeCount(count, unit, plural = `${unit}s`) {
  return count > 0 ? `${countFormat.format(count)} ${count === 1 ? unit : plural}` : "";
}

function dayTime(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
  const time = Date.parse(day + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? time : NaN;
}

function readSeries(series) {
  if (!series?.days || typeof series.days !== "object" || Array.isArray(series.days)) return null;
  const start = dayTime(series.from);
  const end = dayTime(series.through);
  const length = (end - start) / DAY_MS + 1;
  if (!Number.isFinite(length) || length < 1 || length > MAX_ACTIVITY_DAYS) return null;

  const counts = new Map();
  const entries = Object.entries(series.days);
  if (entries.length > length) return null;
  for (const [day, count] of entries) {
    const time = dayTime(day);
    const validCount = Number.isSafeInteger(count) && count >= 0;
    if (!Number.isFinite(time) || time < start || time > end || !validCount) return null;
    if (count !== 0) counts.set(time, count);
  }
  return { counts };
}

export function setupActivityPulse(wrap) {
  const tooltip = document.createElement("div");
  tooltip.className = "activity-pulse-tooltip";
  tooltip.hidden = true;
  tooltip.setAttribute("aria-hidden", "true");
  tooltip.innerHTML = `
    <strong class="activity-pulse-date"></strong>
    <dl class="activity-pulse-values">
      <div><dt>GitHub</dt><dd></dd></div>
      <div><dt>Monkeytype</dt><dd></dd></div>
    </dl>
    <p class="activity-pulse-empty" hidden>No activity</p>`;
  const date = tooltip.querySelector("strong");
  const values = tooltip.querySelector("dl");
  const empty = tooltip.querySelector("p");
  const [github, monkeytype] = tooltip.querySelectorAll("dd");
  const announce = document.createElement("span");
  announce.className = "visually-hidden";
  announce.setAttribute("aria-live", "polite");
  wrap.append(tooltip);
  wrap.after(announce);

  let board;
  let days = new Map();
  let current;
  let typing = new Map();
  let additional = [];
  let lastTap;

  function setBoard(next) {
    const selectedDate = current?.date;
    const inspecting = !tooltip.hidden;
    dismiss();
    board = next;
    days = new Map(board.rects.map((rect, i) => {
      const index = board.indices[i];
      const date = rect.getAttribute("data-date");
      const rawCount = rect.getAttribute("data-count");
      const count = /^\d+$/.test(rawCount) ? Number(rawCount) : NaN;
      return [index, {
        index, rect, date,
        github: Number(rect.getAttribute("data-score")),
        githubCount: Number.isSafeInteger(count) ? count : null,
        time: Date.parse(date + "T00:00:00Z"),
        x: Number(rect.getAttribute("x")), y: Number(rect.getAttribute("y")),
        w: Number(rect.getAttribute("width")), h: Number(rect.getAttribute("height")),
      }];
    }));
    let latest;
    let sameDate;
    for (const day of days.values()) {
      if (!latest || day.date > latest.date) latest = day;
      if (day.date === selectedDate) sameDate = day;
    }
    current = sameDate ?? latest;
    paint();
    if (sameDate && inspecting) inspect(sameDate);
  }

  function setTypingActivity(activity) {
    const { testsByDays, lastDay } = activity ?? {};
    typing = new Map();
    if (Number.isSafeInteger(lastDay) && lastDay % DAY_MS === 0 && Array.isArray(testsByDays) && testsByDays.length <= 372) {
      const start = lastDay - (testsByDays.length - 1) * DAY_MS;
      testsByDays.forEach((count, index) => {
        if (count === null || (Number.isSafeInteger(count) && count >= 0)) typing.set(start + index * DAY_MS, count);
      });
    }
    paint();
    if (!tooltip.hidden) showDetail(wrap.matches(":focus-visible"));
  }

  function setAdditionalActivity(payload) {
    for (const { row } of additional) row.remove();
    additional = [];
    for (const source of additionalSources) {
      const series = readSeries(payload?.sources?.[source.id]);
      if (!series) continue;

      const row = document.createElement("div");
      const label = document.createElement("dt");
      const value = document.createElement("dd");
      label.textContent = source.label;
      row.append(label, value);
      values.append(row);
      additional.push({ ...source, ...series, row, value });
    }
    paint();
    if (!tooltip.hidden) showDetail(wrap.matches(":focus-visible"));
  }

  function strength(day) {
    let total = day.github / 4 + Math.min(1, (typing.get(day.time) ?? 0) / 15);
    for (const source of additional) total += Math.min(1, (source.counts.get(day.time) ?? 0) / source.cap);
    return total;
  }

  function paint() {
    for (const day of days.values()) {
      const total = strength(day);
      const alpha = total ? .12 + .76 * Math.sqrt(Math.min(1, total / 1.6)) : 0;
      day.rect.style.setProperty("--pulse-level", alpha.toFixed(3));
    }
  }

  function seed() {
    if (!typing.size && !additional.some(({ counts }) => Array.from(counts.values()).some(Boolean))) return board.seed;
    const cells = board.seed.slice();
    let active = 0;
    for (const day of days.values()) {
      const alive = strength(day) > 0;
      cells[day.index] = alive;
      active += Number(alive);
    }
    // Dense seeds collapse before their patterns emerge. Keep the strongest marks in that case.
    if (active > days.size * .6) {
      for (const day of days.values()) cells[day.index] = strength(day) >= .55;
    }
    return cells;
  }

  const isPlaying = () => board?.svg.classList.contains("is-living");

  function dayAt(event) {
    if (!board) return undefined;
    const transform = board.svg.getScreenCTM();
    if (!transform) return undefined;
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
    for (const day of days.values()) {
      if (x >= day.x && y >= day.y && x < day.x + day.w && y < day.y + day.h) return day;
    }
  }

  function showDetail(readAloud = false) {
    if (!current) return;
    date.textContent = Number.isFinite(current.time) ? dateFormat.format(current.time) : current.date;
    const details = [];
    const show = (label, value, text) => {
      value.parentElement.hidden = !text;
      value.textContent = text;
      if (text) details.push(`${label} ${text}`);
    };
    show("GitHub", github, current.githubCount === null && current.github > 0
      ? `Level ${current.github}/4`
      : describeCount(current.githubCount, "contribution"));
    show("Monkeytype", monkeytype, describeCount(typing.get(current.time), "test"));
    for (const source of additional) {
      show(source.label, source.value, describeCount(source.counts.get(current.time), source.unit, source.plural));
    }
    values.hidden = !details.length;
    empty.hidden = Boolean(details.length);
    if (readAloud) {
      announce.textContent = `${date.textContent}. ${details.join(". ") || empty.textContent}.`;
    }

    const cell = current.rect.getBoundingClientRect();
    const bounds = wrap.getBoundingClientRect();
    tooltip.style.setProperty("--tooltip-x", `${cell.left + cell.width / 2 - bounds.left}px`);
    tooltip.classList.toggle("is-above", bounds.bottom + tooltip.offsetHeight + 10 > window.innerHeight && bounds.top > tooltip.offsetHeight + 10);
  }

  function inspect(day, readAloud = false) {
    if (!day || isPlaying() || (day === current && !tooltip.hidden && !readAloud)) return;
    dismiss();
    current = day;
    current.rect.setAttribute("data-pulse-selected", "");
    tooltip.hidden = false;
    showDetail(readAloud);
  }

  function dismiss() {
    current?.rect.removeAttribute("data-pulse-selected");
    tooltip.hidden = true;
  }

  function tap(event) {
    const { clientX: x, clientY: y, timeStamp: time } = event;
    const playing = isPlaying();
    if (lastTap && lastTap.playing === playing && time - lastTap.time <= 350
        && Math.hypot(x - lastTap.x, y - lastTap.y) <= 12) {
      lastTap = null;
      return true;
    }
    lastTap = { x, y, time, playing };
    if (!playing) {
      const day = dayAt(event);
      if (day) inspect(day, true);
      else dismiss();
    }
    return false;
  }

  wrap.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" || isPlaying()) return;
    const day = dayAt(event);
    if (day) inspect(day);
    else dismiss();
  });
  wrap.addEventListener("pointerleave", (event) => { if (event.pointerType !== "touch") dismiss(); });
  wrap.addEventListener("pointercancel", () => { lastTap = null; });
  wrap.addEventListener("focus", () => { if (wrap.matches(":focus-visible")) inspect(current, true); });
  wrap.addEventListener("blur", dismiss);
  wrap.addEventListener("keydown", (event) => {
    if (!current || isPlaying() || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!move) return;
    event.preventDefault();
    const column = current.index % board.width + move[0];
    const row = Math.floor(current.index / board.width) + move[1];
    const inBounds = column >= 0 && column < board.width && row >= 0 && row < board.height;
    inspect((inBounds && days.get(row * board.width + column)) || current, true);
  });
  document.addEventListener("pointerdown", (event) => {
    const outside = !wrap.contains(event.target);
    if (event.pointerType !== "touch" || outside) lastTap = null;
    if (outside) dismiss();
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") dismiss(); });
  window.addEventListener("resize", () => { if (!tooltip.hidden) showDetail(); });

  return { setBoard, setTypingActivity, setAdditionalActivity, dismiss, seed, tap };
}
