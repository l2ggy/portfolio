import { fetchMonkeytypeProfile } from "./shared/monkeytype.js";

const PROFILE = "laggy";
const REFRESH_INTERVAL_MS = 15 * 60_000;

export async function refreshMonkeytype(env) {
  const updatedAt = new Date().toISOString();
  const stats = await fetchMonkeytypeProfile(PROFILE);
  try {
    await env.DB.prepare(`
      INSERT INTO monkeytype_snapshot (profile, snapshot_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (profile) DO UPDATE SET
        snapshot_json = excluded.snapshot_json, updated_at = excluded.updated_at
      WHERE monkeytype_snapshot.updated_at < excluded.updated_at
    `).bind(PROFILE, JSON.stringify(stats), updatedAt).run();
  } catch (error) {
    console.warn("Monkeytype snapshot write failed:", error);
  }
  return stats;
}

export async function readMonkeytype(env, username, ctx) {
  if (!env.DB || username.toLowerCase() !== PROFILE) return fetchMonkeytypeProfile(username);

  let row;
  try {
    row = await env.DB.prepare("SELECT snapshot_json, updated_at FROM monkeytype_snapshot WHERE profile = ?")
      .bind(PROFILE).first();
  } catch (error) {
    console.warn("Monkeytype snapshot read failed:", error);
    return fetchMonkeytypeProfile(PROFILE);
  }
  if (!row) return refreshMonkeytype(env);

  // Keep the displayed stats independent of upstream latency once we have a snapshot.
  if (ctx?.waitUntil && Date.now() - Date.parse(row.updated_at) >= REFRESH_INTERVAL_MS) {
    ctx.waitUntil(refreshMonkeytype(env).catch((error) => console.warn("Monkeytype refresh failed:", error)));
  }
  return JSON.parse(row.snapshot_json);
}
