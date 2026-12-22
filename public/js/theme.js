const storedThemeKey = "portfolio-theme-override";
const storedBurgundyKey = "portfolio-burgundy";

function readPreference(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function savePreference(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // The current page still uses its in-memory preferences.
  }
}

export const initEntryInteractions = (setColorScheme) => {
  const tapIndentationQuery = window.matchMedia("(hover: none)");
  const toggleEntry = (entry) => {
    const activeEntry = document.querySelector(".subsection-item.is-active");
    const nextEntry = entry === activeEntry ? null : entry;

    activeEntry?.classList.remove("is-active");
    activeEntry?.querySelector(".entry-theme-toggle")?.setAttribute("aria-pressed", "false");
    if (nextEntry) {
      nextEntry.classList.add("is-active");
      nextEntry.querySelector(".entry-theme-toggle")?.setAttribute("aria-pressed", "true");
    }

    setColorScheme(nextEntry?.dataset.colorScheme || null);
  };

  document.addEventListener("click", (event) => {
    // A click at the end of a drag selection should leave the palette in place.
    if (event.detail && !event.target.closest("button, a") && document.getSelection()?.isCollapsed === false) return;
    const entry = event.target.closest(".subsection-item");
    toggleEntry(entry && (tapIndentationQuery.matches || entry.dataset.colorScheme) ? entry : null);
  });
};

export const setupTheme = () => {
  const themeToggle = document.querySelector("#theme-toggle");
  const root = document.documentElement;
  const systemThemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const saved = readPreference(storedThemeKey);
  let overrideTheme = saved === "dark" || saved === "light" ? saved : null;
  let burgundyEnabled = readPreference(storedBurgundyKey) === "true";
  let nameClicks = 0;

  const setColorScheme = (colorScheme) => {
    const scheme = colorScheme || (burgundyEnabled ? "burgundy" : null);
    if (scheme) {
      root.dataset.colorScheme = scheme;
    } else {
      delete root.dataset.colorScheme;
    }
  };

  setColorScheme(null);
  document.querySelector(".logo-slot")?.addEventListener("click", () => {
    nameClicks += 1;
    if (nameClicks < 10) return;
    nameClicks = 0;
    burgundyEnabled = !burgundyEnabled;
    savePreference(storedBurgundyKey, burgundyEnabled ? "true" : null);
    setColorScheme(null);
  });

  const getSystemTheme = () => (systemThemeQuery.matches ? "dark" : "light");

  const applyTheme = (theme) => {
    root.dataset.theme = theme;
    if (!themeToggle) {
      return;
    }

    const nextTheme = theme === "dark" ? "light" : "dark";
    themeToggle.setAttribute("aria-label", `Switch to ${nextTheme} mode`);
    themeToggle.setAttribute("title", `Switch to ${nextTheme} mode`);
  };

  applyTheme(overrideTheme || getSystemTheme());
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => root.classList.add("is-theme-ready"));
  });

  if (themeToggle) {
    themeToggle.addEventListener("click", (event) => {
      event.stopPropagation();
      const currentTheme = root.dataset.theme || getSystemTheme();
      overrideTheme = currentTheme === "dark" ? "light" : "dark";
      savePreference(storedThemeKey, overrideTheme);
      applyTheme(overrideTheme);
    });
  }

  systemThemeQuery.addEventListener("change", () => {
    const systemTheme = getSystemTheme();
    if (overrideTheme && overrideTheme !== systemTheme) {
      overrideTheme = null;
      savePreference(storedThemeKey, null);
    }

    if (!overrideTheme) {
      applyTheme(systemTheme);
    }
  });

  return setColorScheme;
};
