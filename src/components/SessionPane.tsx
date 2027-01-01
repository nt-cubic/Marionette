import { memo, type ReactNode } from "react";
import type { PaneLeaf } from "../lib/splitWorkspace";

export const SessionPane = memo(function SessionPane({
  leaf,
  focused,
  onFocus,
  tabs,
  windowCorner,
  windowStart,
  children,
}: {
  leaf: PaneLeaf;
  focused: boolean;
  onFocus: (paneId: string) => void;
  tabs: ReactNode;
  windowCorner?: boolean;
  windowStart?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={focused ? "session-pane is-focused" : "session-pane"}
      data-pane-id={leaf.id}
      data-window-corner={windowCorner || undefined}
      data-window-start={windowStart || undefined}
      onPointerDownCapture={() => {
        if (!focused) onFocus(leaf.id);
      }}
    >
      {tabs ? <div className="session-pane__tabs">{tabs}</div> : null}
      <div className="session-pane__body">{children}</div>
    </div>
  );
});
