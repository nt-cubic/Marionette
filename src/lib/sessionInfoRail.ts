import type { SessionInfoEnvironment } from "./scene/sessionInfoScene";

/**
 * Live data for the right rail's 环境 block (docs/design/soft-theme/
 * current-tab-info.md). Same sources as the composer ring's popover; anything
 * we do not know stays null so the rail prints "—" instead of a guess.
 */

export function railEnvironment(input: {
  projectName: string | null;
  rootPath: string | null;
  isChat: boolean;
  branch: string | null;
  changeCount: number;
}): SessionInfoEnvironment | null {
  if (input.isChat || !input.rootPath) return null;
  return {
    projectName: input.projectName,
    path: input.rootPath,
    branch: input.branch,
    changeCount: input.branch ? input.changeCount : null,
    worktree: null,
    devServers: [],
  };
}
