import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { geoToVector, longitudeScale } from "../public/js/globe-land.js";

const output = new URL("../public/data/earth/", import.meta.url);
const source = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson";
const load = async (layer) => {
  const response = await fetch(`${source}/ne_10m_${layer}.geojson`);
  if (!response.ok) throw new Error(`${layer}: ${response.status}`);
  return (await response.json()).features;
};

// Douglas–Peucker in 3D. Rotation preserves chord error and an orthographic
// projection can only shrink it. This also works at the poles and date line.
const simplify = (points, km) => {
  const keep = [];
  const visit = (i, j) => {
    const [x, y, z] = points[i];
    const dx = points[j][0] - x;
    const dy = points[j][1] - y;
    const dz = points[j][2] - z;
    const length2 = dx * dx + dy * dy + dz * dz || 1;
    let max = (km / 6371) ** 2;
    let split;
    for (let k = i + 1; k < j; k++) {
      const a = points[k][0] - x;
      const b = points[k][1] - y;
      const c = points[k][2] - z;
      const t = Math.max(0, Math.min(1, (a * dx + b * dy + c * dz) / length2));
      const error = (a - t * dx) ** 2 + (b - t * dy) ** 2 + (c - t * dz) ** 2;
      if (error > max) {
        max = error;
        split = k;
      }
    }
    if (split) {
      visit(i, split);
      visit(split, j);
    } else keep.push(i);
  };
  visit(0, points.length - 1);
  return keep.length >= 3 ? keep : [];
};

// Each file contains a scale, optional region bounds, then delta-coded rings.
// Regional records replace a run of overview vertices, or add a whole island/lake.
const encode = (scale, records, bounds = []) => {
  const bytes = [];
  const write = (n) => {
    while (n >= 128) {
      bytes.push(128 | (n & 127));
      n >>>= 7;
    }
    bytes.push(n);
  };
  const signed = (n) => write((n << 1) ^ (n >> 31));
  write(scale);
  write(bounds.length);
  for (const region of bounds) {
    write(region.length);
    for (const sphere of region) for (const n of sphere) signed(n);
  }
  for (const { points, start, count } of records) {
    if (start !== undefined) {
      write(start);
      write(count);
    }
    write(points.length);
    let lat = 0;
    let lon = 0;
    for (const [x, y] of points) {
      const next = Math.round(y * scale);
      const row = longitudeScale(next, scale);
      const east = Math.round(x * row);
      signed(next - lat);
      signed(east - Math.round(lon * row));
      lat = next;
      lon = east / row;
    }
  }
  return Uint8Array.from(bytes);
};

const base = [];
const overview = [];
const spans = [];
let offset = 0;
for (const layer of ["land", "lakes"]) {
  for (const { geometry, properties } of await load(layer)) {
    if (properties.featurecla === "Null island") continue;
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const polygon of polygons) {
      for (const ring of polygon) {
        // Remove the artificial closing edge through the South Pole.
        const coast = ring.filter(([lon, lat], i) => lat !== -90 &&
          !(Math.abs(lon) === 180 && Math.abs(ring[i - 1]?.[0]) === 180 && Math.abs(ring[i + 1]?.[0]) === 180));
        const xyz = coast.map(([lon, lat]) => geoToVector(lat, lon));
        const major = layer === "lakes" && properties.scalerank <= 1 && ring === polygon[0];
        let small = simplify(xyz, major ? 12 : 46);
        // Keep long, thin islands that collapse to a line at world scale.
        if (!small.length && layer === "land" && properties.scalerank != null && properties.scalerank <= 1) {
          small = simplify(xyz, 12);
        }
        if (small.length) base.push({ points: small.map(i => coast[i]) });
        const indices = simplify(xyz, major ? 2 : 10);
        if (indices.length) overview.push({ points: indices.map(i => coast[i]) });

        // Each span replaces consecutive overview vertices. Include both joins
        // in the bounds so a change of detail never leaves a gap at a tile edge.
        let i = 0;
        do {
          const from = indices[i] ?? 0;
          const center = xyz[from];
          let j = i;
          while (j < indices.length) {
            const [x, y, z] = xyz[indices[j]];
            if (Math.hypot(x - center[0], y - center[1], z - center[2]) > 0.05) break;
            j++;
          }
          const end = indices[j] ?? coast.length - 1;
          const vectors = xyz.slice(from, end + 1);
          if (indices.length) vectors.push(xyz[indices[i - 1] ?? indices.at(-1)]);
          spans.push({ start: offset + i, count: j - i, points: coast.slice(from, end), vectors, center });
          i = j;
        } while (i < indices.length);
        offset += indices.length;
      }
    }
  }
}

// Bisect the longest axis to balance file size even along intricate coasts.
const partition = (records, limit) => {
  const total = records.reduce((n, r) => n + r.points.length, 0);
  if (total <= limit || records.length === 1) return [records];
  const widths = [0, 1, 2].map(axis => {
    const values = records.map(r => r.center[axis]);
    return Math.max(...values) - Math.min(...values);
  });
  const axis = widths.indexOf(Math.max(...widths));
  records.sort((a, b) => a.center[axis] - b.center[axis]);
  let split = 0;
  let size = 0;
  while (size < total / 2) size += records[split++].points.length;
  split = Math.min(split, records.length - 1);
  return [...partition(records.slice(0, split), limit), ...partition(records.slice(split), limit)];
};

const sphere = (records) => {
  const points = records.flatMap(record => record.vectors);
  const center = [0, 1, 2].map(axis => Math.round(points.reduce((s, p) => s + p[axis], 0) / points.length * 10000));
  let radius = 0;
  for (const [x, y, z] of points) {
    radius = Math.max(radius, Math.hypot(x * 10000 - center[0], y * 10000 - center[1], z * 10000 - center[2]));
  }
  return [...center, Math.ceil(radius) + 2];
};

const save = (id, bytes) => {
  const path = new URL(`${id}.bin`, output);
  if (!existsSync(path) || !readFileSync(path).equals(bytes)) writeFileSync(path, bytes);
};

const bounds = [];
mkdirSync(output, { recursive: true });
for (const records of partition(spans, 12000)) {
  const id = bounds.length;
  // Pack neighbouring blocks into one request, but decode only visible blocks.
  const blocks = partition(records, 1500);
  const bytes = blocks.map(block => encode(4096, block));
  bounds.push(blocks.map((block, i) => [...sphere(block), bytes[i].length]));
  save(id, Buffer.concat(bytes));
}
save("world", encode(24, base));
save("zoom", encode(256, overview, bounds));
