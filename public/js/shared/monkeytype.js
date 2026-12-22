export const monkeytypeProfileEndpoints = (username) => {
  const profile = `https://api.monkeytype.com/users/${encodeURIComponent(username)}/profile`;
  return [`${profile}?isUid=false`, profile];
};

export async function fetchMonkeytypeProfile(username) {
  const signal = AbortSignal.timeout(8_000);
  for (const endpoint of monkeytypeProfileEndpoints(username)) {
    const response = await fetch(endpoint, { headers: { accept: "application/json" }, signal });
    if (response.ok) return parseMonkeytypeProfile(await response.json());
    await response.body?.cancel();
  }
  throw new Error("Monkeytype request failed");
}

const DAY_MS = 86_400_000;

const parseTestActivity = (activity) => {
  const { testsByDays, lastDay } = activity ?? {};
  if (
    !Array.isArray(testsByDays) ||
    testsByDays.length === 0 ||
    testsByDays.length > 372 ||
    !Number.isSafeInteger(lastDay) ||
    lastDay < (testsByDays.length - 1) * DAY_MS ||
    lastDay % DAY_MS !== 0
  ) {
    return null;
  }

  // Public profiles represent empty calendar slots with null.
  const counts = [...testsByDays];
  if (!counts.every((count) => count === null || (Number.isSafeInteger(count) && count >= 0))) {
    return null;
  }
  return { testsByDays: counts, lastDay };
};

export const parseMonkeytypeProfile = (payload) => {
  const data = payload?.data;
  if (!data || typeof data !== "object") {
    throw new Error("Monkeytype invalid profile");
  }

  const typingStats = data.typingStats;
  const completedTests = typingStats?.completedTests ?? typingStats?.testsCompleted;
  if (!Number.isFinite(completedTests) || !Number.isFinite(typingStats?.timeTyping)) {
    throw new Error("Monkeytype invalid typing stats");
  }

  const personalBest60 = data.personalBests?.time?.["60"];
  if (
    personalBest60 != null &&
    (!Array.isArray(personalBest60) ||
      personalBest60.some((run) => !Number.isFinite(run?.wpm)))
  ) {
    throw new Error("Monkeytype invalid personal bests");
  }

  const leaderboard = data.allTimeLbs?.time?.["60"]?.english;
  if (
    leaderboard != null &&
    (typeof leaderboard !== "object" ||
      Array.isArray(leaderboard) ||
      (leaderboard.rank != null && !Number.isFinite(leaderboard.rank)) ||
      (leaderboard.count != null && !Number.isFinite(leaderboard.count)))
  ) {
    throw new Error("Monkeytype invalid leaderboard");
  }

  const testActivity = parseTestActivity(data.testActivity);
  return {
    completedTests,
    timeTypingSeconds: typingStats.timeTyping,
    pb60: (personalBest60 || []).reduce(
      (best, run) => Math.max(best, Number.isFinite(run?.wpm) ? run.wpm : 0),
      0,
    ),
    leaderboard: {
      rank: leaderboard?.rank ?? null,
      count: leaderboard?.count ?? null,
    },
    ...(testActivity && { testActivity }),
  };
};
