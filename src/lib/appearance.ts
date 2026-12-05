import { useCallback, useEffect, useState } from "react";

export type Style = "relaxed" | "compact" | "classic";
export type Scheme = "light" | "dark" | "system";

export const STYLE_KEY = "marionette-style";
export const SCHEME_KEY = "marionette-scheme";
export const COMPACT_WHEN_MAXIMIZED_KEY = "marionette-compact-when-maximized";
export const THEME_KEY = "marionette-theme";
export const LEGACY_THEME_KEY = "agentshell-theme";

export type Appearance = { style: Style; scheme: Scheme };

export type ResolvedAttrs = {
  theme: "dim" | "white";
  style: "classic" | "soft";
  density: "compact" | null;
};

function parseStyle(raw: string | null | undefined): Style | null {
  return raw === "relaxed" || raw === "compact" || raw === "classic" ? raw : null;
}

function parseScheme(raw: string | null | undefined): Scheme | null {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : null;
}

export function migrateStored(get: (key: string) => string | null): Appearance {
  const storedStyle = parseStyle(get(STYLE_KEY));
  if (storedStyle) {
    return {
      style: storedStyle,
      scheme: parseScheme(get(SCHEME_KEY)) ?? "system",
    };
  }
  const oldTheme = get(THEME_KEY) ?? get(LEGACY_THEME_KEY);
  if (oldTheme) {
    return { style: "classic", scheme: oldTheme === "white" || oldTheme === "light" ? "light" : "dark" };
  }
  return { style: "relaxed", scheme: "system" };
}

export function resolveTheme(scheme: Scheme, systemDark: boolean): "dim" | "white" {
  if (scheme === "light") return "white";
  if (scheme === "dark") return "dim";
  return systemDark ? "dim" : "white";
}

export function resolveAttrs(args: {
  style: Style;
  scheme: Scheme;
  systemDark: boolean;
  maximized: boolean;
  compactWhenMaximized: boolean;
  detached: boolean;
}): ResolvedAttrs {
  const theme = resolveTheme(args.scheme, args.systemDark);
  const soft = args.style !== "classic";
  const density =
    soft && (args.style === "compact" || (args.maximized && args.compactWhenMaximized) || args.detached)
      ? "compact"
      : null;
  return { theme, style: soft ? "soft" : "classic", density };
}

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage may be unavailable */
  }
}

function readSystemDark(): boolean {
  try {
    return typeof window !== "undefined" && !!window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

function readDetached(): boolean {
  try {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    const session = params.get("detached");
    return Boolean(session && session.trim()) || params.get("detachedSurface") != null || params.get("detachedSurfaceDoc") != null;
  } catch {
    return false;
  }
}

export type AppearanceApi = {
  style: Style;
  scheme: Scheme;
  compactWhenMaximized: boolean;
  setStyle: (style: Style) => void;
  setScheme: (scheme: Scheme) => void;
  setCompactWhenMaximized: (value: boolean) => void;
  theme: "dim" | "white";
};

export function useAppearance(): AppearanceApi {
  const [initial] = useState(() => migrateStored(readLocal));
  const [style, setStyle] = useState<Style>(initial.style);
  const [scheme, setScheme] = useState<Scheme>(initial.scheme);
  const [compactWhenMaximized, setCompactWhenMaximized] = useState(() => readLocal(COMPACT_WHEN_MAXIMIZED_KEY) !== "0");
  const [systemDark, setSystemDark] = useState(readSystemDark);
  const [maximized, setMaximized] = useState(false);
  const [detached] = useState(readDetached);

  useEffect(() => {
    let mql: MediaQueryList | undefined;
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    try {
      mql = window.matchMedia("(prefers-color-scheme: dark)");
      mql.addEventListener("change", onChange);
    } catch {
      /* matchMedia may be unavailable */
    }
    return () => {
      try {
        mql?.removeEventListener("change", onChange);
      } catch {
        /* optional */
      }
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer: number | undefined;
    const start = async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        const update = async () => {
          try {
            const next = await win.isMaximized();
            if (!disposed) setMaximized(next);
          } catch {
            /* ignore */
          }
        };
        await update();
        const off = await win.onResized(() => {
          if (timer !== undefined) window.clearTimeout(timer);
          timer = window.setTimeout(() => {
            void update();
          }, 150);
        });
        if (disposed) off();
        else unlisten = off;
      } catch {
        /* browser preview has no window API */
      }
    };
    void start();
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      try {
        unlisten?.();
      } catch {
        /* optional */
      }
    };
  }, []);

  const resolved = resolveAttrs({ style, scheme, systemDark, maximized, compactWhenMaximized, detached });

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme", resolved.theme);
    root.setAttribute("data-style", resolved.style);
    if (resolved.density) root.setAttribute("data-density", resolved.density);
    else root.removeAttribute("data-density");
    root.style.colorScheme = resolved.theme === "white" ? "light" : "dark";
    writeLocal(STYLE_KEY, style);
    writeLocal(SCHEME_KEY, scheme);
    writeLocal(COMPACT_WHEN_MAXIMIZED_KEY, compactWhenMaximized ? "1" : "0");
    writeLocal(THEME_KEY, resolved.theme);
  }, [style, scheme, compactWhenMaximized, resolved.theme, resolved.style, resolved.density]);

  // The window is transparent; relaxed leaves its gaps empty, so the native
  // drop shadow would outline an invisible rectangle around the panels.
  const seeThrough = resolved.style === "soft" && !resolved.density;
  useEffect(() => {
    if (detached) return;
    void (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        await getCurrentWindow().setShadow(!seeThrough);
      } catch {
        /* browser preview has no window API */
      }
    })();
  }, [seeThrough, detached]);

  const setCompact = useCallback((value: boolean) => setCompactWhenMaximized(value), []);

  return {
    style,
    scheme,
    compactWhenMaximized,
    setStyle,
    setScheme,
    setCompactWhenMaximized: setCompact,
    theme: resolved.theme,
  };
}
