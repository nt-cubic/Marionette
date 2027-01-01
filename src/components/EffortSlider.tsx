import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { t } from "../lib/i18n";
import type { EffortStop } from "../lib/effortScale";

type Props = {
  label: string;
  stops: EffortStop[];
  value: string | number | null;
  disabled: boolean;
  focus?: boolean;
  onCommit: (stop: EffortStop) => void;
};

export function EffortSlider({ label, stops, value, onCommit, disabled, focus }: Props) {
  const control = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);
  const keyboard = useRef<number | null>(null);
  const [preview, setPreview] = useState<number>();
  const selected = stops.findIndex(item => item.value === value);
  const index = preview ?? selected;
  const level = stops[index];
  const last = stops.length - 1;
  const locked = disabled || last < 1;
  const position = last < 1 || !level ? 0 : index / last;
  const display = level?.label ?? t("effort.unset");
  const hint = level ? t("effort.position", { name: display, at: index + 1, total: stops.length }) : display;
  const title = [hint, level?.description].filter(Boolean).join("\n");

  function cancel() {
    pointer.current = null;
    keyboard.current = null;
    setPreview(undefined);
  }

  useLayoutEffect(() => {
    if (focus) control.current?.focus({ preventScroll: true });
  }, [focus]);
  useLayoutEffect(() => {
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, []);
  useLayoutEffect(() => {
    if (locked) cancel();
  }, [locked]);

  function commit(next: number) {
    cancel();
    const stop = stops[next];
    if (!locked && stop && stop.value !== value) onCommit(stop);
  }

  function at(event: PointerEvent<HTMLDivElement>) {
    const rect = track.current!.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / Math.max(rect.width, 1);
    return Math.round(Math.max(0, Math.min(1, ratio)) * last);
  }

  // Treat key repeat as one adjustment. No backend writes until release.
  function keyDown(event: KeyboardEvent) {
    if (locked || event.nativeEvent.isComposing || event.altKey || event.metaKey ||
        event.ctrlKey || pointer.current !== null) return;
    const i = keyboard.current ?? selected;
    let next: number;
    switch (event.key) {
      case "Home": next = 0; break;
      case "End": next = last; break;
      case "ArrowRight": case "ArrowUp": next = Math.min(last, i + 1); break;
      case "ArrowLeft": case "ArrowDown": next = Math.max(0, i - 1); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    setPreview(next);
    keyboard.current = next;
  }

  return (
    <div className="effort-scale">
      <span className="effort-scale__label">{label}</span>
      <div className="effort-scale__control" ref={control} role="slider" tabIndex={locked ? -1 : 0}
        aria-label={label} aria-disabled={locked} aria-valuemin={level ? 1 : 0}
        aria-valuemax={stops.length} aria-valuenow={level ? index + 1 : 0} aria-valuetext={hint}
        title={title} data-preview={preview !== undefined} data-unset={!level}
        style={{ "--effort-position": (position * 100) + "%" } as CSSProperties}
        onBlur={cancel}
        onKeyDown={keyDown}
        onKeyUp={event => {
          if (keyboard.current === null || !/^(Arrow(Left|Right|Up|Down)|Home|End)$/.test(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          commit(keyboard.current);
        }}
        onPointerDown={event => {
          if (locked || event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          keyboard.current = null;
          pointer.current = event.pointerId;
          setPreview(at(event));
        }}
        onPointerMove={event => {
          if (pointer.current === event.pointerId) setPreview(at(event));
        }}
        onPointerUp={event => {
          if (pointer.current === event.pointerId) commit(at(event));
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}>
        <div ref={track} className="effort-scale__track" aria-hidden>
          {stops.map((stop, i) => (
            <span key={stop.value} data-filled={i <= index}
              title={[stop.label, stop.description].filter(Boolean).join("\n")} />
          ))}
          {level && <i />}
        </div>
      </div>
      <span className="effort-scale__value" title={title}>
        {/* Reserve only the width this agent needs. A new label while dragging
            cannot move the track out from under a stationary pointer. */}
        {stops.map(stop => <span key={stop.value} aria-hidden>{stop.label}</span>)}
        <span>{display}</span>
      </span>
    </div>
  );
}
