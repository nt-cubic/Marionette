/**
 * Height growth of a streaming row: the visible half of Rune's growth motion
 * (`rune-core/src/growth.rs`, `GROWTH` spring + speed caps). A row whose text
 * is still arriving does not jump to its new layout height — its height rides
 * a spring, capped so it can never lurch, and it slows into the last few
 * points instead of snapping. Narrated: a wrapped line slides down into place
 * instead of the whole transcript hopping 21px.
 *
 * Constants are Rune's, in points per second (its caps are per-frame speeds
 * ×60):
 *
 * - `GROWTH` spring 0.32s, bounce 0 (critically damped);
 * - a growth starts at `START`, ramps toward `MAX`, and may run at `MAX_LONG`
 *   once the distance is past `LONG_DISTANCE`;
 * - near the target the ceiling is `APPROACH · distance + APPROACH_MIN`, so
 *   the final points arrive softly;
 * - a cap that drops is honoured by braking at `MAX_DECEL`, never as a
 *   velocity snap.
 *
 * Pure: scripts/verify-stream-pacer.mts drives `stepGrowth` on a manual clock.
 */

export type GrowthState = {
  /** Presented height, points. */
  height: number;
  /** Height velocity, points per second. */
  velocity: number;
};

export const GROWTH_SECONDS = 0.32;
/** Angular frequency ω = 2π / duration. */
const OMEGA = (2 * Math.PI) / GROWTH_SECONDS;
const START = 1.875 * 60;
const MAX = 11.5 * 60;
const MAX_LONG = 16 * 60;
const LONG_DISTANCE = 240;
/** Carrying motion that is not closing on the target keeps a lower ceiling. */
const CARRYING = 7.5 * 60;
const APPROACH = 14;
const APPROACH_MIN = 3;
const MAX_DECEL = 1800;
/** Substeps of the spring (Rune's 1/240 s), so a 60Hz frame is stable. */
const SUBSTEP = 1 / 240;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Whether a step still moves: not settled yet. */
export function stepGrowth(state: GrowthState, target: number, dt: number): boolean {
  let remaining = clamp(dt, 0, 0.1);
  while (remaining > 1e-6) {
    const step = Math.min(SUBSTEP, remaining);
    remaining -= step;

    const delta = target - state.height;
    if (Math.abs(delta) < 0.5 && Math.abs(state.velocity) < 20) {
      state.height = target;
      state.velocity = 0;
      return false;
    }

    // Critically damped spring toward the target, then Rune's caps on top.
    const accel = clamp(OMEGA * OMEGA * delta - 2 * OMEGA * state.velocity, -MAX_DECEL, MAX_DECEL);
    let velocity = state.velocity + accel * step;

    const closing = velocity === 0 || Math.sign(velocity) === Math.sign(delta);
    const far = Math.abs(delta);
    const farCap = far > LONG_DISTANCE ? MAX_LONG : MAX;
    // Near the target the ceiling shrinks with the distance left: the tail of
    // the motion decays instead of arriving at full speed.
    const nearCap = APPROACH * far + APPROACH_MIN;
    const cap = closing ? Math.min(farCap, Math.max(START, nearCap)) : Math.min(CARRYING, farCap);

    const clamped = clamp(velocity, -cap, cap);
    velocity =
      Math.abs(clamped) < Math.abs(velocity)
        ? // A cap that dropped is honoured by braking, never as a velocity snap.
          Math.sign(velocity) * Math.max(Math.abs(clamped), Math.abs(velocity) - MAX_DECEL * step)
        : clamped;

    state.velocity = velocity;
    state.height += velocity * step;

    // No overshoot: a moving target under braking can carry the height past it.
    if ((delta > 0 && state.height > target) || (delta < 0 && state.height < target)) {
      state.height = target;
      state.velocity = 0;
      return false;
    }
  }
  return Math.abs(target - state.height) >= 0.5 || Math.abs(state.velocity) >= 20;
}

/** A state already at rest at `height`. */
export function growthAt(height: number): GrowthState {
  return { height, velocity: 0 };
}
