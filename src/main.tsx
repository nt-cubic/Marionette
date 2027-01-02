import React from "react";
import { recoverWorkbench } from "./lib/workbenchRecovery";
import ReactDOM from "react-dom/client";
import { App } from "./app/App";
import { installDiagnosticCapture } from "./lib/diagnosticCapture";
import { ViewBoundary } from "./components/ViewBoundary";
import {
  chiefProbeDrive,
  chiefProbeReplay,
  chiefProbeStop,
  isTauriRuntime,
} from "./lib/api";
import { seedSceneUiRestore } from "./lib/mockScene";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/motion.css";
import "./styles/memo.css";
import "./styles/usage-panel.css";
import "./styles/rail.css";
import "./styles/v2/shelf.css";
import "./styles/v2/transcript.css";
import "./styles/v2/composer.css";
import "./styles/v2/dialogs.css";
import "./styles/cheap-text.css";
import "./styles/v2/chrome.css";
import "./styles/v2/memo.css";
import "./styles/v2/council.css";
import "./styles/v2/usage.css";
import "./styles/usage-v2/base.css";
import "./styles/usage-v2/hero.css";
import "./styles/usage-v2/where.css";
import "./styles/usage-v2/agents.css";
import "./styles/usage-v2/activity.css";
import "./styles/usage-v2/sessions.css";
import "./styles/usage-v2/motion.css";
import "./styles/seen-images/base.css";
import "./styles/seen-images/rail.css";
import "./styles/seen-images/viewer.css";
import "./styles/v2/pages.css";
import "./styles/chief.css";
import "./styles/staff-chat.css";
import "./styles/desktop.css";
import "./styles/classic.css";

installDiagnosticCapture();
seedSceneUiRestore();

// End-to-end durability scenarios (scripts/verify-durability-e2e.mjs) drive an
// isolated instance through this opt-in control channel. A production build
// defines no VITE_MARIONETTE_E2E, so the branch is dead code and the dynamic
// chunk is not emitted.
if (import.meta.env.VITE_MARIONETTE_E2E === "1") {
  void import("./e2e/harness");
}

// tauri 2.11.5 注入的 `unregisterListener` 对「条目已不存在」直接读
// `listeners[eventId].handlerId` 抛 TypeError——任何一次重复 unlisten /
// once() 竞态都以 unhandled rejection 收场（dev.log 里成串的
// `Cannot read properties of undefined (reading 'handlerId')`）。
// 上游 2.12.x 已加 `if (listener)` 守卫；升级 tauri 越过修复版后删除本垫片。
{
  const internals = (
    window as unknown as {
      __TAURI_EVENT_PLUGIN_INTERNALS__?: {
        unregisterListener?: (event: string, eventId: number) => void;
        __marionetteGuarded?: boolean;
      };
    }
  ).__TAURI_EVENT_PLUGIN_INTERNALS__;
  if (
    internals &&
    typeof internals.unregisterListener === "function" &&
    !internals.__marionetteGuarded
  ) {
    internals.__marionetteGuarded = true;
    const original = internals.unregisterListener;
    internals.unregisterListener = (event, eventId) => {
      try {
        original(event, eventId);
      } catch {
        // Entry already removed — the follow-up `plugin:event|unlisten`
        // invoke in _unlisten is a harmless no-op on the Rust side.
      }
    };
  }
}

function renderWorkbench() {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ViewBoundary area="window">
        <App />
      </ViewBoundary>
    </React.StrictMode>
  );
}

void recoverWorkbench().then(renderWorkbench, renderWorkbench);

// Chief 探针入口（M0 诊断面，非产品 UI）：devtools 里
// `await window.__chiefProbe.drive({ agentId: "codex", cwd: "...", prompt: "..." })`。
// 主窗隐藏/最小化时回合照跑，事件 tee 落 `~/.marionette/chief/sessions/`；
// 重启后 `replay(sessionId)` 回放。ChiefBroker 落地后由真正的驱动路径替换。
if (isTauriRuntime()) {
  (window as unknown as Record<string, unknown>).__chiefProbe = {
    drive: chiefProbeDrive,
    stop: chiefProbeStop,
    replay: chiefProbeReplay,
  };
}
