const TAU = Math.PI * 2;
// Normalize velocity and damping to the original motion at any refresh rate.
const BASE_FRAME_MS = 1000 / 60;
const MAX_FRAME_STEPS = 3;
const HOME_MARKER = { lat: 43.65, lon: -79.38 };
const VISITOR_MARKER_COLOR = "#B5744A";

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

const geoToVector = (lat, lon) => {
  const latRad = (lat * Math.PI) / 180;
  const lonRad = (lon * Math.PI) / 180;
  const cosLat = Math.cos(latRad);
  return [cosLat * Math.cos(lonRad), Math.sin(latRad), -cosLat * Math.sin(lonRad)];
};

const createRotation = (yaw, pitch) => {
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);
  return ([x, y, z], result = []) => {
    const depth = -x * sinYaw + z * cosYaw;
    result[0] = x * cosYaw + z * sinYaw;
    result[1] = y * cosPitch - depth * sinPitch;
    result[2] = y * sinPitch + depth * cosPitch;
    return result;
  };
};

export const rotateGlobeVector = (vector, yaw, pitch) => createRotation(yaw, pitch)(vector);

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

// Meridians converge toward the poles, so fewer longitude steps preserve the same detail.
export const LAND_SCALE = 32;
export const longitudeScale = (lat) => Math.max(1, Math.round(LAND_SCALE * Math.cos(lat * Math.PI / 180)));

export const decodeLand = (text) => text.trim().split(/\r?\n/).map((line) => {
  let i = 0;
  const readDelta = () => {
    let value = line.charCodeAt(i++) - 33;
    if (value === 93) { // "~" precedes a three-digit base-36 value.
      value = Number.parseInt(line.slice(i, i + 3), 36);
      i += 3;
    }
    return (value >>> 1) ^ -(value & 1);
  };

  const ring = [];
  let lat = 0;
  let lon = 0;
  while (i < line.length) {
    lat += readDelta() / LAND_SCALE;
    const scale = longitudeScale(lat);
    lon = (Math.round(lon * scale) + readDelta()) / scale;
    ring.push(geoToVector(lat, lon));
  }
  return ring;
});

const loadLand = async () => {
  const response = await fetch("/data/land.txt");
  return response.ok ? decodeLand(await response.text()) : null;
};

const horizonAngle = (a, b) => {
  const t = a[2] / (a[2] - b[2]);
  return Math.atan2(-(a[1] + (b[1] - a[1]) * t), a[0] + (b[0] - a[0]) * t);
};

const renderLand = (ctx, { cx, cy, radius, size, width, height }, project, rings, landColor, oceanColor) => {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(radius, radius);
  ctx.beginPath();
  const left = (-cx - 1) / radius;
  const right = (width - cx + 1) / radius;
  const bottom = (cy - height - 1) / radius;
  const top = (cy + 1) / radius;
  const cropped = width < size || height < size;
  const outsideEdge = ([x, y, z]) => {
    if (z < 0) return 0;
    if (x < left) return 1;
    if (x > right) return 2;
    if (y < bottom) return 3;
    if (y > top) return 4;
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
      [a, b] = [b, a];
    }
    ctx.closePath();
  }

  ctx.fillStyle = landColor;
  ctx.fill("evenodd");
  // The same path plus a circle fills just the ocean. Add the two
  // antialiased edges so the page doesn't show through the coast.
  ctx.moveTo(1, 0);
  ctx.arc(0, 0, 1, 0, TAU);
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = oceanColor;
  ctx.fill("evenodd");
  ctx.restore();
};

const renderMarkers = (ctx, { cx, cy, radius, dpr, width, height }, project, markers, homeMarkerColor) => {
  const point = [0, 0, 0];
  for (const marker of markers) {
    const [rotatedX, rotatedY, rotatedZ] = project(marker.vector, point);
    if (rotatedZ <= 0) continue;

    const x = cx + rotatedX * radius;
    const y = cy - rotatedY * radius;
    const weight = Number.isFinite(marker.count) ? marker.count : 1;
    const dot = marker.isHome
      ? Math.max(2.8, radius * 0.022)
      : Math.max(1.4, radius * (0.012 + Math.min(weight, 12) * 0.0016));
    const outline = Math.max(0.75, dpr * 0.55);
    const edge = dot * (marker.isHome ? 1.8 : 1) + outline;
    if (x < -edge || y < -edge || x > width + edge || y > height + edge) continue;

    if (marker.isHome) {
      ctx.beginPath();
      ctx.arc(x, y, dot * 1.8, 0, TAU);
      ctx.globalAlpha = 184 / 255;
      ctx.strokeStyle = homeMarkerColor;
      ctx.lineWidth = Math.max(1, dpr * 0.9);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    ctx.beginPath();
    ctx.arc(x, y, dot, 0, TAU);
    ctx.fillStyle = marker.isHome ? homeMarkerColor : VISITOR_MARKER_COLOR;
    ctx.fill();

    ctx.strokeStyle = marker.isHome ? "rgba(255, 255, 255, 0.78)" : "rgba(8, 12, 22, 0.38)";
    ctx.lineWidth = outline;
    ctx.stroke();
  }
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

  const home = { isHome: true, vector: geoToVector(HOME_MARKER.lat, HOME_MARKER.lon) };
  let renderableMarkers = [home];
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
    const rect = viewport?.scale > 1 ? globe.getBoundingClientRect() : null;
    const next = globeSurface(rect?.width || cssSize, pixelRatio, viewport, rect);
    surfaceDirty = false;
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
    sphere = { ...next, cx: size / 2 - x, cy: size / 2 - y, radius: size * 0.44 };
    paintDirty = true;
  };

  const draw = () => {
    paintDirty = false;
    yaw = ((yaw + Math.PI) % TAU + TAU) % TAU - Math.PI;
    const { cx, cy, radius, dpr, width, height } = sphere;
    const project = createRotation(yaw, pitch);
    ctx.clearRect(0, 0, width, height);

    if (mode !== "earth") {
      renderMathematicalGlobe(ctx, sphere, project, mode, mathGeometry, textColor, currentPhase);
      return;
    }

    if (land) {
      renderLand(ctx, sphere, project, land, landColor, oceanColor);
      renderMarkers(ctx, sphere, project, renderableMarkers, accentColor);
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, TAU);
      ctx.globalAlpha = 0.47;
      ctx.fillStyle = lineColor;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.99, 0, TAU);
    ctx.globalAlpha = 0.33;
    ctx.strokeStyle = textColor;
    ctx.lineWidth = Math.max(1, dpr);
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  const sizeGlobe = (animate = false) => {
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

  // All changes share one frame, including pinch, pan and drag events that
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
    const moving = isAnimating && visible && (pointerId === null || mode === "orbits");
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

  const onPointerDown = (event) => {
    if (pointerId !== null) {
      pointerMoved = true;
      return;
    }
    if (event.button !== 0 || event.isPrimary === false) return;
    // Clear keyboard focus before the browser applies pointer focus without a ring.
    globe.blur();
    pointerId = event.pointerId;
    previousX = event.clientX;
    previousY = event.clientY;
    pointerStartX = event.clientX;
    pointerStartY = event.clientY;
    pointerMoved = false;
    velocity = 0;
    document.body.classList.add("is-globe-dragging");
    globe.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event) => {
    if (event.pointerId !== pointerId) {
      return;
    }
    event.preventDefault();

    const deltaX = event.clientX - previousX;
    const deltaY = event.clientY - previousY;
    if (!pointerMoved) {
      const movedX = event.clientX - pointerStartX;
      const movedY = event.clientY - pointerStartY;
      pointerMoved = (movedX * movedX) + (movedY * movedY) > 49;
    }
    previousX = event.clientX;
    previousY = event.clientY;
    const dragScale = event.pointerType === "touch" ? 1.45 : 1;
    yaw += deltaX * 0.012 * dragScale;
    pitch = clamp(pitch + deltaY * 0.008 * dragScale, -1.3, 1.3);
    velocity = deltaX * 0.00075 * dragScale;
    requestPaint();
  };

  const onPointerUp = (event) => {
    if (event.pointerId !== pointerId) {
      return;
    }
    pointerId = null;
    if (event.type !== "pointerup") velocity = 0;
    document.body.classList.remove("is-globe-dragging");
    if (globe.hasPointerCapture(event.pointerId)) globe.releasePointerCapture(event.pointerId);
    if (event.type === "pointerup" && !pointerMoved && mobileLayoutQuery.matches) {
      isZoomed = !isZoomed;
      sizeGlobe(true);
    }
    scheduleFrame();
  };

  const selectMode = (nextMode) => {
    mode = nextMode;
    if (mode !== "earth") mathGeometry ??= createMathGeometry();
    globe.setAttribute("aria-label", `${mode} globe. Double-click or press M to change form; arrow keys rotate; Escape returns to Earth.`);
    if (cssSize) requestPaint();
  };
  globe.tabIndex = 0;
  selectMode("earth");

  const refreshSurface = () => {
    surfaceDirty = true;
    scheduleFrame();
  };

  loadLand().catch(() => null).then((rings) => {
    land = rings;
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
    if (document.hidden) stopAnimation();
    else refreshSurface();
  });
  reducedMotionQuery.addEventListener("change", () => {
    isAnimating = !reducedMotionQuery.matches;
    if (!isAnimating) {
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
  globe.addEventListener("pointerdown", onPointerDown);
  globe.addEventListener("pointermove", onPointerMove);
  globe.addEventListener("pointerup", onPointerUp);
  globe.addEventListener("pointercancel", onPointerUp);
  globe.addEventListener("lostpointercapture", onPointerUp);
  globe.addEventListener("dragstart", (event) => event.preventDefault());
  globe.addEventListener("dblclick", (event) => {
    event.preventDefault();
    selectMode(modes[(modes.indexOf(mode) + 1) % modes.length]);
  });
  globe.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key.toLowerCase() === "m" || event.key === "Escape") {
      event.preventDefault();
      if (!event.repeat) selectMode(event.key === "Escape" ? "earth" : modes[(modes.indexOf(mode) + 1) % modes.length]);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    velocity = 0;
    if (event.key === "ArrowLeft") yaw -= 0.15;
    if (event.key === "ArrowRight") yaw += 0.15;
    if (event.key === "ArrowUp") pitch -= 0.12;
    if (event.key === "ArrowDown") pitch += 0.12;
    pitch = clamp(pitch, -1.3, 1.3);
    requestPaint();
  });

  return (markers) => {
    renderableMarkers = markers
      .filter((marker) => Number.isFinite(marker?.lat) && Number.isFinite(marker?.lon))
      .map(({ lat, lon, count }) => ({ vector: geoToVector(lat, lon), count }));
    renderableMarkers.push(home);
    if (cssSize) requestPaint();
  };
};
