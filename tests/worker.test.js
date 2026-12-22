import assert from "node:assert/strict";
import test from "node:test";

import { parseLeetCodeProfile } from "../src/leetcode.js";
import worker, { isAllowedVisitOrigin } from "../src/worker.js";

const LEETCODE_PROFILE = {
  data: {
    matchedUser: {
      submitStatsGlobal: {
        acSubmissionNum: [
          { difficulty: "All", count: 100 },
          { difficulty: "Easy", count: 50 },
          { difficulty: "Medium", count: 40 },
          { difficulty: "Hard", count: 10 },
        ],
      },
    },
    userContestRanking: { rating: 1_750.5, topPercentage: 12.3 },
  },
};

const MONKEYTYPE_PROFILE = {
  data: {
    typingStats: { completedTests: 123, timeTyping: 7_200 },
    personalBests: { time: { 60: [{ wpm: 118.25 }] } },
  },
};

const LEETCODE_SNAPSHOT = {
  stats: {
    solved: { all: 100, easy: 50, medium: 40, hard: 10 },
    contest: { rating: 1_750.5, topPercentage: 12.3 },
  },
  calendar: {
    from: "2025-11-25", through: "2026-12-01", days: { "2026-12-01": 2 },
    updatedAt: "2026-12-01T09:00:00.000Z",
  },
};

const storedLeetCode = {
  bind(profile) {
    assert.equal(profile, "lagsterino");
    return { first: async () => ({ snapshot_json: JSON.stringify(LEETCODE_SNAPSHOT) }) };
  },
};

const emptyMonkeytype = {
  bind(profile) {
    assert.equal(profile, "laggy");
    return { first: async () => null, run: async () => ({ success: true }) };
  },
};

const setGlobal = (name, value) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return () => {
    if (original) {
      Object.defineProperty(globalThis, name, original);
    } else {
      delete globalThis[name];
    }
  };
};

test("the activity route reads stored totals with no upstream or loopback caching", async (t) => {
  t.mock.method(globalThis, "fetch", async () => assert.fail("no upstream fetch on a page view"));
  const env = {
    CODEFORCES_HANDLE: "solver",
    DB: { prepare: (sql) => sql.includes("FROM leetcode_snapshot") ? storedLeetCode : ({ all: async () => ({ results: [{
      source: "codeforces", profile: "solver", first_day: "2026-12-01", last_day: "2026-12-01",
      counts_json: '{"2026-12-01":7}', updated_at: "2026-12-01T15:00:00.000Z",
    }] }) }) },
  };

  const local = await worker.fetch(new Request("http://127.0.0.1:8789/api/activity"), env);
  assert.equal(local.headers.get("cache-control"), "no-store");
  const { sources } = await local.json();
  assert.equal(sources.codeforces.days["2026-12-01"], 7);
  assert.deepEqual(sources.leetcode, LEETCODE_SNAPSHOT.calendar);

  const publicResponse = await worker.fetch(new Request("https://portfolio.example/api/activity"), env);
  assert.equal(publicResponse.headers.get("cache-control"), "public, max-age=300");
  assert.equal((await publicResponse.json()).sources.codeforces.days["2026-12-01"], 7);
});

test("isAllowedVisitOrigin accepts absent or matching origins only", () => {
  assert.equal(isAllowedVisitOrigin(new Request("https://portfolio.example/api/visit")), true);
  assert.equal(
    isAllowedVisitOrigin(
      new Request("https://portfolio.example/api/visit", {
        headers: { origin: "https://portfolio.example" },
      }),
    ),
    true,
  );
  assert.equal(
    isAllowedVisitOrigin(
      new Request("https://portfolio.example/api/visit", {
        headers: { origin: "https://elsewhere.example" },
      }),
    ),
    false,
  );
  assert.equal(
    isAllowedVisitOrigin(
      new Request("https://portfolio.example/api/visit", {
        headers: { origin: "null" },
      }),
    ),
    false,
  );
});

test("parseLeetCodeProfile maps solved and contest statistics", () => {
  assert.deepEqual(parseLeetCodeProfile(LEETCODE_PROFILE), {
    solved: { all: 100, easy: 50, medium: 40, hard: 10 },
    contest: { rating: 1_750.5, topPercentage: 12.3 },
  });
});

test("parseLeetCodeProfile rejects ambiguous or invalid solved counts", () => {
  const payload = structuredClone(LEETCODE_PROFILE);
  const counts = payload.data.matchedUser.submitStatsGlobal.acSubmissionNum;
  counts.push({ difficulty: "Hard", count: 12 });
  assert.throws(() => parseLeetCodeProfile(payload), /invalid profile/);
  counts.pop();
  for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    counts[0].count = value;
    assert.throws(() => parseLeetCodeProfile(payload), /invalid profile/);
  }
});

test("parseLeetCodeProfile preserves a missing contest and rejects invalid payloads", () => {
  const payload = structuredClone(LEETCODE_PROFILE);
  payload.data.userContestRanking = null;

  assert.deepEqual(parseLeetCodeProfile(payload).contest, {
    rating: null,
    topPercentage: null,
  });
  assert.throws(
    () => parseLeetCodeProfile({ errors: [{ message: "Unavailable" }] }),
    /GraphQL errors/,
  );
  assert.throws(() => parseLeetCodeProfile({ data: {} }), /invalid profile/);
});

test("the Worker rejects wrong API methods and unknown API routes", async () => {
  const wrongVisitMethod = await worker.fetch(
    new Request("https://portfolio.example/api/visit", { method: "GET" }),
    {},
  );
  assert.equal(wrongVisitMethod.status, 405);
  assert.equal(wrongVisitMethod.headers.get("allow"), "POST");
  assert.equal(wrongVisitMethod.headers.get("cache-control"), "no-store");

  const wrongStatsMethod = await worker.fetch(
    new Request("https://portfolio.example/api/stats", { method: "POST" }),
    {},
  );
  assert.equal(wrongStatsMethod.status, 405);
  assert.equal(wrongStatsMethod.headers.get("allow"), "GET");

  const missing = await worker.fetch(new Request("https://portfolio.example/api/missing"), {});
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("cache-control"), "no-store");
  assert.deepEqual(await missing.json(), { error: "Not found" });
});

test("POST /api/visit batches one raw insert with updated stats and handles a null JSON body", async () => {
  const batches = [];
  const DB = {
    prepare(sql) {
      return {
        sql,
        bind(...values) {
          this.values = values;
          return this;
        },
      };
    },
    async batch(statements) {
      batches.push(statements);
      return [
        { results: [] },
        { results: [{ total_visits: 12, unique_visitors: 5 }] },
        { results: [{ lat: 43.65, lon: -79.38, count: 7, city: "Toronto", country: "CA" }] },
      ];
    },
  };
  const request = new Request("https://portfolio.example/api/visit", {
    method: "POST",
    headers: {
      "CF-Connecting-IP": "203.0.113.1",
      "content-type": "application/json",
      origin: "https://portfolio.example",
    },
    body: "null",
  });
  Object.defineProperty(request, "cf", {
    value: {
      country: "CA",
      region: "Ontario",
      city: "Toronto",
      latitude: "43.65",
      longitude: "-79.38",
    },
  });

  const response = await worker.fetch(request, { DB });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    ok: true,
    totalVisits: 12,
    uniqueVisitors: 5,
    locations: [{ lat: 43.65, lon: -79.38, count: 7, city: "Toronto", country: "CA" }],
  });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 3);
  const [insert, totals, locations] = batches[0];
  assert.match(insert.sql, /INSERT INTO visits/);
  assert.match(totals.sql, /FROM visit_totals/);
  assert.match(locations.sql, /FROM visit_locations/);
  assert.ok(Number.isFinite(Date.parse(insert.values[0])));
  assert.deepEqual(insert.values.slice(1), [
    "/",
    "203.0.113.1",
    "CA",
    "Ontario",
    "Toronto",
    "43.65",
    "-79.38",
  ]);
});

test("POST /api/visit rejects a cross-origin write before touching D1", async () => {
  let prepared = false;
  const response = await worker.fetch(
    new Request("https://portfolio.example/api/visit", {
      method: "POST",
      headers: { origin: "https://elsewhere.example" },
    }),
    { DB: { prepare: () => (prepared = true) } },
  );

  assert.equal(response.status, 403);
  assert.equal(prepared, false);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("GET /api/visit-stats batches exact aggregate data", async () => {
  const prepared = [];
  let batched = [];
  const DB = {
    prepare(sql) {
      const statement = { sql };
      prepared.push(statement);
      return statement;
    },
    async batch(statements) {
      batched = statements;
      return [
        { results: [{ total_visits: 12, unique_visitors: 5 }] },
        { results: [{ lat: 43.65, lon: -79.38, count: 7, city: null, country: null }] },
      ];
    },
  };

  const response = await worker.fetch(
    new Request("https://portfolio.example/api/visit-stats"),
    { DB },
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    totalVisits: 12,
    uniqueVisitors: 5,
    locations: [{ lat: 43.65, lon: -79.38, count: 7, city: null, country: null }],
  });
  assert.equal(prepared.length, 2);
  assert.equal(batched.length, 2);
  assert.match(prepared[0].sql, /FROM visit_totals/);
  assert.match(prepared[1].sql, /FROM visit_locations/);
  assert.doesNotMatch(prepared[1].sql, /LIMIT/i);
});

test("GET /api/stats caches only a fully successful response", async () => {
  const fetchCalls = [];
  let cached;
  let puts = 0;
  const background = [];
  const restoreFetch = setGlobal("fetch", async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    assert.match(String(url), /monkeytype\.com/);
    assert.ok(init.signal instanceof AbortSignal);
    return Response.json(MONKEYTYPE_PROFILE);
  });
  const restoreCaches = setGlobal("caches", {
    default: {
      async match() {
        return cached?.clone();
      },
      async put(_request, response) {
        puts += 1;
        cached = response.clone();
      },
    },
  });

  try {
    const request = new Request(
      "https://portfolio.example/api/stats?leetcode=lagsterino&monkeytype=laggy",
    );
    const ctx = { waitUntil: (promise) => background.push(promise) };
    const env = { DB: { prepare: (sql) => sql.includes("leetcode_snapshot") ? storedLeetCode : emptyMonkeytype } };
    const first = await worker.fetch(request, env, ctx);
    await Promise.all(background);
    const firstPayload = await first.json();

    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "public, max-age=900");
    assert.equal(firstPayload.leetcode.solved.all, 100);
    assert.equal(firstPayload.monkeytype.pb60, 118.25);
    assert.equal(fetchCalls.length, 1);
    assert.equal(puts, 1);

    const second = await worker.fetch(request, env, ctx);
    assert.deepEqual(await second.json(), firstPayload);
    assert.equal(fetchCalls.length, 1);
    assert.equal(puts, 1);
  } finally {
    restoreCaches();
    restoreFetch();
  }
});

test("GET /api/stats does not cache a partial response or request another LeetCode profile", async () => {
  const queries = [];
  let puts = 0;
  const restoreFetch = setGlobal("fetch", async (url) => {
    assert.match(String(url), /monkeytype\.com/);
    return Response.json(MONKEYTYPE_PROFILE);
  });
  const restoreCaches = setGlobal("caches", {
    default: {
      async match() {},
      async put() {
        puts += 1;
      },
    },
  });

  try {
    const response = await worker.fetch(
      new Request("https://portfolio.example/api/stats?leetcode=different-user"),
      { DB: { prepare(sql) {
        queries.push(sql);
        return emptyMonkeytype;
      } } },
    );
    const payload = await response.json();

    assert.ok(queries.length && queries.every(sql => sql.includes("monkeytype_snapshot")));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(payload.leetcode, null);
    assert.equal(payload.monkeytype.completedTests, 123);
    assert.equal(puts, 0);
  } finally {
    restoreCaches();
    restoreFetch();
  }
});

test("contributions share a short cache, refresh across midnight, and retry failures", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 8, 9, 23, 59) });
  let calls = 0;
  let legacyCalls = 0;
  const cache = new Map([["https://portfolio.example/api/contributions", new Response("old independent board")]]);
  let fail = false;
  let exactUnavailable = false;
  t.after(setGlobal("fetch", async (url, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    if (url === "https://github.com/users/l2ggy/contributions") {
      calls++;
      if (fail || exactUnavailable) return new Response("unavailable", { status: 503 });
      const calendar = Array.from({ length: 367 }, (_, i) => {
        const date = new Date(Date.UTC(2025, 8, 7 + i)).toISOString().slice(0, 10);
        const col = Math.floor(i / 7);
        const id = `contribution-day-component-${i % 7}-${col}`;
        const count = calls;
        return `<td data-ix="${col}" data-date="${date}" id="${id}" data-level="1" class="ContributionCalendar-day"></td>` +
          `<tool-tip for="${id}">${count} contribution${count === 1 ? "" : "s"} on September 7th.</tool-tip>`;
      }).join("");
      return new Response(calendar, { headers: { "content-type": "text/html" } });
    }
    legacyCalls++;
    assert.equal(url, "https://ghchart.rshah.org/1E3765/l2ggy");
    return fail ? new Response("unavailable", { status: 503 }) :
      new Response('<svg xmlns="http://www.w3.org/2000/svg" data-legacy="yes"/>', { headers: { "content-type": "image/svg+xml" } });
  }));
  t.after(setGlobal("caches", { default: {
    match: async (key) => cache.get(key.url)?.clone(),
    put: async (key, response) => { cache.set(key.url, response); },
  } }));
  const request = new Request("https://portfolio.example/api/contributions?url=https://untrusted.example");
  const first = await worker.fetch(request, {});
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(first.headers.get("x-content-type-options"), "nosniff");
  assert.equal(first.headers.get("cache-control"), "public, max-age=300");
  assert.match(await first.text(), /data-count="1"/);
  const second = await worker.fetch(request, {});
  assert.match(await second.text(), /data-count="1"/);
  assert.equal(calls, 1, "a warm cache avoids the upstream round trip");
  assert.equal(legacyCalls, 0, "an exact calendar uses one upstream request");
  t.mock.timers.setTime(Date.UTC(2026, 8, 10));
  const nextDay = await worker.fetch(request, {});
  assert.match(await nextDay.text(), /data-count="2"/);
  assert.equal(calls, 2);
  assert.ok(cache.has("https://portfolio.example/api/contributions?snapshot=3&day=2026-09-09"));
  cache.clear();
  fail = true;
  const failure = await worker.fetch(request, {});
  assert.equal(failure.status, 502);
  assert.equal(failure.headers.get("cache-control"), "no-store");
  assert.equal(cache.size, 0, "failed responses must not be cached");
  fail = false;
  exactUnavailable = true;
  const legacy = await worker.fetch(request, {});
  assert.equal(legacy.status, 200);
  assert.match(await legacy.text(), /data-legacy="yes"/);
  assert.equal(legacyCalls, 2);
  assert.equal(calls, 4);
  const post = await worker.fetch(new Request(request, { method: "POST" }), {});
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET");
  assert.equal(calls, 4);
  assert.equal(cache.size, 1);
});
