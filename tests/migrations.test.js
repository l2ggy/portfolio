import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import worker from "../src/worker.js";

const migration = (name) =>
  readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

const createD1 = (db) => ({
  prepare(sql) {
    const statement = db.prepare(sql);
    let values = [];
    return {
      bind(...nextValues) {
        values = nextValues;
        return this;
      },
      all() {
        return statement.all(...values).map((row) => ({ ...row }));
      },
    };
  },
  async batch(statements) {
    return statements.map((statement) => ({ results: statement.all() }));
  },
});

test("visit aggregates seed existing rows and track future raw inserts", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration("0001_visits.sql"));
    const insertVisit = db.prepare(`
      INSERT INTO visits (visited_at, path, ip, country, region, city, lat, lon)
      VALUES (?, '/', ?, 'CA', 'Ontario', 'Toronto', ?, ?)
    `);
    insertVisit.run("2026-01-01T00:00:00.000Z", "203.0.113.1", 43.6532, -79.3832);
    insertVisit.run("2026-01-01T00:01:00.000Z", "203.0.113.1", 43.6532, -79.3832);

    db.exec(migration("0002_aggregate_visits.sql"));
    assert.deepEqual(
      { ...db.prepare("SELECT total_visits, unique_visitors FROM visit_totals").get() },
      { total_visits: 2, unique_visitors: 1 },
    );
    assert.deepEqual(
      { ...db.prepare("SELECT lat, lon, visit_count FROM visit_locations").get() },
      { lat: 43.65, lon: -79.38, visit_count: 2 },
    );

    insertVisit.run("2026-01-01T00:02:00.000Z", "203.0.113.1", 43.6533, -79.3831);
    insertVisit.run("2026-01-01T00:03:00.000Z", "203.0.113.2", 40.7128, -74.006);

    assert.deepEqual(
      { ...db.prepare("SELECT total_visits, unique_visitors FROM visit_totals").get() },
      { total_visits: 4, unique_visitors: 2 },
    );
    assert.deepEqual(
      db
        .prepare(
          "SELECT lat, lon, visit_count FROM visit_locations ORDER BY visit_count DESC, lat, lon",
        )
        .all()
        .map((row) => ({ ...row })),
      [
        { lat: 43.65, lon: -79.38, visit_count: 3 },
        { lat: 40.71, lon: -74.01, visit_count: 1 },
      ],
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM visits").get().count, 4);
  } finally {
    db.close();
  }
});

test("location labels prefer the first complete pair in each rounded cell, before and after migration", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration("0001_visits.sql"));
    db.exec(migration("0002_aggregate_visits.sql"));
    const insert = db.prepare(`
      INSERT INTO visits (visited_at, ip, lat, lon, city, country)
      VALUES ('2026-01-01', ?, ?, ?, ?, ?)
    `);
    const visit = (ip, lat, city, country) => insert.run(ip, lat, 11.582, city, country);
    visit("a", 48.137, " ", "AT");
    visit("a", 48.138, "Munich", "DE");
    visit("b", 48.139, "Another city", "DE");
    visit("c", 90.001, "Invalid", "DE");
    visit("c", 90, null, null);
    db.exec(migration("0006_visit_location_labels.sql"));

    const location = db.prepare("SELECT city, country, visit_count FROM visit_locations WHERE lat = ?");
    assert.deepEqual({ ...location.get(48.14) }, { city: "Munich", country: "DE", visit_count: 3 });
    assert.deepEqual({ ...location.get(90) }, { city: null, country: null, visit_count: 1 });
    visit("d", 48.14, null, null);
    visit("d", 48.14, "Another city", "DE");
    assert.deepEqual({ ...location.get(48.14) }, { city: "Munich", country: "DE", visit_count: 5 });
    visit("a", 48.13, "", "AT");
    visit("b", 48.13, "Munich", null);
    assert.deepEqual({ ...location.get(48.13) }, { city: "Munich", country: null, visit_count: 2 });
    visit("c", 48.13, "Munich", "DE");
    assert.deepEqual({ ...location.get(48.13) }, { city: "Munich", country: "DE", visit_count: 3 });
    assert.deepEqual({ ...db.prepare("SELECT * FROM visit_totals").get() }, {
      id: 1, total_visits: 10, unique_visitors: 4,
    });
  } finally {
    db.close();
  }
});

test("visit POST includes the new visit and matches the uncached GET without a second write", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration("0001_visits.sql"));
    db.exec(migration("0002_aggregate_visits.sql"));
    db.exec(migration("0006_visit_location_labels.sql"));
    const DB = createD1(db);
    const visitRequest = new Request("https://portfolio.example/api/visit", {
      method: "POST",
      headers: {
        "CF-Connecting-IP": "203.0.113.1",
        origin: "https://portfolio.example",
      },
    });
    Object.defineProperty(visitRequest, "cf", {
      value: { latitude: "43.6532", longitude: "-79.3832", city: "Toronto", country: "CA" },
    });

    const visitResponse = await worker.fetch(visitRequest, { DB });
    const statsResponse = await worker.fetch(
      new Request("https://portfolio.example/api/visit-stats"),
      { DB },
    );

    const stats = {
      totalVisits: 1,
      uniqueVisitors: 1,
      locations: [{ lat: 43.65, lon: -79.38, count: 1, city: "Toronto", country: "CA" }],
    };
    assert.deepEqual(await visitResponse.json(), { ok: true, ...stats });
    assert.deepEqual(await statsResponse.json(), stats);
    assert.equal(visitResponse.headers.get("cache-control"), "no-store");
    assert.equal(statsResponse.headers.get("cache-control"), "no-store");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM visits").get().count, 1);
  } finally {
    db.close();
  }
});
