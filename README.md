# Portfolio (Cloudflare Workers)

A minimal personal portfolio site served by a Cloudflare Worker.

## Overview

This project combines:

- **Static frontend assets** in `public/` (HTML, CSS, JavaScript, and images).
- **A Worker backend** in `src/worker.js` for dynamic stats and visit tracking.
- **Cloudflare D1** for visitor analytics and profile snapshots.

At runtime, the Worker serves static files through the `ASSETS` binding and exposes lightweight APIs under `/api/*`.

## Architecture

### Frontend (`public/`)

- `public/index.html` applies the saved or system theme before the first paint.
- `public/js/main.js` initializes theme controls, remote stats, visit tracking, and the interactive globe.
- Hold the globe for half a second or focus it and press Enter to expand it. Scroll or pinch to zoom in on a cluster. Drag or use the arrow keys to rotate at any zoom level. Hover over or tap a dot to see its location. The + and − keys zoom and 0 resets the zoom. Press Escape or use the close button to return. A short tap on the inline globe still toggles mobile zoom.
- The globe combines visits with the same city and country into one dot. Toronto's visits share the home marker. Locations with incomplete labels stay separate.
- The globe uses [Natural Earth land](https://www.naturalearthdata.com/downloads/10m-physical-vectors/10m-land/) and [lakes](https://www.naturalearthdata.com/downloads/10m-physical-vectors/10m-lakes/) at 1:10 million scale. Run `node scripts/build-land.mjs` to regenerate `public/data/earth/` from the pinned public-domain GeoJSON. Only the small world map is needed on load. Pressing or focusing the globe starts loading finer coastlines for the enlarged view. Deep zoom loads regional detail as needed.

### Backend (`src/worker.js`)

The Worker provides these API routes:

- `POST /api/visit` — records a visit and returns the updated totals and map points in one D1 batch.
- `GET /api/visit-stats` — reads the same totals and map points without recording a visit. The page uses this fallback if the POST returns no stats.
- `GET /api/stats` — returns the saved LeetCode and Monkeytype stats, including public typing activity when available.
- `GET /api/contributions` — reads daily counts and activity levels from the public GitHub contribution calendar and caches the graph for five minutes.
- `GET /api/activity` — returns saved daily totals for LeetCode and configured Codeforces and Chess.com profiles.

All non-API requests are forwarded to static assets via `env.ASSETS.fetch(request)`.

### Data layer (D1)

- SQL schema changes live in `migrations/`.
- `visits` preserves timestamp, path, IP, and location history.
- Trigger-maintained aggregate tables store visit counts and globe markers. Each rounded coordinate uses the first complete city and country pair recorded there, falling back to partial labels when needed.

## Configuration

`wrangler.toml` configures:

- Worker entrypoint (`src/worker.js`)
- Compatibility date
- Static assets binding (`[assets]`)
- Build hook (`scripts/sync-shared-monkeytype.mjs`)
- D1 binding (`DB`)
- Public Codeforces and Chess.com handles
- Daily activity refresh at 09:00 UTC

## Local development

### Prerequisites

- Node.js 22 or newer
- Wrangler CLI
- Cloudflare account/project setup

### Run locally

```bash
npm install
npm run db:migrate:local
npm run dev
```

If this repository is used without a full npm setup, run Wrangler directly as configured in your environment.

### Easter eggs

The normal page includes five small interactions:

- Click Pulse to start Game of Life, then click again or press Escape to restore it. On touch, tap a date to inspect it or double-tap to start or stop the game.
- Click the WPM chip to race the displayed personal best; Escape or clicking outside closes it.
- Double-click the globe or focus it and press M to cycle Earth, wireframe, points, and orbits. Arrow keys rotate; Escape restores Earth.
- Hover or focus the wordmark for a brief lag animation.
- Hover, focus, or hold the maple leaf for five uninterrupted seconds to release it. A normal click still opens the webring.

All effects respect reduced motion and stop when the page is hidden. Pulse paints a bundled GitHub snapshot immediately, refreshes GitHub levels in the background, and adds public typing counts through the existing stats request. Hover over a day or use the arrow keys to see its activity.

Run `npm run preview` with Node.js 22+ to test the combined site at [localhost:8787](http://localhost:8787/). This uses a separate local database and never modifies production data.

### Activity preview

Start the loopback preview, then invoke a refresh:

```bash
npm run preview:activity
curl --fail http://127.0.0.1:8789/__scheduled
```

The preview uses a separate local D1 database. One LeetCode request per UTC day refreshes both the profile stats and the submission calendar. If LeetCode fails, the Worker serves the last successful snapshot and waits until the next day to try again.

The daily job also refreshes Monkeytype. The first successful lookup for `laggy` seeds the snapshot. When a stats request reaches D1 and the snapshot is at least 15 minutes old, the Worker returns it immediately and refreshes it in the background. A failed refresh leaves the last good profile intact.

## Database migration and deploy

Run these commands from the repository root. Apply the D1 migration before deploying the updated Worker.

1. Confirm Node.js 22+ is active and Wrangler is signed in to the Cloudflare account that owns `portfolio-visits`:

   ```bash
   node --version
   npx wrangler --version
   npx wrangler whoami
   ```

   If needed, sign in with `npx wrangler login` and rerun `whoami`.

2. Confirm the production database identity and save the Time Travel bookmark printed by the second command as a recovery point:

   ```bash
   npx wrangler d1 info portfolio-visits
   npx wrangler d1 time-travel info portfolio-visits
   ```

   The database ID must match `wrangler.toml` before continuing.

3. List the unapplied production migrations. Expect `0006_visit_location_labels.sql` and any still-pending migrations from `0002` through `0005`.

   ```bash
   npx wrangler d1 migrations list portfolio-visits --remote
   ```

   Stop if `0001_visits.sql` or any unexpected migration appears.

4. Apply the pending migrations. Confirm the prompt after checking the target database and the expected pending files:

   ```bash
   npx wrangler d1 migrations apply portfolio-visits --remote
   ```

   Wrangler creates a backup first and rolls back the failing migration if an error occurs.

5. Verify that no migrations remain and that every aggregate matches the preserved raw visits:

   ```bash
   npx wrangler d1 migrations list portfolio-visits --remote
   npx wrangler d1 execute portfolio-visits --remote --command "
   SELECT
     (SELECT total_visits FROM visit_totals WHERE id = 1) =
       (SELECT COUNT(*) FROM visits) AS totals_match,
     (SELECT unique_visitors FROM visit_totals WHERE id = 1) =
       (SELECT COUNT(DISTINCT CASE
          WHEN ip IS NOT NULL AND ip != '' THEN ip
        END) FROM visits) AS unique_match,
     (SELECT COALESCE(SUM(visit_count), 0) FROM visit_locations) =
       (SELECT COUNT(*) FROM visits
        WHERE typeof(lat) IN ('integer', 'real')
          AND typeof(lon) IN ('integer', 'real')
          AND lat BETWEEN -90 AND 90
          AND lon BETWEEN -180 AND 180) AS locations_match;
   "
   ```

   The migration list should say `No migrations to apply`, and all three verification values should be `1`.

6. Before the first Pulse release, seed the production activity tables with verified provider snapshots so existing LeetCode stats are available from the first page load. Push `master` after the checks succeed. Cloudflare publishes the commit from the connected repository.

   ```bash
   git push origin master
   ```

## Notes

- Monkeytype parsing logic is shared across Worker and frontend via `src/shared/monkeytype.js` and synced into `public/js/shared/` during build.
- Stats endpoints are resilient: frontend falls back gracefully when external APIs are unavailable.
