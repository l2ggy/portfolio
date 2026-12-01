import assert from "node:assert/strict";
import test from "node:test";
import { renderGithubContributionSvg } from "../src/github-contributions.js";

function calendarHtml(length = 365) {
  const start = Date.UTC(2025, 10, 30);
  const days = Array.from({ length }, (_, index) => {
    const date = new Date(start + index * 86_400_000);
    const key = date.toISOString().slice(0, 10);
    const id = `contribution-day-component-${index % 7}-${Math.floor(index / 7)}`;
    const level = [4, 1][index] ?? 0;
    const value = ["2,345 contributions", "1 contribution"][index] ?? "No contributions";
    return {
      cell: `<td aria-describedby="legend-${level}" id="${id}" data-level="${level}" data-date="${key}"></td>`,
      tooltip: `<tool-tip for="${id}" class="sr-only">${value} on ${key}.</tool-tip>`,
    };
  });
  return `<table>${days.map(({ cell }) => cell).join("")}</table>${days.reverse().map(({ tooltip }) => tooltip).join("")}`;
}

test("renders validated, exact GitHub counts alongside the original levels and geometry", () => {
  const svg = renderGithubContributionSvg(`${calendarHtml()}<script>ignored()</script>`);
  assert.match(svg, /width="663" height="104"/);
  assert.equal((svg.match(/<rect /g) || []).length, 365);
  assert.match(svg, /x="27" y="20"[^>]+data-date="2025-11-30" data-score="4" data-count="2345"/);
  assert.match(svg, /x="27" y="32"[^>]+data-date="2025-12-01" data-score="1" data-count="1"/);
  assert.match(svg, /x="27" y="44"[^>]+data-date="2025-12-02" data-score="0" data-count="0"/);
  assert.match(svg, /<text x="39" y="10">Dec<\/text>/);
  assert.match(svg, /<text x="0" y="40">Mon<\/text>/);
  assert.doesNotMatch(svg, /<script|<tool-tip/);
});

test("rejects incomplete or malformed GitHub calendars so the caller can fall back", () => {
  const html = calendarHtml();
  const invalid = /Invalid GitHub contribution calendar/;
  assert.throws(() => renderGithubContributionSvg(html.replace(/<tool-tip[^>]+>[^<]+<\/tool-tip>/, "")), invalid);
  assert.throws(() => renderGithubContributionSvg(html.replace("2,345 contributions", "9,007,199,254,740,992 contributions")), invalid);
  assert.throws(() => renderGithubContributionSvg(html.replace('data-date="2025-12-01"', 'data-date="2025-12-08"')), invalid);
});

test("keeps the latest 53 week columns in the fixed-width board", () => {
  const svg = renderGithubContributionSvg(calendarHtml(372));
  assert.doesNotMatch(svg, /data-date="2025-11-30"/);
  assert.match(svg, /x="27" y="20"[^>]+data-date="2025-12-07"/);
  assert.match(svg, /x="651" y="20"[^>]+data-date="2026-12-06"/);
});
