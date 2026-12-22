ALTER TABLE visit_locations ADD COLUMN city TEXT;
ALTER TABLE visit_locations ADD COLUMN country TEXT;

-- Keep both fields from the same visit. Prefer a complete pair, then a
-- city, then a country, keeping the earliest visit in a tie.
WITH labels AS (
  SELECT id, ROUND(lat, 2) AS lat, ROUND(lon, 2) AS lon,
         NULLIF(TRIM(city), '') AS city, NULLIF(TRIM(country), '') AS country
  FROM visits
  WHERE typeof(lat) IN ('integer', 'real') AND lat BETWEEN -90 AND 90
    AND typeof(lon) IN ('integer', 'real') AND lon BETWEEN -180 AND 180
), ranked AS (
  SELECT *, ROW_NUMBER() OVER (
    PARTITION BY lat, lon ORDER BY city IS NOT NULL DESC, country IS NOT NULL DESC, id
  ) AS priority
  FROM labels
)
UPDATE visit_locations
SET city = ranked.city, country = ranked.country
FROM ranked
WHERE ranked.lat = visit_locations.lat AND ranked.lon = visit_locations.lon
  AND ranked.priority = 1;

DROP TRIGGER visits_aggregate_after_insert;
CREATE TRIGGER visits_aggregate_after_insert
AFTER INSERT ON visits
BEGIN
  UPDATE visit_totals
  SET total_visits = total_visits + 1
  WHERE id = 1;

  INSERT OR IGNORE INTO visit_unique_ips (ip)
  SELECT NEW.ip
  WHERE NEW.ip IS NOT NULL AND NEW.ip != '';

  UPDATE visit_totals
  SET unique_visitors = unique_visitors + changes()
  WHERE id = 1;

  INSERT INTO visit_locations (lat, lon, visit_count, city, country)
  SELECT
    ROUND(CAST(NEW.lat AS REAL), 2),
    ROUND(CAST(NEW.lon AS REAL), 2),
    1,
    NULLIF(TRIM(NEW.city), ''),
    NULLIF(TRIM(NEW.country), '')
  WHERE
    typeof(NEW.lat) IN ('integer', 'real')
    AND typeof(NEW.lon) IN ('integer', 'real')
    AND NEW.lat BETWEEN -90 AND 90
    AND NEW.lon BETWEEN -180 AND 180
  ON CONFLICT (lat, lon) DO UPDATE SET
    visit_count = visit_count + 1,
    city = CASE WHEN (excluded.city IS NOT NULL, excluded.country IS NOT NULL) > (city IS NOT NULL, country IS NOT NULL)
                THEN excluded.city ELSE city END,
    country = CASE WHEN (excluded.city IS NOT NULL, excluded.country IS NOT NULL) > (city IS NOT NULL, country IS NOT NULL)
                   THEN excluded.country ELSE country END;
END;
