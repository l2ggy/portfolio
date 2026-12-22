export const geoToVector = (lat, lon) => {
  const latRad = (lat * Math.PI) / 180;
  const lonRad = (lon * Math.PI) / 180;
  const cosLat = Math.cos(latRad);
  return [cosLat * Math.cos(lonRad), Math.sin(latRad), -cosLat * Math.sin(lonRad)];
};

// Meridians converge at the poles. Match the latitude grid's physical spacing.
export const longitudeScale = (lat, scale) => Math.max(1, Math.round(scale * Math.cos(lat / scale * Math.PI / 180)));

// Unsigned base-128 integers, with zigzag encoding for signed coordinate deltas.
export const decodeLand = (buffer, regional = false) => {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let i = 0;
  const read = () => {
    let value = 0;
    for (let shift = 0; shift < 32 && i < bytes.length; shift += 7) {
      const byte = bytes[i++];
      value |= (byte & 127) << shift;
      if (byte < 128) return value;
    }
    throw new Error("Invalid coastline data");
  };
  const signed = () => {
    const value = read();
    return (value >>> 1) ^ -(value & 1);
  };
  const scale = read();
  const regions = Array.from({ length: read() }, (_, id) => {
    let offset = 0;
    const blocks = Array.from({ length: read() }, () => {
      const center = [signed() / 10000, signed() / 10000, signed() / 10000];
      const radius = signed() / 10000;
      const start = offset;
      offset += signed();
      return { center, radius, start, end: offset };
    });
    return { id, blocks, byteLength: offset };
  });
  const rings = [];
  const spans = [];
  while (i < bytes.length) {
    const start = regional ? read() : 0;
    const count = regional ? read() : 0;
    const length = read();
    const points = [];
    let lat = 0;
    let lon = 0;
    for (let j = 0; j < length; j++) {
      lat += signed();
      const row = longitudeScale(lat, scale);
      lon = (Math.round(lon * row) + signed()) / row;
      points.push(geoToVector(lat / scale, lon));
    }
    if (count) spans.push({ start, count, points });
    else rings.push(points);
  }
  return { rings, regions, spans };
};

// Replace stretches of a continuous coast before projecting. Tile boundaries
// never become polygon edges, even when a neighbouring file is still loading.
export const refineLand = (rings, tiles) => {
  const spans = tiles.flatMap(tile => tile.spans).sort((a, b) => a.start - b.start);
  let index = 0;
  let i = 0;
  const result = rings.map(ring => {
    const start = index;
    index += ring.length;
    if (i === spans.length || spans[i].start >= index) return ring;
    const points = [];
    let next = 0;
    while (i < spans.length && spans[i].start < index) {
      const span = spans[i++];
      const from = span.start - start;
      for (let j = next; j < from; j++) points.push(ring[j]);
      for (const point of span.points) points.push(point);
      next = from + span.count;
    }
    for (let j = next; j < ring.length; j++) points.push(ring[j]);
    return points;
  });
  for (const tile of tiles) result.push(...tile.rings);
  return result;
};

const fetchMap = async (id) => {
  const response = await fetch(`/data/earth/${id}.bin`);
  if (!response.ok) throw new Error("Unable to load coastline data");
  return new Uint8Array(await response.arrayBuffer());
};

export const loadLand = async (repaint) => {
  const world = decodeLand(await fetchMap("world"));
  const overview = { id: "zoom" };
  const load = (region) => {
    region.pending ??= fetchMap(region.id).then(bytes => {
      if (region === overview) region.data = decodeLand(bytes);
      else if (region.byteLength === bytes.length) {
        for (const block of region.blocks) block.bytes = bytes.subarray(block.start, block.end);
      } else return;
      repaint();
    }).catch(() => {}); // Keep the previous detail level if offline.
    return region.data;
  };

  let active = new Map();
  let detailed;
  const point = [];
  const ringsFor = ({ cx, cy, radius, width, height }, project, expanded = false) => {
    const zoom = expanded || radius >= 850 ? load(overview) : null;
    // Release decoded regional detail as soon as the wider view no longer needs it.
    if (!zoom || radius < Math.max(5000, 4 * Math.max(width, height))) {
      if (active.size) {
        active.clear();
        detailed = null;
      }
      return zoom?.rings ?? world.rings;
    }

    // Orthographic projection cannot enlarge a region's bounding sphere.
    const visible = [];
    const farX = Math.max(Math.abs(cx), Math.abs(width - cx)) / radius;
    const farY = Math.max(Math.abs(cy), Math.abs(height - cy)) / radius;
    const minDepth = Math.sqrt(Math.max(0, 1 - farX * farX - farY * farY));
    for (const region of zoom.regions) {
      for (const block of region.blocks) {
        const [x, y, z] = project(block.center, point);
        if (z + block.radius < minDepth) continue;
        const dx = Math.max(0, Math.abs(cx + x * radius - width / 2) - width / 2);
        const dy = Math.max(0, Math.abs(cy - y * radius - height / 2) - height / 2);
        if (dx * dx + dy * dy > (block.radius * radius) ** 2) continue;
        if (block.bytes) visible.push(block);
        else load(region);
      }
    }
    if (visible.length !== active.size || visible.some(block => !active.has(block))) {
      // Retain the compact bytes for revisits, but only keep the visible
      // coastlines expanded into 3D vectors.
      active = new Map(visible.map(block => [block, active.get(block) ?? decodeLand(block.bytes, true)]));
      detailed = active.size ? refineLand(zoom.rings, [...active.values()]) : null;
    }
    return detailed ?? zoom.rings;
  };
  return { ringsFor, preloadZoom: () => load(overview) };
};
