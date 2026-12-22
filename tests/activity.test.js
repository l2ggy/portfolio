import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { readActivity, refreshActivity } from "../src/activity.js";
import { readLeetCode, refreshLeetCode } from "../src/leetcode.js";
import { readMonkeytype, refreshMonkeytype } from "../src/monkeytype.js";

const migrations = ["0003_activity_snapshots.sql", "0004_leetcode_snapshot.sql", "0005_monkeytype_snapshot.sql"];
const seconds = (when) => Date.parse(when) / 1_000;

function database(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const migration of migrations) {
    db.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), "utf8"));
  }
  const DB = {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        all: async () => ({ results: statement.all() }),
        bind: (...values) => ({
          first: async () => statement.get(...values) ?? null,
          run: async () => ({ meta: statement.run(...values) }),
        }),
      };
    },
  };
  return { db, DB };
}

test("LeetCode uses one daily request for the rolling calendar and stats, even on failure", async (t) => {
  const { DB } = database(t);
  const env = { DB };
  let calls = 0;
  let unavailable = false;
  const counts = [
    { difficulty: "All", count: 228 }, { difficulty: "Easy", count: 100 },
    { difficulty: "Medium", count: 128 }, { difficulty: "Hard", count: 0 },
  ];
  const calendar = (days) => ({ submissionCalendar: JSON.stringify(Object.fromEntries(
    Object.entries(days).map(([date, submissions]) => [seconds(`${date}T00:00:00Z`), submissions]),
  )) });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls++;
    assert.equal(url, "https://leetcode.com/graphql");
    assert.equal(options.method, "POST");
    const { query, variables } = JSON.parse(options.body);
    assert.equal(variables.username, "lagsterino");
    assert.match(query, /acSubmissionNum/);
    assert.match(query, /userContestRanking/);
    for (const year of [2025, 2026, 2027]) assert.ok(query.includes(`calendar${year}: userCalendar(year: ${year})`));
    if (unavailable) return new Response(null, { status: 503 });
    return Response.json({ data: {
      matchedUser: {
        submitStatsGlobal: { acSubmissionNum: counts },
        calendar2025: calendar({ "2025-12-26": 1, "2025-12-31": 3 }),
        calendar2026: calendar({ "2026-08-19": 2 }),
        calendar2027: calendar({ "2027-01-01": 1 }),
      },
    } });
  });

  const now = new Date("2027-01-02T09:00:00Z");
  const attempts = await Promise.all([refreshLeetCode(env, { now }), refreshLeetCode(env, { now })]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), ["skipped", "updated"]);
  assert.equal(calls, 1);
  const first = await readLeetCode(env, "Lagsterino");
  assert.equal(first.stats.solved.all, 228);
  assert.equal(first.calendar.from, "2025-12-27");
  assert.deepEqual(first.calendar.days, { "2025-12-31": 3, "2026-08-19": 2, "2027-01-01": 1 });

  unavailable = true;
  const nextDay = new Date("2027-01-03T09:00:00Z");
  await assert.rejects(refreshLeetCode(env, { now: nextDay }), /LeetCode request failed/);
  assert.deepEqual(await refreshLeetCode(env, { now: nextDay }), { status: "skipped" });
  assert.deepEqual(await readLeetCode(env), first);
  assert.equal(calls, 2);

  unavailable = false;
  counts.pop();
  await assert.rejects(refreshLeetCode(env, { now: new Date("2027-01-04T09:00:00Z") }), /invalid profile/);
  assert.deepEqual(await readLeetCode(env), first);
});

test("Monkeytype serves the saved profile and activity while the next refresh is pending", async (t) => {
  const { DB } = database(t);
  const env = { DB };
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 1) });
  const testActivity = { testsByDays: [0, 1], lastDay: Date.now() };
  const profile = (completedTests) => Response.json({
    data: { typingStats: { completedTests, timeTyping: 30 }, testActivity },
  });
  const pending = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => pending.promise);
  fetch.mock.mockImplementationOnce(() => profile(1));
  const background = [];
  const ctx = { waitUntil: (promise) => background.push(promise) };
  const first = await readMonkeytype(env, "laggy", ctx);
  assert.deepEqual(first.testActivity, testActivity);
  assert.deepEqual(await readMonkeytype(env, "Laggy", ctx), first);
  assert.equal(fetch.mock.callCount(), 1);

  t.mock.timers.tick(15 * 60_000);
  assert.deepEqual(await readMonkeytype(env, "laggy", ctx), first);
  assert.equal(background.length, 1);
  pending.resolve(profile(2));
  await Promise.all(background);
  const latest = await readMonkeytype(env, "laggy", ctx);
  assert.equal(latest.completedTests, 2);

  fetch.mock.mockImplementation(() => Response.json({ data: {} }));
  await assert.rejects(refreshMonkeytype(env), /invalid typing stats/);
  fetch.mock.mockImplementation(() => new Response(null, { status: 503 }));
  await assert.rejects(refreshMonkeytype(env), /Monkeytype request failed/);
  assert.deepEqual(await readMonkeytype(env, "laggy", ctx), latest);

  fetch.mock.mockImplementation(() => profile(99));
  assert.equal((await readMonkeytype(env, "another-player", ctx)).completedTests, 99);
  assert.deepEqual(await readMonkeytype(env, "laggy", ctx), latest);
});

test("the feed uses matching profiles case-insensitively and omits stale identities", async (t) => {
  const { db, DB } = database(t);
  const insert = db.prepare(`
    INSERT INTO activity_snapshots VALUES (?, ?, '2026-11-29', '2026-12-01', ?, '2026-12-01T13:00:00Z')
  `);
  insert.run("chess", "another-player", '{"2026-12-01":11}');
  insert.run("codeforces", "MyHandle", '{"2026-12-01":3}');
  const env = { DB, CHESSCOM_USERNAME: "current-player", CODEFORCES_HANDLE: "myhandle" };

  const { sources } = await readActivity(env);
  assert.deepEqual(Object.keys(sources), ["codeforces"]);
  assert.deepEqual(sources.codeforces.days, { "2026-12-01": 3 });
  assert.equal(sources.codeforces.from, "2026-11-29");
  assert.equal(sources.codeforces.through, "2026-12-01");
});

test("refresh counts UTC events once, reconciles recent verdicts and preserves a failed provider", async (t) => {
  const { DB } = database(t);
  const env = { DB, CODEFORCES_HANDLE: "solver", CHESSCOM_USERNAME: "player" };
  const old = { id: 1, verdict: "OK", creationTimeSeconds: seconds("2026-06-12T23:30:00-04:00") };
  const recent = { id: 2, verdict: "OK", creationTimeSeconds: seconds("2026-12-01T00:00:00Z") };
  const late = { id: 3, verdict: "TESTING", creationTimeSeconds: seconds("2026-12-01T01:00:00Z") };
  const archive = "https://api.chess.com/pub/player/player/games/";
  const game = { url: "https://www.chess.com/game/live/1", end_time: seconds("2026-11-30T23:59:59Z") };
  let second = false;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    assert.equal(options.redirect, "manual");
    if (url.hostname === "codeforces.com") {
      assert.equal(url.searchParams.get("handle"), "solver");
      const latest = second ? { ...late, verdict: "OK" } : late;
      return Response.json({ status: "OK", result: [latest, recent, recent, old] });
    }
    if (url.href === archive + "archives") return second
      ? new Response(null, { status: 503 })
      : Response.json({ archives: [archive + "2025/01", archive + "2026/11"] });
    assert.equal(url.href, archive + "2026/11");
    return Response.json({ games: [game, game] });
  });

  const first = await refreshActivity(env, { now: new Date("2026-12-01T11:00:00Z") });
  assert.equal(first.codeforces.status, "updated");
  assert.equal(first.chess.status, "updated");
  const original = (await readActivity(env)).sources;
  assert.deepEqual(original.codeforces.days, { "2026-06-13": 1, "2026-12-01": 1 });
  assert.deepEqual(original.chess.days, { "2026-11-30": 1 });

  second = true;
  const next = await refreshActivity(env, { now: new Date("2026-12-02T11:00:00Z") });
  assert.equal(next.codeforces.status, "updated");
  assert.equal(next.chess.status, "failed");
  const { sources } = await readActivity(env);
  assert.deepEqual(sources.codeforces.days, { "2026-06-13": 1, "2026-12-01": 2 });
  assert.deepEqual(sources.chess, original.chess);
});

test("Codeforces advances one-based page offsets with a rate-limit delay", async (t) => {
  const { DB } = database(t);
  const calls = [];
  const delays = [];
  const creationTimeSeconds = seconds("2026-12-01T03:00:00Z");
  const batch = Array.from({ length: 1_000 }, (_, index) => ({
    id: 2_000 - index, verdict: index === 999 ? "OK" : "WRONG_ANSWER", creationTimeSeconds,
  }));
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    delays.push(delay);
    queueMicrotask(callback);
  });
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    calls.push(url.searchParams.get("from"));
    return Response.json({ status: "OK", result: calls.length === 1 ? batch : [
      batch.at(-1), { id: 1_000, verdict: "OK", creationTimeSeconds },
    ] });
  });

  const env = { DB, CODEFORCES_HANDLE: "solver" };
  await refreshActivity(env, { now: new Date("2026-12-01T12:00:00Z") });
  assert.deepEqual(calls, ["1", "1001"]);
  assert.ok(delays[0] >= 2_000);
  assert.deepEqual((await readActivity(env)).sources.codeforces.days, { "2026-12-01": 2 });
});

test("Chess.com refreshes recent months and never follows an untrusted archive URL", async (t) => {
  const { db, DB } = database(t);
  db.prepare("INSERT INTO activity_snapshots VALUES (?, ?, ?, ?, ?, ?)")
    .run("chess", "player", "2025-11-25", "2026-11-30", '{"2026-10-01":2}', "2026-11-30T22:00:00Z");
  const archive = "https://api.chess.com/pub/player/player/games/";
  const calls = [];
  let invalid = false;
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(String(url));
    if (url === archive + "archives") return Response.json({ archives: invalid
      ? ["https://example.com/pub/player/player/games/2026/12"]
      : [archive + "2026/10", archive + "2026/11", archive + "2026/12"] });
    return Response.json({ games: [] });
  });
  const env = { DB, CHESSCOM_USERNAME: "player" };
  await refreshActivity(env, { now: new Date("2026-12-01T12:00:00Z") });
  assert.deepEqual(calls, [archive + "archives", archive + "2026/11", archive + "2026/12"]);
  assert.deepEqual((await readActivity(env)).sources.chess.days, { "2026-10-01": 2 });

  calls.length = 0;
  invalid = true;
  const result = await refreshActivity(env, { now: new Date("2026-12-02T12:00:00Z") });
  assert.equal(result.chess.status, "failed");
  assert.deepEqual(calls, [archive + "archives"]);
  assert.equal((await readActivity(env)).sources.chess.through, "2026-12-01");
});
