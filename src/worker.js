import { monkeytypeProfileEndpoints, parseMonkeytypeProfile } from "./shared/monkeytype.js";
import { readActivity, refreshActivity } from "./activity.js";
import { renderGithubContributionSvg } from "./github-contributions.js";
import { readLeetCode, refreshLeetCode } from "./leetcode.js";

const STATS_CACHE_CONTROL = "public, max-age=900";
const UPSTREAM_TIMEOUT_MS = 8_000;
// Both calendar providers must fit inside the browser's eight-second refresh window.
const CONTRIBUTION_SOURCE_TIMEOUT_MS = 3_000;
const noStore = { "cache-control": "no-store" };
const jsonResponse = (data, init = {}) =>
  new Response(JSON.stringify(data), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...noStore,
      ...init.headers,
    },
    status: init.status ?? 200,
  });
const parseVisitPath = async (request) => {
  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const payload = await request.json().catch(() => ({}));
    if (typeof payload?.path === "string" && payload.path.startsWith("/")) {
      return payload.path.slice(0, 512);
    }
  }

  const referer = request.headers.get("referer");
  if (!referer) {
    return "/";
  }

  try {
    return new URL(referer).pathname.slice(0, 512) || "/";
  } catch {
    return "/";
  }
};
export const isAllowedVisitOrigin = (request) => {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
};
const trackVisit = async (request, env) => {
  if (!isAllowedVisitOrigin(request)) {
    return jsonResponse({ error: "Forbidden" }, { status: 403 });
  }

  if (!env.DB) {
    return jsonResponse({ error: "Database binding not configured" }, { status: 500 });
  }

  const path = await parseVisitPath(request);
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const cf = request.cf || {};
  await env.DB.prepare(
    `
      INSERT INTO visits (visited_at, path, ip, country, region, city, lat, lon)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
  )
    .bind(
      new Date().toISOString(),
      path,
      ip,
      cf.country ?? null,
      cf.region ?? null,
      cf.city ?? null,
      cf.latitude ?? null,
      cf.longitude ?? null,
    )
    .run();

  return jsonResponse({ ok: true });
};
const getVisitStats = async (env) => {
  if (!env.DB) {
    return jsonResponse({ error: "Database binding not configured" }, { status: 500 });
  }

  const [totalsResult, locationsResult] = await env.DB.batch([
    env.DB.prepare(
      "SELECT total_visits, unique_visitors FROM visit_totals WHERE id = 1",
    ),
    env.DB.prepare(
      `
        SELECT lat, lon, visit_count AS count
        FROM visit_locations
        ORDER BY visit_count DESC, lat, lon
      `,
    ),
  ]);
  const totals = totalsResult?.results?.[0];

  return jsonResponse(
    {
      totalVisits: Number(totals?.total_visits || 0),
      uniqueVisitors: Number(totals?.unique_visitors || 0),
      locations: (locationsResult?.results || []).map((row) => ({
        lat: Number(row.lat),
        lon: Number(row.lon),
        count: Number(row.count),
      })),
    },
  );
};

const getMonkeytypeStats = async (username) => {
  for (const endpoint of monkeytypeProfileEndpoints(username)) {
    const response = await fetch(endpoint, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (response.ok) {
      return parseMonkeytypeProfile(await response.json());
    }
    await response.body?.cancel();
  }
  throw new Error("Monkeytype request failed");
};

const getStats = async (requestUrl, env) => {
  const leetcode = requestUrl.searchParams.get("leetcode") || "lagsterino";
  const monkeytype = requestUrl.searchParams.get("monkeytype") || "laggy";
  const [leetcodeResult, monkeytypeResult] = await Promise.allSettled([
    readLeetCode(env, leetcode),
    getMonkeytypeStats(monkeytype),
  ]);
  const leetcodeStats = leetcodeResult.status === "fulfilled" ? leetcodeResult.value?.stats ?? null : null;
  const monkeytypeStats = monkeytypeResult.status === "fulfilled" ? monkeytypeResult.value : null;

  return {
    complete: Boolean(leetcodeStats && monkeytypeStats),
    payload: {
      fetchedAt: new Date().toISOString(),
      leetcodeUser: leetcode,
      monkeytypeUser: monkeytype,
      leetcode: leetcodeStats,
      monkeytype: monkeytypeStats,
    },
  };
};

const getCachedResponse = async (request, ctx, load) => {
  const cache = globalThis.caches?.default;
  if (cache) {
    try {
      const cached = await cache.match(request);
      if (cached) {
        return cached;
      }
    } catch {
      // Cache availability must not affect the API.
    }
  }

  const response = await load();
  if (cache && response.ok && response.headers.get("cache-control") !== "no-store") {
    const cacheWrite = cache.put(request, response.clone()).catch(() => {});
    if (ctx?.waitUntil) {
      ctx.waitUntil(cacheWrite);
    } else {
      await cacheWrite;
    }
  }

  return response;
};

const getStatsResponse = (request, requestUrl, env, ctx) => getCachedResponse(request, ctx, async () => {
  const { complete, payload } = await getStats(requestUrl, env);
  return jsonResponse(payload, {
    headers: complete ? { "cache-control": STATS_CACHE_CONTROL } : noStore,
  });
});

const fetchContributionSource = async (url, mime, headers) => {
  const upstream = await fetch(url, {
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(CONTRIBUTION_SOURCE_TIMEOUT_MS),
  });
  if (!upstream.ok || !upstream.headers.get("content-type")?.includes(mime)) {
    await upstream.body?.cancel();
    throw new Error("Contribution graph unavailable");
  }
  return upstream.text();
};

const getContributionsResponse = (request, ctx) => getCachedResponse(request, ctx, async () => {
  let source;
  try {
    const calendar = await fetchContributionSource("https://github.com/users/l2ggy/contributions", "text/html", {
      accept: "text/html",
      "accept-language": "en-US",
    });
    source = renderGithubContributionSvg(calendar);
  } catch {
    try {
      source = await fetchContributionSource("https://ghchart.rshah.org/1E3765/l2ggy", "image/svg+xml");
    } catch {
      return jsonResponse({ error: "Contribution graph unavailable" }, { status: 502 });
    }
  }
  // The client extracts cell data; keep the cached source inert.
  return new Response(source, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "public, max-age=300",
    },
  });
});

const methodNotAllowed = (allow) =>
  jsonResponse(
    { error: "Method not allowed" },
    { status: 405, headers: { allow, ...noStore } },
  );

export default {
  async fetch(request, env, ctx) {
    const requestUrl = new URL(request.url);

    if (requestUrl.pathname === "/api/visit") {
      if (request.method !== "POST") {
        return methodNotAllowed("POST");
      }
      return trackVisit(request, env);
    }

    if (requestUrl.pathname === "/api/visit-stats") {
      if (request.method !== "GET") {
        return methodNotAllowed("GET");
      }
      return getVisitStats(env);
    }

    if (requestUrl.pathname === "/api/stats") {
      if (request.method !== "GET") {
        return methodNotAllowed("GET");
      }
      return getStatsResponse(request, requestUrl, env, ctx);
    }

    if (requestUrl.pathname === "/api/activity") {
      if (request.method !== "GET") {
        return methodNotAllowed("GET");
      }
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(requestUrl.hostname);
      const load = async () => {
        try {
          const [activity, leetcode] = await Promise.all([
            readActivity(env),
            readLeetCode(env).catch(() => null),
          ]);
          if (leetcode?.calendar) activity.sources.leetcode = leetcode.calendar;
          return jsonResponse(activity, {
            headers: loopback ? noStore : { "cache-control": "public, max-age=300" },
          });
        } catch {
          return jsonResponse({ error: "Activity unavailable" }, { status: 503 });
        }
      };
      return loopback ? load() : getCachedResponse(request, ctx, load);
    }

    if (requestUrl.pathname === "/api/contributions") {
      if (request.method !== "GET") {
        return methodNotAllowed("GET");
      }
      // Both views share this snapshot; a daily key prevents yesterday's cache crossing midnight.
      const day = new Date().toISOString().slice(0, 10);
      return getContributionsResponse(new Request(`${requestUrl.origin}/api/contributions?snapshot=3&day=${day}`), ctx);
    }

    if (requestUrl.pathname === "/api" || requestUrl.pathname.startsWith("/api/")) {
      return jsonResponse({ error: "Not found" }, { status: 404 });
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller, env) {
    const [activity, leetcode] = await Promise.allSettled([refreshActivity(env), refreshLeetCode(env)]);
    if (activity.status === "rejected") console.warn("Activity refresh failed:", activity.reason);
    if (leetcode.status === "rejected") console.warn("LeetCode activity refresh failed:", leetcode.reason);
    for (const [source, result] of Object.entries(activity.value ?? {})) {
      if (result.status === "failed") console.warn(`${source} activity refresh failed: ${result.error}`);
    }
  },
};
