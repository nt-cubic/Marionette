export const SELECTION_DRAG_THRESHOLD_PX = 3;

/** A plain click must not enter transcript selection-freeze mode. */
export function isSelectionDrag(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  thresholdPx = SELECTION_DRAG_THRESHOLD_PX,
): boolean {
  const dx = currentX - startX;
  const dy = currentY - startY;
  return dx * dx + dy * dy >= thresholdPx * thresholdPx;
}
