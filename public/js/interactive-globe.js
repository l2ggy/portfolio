import { geoToVector, loadLand } from "./globe-land.js?v=20261222-smooth";

const TAU = Math.PI * 2;
// Normalize velocity and damping to the original motion at any refresh rate.
const BASE_FRAME_MS = 1000 / 60;
const MAX_FRAME_STEPS = 3;
const HOME_MARKER = { lat: 43.65, lon: -79.38, city: "Toronto", country: "CA" };
const VISITOR_MARKER_COLOR = "#B5744A";
const HOLD_MS = 500;
const MAX_ZOOM = 512;
const MAX_PITCH = Math.PI / 2;
const RADIUS_RATIO = 0.44;

let countries;
const markerLabel = ({ city, country }) => {
  countries ??= new Intl.DisplayNames("en", { type: "region", fallback: "none" });
  const region = /^[A-Z]{2}$/.test(country) ? countries.of(country) : null;
  return [city, region].filter(Boolean).join(", ") || "Unknown location";
};

const cityKey = (city, country) => `${country}:${city.normalize().toLowerCase()}`;

export const globeMarkers = (locations) => {
  const cities = new Map();
  for (const location of locations) {
    if (!Number.isFinite(location?.lat) || !Number.isFinite(location.lon)) continue;
    const city = location.city?.trim();
    const country = location.country?.trim().toUpperCase();
    const key = city && country ? cityKey(city, country) : location;
    const count = Number.isFinite(location.count) ? location.count : 1;
    // The API returns the most visited coordinates first. Keep those for each city.
    const marker = cities.get(key);
    if (marker) marker.count += count;
    else cities.set(key, { lat: location.lat, lon: location.lon, city, country, count });
  }

  // Toronto uses the fixed home pin, painted last so it stays visible.
  const key = cityKey(HOME_MARKER.city, HOME_MARKER.country);
  const home = { ...HOME_MARKER, count: cities.get(key)?.count ?? 0, isHome: true };
  cities.delete(key);
  return [...cities.values(), home].map(({ lat, lon, ...marker }) => ({ ...marker, vector: geoToVector(lat, lon) }));
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const fitGlobeScale = (preferred, frameSize, availableHeight, availableWidth) => Math.min(
  preferred,
  Math.max(1, availableHeight / frameSize),
  Math.max(1, availableWidth / frameSize),
);

// Move in physical pixels with half a step of overscan on either side.
// Grow in blocks during a pinch, then keep one viewport-sized buffer.
const PAN_STEP = 64;
const BUFFER_STEP = 256;
const cropAxis = (size, start, span) => {
  const length = Math.min(Math.ceil(size / BUFFER_STEP) * BUFFER_STEP, Math.round(span) + 2 * PAN_STEP);
  const origin = (Math.round(start / PAN_STEP) - 1) * PAN_STEP;
  const offset = clamp(origin, 0, Math.max(0, size - length));
  return { offset, length };
};

export const globeSurface = (cssSize, pixelRatio, viewport, rect) => {
  const left = rect ? viewport.offsetLeft - rect.left : 0;
  const top = rect ? viewport.offsetTop - rect.top : 0;
  const outside = rect && (left >= cssSize || top >= cssSize || left <= -viewport.width || top <= -viewport.height);
  // A page restored already pinched still gets a complete first paint below the fold.
  const dpr = pixelRatio * (rect && !outside ? viewport.scale : 1);
  const size = Math.max(1, Math.round(cssSize * dpr));
  if (!rect || outside) return { size, dpr, width: size, height: size, x: 0, y: 0, outside };

  const horizontal = cropAxis(size, left * dpr, viewport.width * dpr);
  const vertical = cropAxis(size, top * dpr, viewport.height * dpr);
  return {
    size, dpr,
    width: horizontal.length, height: vertical.length,
    x: horizontal.offset, y: vertical.offset,
  };
};

const createRotation = (yaw, pitch) => {
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);
  return (point, result = []) => {
    const x = point[0], y = point[1], z = point[2];
    const depth = -x * sinYaw + z * cosYaw;
    result[0] = x * cosYaw + z * sinYaw;
    result[1] = y * cosPitch - depth * sinPitch;
    result[2] = y * sinPitch + depth * cosPitch;
    return result;
  };
};

export const rotateGlobeVector = (vector, yaw, pitch) => createRotation(yaw, pitch)(vector);

// Lift a screen position onto the visible hemisphere.
const surfacePoint = (x, y, radius) => {
  const u = x / radius;
  const v = y / radius;
  return [u, v, Math.sqrt(Math.max(0, 1 - u * u - v * v))];
};

const orbitPoint = (angle, index) => {
  const tilt = (index - 1.5) * 0.63;
  return rotateGlobeVector([Math.cos(angle), Math.sin(angle), 0], index * 0.71, tilt);
};
const createMathGeometry = () => ({
  wireframe: [
    ...Array.from({ length: 5 }, (_, i) => Array.from({ length: 121 }, (_, j) => geoToVector(i * 30 - 60, j * 3))),
    ...Array.from({ length: 12 }, (_, i) => Array.from({ length: 61 }, (_, j) => geoToVector(j * 3 - 90, i * 30))),
  ],
  points: Array.from({ length: 1100 }, (_, i) => {
    const y = 1 - 2 * (i + 0.5) / 1100;
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    const radius = Math.sqrt(1 - y * y);
    return [Math.cos(angle) * radius, y, Math.sin(angle) * radius];
  }),
  orbits: Array.from({ length: 5 }, (_, i) => Array.from({ length: 181 }, (_, j) => orbitPoint(j * TAU / 180, i))),
});
const renderMathematicalGlobe = (ctx, sphere, project, mode, geometry, color, phase) => {
  const { cx, cy, radius, width, height, dpr } = sphere;
  const point = [0, 0, 0];
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(0.7, dpr * 0.65);
  if (mode === "points") {
    for (const vector of geometry.points) {
      const [x, y, z] = project(vector, point);
      const px = cx + x * radius;
      const py = cy - y * radius;
      const dot = dpr * (z < 0 ? 0.65 : 0.8 + z * 0.65);
      if (px < -dot || py < -dot || px > width + dot || py > height + dot) continue;
      ctx.globalAlpha = z < 0 ? 0.09 : 0.28 + 0.65 * z;
      ctx.beginPath();
      ctx.arc(px, py, dot, 0, TAU);
      ctx.fill();
    }
  } else {
    for (const line of geometry[mode]) {
      project(line[0], point);
      let x = cx + point[0] * radius;
      let y = cy - point[1] * radius;
      for (let i = 1; i < line.length; i += 1) {
        const prevX = x;
        const prevY = y;
        project(line[i], point);
        x = cx + point[0] * radius;
        y = cy - point[1] * radius;
        if (Math.max(x, prevX) < -dpr || Math.min(x, prevX) > width + dpr ||
            Math.max(y, prevY) < -dpr || Math.min(y, prevY) > height + dpr) continue;
        ctx.globalAlpha = point[2] < 0 ? 0.10 : 0.35 + 0.5 * point[2];
        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
    }
    if (mode === "orbits") {
      for (let i = 0; i < 5; i += 1) {
        const [x, y, z] = project(orbitPoint(phase * (0.2 + i * 0.03) + i * 1.7, i));
        ctx.globalAlpha = z < 0 ? 0.2 : 1;
        ctx.beginPath();
        ctx.arc(cx + x * radius, cy - y * radius, dpr * 2.4, 0, TAU);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;
};

const horizonAngle = (a, b) => {
  const t = a[2] / (a[2] - b[2]);
  return Math.atan2(-(a[1] + (b[1] - a[1]) * t), a[0] + (b[0] - a[0]) * t);
};

const renderLand = (ctx, { cx, cy, radius, size, width, height }, project, rings, landColor, oceanColor) => {
  // Opaque theme colors let us rasterize the detailed coast only once.
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, TAU);
  ctx.fillStyle = oceanColor;
  ctx.fill();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(radius, radius);
  ctx.beginPath();
  const left = (-cx - 1) / radius;
  const right = (width - cx + 1) / radius;
  const bottom = (cy - height - 1) / radius;
  const top = (cy + 1) / radius;
  const cropped = width < size || height < size;
  const outsideEdge = (point) => {
    if (point[2] < 0) return 0;
    if (point[0] < left) return 1;
    if (point[0] > right) return 2;
    if (point[1] < bottom) return 3;
    if (point[1] > top) return 4;
    return 0;
  };
  // Reuse the endpoints of each segment across all coastlines.
  let a = [0, 0, 0];
  let b = [0, 0, 0];
  for (const ring of rings) {
    let start = 0;
    while (start < ring.length && project(ring[start], a)[2] < 0) start += 1;
    if (start === ring.length) continue;

    ctx.moveTo(a[0], -a[1]);
    let exit;
    let edge = 0;
    for (let i = 1; i <= ring.length; i += 1) {
      project(ring[(start + i) % ring.length], b);
      // A run beyond the same edge can be replaced by a single chord.
      // Keep both endpoints so the visible polygon and its winding stay exact.
      const side = cropped ? outsideEdge(b) : 0;
      if (edge && edge !== side) ctx.lineTo(a[0], -a[1]);
      if (a[2] >= 0 && b[2] < 0) {
        exit = horizonAngle(a, b);
      } else if (a[2] < 0 && b[2] >= 0) {
        // Each coastline fits in one hemisphere. Follow the shorter horizon
        // arc between crossings, including when the angles straddle ±π.
        const entry = horizonAngle(a, b);
        ctx.arc(0, 0, 1, exit, entry, Math.sin(entry - exit) < 0);
      }
      if (b[2] >= 0 && (!side || side !== edge)) ctx.lineTo(b[0], -b[1]);
      edge = side;
      const previous = a;
      a = b;
      b = previous;
    }
  }

  // Filling implicitly closes every ring. Explicit closePath calls would
  // repeatedly recalculate bounds for the growing coastline path.
  ctx.fillStyle = landColor;
  ctx.fill("evenodd");
  ctx.restore();
};

const renderMarkers = (ctx, { cx, cy, radius, dpr, width, height, dotScale = radius }, project, markers, homeMarkerColor, hits, selected) => {
  const point = [0, 0, 0];
  const outline = Math.max(0.75, dpr * 0.55);
  const drawDot = (marker, x, y, dot) => {
    ctx.beginPath();
    ctx.arc(x, y, dot, 0, TAU);
    ctx.fillStyle = marker.isHome ? homeMarkerColor : VISITOR_MARKER_COLOR;
    ctx.fill();
    ctx.strokeStyle = marker.isHome || marker === selected ? "rgba(255, 255, 255, 0.78)" : "rgba(8, 12, 22, 0.38)";
    ctx.lineWidth = marker === selected ? 1.5 * dpr : outline;
    ctx.stroke();
  };

  for (const marker of markers) {
    const [rotatedX, rotatedY, rotatedZ] = project(marker.vector, point);
    if (rotatedZ <= 0) continue;

    const x = cx + rotatedX * radius;
    const y = cy - rotatedY * radius;
    const dot = marker.isHome
      ? Math.max(2.8, dotScale * 0.022)
      : Math.max(hits ? 3 * dpr : 1.4, dotScale * (0.012 + Math.min(marker.count, 12) * 0.0016));
    const edge = dot * (marker.isHome ? 1.8 : 1) + outline;
    if (x < -edge || y < -edge || x > width + edge || y > height + edge) continue;

    if (hits) {
      marker.x = x;
      marker.y = y;
      marker.dot = dot;
      hits.push(marker);
    }

    if (marker.isHome) {
      ctx.beginPath();
      ctx.arc(x, y, dot * 1.8, 0, TAU);
      ctx.globalAlpha = 184 / 255;
      ctx.strokeStyle = homeMarkerColor;
      ctx.lineWidth = Math.max(1, dpr * 0.9);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    if (marker !== selected) drawDot(marker, x, y, dot);
  }
  // Nearby cities overlap, so paint the inspected dot on top without reordering hit targets.
  if (selected) drawDot(selected, selected.x, selected.y, selected.dot);
};

export const setupInteractiveGlobe = () => {
  const globe = document.querySelector("#hero-globe");
  if (!globe) {
    return;
  }
  const globeFrame = globe.closest(".hero-globe-frame");
  const globeWrap = globe.closest(".hero-globe-wrap");
  const lowerLayout = globe.closest(".lower-layout");
  const lowerMain = lowerLayout?.querySelector(".lower-main");
  if (!globeFrame || !globeWrap || !lowerLayout || !lowerMain) {
    return;
  }

  const view = document.querySelector(".globe-view");
  const label = view.querySelector(".globe-label");
  const hits = [];
  let selected = null;
  let holdTimer;
  let expansion;
  let zoom = 1;
  let pinch = null;
  let renderableMarkers = globeMarkers([]);
  const canvas = globe.querySelector("canvas");
  const ctx = canvas?.getContext("2d", { alpha: true });
  if (!ctx) {
    return;
  }

  const mobileLayoutQuery = window.matchMedia("(max-width: 700px)");
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  let isAnimating = !reducedMotionQuery.matches;
  const colorTransitionProperties = ["border-top-color", "outline-color", "color", "fill", "stroke"];
  let yaw = -0.4;
  let pitch = 0.05;
  let velocity = 0.005;
  let pointerId = null;
  let previousX = 0;
  let previousY = 0;
  let lastMoveTime = 0;
  let cssSize = 0;
  let sphere = null;
  let land = null;
  let landColor;
  let oceanColor;
  let lineColor = "#d9dce1";
  let textColor = "#15191f";
  let accentColor = "#1E3765";
  let isZoomed = !mobileLayoutQuery.matches;
  let isVisible = false;
  let frameId = null;
  const viewport = window.visualViewport;
  let layoutDirty = false;
  let surfaceDirty = true;
  let paintDirty = true;
  let scaling = false;
  let pixelRatio = 0;
  let lastFrameTime = 0;
  let activeColorTransitions = 0;
  let colorsDirty = true;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let pointerMoved = false;
  const modes = ["earth", "wireframe", "points", "orbits"];
  let mode = "earth";
  let mathGeometry = null;
  let currentPhase = 0;

  const getZoomScale = (frameRect) => {
    const raw = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--globe-zoom-scale"));
    const preferred = Number.isFinite(raw) && raw > 1 ? raw : 1.85;
    const layoutRect = lowerLayout.getBoundingClientRect();
    const frameSize = frameRect.width || 1;
    const reservedHeight = mobileLayoutQuery.matches
      ? Number.parseFloat(getComputedStyle(globeFrame).marginBottom) || 0
      : 0;
    const availableHeight = layoutRect.bottom - frameRect.top - reservedHeight;
    const mainRect = lowerMain.getBoundingClientRect();
    const sideRoom = Math.max(0, Math.min(
      frameRect.left - mainRect.right,
      window.innerWidth - frameRect.right,
    ));
    const availableWidth = mobileLayoutQuery.matches
      ? layoutRect.width
      : frameSize + sideRoom * 2;
    return fitGlobeScale(
      preferred,
      frameSize,
      availableHeight,
      availableWidth,
    );
  };

  const updateColors = () => {
    // Read interpolated CSS colors so the canvas follows interrupted theme transitions.
    const styles = getComputedStyle(globe);
    landColor = styles.fill;
    oceanColor = styles.stroke;
    lineColor = styles.borderTopColor;
    textColor = styles.outlineColor;
    accentColor = styles.color;
    colorsDirty = false;
    paintDirty = true;
  };

  const updateSurface = () => {
    pixelRatio = window.devicePixelRatio || 1;
    surfaceDirty = false;
    if (view.open) {
      // Zoom the projection inside one viewport-sized buffer, never the bitmap.
      const { width = view.clientWidth, height = view.clientHeight, offsetLeft = 0, offsetTop = 0, scale = 1 } = viewport || {};
      const dpr = pixelRatio * scale;
      if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
      if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);
      canvas.style.cssText = scale > 1
        ? `left:${offsetLeft}px;top:${offsetTop}px;width:${width}px;height:${height}px`
        : "";
      sphere = {
        width: canvas.width, height: canvas.height, dpr,
        cx: (view.clientWidth / 2 - offsetLeft) * dpr,
        cy: (view.clientHeight / 2 - offsetTop) * dpr,
        size: cssSize * dpr, radius: cssSize * dpr * RADIUS_RATIO,
      };
      paintDirty = true;
      return;
    }
    const rect = viewport?.scale > 1 ? globe.getBoundingClientRect() : null;
    const next = globeSurface(rect?.width || cssSize, pixelRatio, viewport, rect);
    if (next.outside && sphere) {
      sphere.outside = true;
      return;
    }
    const { size, width, height, x, y } = next;
    if (sphere && !sphere.outside && size === sphere.size && x === sphere.x && y === sphere.y &&
        width === sphere.width && height === sphere.height && next.dpr === sphere.dpr) return;

    // Leave the hit target and layout intact. Only the pixels inside it move.
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    canvas.style.cssText = rect && !next.outside
      ? `left:${100 * x / size}%;top:${100 * y / size}%;width:${100 * width / size}%;height:${100 * height / size}%`
      : "";
    sphere = { ...next, cx: size / 2 - x, cy: size / 2 - y, radius: size * RADIUS_RATIO };
    paintDirty = true;
  };

  const draw = () => {
    paintDirty = false;
    hits.length = 0;
    yaw = ((yaw + Math.PI) % TAU + TAU) % TAU - Math.PI;
    const scene = zoom === 1 ? sphere : {
      ...sphere,
      radius: sphere.radius * zoom,
      size: sphere.size * zoom,
      dotScale: sphere.radius,
    };
    const { cx, cy, radius, dpr, width, height } = scene;
    const project = createRotation(yaw, pitch);
    ctx.clearRect(0, 0, width, height);

    if (mode !== "earth") {
      renderMathematicalGlobe(ctx, sphere, project, mode, mathGeometry, textColor, currentPhase);
      return;
    }

    if (land) {
      const expanded = view.open || (mobileLayoutQuery.matches && isZoomed);
      renderLand(ctx, scene, project, land.ringsFor(scene, project, expanded), landColor, oceanColor);
      renderMarkers(ctx, scene, project, renderableMarkers, accentColor, view.open ? hits : null, selected);
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, TAU);
      ctx.globalAlpha = 0.47;
      ctx.fillStyle = lineColor;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.globalAlpha = 0.33;
    ctx.strokeStyle = textColor;
    ctx.lineWidth = Math.max(1, dpr);
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  const sizeGlobe = (animate = false) => {
    if (view.open) {
      cssSize = Math.min(view.clientWidth, view.clientHeight * 0.96);
      scaling = false;
      surfaceDirty = true;
      layoutDirty = false;
      return;
    }
    if (!mobileLayoutQuery.matches) isZoomed = true;
    const frame = globeFrame.getBoundingClientRect();
    const scale = isZoomed ? getZoomScale(frame) : 1;
    const offset = mobileLayoutQuery.matches ? (scale - 1) * frame.width : 0;
    globeWrap.style.setProperty("--globe-zoom-offset", `${offset}px`);
    globeWrap.classList.toggle("is-zoomed", isZoomed);
    globe.style.setProperty("--globe-scale", String(scale));

    scaling = false;
    for (const transition of globeFrame.getAnimations({ subtree: true })) {
      if (animate && transition.transitionProperty === "width") scaling = true;
      if (!animate && ["width", "height", "margin-bottom"].includes(transition.transitionProperty)) {
        transition.finish();
      }
    }

    // Keep the larger surface throughout a tap-to-shrink transition.
    if (!scaling || isZoomed) cssSize = frame.width * scale;
    surfaceDirty = true;
    layoutDirty = false;
  };

  const stopAnimation = () => {
    if (frameId !== null) window.cancelAnimationFrame(frameId);
    frameId = null;
    lastFrameTime = 0;
  };

  // All changes share one frame, including pinch and drag events that
  // arrive faster than the display can paint.
  const scheduleFrame = () => {
    if (frameId === null && !document.hidden) frameId = window.requestAnimationFrame(onFrame);
  };

  const requestPaint = () => {
    paintDirty = true;
    scheduleFrame();
  };

  const onFrame = (timestamp) => {
    frameId = null;
    if (layoutDirty) sizeGlobe();
    if (!cssSize) return;
    if (surfaceDirty || pixelRatio !== (window.devicePixelRatio || 1) || (scaling && viewport?.scale > 1)) {
      updateSurface();
    }
    if (colorsDirty || activeColorTransitions) updateColors();
    const visible = isVisible && !sphere.outside;
    const moving = isAnimating && visible && zoom === 1 && !selected && (pointerId === null || mode === "orbits");
    if (moving) {
      paintDirty = true;
      const steps = lastFrameTime ? Math.min((timestamp - lastFrameTime) / BASE_FRAME_MS, MAX_FRAME_STEPS) : 0;
      currentPhase += steps * BASE_FRAME_MS / 1000;
      if (pointerId === null) {
        yaw += velocity * steps;
        velocity *= 0.986 ** steps;
        const minimumVelocity = mode === "earth" ? 0.00035 : 0.0008;
        if (Math.abs(velocity) < minimumVelocity) velocity = minimumVelocity;
      }
    }
    if (paintDirty && !sphere.outside) draw();
    lastFrameTime = moving ? timestamp : 0;
    if (visible && (moving || activeColorTransitions || scaling)) scheduleFrame();
  };

  const clearMarker = () => {
    if (!selected) return;
    selected = null;
    label.hidden = true;
    requestPaint();
  };

  const zoomAt = (target, x, y, dx = 0, dy = 0) => {
    // Reciprocal pinch steps can finish a fraction above 1×.
    const nextZoom = target < 1.000001 ? 1 : Math.min(target, MAX_ZOOM);
    if (nextZoom === zoom && !dx && !dy) return;
    expansion?.finish();
    clearMarker();
    hits.length = 0; // Ignore hover events until the new positions have painted.
    velocity = 0;
    const radius = cssSize * RADIUS_RATIO;
    x -= view.clientWidth / 2;
    y = view.clientHeight / 2 - y;
    const [u, v, w] = surfacePoint(x, y, radius * zoom);
    const [nextU, nextV, nextW] = surfacePoint(x + dx, y - dy, radius * nextZoom);

    // Undo the tilt to find the latitude under the cursor or pinch midpoint.
    // Rotate that same latitude back to the anchor on the new, centered sphere.
    const cos = Math.cos(pitch);
    const sin = Math.sin(pitch);
    const latitudeY = v * cos + w * sin;
    const depth = w * cos - v * sin;
    const depthSquared = u * u + depth * depth - nextU * nextU;
    // Keep the orientation if the anchor falls outside the globe or its latitude.
    if (w > 0 && nextW > 0 && depthSquared > 0) {
      const nextDepth = (depth < 0 ? -1 : 1) * Math.sqrt(depthSquared);
      yaw += Math.atan2(nextU, nextDepth) - Math.atan2(u, depth);
      pitch = clamp(Math.atan2(latitudeY, nextDepth) - Math.atan2(nextV, nextW), -MAX_PITCH, MAX_PITCH);
    }
    zoom = nextZoom;
    requestPaint();
  };

  const movePinch = (event) => {
    const x = (previousX + pinch.x) / 2;
    const y = (previousY + pinch.y) / 2;
    const distance = Math.max(1, Math.hypot(previousX - pinch.x, previousY - pinch.y));
    if (event.pointerId === pointerId) {
      previousX = event.clientX;
      previousY = event.clientY;
    } else {
      pinch.x = event.clientX;
      pinch.y = event.clientY;
    }
    const nextDistance = Math.hypot(previousX - pinch.x, previousY - pinch.y);
    zoomAt(zoom * nextDistance / distance, x, y, (previousX + pinch.x) / 2 - x, (previousY + pinch.y) / 2 - y);
  };

  const showMarker = (marker, rect, scale, touch) => {
    selected = marker;
    velocity = 0;
    label.textContent = markerLabel(marker);
    label.hidden = false;

    const pageScale = viewport?.scale || 1;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const width = viewport?.width || view.clientWidth;
    label.style.setProperty("--label-scale", 1 / pageScale);
    const margin = (label.offsetWidth / 2 + 8) / pageScale;
    const height = label.offsetHeight / pageScale;
    const x = rect.left + marker.x * scale;
    const y = rect.top + marker.y * scale;
    const gap = marker.dot * scale * 1.8 + (touch ? 14 : 8) / pageScale;
    label.style.left = `${clamp(x, left + margin, left + width - margin)}px`;
    label.style.top = `${y - gap - height > top ? y - gap : y + gap + height}px`;
    requestPaint();
  };

  const inspectMarker = (event) => {
    if (!hits.length) return;
    expansion?.finish();
    // Match the actual canvas, including its offset and density during pinch zoom.
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width / canvas.width;
    const pageScale = viewport?.scale || 1;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const touch = event.pointerType === "touch";
    let nearest = null;
    let best = Infinity;
    for (const hit of hits) {
      const squared = (x - hit.x * scale) ** 2 + (y - hit.y * scale) ** 2;
      const radius = hit.dot * scale;
      const reach = Math.max((touch ? 22 : 9) / pageScale, radius + 4 / pageScale);
      if (squared > reach * reach) continue;
      // The blue home dot is painted over nearby cities until zoom separates them.
      if (hit.isHome && squared <= radius * radius) {
        nearest = hit;
        break;
      }
      // Compare overlapping dots by how close the pointer is to each dot's center.
      const score = squared / (radius * radius);
      if (score <= best) {
        nearest = hit;
        best = score;
      }
    }
    if (nearest === selected) return;
    if (nearest) showMarker(nearest, rect, scale, touch);
    else clearMarker();
  };

  const cancelHold = () => clearTimeout(holdTimer);

  const openView = () => {
    cancelHold();
    pointerMoved = true;
    velocity = 0;
    const start = globe.getBoundingClientRect();
    view.prepend(globe);
    view.showModal();
    // Moving the globe into the dialog can release the original pointer capture.
    if (pointerId !== null) globe.setPointerCapture(pointerId);
    sizeGlobe();
    selectMode("earth");
    if (isAnimating && !(viewport?.scale > 1)) {
      const x = start.left + start.width / 2 - view.clientWidth / 2;
      const y = start.top + start.height / 2 - view.clientHeight / 2;
      const transform = `translate(${x}px, ${y}px) scale(${start.width / cssSize})`;
      // Keep the dialog's focus outline outside the viewport throughout the animation.
      expansion = canvas.animate([{ transform }, { transform: "none" }], {
        duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      });
      expansion.onfinish = () => { expansion = null; };
    }
  };

  const onPointerDown = (event) => {
    if (pointerId !== null) {
      cancelHold();
      pointerMoved = true;
      if (view.open && !pinch && event.pointerType === "touch") {
        pinch = { id: event.pointerId, x: event.clientX, y: event.clientY };
        globe.setPointerCapture(pinch.id);
        velocity = 0;
      }
      return;
    }
    if (event.button !== 0 || event.isPrimary === false) return;
    // Clear keyboard focus before the browser applies pointer focus without a ring.
    if (!view.open) globe.blur();
    pointerId = event.pointerId;
    previousX = event.clientX;
    previousY = event.clientY;
    pointerStartX = event.clientX;
    pointerStartY = event.clientY;
    lastMoveTime = event.timeStamp;
    pointerMoved = false;
    velocity = 0;
    globe.setPointerCapture(event.pointerId);
    if (view.open) clearMarker();
    else {
      document.body.classList.add("is-globe-dragging");
      // Give the finer coastline the duration of the hold to load.
      land?.preloadZoom();
      holdTimer = window.setTimeout(openView, HOLD_MS);
    }
  };

  const onPointerMove = (event) => {
    if (pinch && (event.pointerId === pointerId || event.pointerId === pinch.id)) {
      movePinch(event);
      return;
    }
    if (event.pointerId !== pointerId) {
      if (view.open && pointerId === null && event.pointerType !== "touch") inspectMarker(event);
      return;
    }
    event.preventDefault();

    const deltaX = event.clientX - previousX;
    const deltaY = event.clientY - previousY;
    if (!pointerMoved) {
      const movedX = event.clientX - pointerStartX;
      const movedY = event.clientY - pointerStartY;
      pointerMoved = (movedX * movedX) + (movedY * movedY) > 49;
      if (pointerMoved) cancelHold();
      else if (view.open) return;
    }
    previousX = event.clientX;
    previousY = event.clientY;
    hits.length = 0;
    const dragScale = view.open ? 300 / (cssSize * zoom) : event.pointerType === "touch" ? 1.45 : 1;
    yaw += deltaX * 0.012 * dragScale;
    pitch = clamp(pitch + deltaY * 0.008 * dragScale, -MAX_PITCH, MAX_PITCH);
    // Smooth the release speed over time, independent of pointer sampling rate.
    const elapsed = Math.max(1, event.timeStamp - lastMoveTime || BASE_FRAME_MS);
    lastMoveTime = event.timeStamp;
    const speed = deltaX * dragScale * 0.00075 * BASE_FRAME_MS / elapsed;
    velocity += (clamp(speed, -0.04, 0.04) - velocity) * (1 - Math.exp(-elapsed / 35));
    requestPaint();
  };

  const releasePointer = () => {
    cancelHold();
    const id = pointerId;
    pointerId = null;
    if (pinch && globe.hasPointerCapture(pinch.id)) globe.releasePointerCapture(pinch.id);
    pinch = null;
    document.body.classList.remove("is-globe-dragging");
    if (globe.hasPointerCapture(id)) globe.releasePointerCapture(id);
  };

  const onPointerUp = (event) => {
    if (pinch && (event.pointerId === pointerId || event.pointerId === pinch.id)) {
      if (event.pointerId === pointerId) {
        pointerId = pinch.id;
        previousX = pinch.x;
        previousY = pinch.y;
      }
      pinch = null;
      lastMoveTime = event.timeStamp;
      return;
    }
    if (event.pointerId !== pointerId) return;
    releasePointer();
    if (event.type !== "pointerup" || event.timeStamp - lastMoveTime > 80) velocity = 0;
    if (event.type === "pointerup" && !pointerMoved) {
      if (view.open) inspectMarker(event);
      else if (mobileLayoutQuery.matches) {
        isZoomed = !isZoomed;
        sizeGlobe(true);
      }
    }
    scheduleFrame();
  };

  const selectMode = (nextMode) => {
    mode = nextMode;
    if (mode !== "earth") mathGeometry ??= createMathGeometry();
    globe.setAttribute("role", view.open ? "img" : "button");
    globe.setAttribute("aria-label", view.open
      ? "Visitor locations. Arrow keys rotate. Plus and minus zoom. Zero resets zoom. Escape closes."
      : `${mode} globe. Hold or press Enter to expand. Double-click or press M to change form. Arrow keys rotate. Escape returns to Earth.`);
    if (cssSize) requestPaint();
  };
  globe.tabIndex = 0;
  selectMode("earth");

  const refreshSurface = () => {
    clearMarker();
    surfaceDirty = true;
    scheduleFrame();
  };

  loadLand(requestPaint).catch(() => null).then((map) => {
    land = map;
    updateColors();
    sizeGlobe();
    updateSurface();
    draw();

    if ("IntersectionObserver" in window) {
      new IntersectionObserver(([entry]) => {
        isVisible = entry.isIntersecting;
        if (isVisible) refreshSurface();
        else lastFrameTime = 0;
      }).observe(globe);
    } else {
      isVisible = true;
      if (isAnimating) scheduleFrame();
    }
  });

  window.addEventListener("resize", () => {
    expansion?.finish();
    clearMarker();
    layoutDirty = true;
    scheduleFrame();
  });
  if (viewport) {
    const pan = () => {
      if (isVisible && (sphere?.outside || sphere?.dpr > pixelRatio)) refreshSurface();
    };
    viewport.addEventListener("resize", refreshSurface);
    viewport.addEventListener("scroll", pan);
    window.addEventListener("scroll", pan);
  }
  const watchPixelRatio = () => {
    window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener("change", () => {
      watchPixelRatio();
      refreshSurface();
    }, { once: true });
  };
  watchPixelRatio();

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (pointerId !== null) releasePointer();
      stopAnimation();
    } else refreshSurface();
  });
  reducedMotionQuery.addEventListener("change", () => {
    isAnimating = !reducedMotionQuery.matches;
    if (!isAnimating) {
      expansion?.finish();
      lastFrameTime = 0;
      if (scaling) layoutDirty = true;
    }
    scheduleFrame();
  });
  const refreshColors = () => {
    colorsDirty = true;
    scheduleFrame();
  };
  new MutationObserver(refreshColors).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-color-scheme"],
  });
  globe.addEventListener("transitionrun", (event) => {
    if (colorTransitionProperties.includes(event.propertyName)) {
      activeColorTransitions += 1;
      scheduleFrame();
    }
  });
  const finishTransition = (event) => {
    if (event.propertyName === "width" && event.type === "transitionend") {
      scaling = false;
      layoutDirty = true;
      scheduleFrame();
    }
    if (colorTransitionProperties.includes(event.propertyName)) {
      activeColorTransitions = Math.max(0, activeColorTransitions - 1);
      refreshColors();
    }
  };
  globe.addEventListener("transitionend", finishTransition);
  globe.addEventListener("transitioncancel", finishTransition);
  globe.addEventListener("focus", () => land?.preloadZoom());
  globe.addEventListener("pointerdown", onPointerDown);
  globe.addEventListener("pointermove", onPointerMove);
  globe.addEventListener("pointerup", onPointerUp);
  globe.addEventListener("pointercancel", onPointerUp);
  globe.addEventListener("lostpointercapture", onPointerUp);
  view.addEventListener("wheel", (event) => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientHeight : 1;
    const delta = event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.003);
    zoomAt(zoom * Math.exp(-delta), event.clientX, event.clientY);
  }, { passive: false });
  globe.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") clearMarker();
  });
  globe.addEventListener("contextmenu", (event) => event.preventDefault());
  globe.addEventListener("dragstart", (event) => event.preventDefault());
  globe.addEventListener("dblclick", (event) => {
    event.preventDefault();
    if (view.open) return;
    selectMode(modes[(modes.indexOf(mode) + 1) % modes.length]);
  });
  view.addEventListener("click", (event) => {
    event.stopPropagation();
    if (event.target.closest("button")) view.close();
    else if (event.target === view) clearMarker();
  });
  view.addEventListener("close", () => {
    expansion?.finish();
    if (pointerId !== null) releasePointer();
    clearMarker();
    zoom = 1;
    velocity = 0;
    globeFrame.append(globe);
    selectMode("earth");
    sizeGlobe();
    globe.focus({ preventScroll: true });
  });
  globe.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (view.open && ["+", "=", "-", "0"].includes(event.key)) {
      event.preventDefault();
      const next = event.key === "0" ? 1 : event.key === "-" ? zoom / 2 : zoom * 2;
      zoomAt(next, view.clientWidth / 2, view.clientHeight / 2);
      return;
    }
    if (!view.open && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      if (!event.repeat) openView();
      return;
    }
    if (!view.open && (event.key.toLowerCase() === "m" || event.key === "Escape")) {
      event.preventDefault();
      if (!event.repeat) selectMode(event.key === "Escape" ? "earth" : modes[(modes.indexOf(mode) + 1) % modes.length]);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    clearMarker();
    hits.length = 0;
    velocity = 0;
    if (event.key === "ArrowLeft") yaw -= 0.15 / zoom;
    if (event.key === "ArrowRight") yaw += 0.15 / zoom;
    if (event.key === "ArrowUp") pitch -= 0.12 / zoom;
    if (event.key === "ArrowDown") pitch += 0.12 / zoom;
    pitch = clamp(pitch, -MAX_PITCH, MAX_PITCH);
    requestPaint();
  });

  return (markers) => {
    clearMarker();
    renderableMarkers = globeMarkers(markers);
    if (cssSize) requestPaint();
  };
};
