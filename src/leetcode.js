const PROFILE = "lagsterino";
const DAY_MS = 86_400_000;
const HISTORY_DAYS = 372;
const FETCH_TIMEOUT_MS = 8_000;

export const parseLeetCodeProfile = (payload) => {
  if (payload?.errors?.length) {
    throw new Error("LeetCode GraphQL errors");
  }

  const counts = payload?.data?.matchedUser?.submitStatsGlobal?.acSubmissionNum;
  if (!Array.isArray(counts)) throw new Error("LeetCode invalid profile");

  const byDifficulty = new Map();
  for (const entry of counts) {
    if (typeof entry?.difficulty !== "string" || byDifficulty.has(entry.difficulty)
        || !Number.isSafeInteger(entry.count) || entry.count < 0) {
      throw new Error("LeetCode invalid profile");
    }
    byDifficulty.set(entry.difficulty, entry.count);
  }
  const solved = {};
  for (const difficulty of ["All", "Easy", "Medium", "Hard"]) {
    if (!byDifficulty.has(difficulty)) throw new Error("LeetCode invalid profile");
    solved[difficulty.toLowerCase()] = byDifficulty.get(difficulty);
  }

  const contest = payload.data.userContestRanking ?? null;
  if (
    contest !== null &&
    (typeof contest !== "object" ||
      Array.isArray(contest) ||
      (contest.rating != null && !Number.isFinite(contest.rating)) ||
      (contest.topPercentage != null && !Number.isFinite(contest.topPercentage)))
  ) {
    throw new Error("LeetCode invalid contest stats");
  }

  return {
    solved,
    contest: {
      rating: contest?.rating ?? null,
      topPercentage: contest?.topPercentage ?? null,
    },
  };
};

function profileQuery(years) {
  const calendars = years.map((year) => `calendar${year}: userCalendar(year: ${year}) { submissionCalendar }`);
  return `
    query userProfile($username: String!) {
      matchedUser(username: $username) {
        submitStatsGlobal { acSubmissionNum { difficulty count } }
        ${calendars.join("\n")}
      }
      userContestRanking(username: $username) { rating topPercentage }
    }
  `;
}

function readCalendar(matchedUser, years, from, through) {
  const days = {};
  for (const year of years) {
    const encoded = matchedUser[`calendar${year}`]?.submissionCalendar;
    const entries = typeof encoded === "string" ? JSON.parse(encoded) : null;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
      throw new Error("LeetCode invalid submission calendar");
    }
    for (const [key, count] of Object.entries(entries)) {
      const seconds = Number(key);
      const date = new Date(seconds * 1_000);
      if (!/^(0|[1-9]\d*)$/.test(key) || !Number.isSafeInteger(seconds) || seconds % 86_400 !== 0
          || date.getUTCFullYear() !== year || !Number.isSafeInteger(count) || count < 0) {
        throw new Error("LeetCode invalid calendar day");
      }
      const day = date.toISOString().slice(0, 10);
      if (count > 0 && day >= from && day <= through) days[day] = count;
    }
  }
  return days;
}

export async function readLeetCode(env, username = PROFILE) {
  if (!env.DB || typeof username !== "string" || username.toLowerCase() !== PROFILE) return null;
  const row = await env.DB.prepare("SELECT snapshot_json FROM leetcode_snapshot WHERE profile = ?")
    .bind(PROFILE).first();
  return row?.snapshot_json ? JSON.parse(row.snapshot_json) : null;
}

export async function refreshLeetCode(env, { now = new Date() } = {}) {
  if (!env.DB) return { status: "skipped" };
  const updatedAt = now.toISOString();
  const through = updatedAt.slice(0, 10);
  const claim = await env.DB.prepare(`
    INSERT INTO leetcode_snapshot (profile, last_attempt_day) VALUES (?, ?)
    ON CONFLICT (profile) DO UPDATE SET last_attempt_day = excluded.last_attempt_day
    WHERE leetcode_snapshot.last_attempt_day < excluded.last_attempt_day
  `).bind(PROFILE, through).run();
  if (claim.meta.changes !== 1) return { status: "skipped" };

  const from = new Date(now.getTime() - (HISTORY_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  const firstYear = Number(from.slice(0, 4));
  const years = Array.from({ length: now.getUTCFullYear() - firstYear + 1 }, (_, index) => firstYear + index);
  const response = await fetch("https://leetcode.com/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    body: JSON.stringify({ query: profileQuery(years), variables: { username: PROFILE } }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("LeetCode request failed");
  }

  const payload = await response.json();
  const stats = parseLeetCodeProfile(payload);
  const days = readCalendar(payload.data.matchedUser, years, from, through);
  const snapshot = { stats, calendar: { from, through, days, updatedAt } };
  const saved = await env.DB.prepare(`
    UPDATE leetcode_snapshot SET snapshot_json = ? WHERE profile = ? AND last_attempt_day = ?
  `).bind(JSON.stringify(snapshot), PROFILE, through).run();
  return { status: saved.meta.changes === 1 ? "updated" : "skipped" };
}
