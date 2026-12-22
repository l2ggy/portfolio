import { splitHeroNameLetters } from "./hero-name.js";
import { setupInteractiveGlobe } from "./interactive-globe.js?v=20261222-coastlines";
import { setupDetails } from "./easter-eggs/details.js?v=20260904";
import { setupStatsEggs } from "./easter-eggs/stats.js?v=20261222-calendar";
import setupFooterRunner from "./easter-eggs/footer-runner.js?v=20261010";
import { setupStats } from "./stats.js?v=20261222";
import { initEntryInteractions, setupTheme } from "./theme.js?v=20261222";

const initMobileGlobePlacement = () => {
  const media = window.matchMedia("(max-width: 700px)");
  const lowerMain = document.querySelector(".lower-main");
  const globeColumn = document.querySelector(".globe-column");
  const contactSection = document.querySelector("#contact");
  const lowerLayout = document.querySelector(".lower-layout");
  if (!lowerMain || !globeColumn || !contactSection || !lowerLayout) {
    return;
  }

  const placeGlobe = () => {
    if (media.matches) {
      lowerMain.insertBefore(globeColumn, contactSection);
      return;
    }
    lowerLayout.appendChild(globeColumn);
  };

  placeGlobe();
  media.addEventListener("change", placeGlobe);
};

const fetchVisitStats = async (url, options) => {
  try {
    const response = await fetch(url, options);
    if (!response.ok) return null;
    const stats = await response.json();
    return Number.isFinite(stats?.totalVisits) && Array.isArray(stats.locations) ? stats : null;
  } catch {
    return null;
  }
};

const initVisitStats = async () => {
  const stats = await fetchVisitStats("/api/visit", { method: "POST", keepalive: true });
  // Older Workers only acknowledge the write. Never retry a POST that may have succeeded.
  return stats ?? fetchVisitStats("/api/visit-stats");
};

const updateVisitCount = (visitStats) => {
  const visitCount = document.querySelector("#visitor-count");
  if (visitCount && typeof visitStats?.totalVisits === "number") {
    visitCount.textContent = String(visitStats.totalVisits);
  }
};

document.addEventListener("DOMContentLoaded", () => {
  const preview = new URLSearchParams(location.search);
  const hostedComparison = document.documentElement.hasAttribute("data-activity-comparison");
  const localPreview = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const compare = hostedComparison || (localPreview && preview.get("activity") === "compare");
  const activity = compare ? preview.get("design") ?? "original" : localPreview && preview.get("activity");
  const ideaPreview = localPreview && preview.has("preview");
  const visitStatsPromise = hostedComparison ? Promise.resolve(null) : initVisitStats();
  const setColorScheme = setupTheme();

  splitHeroNameLetters();
  initEntryInteractions(setColorScheme);
  initMobileGlobePlacement();
  const setGlobeMarkers = setupInteractiveGlobe();
  setupDetails();
  const pulse = setupStatsEggs({ pulse: !activity && !ideaPreview, refreshContributions: !hostedComparison });
  if (!hostedComparison) setupStats({ onTypingActivity: pulse?.setTypingActivity });
  if (pulse) {
    fetch("/api/activity").then(async (response) => {
      if (response.ok) pulse.setAdditionalActivity(await response.json());
    }).catch(() => {});
  }
  setupFooterRunner();
  if (activity) {
    import("../previews/activity.js").then(({ setupActivityPreview }) => setupActivityPreview(activity, { compare }));
  } else if (ideaPreview) {
    import("../previews/ideas.js?v=20261010-3").then(({ default: setupPreview }) => setupPreview());
  }
  visitStatsPromise.then((visitStats) => {
    updateVisitCount(visitStats);
    if (visitStats) setGlobeMarkers?.(visitStats.locations);
  });
});
