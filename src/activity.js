const DAY_MS = 86_400_000;
const HISTORY_DAYS = 372;
const SUBMISSION_PAGE_SIZE = 1_000;
const SUBMISSION_PAGE_LIMIT = 24;
const FETCH_TIMEOUT_MS = 8_000;
const CHESS_API = "https://api.chess.com";

const isoDay = (milliseconds) => new Date(milliseconds).toISOString().slice(0, 10);
const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
const shiftDay = (day, days) => isoDay(dayMs(day) + days * DAY_MS);
const isDay = (day) => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(dayMs(day)) && isoDay(dayMs(day)) === day;

function profile(value) {
  const handle = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9_.-]{1,64}$/.test(handle) && handle !== "." && handle !== ".." ? handle.toLowerCase() : null;
}

function publicProfiles(env) {
  return new Map([
    ["codeforces", profile(env.CODEFORCES_HANDLE)],
    ["chess", profile(env.CHESSCOM_USERNAME)],
  ].filter(([, handle]) => handle));
}

function decodeSnapshot(row) {
  if (!isDay(row.first_day) || !isDay(row.last_day) || row.first_day > row.last_day) return null;
  try {
    const days = JSON.parse(row.counts_json);
    if (!days || typeof days !== "object" || Array.isArray(days)) return null;
    const validDays = Object.entries(days).every(([day, value]) =>
      isDay(day) && day >= row.first_day && day <= row.last_day &&
      Number.isSafeInteger(value) && value >= 0,
    );
    if (!validDays) return null;
    return { from: row.first_day, through: row.last_day, days, updatedAt: row.updated_at };
  } catch {
    return null;
  }
}

async function loadRows(db) {
  const { results } = await db.prepare(`
    SELECT source, profile, first_day, last_day, counts_json, updated_at FROM activity_snapshots
  `).all();
  return results;
}

export async function readActivity(env) {
  const profiles = publicProfiles(env);
  const sources = {};
  if (!profiles.size) return { sources };
  for (const row of await loadRows(env.DB)) {
    const expectedProfile = profiles.get(row.source);
    if (expectedProfile && expectedProfile === profile(row.profile)) {
      const snapshot = decodeSnapshot(row);
      if (snapshot) sources[row.source] = snapshot;
    }
  }
  return { sources };
}

async function requestJson(url, provider) {
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "kafidov.dev activity calendar" },
    redirect: "manual",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${provider} returned HTTP ${response.status}`);
  }
  return response.json();
}

function recordDay(days, seen, id, seconds, from, through) {
  const day = isoDay(seconds * 1_000);
  if (day < from || day > through || seen.has(id)) return;
  seen.add(id);
  days[day] = (days[day] ?? 0) + 1;
}

async function codeforcesDays(handle, from, through) {
  const days = {};
  const seen = new Set();
  const threshold = dayMs(from) / 1_000;
  for (let page = 0; page < SUBMISSION_PAGE_LIMIT; page++) {
    if (page) await new Promise((resolve) => setTimeout(resolve, 2_050));
    const url = new URL("https://codeforces.com/api/user.status");
    url.search = new URLSearchParams({ handle, from: page * SUBMISSION_PAGE_SIZE + 1, count: SUBMISSION_PAGE_SIZE });
    const data = await requestJson(url, "Codeforces");
    const submissions = data?.result;
    if (data?.status !== "OK" || !Array.isArray(submissions) || submissions.length > SUBMISSION_PAGE_SIZE ||
        !submissions.every((entry) => Number.isSafeInteger(entry?.id) && entry.id > 0 &&
          Number.isSafeInteger(entry.creationTimeSeconds) && entry.creationTimeSeconds >= 0)) {
      throw new Error("Codeforces submissions unavailable or malformed");
    }
    for (const { id, verdict, creationTimeSeconds } of submissions) {
      if (verdict === "OK") recordDay(days, seen, id, creationTimeSeconds, from, through);
    }
    if (submissions.length < SUBMISSION_PAGE_SIZE ||
        submissions.every((entry) => entry.creationTimeSeconds < threshold)) return days;
  }
  throw new Error("Codeforces backfill exceeded the page limit");
}

async function chessDays(handle, from, through) {
  const archivePath = `/pub/player/${encodeURIComponent(handle)}/games/`;
  const listing = await requestJson(CHESS_API + archivePath + "archives", "Chess.com");
  if (!Array.isArray(listing?.archives)) throw new Error("Chess.com archives unavailable or malformed");

  const months = new Set();
  for (const item of listing.archives) {
    const url = new URL(item);
    const month = url.pathname.slice(archivePath.length);
    if (url.origin !== CHESS_API || url.username || url.password || url.search || url.hash ||
        !url.pathname.startsWith(archivePath) || !/^\d{4}\/(0[1-9]|1[0-2])$/.test(month)) {
      throw new Error("Chess.com returned an invalid archive URL");
    }
    const calendarMonth = month.replace("/", "-");
    if (calendarMonth >= from.slice(0, 7) && calendarMonth <= through.slice(0, 7)) months.add(month);
  }

  const days = {};
  const seen = new Set();
  for (const month of [...months].sort()) {
    const archive = await requestJson(CHESS_API + archivePath + month, "Chess.com");
    if (!Array.isArray(archive?.games)) throw new Error("Chess.com games unavailable or malformed");
    for (const game of archive.games) {
      const id = game?.uuid || game?.url;
      if (typeof id !== "string" || !id || !Number.isSafeInteger(game.end_time) || game.end_time < 0) {
        throw new Error("Chess.com returned an invalid game");
      }
      recordDay(days, seen, id, game.end_time, from, through);
    }
  }
  return days;
}

export async function refreshActivity(env, { now = new Date() } = {}) {
  const profiles = publicProfiles(env);
  if (!profiles.size) return {};
  const rows = await loadRows(env.DB);
  const updatedAt = now.toISOString();
  const through = updatedAt.slice(0, 10);
  const from = shiftDay(through, 1 - HISTORY_DAYS);

  const results = await Promise.all([...profiles].map(async ([source, handle]) => {
    try {
      const row = rows.find((item) => item.source === source && profile(item.profile) === handle);
      const previous = row ? decodeSnapshot(row) : null;
      const hasCoverage = previous && previous.from <= from && previous.through >= from && previous.through <= through;
      let refreshFrom = from;
      if (hasCoverage) {
        const overlap = shiftDay(previous.through, -2);
        const cutoff = source === "chess" ? `${overlap.slice(0, 7)}-01` : overlap;
        if (cutoff > from) refreshFrom = cutoff;
      }
      const cached = hasCoverage ? Object.fromEntries(Object.entries(previous.days)
        .filter(([day]) => day >= from && day < refreshFrom)) : {};
      const refreshed = await (source === "codeforces" ? codeforcesDays : chessDays)(handle, refreshFrom, through);
      const days = Object.assign(cached, refreshed);

      await env.DB.prepare(`
        INSERT INTO activity_snapshots (source, profile, first_day, last_day, counts_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (source) DO UPDATE SET
          profile = excluded.profile, first_day = excluded.first_day, last_day = excluded.last_day,
          counts_json = excluded.counts_json, updated_at = excluded.updated_at
        WHERE activity_snapshots.updated_at <= excluded.updated_at
      `).bind(source, handle, from, through, JSON.stringify(days), updatedAt).run();
      return [source, { status: "updated" }];
    } catch (error) {
      return [source, { status: "failed", error: error instanceof Error ? error.message : String(error) }];
    }
  }));
  return Object.fromEntries(results);
}
