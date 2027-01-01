import { useEffect, useRef, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import type { Scheme, Style } from "../lib/appearance";
import { useT } from "../lib/i18n";
import { useSlidingIndicator } from "../lib/useSlidingIndicator";

export const STYLE_OPTIONS: Style[] = ["relaxed", "compact", "classic"];
export const SCHEME_OPTIONS: Scheme[] = ["light", "dark", "system"];

export function styleLabel(translate: ReturnType<typeof useT>, style: Style): string {
  if (style === "relaxed") return translate("appearance.styleRelaxed");
  if (style === "compact") return translate("appearance.styleCompact");
  return translate("appearance.styleClassic");
}

export function schemeLabel(translate: ReturnType<typeof useT>, scheme: Scheme): string {
  if (scheme === "light") return translate("appearance.schemeLight");
  if (scheme === "dark") return translate("appearance.schemeDark");
  return translate("appearance.schemeSystem");
}

export function schemeIcon(scheme: Scheme) {
  if (scheme === "light") return <Sun size={12} aria-hidden />;
  if (scheme === "dark") return <Moon size={12} aria-hidden />;
  return <Monitor size={12} aria-hidden />;
}

/** `fill`: take the card's width at 16:9 (设置 → 通用) instead of the menu's fixed 62px row. */
export function StyleThumb({ variant, fill = false }: { variant: Style; fill?: boolean }) {
  const compact = variant === "compact";
  const classic = variant === "classic";
  const relaxed = variant === "relaxed";
  const gap = compact ? 1 : classic ? 2 : 4;
  const pad = compact ? 0 : classic ? 3 : 4;
  const radius = compact ? 0 : classic ? 3 : 4;
  const panelRadius = compact ? 0 : classic ? 2 : 4;
  const lineStyle = (width: string): CSSProperties => ({
    display: "block",
    height: relaxed ? 3 : 2,
    width,
    borderRadius: 1,
    background: "color-mix(in srgb, var(--text-muted) 40%, transparent)",
  });
  const painted = relaxed
    ? "radial-gradient(80% 90% at 0% 100%, color-mix(in srgb, var(--accent) 30%, transparent), transparent 70%), radial-gradient(60% 70% at 30% 85%, color-mix(in srgb, var(--text-muted) 24%, transparent), transparent 70%), var(--panel)"
    : "var(--panel)";
  const column: CSSProperties = {
    display: "flex",
    flexDirection: "column",
    gap: compact ? 2 : 3,
    padding: compact ? "4px 3px" : classic ? "5px 4px" : "6px 5px",
    boxSizing: "border-box",
    minWidth: 0,
    background: painted,
    borderRadius: panelRadius,
    boxShadow: relaxed
      ? "0 1px 2px color-mix(in srgb, var(--text-strong) 14%, transparent)"
      : "none",
  };
  const center: CSSProperties = { ...column, background: classic ? "var(--panel-muted)" : "var(--panel-raised)" };
  return (
    <span
      aria-hidden
      style={{
        display: "grid",
        gridTemplateColumns: "7% 25% minmax(0, 1fr)",
        gap,
        padding: pad,
        ...(fill ? { width: "100%", aspectRatio: "16 / 10" } : { height: 62 }),
        boxSizing: "border-box",
        borderRadius: radius,
        overflow: "hidden",
        background: classic
          ? "var(--border)"
          : "color-mix(in srgb, var(--text-strong) 10%, var(--panel))",
        boxShadow: relaxed
          ? "inset 0 0 0 1px color-mix(in srgb, var(--text-strong) 8%, transparent)"
          : "inset 0 0 0 1px var(--border)",
      }}
    >
      <span style={{ ...column, paddingInline: "18%", background: "var(--panel-soft)" }}>
        {Array.from({ length: 4 }, (_, index) => <span key={index}
          style={{ ...lineStyle("100%"), height: 4, ...(index === 0 && { background: "var(--accent)" }) }} />)}
      </span>
      <span style={column}>
        <span style={lineStyle("70%")} />
        <span style={lineStyle("55%")} />
        <span style={lineStyle("62%")} />
      </span>
      <span style={center}>
        <span style={lineStyle("46%")} />
        <span style={lineStyle("78%")} />
        <span style={lineStyle("64%")} />
        <span style={{ flex: 1 }} />
        <span
          style={{
            display: "block",
            height: compact ? 8 : 9,
            borderRadius: compact ? 0 : "0 2px 2px 0",
            borderLeft: "2px solid var(--accent)",
            background: "var(--panel-raised)",
            boxShadow: "0 1px 3px var(--shadow)",
          }}
        />
      </span>
    </span>
  );
}

export function AppearanceMenu({
  style,
  scheme,
  compactWhenMaximized,
  onStyleChange,
  onSchemeChange,
  onCompactWhenMaximizedChange,
  onClose,
}: {
  style: Style;
  scheme: Scheme;
  compactWhenMaximized: boolean;
  onStyleChange: (style: Style) => void;
  onSchemeChange: (scheme: Scheme) => void;
  onCompactWhenMaximizedChange: (value: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const segmentsRef = useRef<HTMLDivElement>(null);
  useSlidingIndicator(segmentsRef, scheme);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      if ((event.target as Element | null)?.closest?.("[data-appearance-trigger]")) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    menuRef.current?.focus();
  }, []);

  const trigger = document.querySelector<HTMLElement>("[data-appearance-trigger]");
  const rect = trigger?.getBoundingClientRect();
  const width = 320;
  const left = rect ? Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) : 16;
  const position: CSSProperties = rect
    ? rect.top > 380
      ? { left, bottom: Math.max(8, window.innerHeight - rect.top + 6) }
      : { left, top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 420)) }
    : { left: 16, bottom: 52 };
  return createPortal(
    <div
      ref={menuRef}
      className="split-beside-menu appearance-menu"
      role="dialog"
      aria-label={t("appearance.menuAria")}
      tabIndex={-1}
      style={{
        ...position,
        width,
        maxHeight: "calc(100vh - 24px)",
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        gap: 12,
        padding: 12,
      }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div style={{ display: "flex", alignItems: "baseline" }}>
        <b style={{ fontSize: 13, fontWeight: 600, color: "var(--text-strong)" }}>{t("appearance.title")}</b>
      </div>

      <div>
        <div className="appearance-menu__label" style={{ paddingBottom: 6, fontSize: 11, color: "var(--text-faint)" }}>{t("appearance.style")}</div>
        <div className="appearance-menu__styles" role="radiogroup" aria-label={t("appearance.styleAria")} style={{ display: "flex", gap: 8 }}>
          {STYLE_OPTIONS.map((option) => {
            const selected = style === option;
            const label = styleLabel(t, option);
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={label}
                className={`appearance-card${selected ? " is-selected" : ""}`}
                onClick={() => onStyleChange(option)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  padding: 6,
                  borderRadius: "var(--radius-card, 6px)",
                  background: "var(--panel-raised)",
                  boxShadow: "var(--sh-raise)",
                }}
              >
                <StyleThumb variant={option} fill />
                <span
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    minWidth: 0,
                    alignSelf: "stretch",
                    justifyContent: "flex-start",
                    padding: "0 2px 2px",
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "var(--text-strong)",
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
                  {selected && <Check size={11} aria-hidden style={{ marginLeft: "auto", flex: "none", color: "var(--text-strong)" }} />}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="appearance-menu__label" style={{ paddingBottom: 6, fontSize: 11, color: "var(--text-faint)" }}>{t("appearance.scheme")}</div>
        <div
          ref={segmentsRef}
          className="appearance-segments"
          role="radiogroup"
          aria-label={t("appearance.schemeAria")}
          style={{
            position: "relative",
            display: "flex",
            padding: 3,
            borderRadius: 999,
            background: "var(--panel-muted)",
            boxShadow: "var(--sh-sunk)",
          }}
        >
          <span className="appearance-segments__thumb" aria-hidden />
          {SCHEME_OPTIONS.map((option) => {
            const selected = scheme === option;
            return (
              <button
                key={option}
                type="button"
                role="radio"
                data-key={option}
                aria-checked={selected}
                aria-label={schemeLabel(t, option)}
                onClick={() => onSchemeChange(option)}
                style={{
                  position: "relative",
                  zIndex: 1,
                  flex: 1,
                  width: "auto",
                  minHeight: 26,
                  height: 26,
                  padding: "0 6px",
                  justifyContent: "center",
                  gap: 5,
                  borderRadius: 999,
                  background: "transparent",
                  fontSize: 11.5,
                  fontWeight: selected ? 600 : 500,
                  color: selected ? "var(--text-strong)" : "var(--text-muted)",
                }}
              >
                <span>{schemeLabel(t, option)}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="appearance-menu__toggle" style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0, minHeight: 30, borderTop: "1px solid var(--border)", paddingTop: 10 }}>
        <span style={{ fontSize: 11, color: "var(--text-muted)" }}>{t("appearance.compactWhenMaximized")}</span>
        <button
          type="button"
          role="switch"
          aria-checked={compactWhenMaximized}
          aria-label={t("appearance.compactToggleAria")}
          className={`appearance-switch${compactWhenMaximized ? " is-on" : ""}`}
          onClick={() => onCompactWhenMaximizedChange(!compactWhenMaximized)}
          style={{
            position: "relative",
            width: 30,
            height: 18,
            // The popover is a .link-menu, whose `button { min-height: 28px }`
            // otherwise stretches this track into a 30x28 blob.
            minHeight: 0,
            flexShrink: 0,
            marginLeft: "auto",
            padding: 0,
            border: 0,
            borderRadius: 999,
            background: compactWhenMaximized
              ? "var(--dark, var(--accent))"
              : "var(--panel-muted)",
            boxShadow: compactWhenMaximized ? "var(--sh-dark)" : "var(--sh-sunk)",
          }}
        >
          <span
            className="appearance-switch__knob"
            aria-hidden
            style={{
              position: "absolute",
              left: 2,
              top: 2,
              width: 14,
              height: 14,
              borderRadius: "50%",
              background: "var(--panel-raised)",
              boxShadow: "var(--sh-raise)",
              transform: compactWhenMaximized ? "translateX(12px)" : "none",
            }}
          />
        </button>
      </div>
    </div>,
    document.body,
  );
}
