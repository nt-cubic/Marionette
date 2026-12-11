/**
 * Soft-style rail icons, drawn after the design canvas (16px grid, 1.5 stroke).
 * Classic keeps lucide; call sites pick with `useSoftStyle()`.
 */
import { useSyncExternalStore, type ReactNode, type SVGProps } from "react";

const softStyleListeners = new Set<() => void>();
let softStyleObserver: MutationObserver | null = null;

function subscribe(onChange: () => void): () => void {
  softStyleListeners.add(onChange);
  if (!softStyleObserver && typeof MutationObserver !== "undefined") {
    softStyleObserver = new MutationObserver(() => {
      for (const listener of softStyleListeners) listener();
    });
    softStyleObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-style"],
    });
  }
  return () => {
    softStyleListeners.delete(onChange);
    if (softStyleListeners.size === 0 && softStyleObserver) {
      softStyleObserver.disconnect();
      softStyleObserver = null;
    }
  };
}

const readSoft = () => document.documentElement.getAttribute("data-style") === "soft";

/** True while the Soft style (relaxed or compact) is applied to <html>. */
export function useSoftStyle(): boolean {
  return useSyncExternalStore(subscribe, readSoft, () => false);
}

type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & { size?: number };

function icon(paths: ReactNode, name: string) {
  const Icon = ({ size = 15, ...rest }: IconProps) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="butt"
      strokeLinejoin="miter"
      aria-hidden
      {...rest}
    >
      {paths}
    </svg>
  );
  Icon.displayName = `Soft${name}`;
  return Icon;
}

export const SoftSearch = icon(<><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5L14 14" /></>, "Search");
export const SoftPerson = icon(<><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.8-2.4 2.7-3.5 5-3.5s4.2 1.1 5 3.5" /></>, "Person");
export const SoftPlus = icon(<path d="M8 3v10M3 8h10" />, "Plus");
export const SoftChevron = icon(<path d="M6 4l4 4-4 4" />, "Chevron");
export const SoftClose = icon(<path d="M4 4l8 8M12 4l-8 8" />, "Close");
export const SoftLibrary = icon(<path d="M2.5 2.5h3v11h-3zM6.5 2.5h3v11h-3zM10.4 3.4l2.8-.8 2.3 10.2-2.8.8z" />, "Library");
export const SoftMemo = icon(<><rect x="2.5" y="3" width="11" height="3" rx="1" /><path d="M3.5 6v7h9V6M6.5 9h3" /></>, "Memo");
export const SoftCouncil = icon(<><ellipse cx="8" cy="8.5" rx="5.5" ry="3.5" /><path d="M8 2.5v2M2.5 4.5l1.3 1.2M13.5 4.5l-1.3 1.2" /></>, "Council");
export const SoftNetwork = icon(
  <><circle cx="8" cy="3.5" r="1.8" /><circle cx="3.5" cy="12" r="1.8" /><circle cx="12.5" cy="12" r="1.8" /><path d="M8 5.3v2.7M8 8L4.6 10.6M8 8l3.4 2.6" /></>,
  "Network",
);
// A toothed gear: the canvas drew 设置 as rays around a dot, which sat next
// to the 明暗 sun in the footer and read as a second sun.
export const SoftSettings = icon(
  <>
    <circle cx="8" cy="8" r="2" />
    <path
      strokeLinejoin="round"
      d="M6.57 3.31L7 1.68h2l.43 1.63.87.36 1.46-.85 1.42 1.42-.85 1.46.36.87 1.63.43v2l-1.63.43-.36.87.85 1.46-1.42 1.42-1.46-.85-.87.36-.43 1.63H7l-.43-1.63-.87-.36-1.46.85-1.42-1.42.85-1.46-.36-.87L1.68 9V7l1.63-.43.36-.87-.85-1.46 1.42-1.42 1.46.85z"
    />
  </>,
  "Settings",
);
export const SoftSun = icon(
  <><circle cx="8" cy="8" r="2.8" /><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" /></>,
  "Sun",
);
export const SoftMoon = icon(<path d="M13 9.8A5.5 5.5 0 0 1 6.2 3a5.5 5.5 0 1 0 6.8 6.8z" />, "Moon");
export const SoftBell = icon(<path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3zM6.5 14h3" />, "Bell");
export const SoftBellOff = icon(<path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3zM6.5 14h3M2.5 2.5l11 11" />, "BellOff");
export const SoftSend = icon(<path d="M14 2.5L1.8 7.3l4.2 1.6 1.6 4.6L10 10l3 2.5z" />, "Send");

export const SoftWinMin = icon(<path d="M3 8h10" />, "WinMin");
export const SoftWinMax = icon(<rect x="3.5" y="3.5" width="9" height="9" rx="1" />, "WinMax");
export const SoftWinRestore = icon(
  <><rect x="3.5" y="5.5" width="7" height="7" rx="1" /><path d="M5.5 3.5h7v7" /></>,
  "WinRestore",
);
