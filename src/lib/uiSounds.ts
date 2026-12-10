/**
 * Interaction sounds — the mechanical "ka-ta" a finished turn lands with, a
 * tick as a message leaves, a thud on failure. Synthesized with WebAudio, no
 * assets: a filtered noise click with a short low body reads as a key switch,
 * quiet enough to sit under the app (peak well below the notification cues).
 *
 * The desktop-notify preferences own the switches: this module just asks the
 * gate (`setUiSoundGate`) whether sound is on at all, so there is one master
 * ("提示音"), one "看着窗口时也响" and one "操作音效" instead of a second set.
 *
 * WebAudio starts suspended until a gesture; the first pointer or key press
 * unlocks it, so event-driven cues (a turn ending) are audible even when the
 * gesture happened long ago.
 */

export type UiSound = "send" | "done" | "error" | "ask";

let allowed: () => boolean = () => true;

/** Wired by desktopNotify: the one place that knows the preferences. */
export function setUiSoundGate(fn: () => boolean): void {
  allowed = fn;
}

let context: AudioContext | null = null;
let noiseBuffer: AudioBuffer | null = null;

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
      .AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!context) {
    try {
      context = new Ctor({ latencyHint: "interactive" });
    } catch {
      context = null;
      return null;
    }
  }
  if (context.state === "suspended") void context.resume().catch(() => undefined);
  return context;
}

function unlock(): void {
  audio();
}
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", unlock, { capture: true, once: true });
  window.addEventListener("keydown", unlock, { capture: true, once: true });
}

function noise(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer) return noiseBuffer;
  const frames = Math.ceil(ctx.sampleRate * 0.12);
  noiseBuffer = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < frames; i += 1) data[i] = Math.random() * 2 - 1;
  return noiseBuffer;
}

type Click = {
  level: number;
  /** Band-pass centre of the noise transient, Hz. */
  freq: number;
  /** Transient length, seconds. */
  duration?: number;
  /** A short low sine under the click that gives it weight, Hz. */
  body?: number;
  bodyLevel?: number;
  bodyDuration?: number;
};

/** One key-switch click at `at` on the audio clock. */
function click(ctx: AudioContext, out: AudioNode, at: number, spec: Click): void {
  const duration = spec.duration ?? 0.01;
  const source = ctx.createBufferSource();
  source.buffer = noise(ctx);
  const band = ctx.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.value = spec.freq;
  band.Q.value = 1.4;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(spec.level, at + 0.0012);
  gain.gain.exponentialRampToValueAtTime(0.0008, at + duration);
  source.connect(band).connect(gain).connect(out);
  source.start(at);
  source.stop(at + duration + 0.02);

  if (!spec.body) return;
  const body = ctx.createOscillator();
  body.type = "sine";
  body.frequency.setValueAtTime(spec.body, at);
  body.frequency.exponentialRampToValueAtTime(spec.body * 0.82, at + (spec.bodyDuration ?? 0.03));
  const bodyGain = ctx.createGain();
  bodyGain.gain.setValueAtTime(0, at);
  bodyGain.gain.linearRampToValueAtTime(spec.bodyLevel ?? 0.22, at + 0.002);
  bodyGain.gain.exponentialRampToValueAtTime(0.0008, at + (spec.bodyDuration ?? 0.03));
  body.connect(bodyGain).connect(out);
  body.start(at);
  body.stop(at + (spec.bodyDuration ?? 0.03) + 0.02);
}

function thud(ctx: AudioContext, out: AudioNode, at: number): void {
  const body = ctx.createOscillator();
  body.type = "sine";
  body.frequency.setValueAtTime(170, at);
  body.frequency.exponentialRampToValueAtTime(82, at + 0.17);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(0.5, at + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0008, at + 0.19);
  body.connect(gain).connect(out);
  body.start(at);
  body.stop(at + 0.22);

  const source = ctx.createBufferSource();
  source.buffer = noise(ctx);
  const low = ctx.createBiquadFilter();
  low.type = "lowpass";
  low.frequency.value = 620;
  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(0, at);
  noiseGain.gain.linearRampToValueAtTime(0.22, at + 0.002);
  noiseGain.gain.exponentialRampToValueAtTime(0.0008, at + 0.05);
  source.connect(low).connect(noiseGain).connect(out);
  source.start(at);
  source.stop(at + 0.07);
}

function blip(ctx: AudioContext, out: AudioNode, at: number, freq: number): void {
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.value = freq;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(0.26, at + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0008, at + 0.06);
  osc.connect(gain).connect(out);
  osc.start(at);
  osc.stop(at + 0.08);
}

/** Play one interaction cue; a no-op while the preference says quiet. */
export function playUiSound(kind: UiSound): void {
  try {
    if (!allowed()) return;
    const ctx = audio();
    if (!ctx || ctx.state !== "running") return;
    const master = ctx.createGain();
    master.gain.value = 0.22;
    master.connect(ctx.destination);
    const at = ctx.currentTime + 0.006;

    if (kind === "send") {
      click(ctx, master, at, { level: 0.5, freq: 3400, duration: 0.008 });
    } else if (kind === "done") {
      // "ka": a brighter key head, "ta": the switch bottoming out 58ms later.
      click(ctx, master, at, { level: 0.85, freq: 4400, duration: 0.009, body: 330, bodyLevel: 0.22 });
      click(ctx, master, at + 0.058, { level: 0.7, freq: 2900, duration: 0.011, body: 236, bodyLevel: 0.26, bodyDuration: 0.034 });
    } else if (kind === "error") {
      thud(ctx, master, at);
    } else {
      blip(ctx, master, at, 690);
      blip(ctx, master, at + 0.082, 920);
    }
  } catch {
    // Audio blocked or malformed: interaction sounds are never load-bearing.
  }
}
