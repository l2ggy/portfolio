const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;
const attribute = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const invalidCalendar = () => new Error("Invalid GitHub contribution calendar");
const columnX = (column) => 27 + 12 * column;

export function renderGithubContributionSvg(html) {
  // shortcut: GitHub's public calendar markup is undocumented, so use the legacy chart if parsing fails.
  const counts = new Map();
  for (const [, id, label] of html.matchAll(/<tool-tip\b[^>]*\sfor="(contribution-day-component-[^"]+)"[^>]*>([^<]*)<\/tool-tip>/g)) {
    const value = label.trim().match(/^(No|\d+|\d{1,3}(?:,\d{3})+) contributions? on .+\.$/)?.[1];
    const count = value === "No" ? 0 : Number(value?.replaceAll(",", ""));
    if (!Number.isSafeInteger(count) || counts.has(id)) throw invalidCalendar();
    counts.set(id, count);
  }

  const days = [...html.matchAll(/<td\b[^>]*\sdata-date="[^"]*"[^>]*>/g)].map(([tag]) => {
    const date = attribute(tag, "data-date");
    const id = attribute(tag, "id");
    const position = id?.match(/^contribution-day-component-([0-6])-(\d{1,2})$/);
    const level = attribute(tag, "data-level");
    const time = new Date(`${date}T00:00:00Z`);
    const timestamp = time.getTime();
    const count = counts.get(id);
    const row = Number(position?.[1]);
    const column = Number(position?.[2]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(timestamp)
        || time.toISOString().slice(0, 10) !== date || row !== time.getUTCDay() || column > 53
        || !/^[0-4]$/.test(level) || count === undefined || (count === 0) !== (level === "0")) {
      throw invalidCalendar();
    }
    counts.delete(id);
    return { date, timestamp, row, column, level, count };
  }).sort((a, b) => a.column - b.column || a.row - b.row);

  const first = days[0];
  if (days.length < 300 || days.length > 378 || counts.size || first.column !== 0
      || days.some((day, index) => day.column * 7 + day.row !== first.row + index
        || day.timestamp !== first.timestamp + index * DAY_MS)) {
    throw invalidCalendar();
  }

  const lastColumn = days.at(-1).column;
  const firstVisibleColumn = Math.max(0, lastColumn - 52);
  const cells = days.filter(({ column }) => column >= firstVisibleColumn).map(({ date, row, column, level, count }) =>
    `<rect x="${columnX(column - firstVisibleColumn)}" y="${20 + 12 * row}" width="10" height="10" data-date="${date}" data-score="${level}" data-count="${count}"/>`);
  const months = days.flatMap(({ date, row, column }) => {
    const labelColumn = column + Number(row > 0);
    if (!date.endsWith("-01") || labelColumn < firstVisibleColumn || labelColumn > lastColumn) return [];
    return `<text x="${columnX(labelColumn - firstVisibleColumn)}" y="10">${MONTHS[Number(date.slice(5, 7)) - 1]}</text>`;
  });
  const weekdays = '<text x="0" y="40">Mon</text><text x="0" y="64">Wed</text><text x="0" y="89">Fri</text>';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="663" height="104" viewBox="0 0 663 104">${cells.join("")}${weekdays}${months.join("")}</svg>`;
}
