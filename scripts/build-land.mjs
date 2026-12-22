import { readFile, writeFile } from "node:fs/promises";
import { LAND_SCALE, longitudeScale } from "../public/js/interactive-globe.js";

const data = new URL("../public/data/", import.meta.url);
const { features } = JSON.parse(await readFile(new URL("ne_110m_land.geojson", data), "utf8"));

// Zigzag puts small signed deltas in a single printable character, from ! to }.
const encodeDelta = (delta) => {
  const value = (delta << 1) ^ (delta >> 31);
  return value < 93 ? String.fromCharCode(33 + value) : "~" + value.toString(36).padStart(3, "0");
};

const rings = features.flatMap(({ geometry }) => geometry.coordinates).map((ring) => {
  // Drop the duplicate endpoint and Antarctica's flat-map seam via the South Pole.
  const points = ring.slice(1).filter(([, lat]) => lat !== -90);
  let line = "";
  let lat = 0;
  let lon = 0;
  for (const [longitude, latitude] of points) {
    const y = Math.round(latitude * LAND_SCALE);
    const scale = longitudeScale(y / LAND_SCALE);
    const x = Math.round(longitude * scale);
    // Measure both longitudes on this latitude's grid to avoid cumulative drift.
    line += encodeDelta(y - lat) + encodeDelta(x - Math.round(lon * scale));
    lat = y;
    lon = x / scale;
  }
  return line;
});

await writeFile(new URL("land.txt", data), rings.join("\n") + "\n");
