import type { ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { previewScene } from "../../lib/mockScene";
import {
  sessionInfoScene,
  type SessionInfoDevServer,
  type SessionInfoEnvironment,
} from "../../lib/scene/sessionInfoScene";

export type SessionInfoRailProps = {
  environment?: SessionInfoEnvironment | null;
  onOpenProject?: () => void;
  onOpenChanges?: () => void;
  onStopDevServer?: (server: SessionInfoDevServer) => void;
};

function splitPath(path: string): { dir: string; base: string } {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  if (index < 0) return { dir: "", base: path };
  return { dir: path.slice(0, index + 1), base: path.slice(index + 1) };
}

function RowIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="si-ico"
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="butt"
      strokeLinejoin="miter"
      aria-hidden
    >
      {children}
    </svg>
  );
}

const ProjectIcon = () => (
  <RowIcon>
    <path d="M2 4.5h4l1.2 1.5H14v7H2z" />
  </RowIcon>
);
const BranchIcon = () => (
  <RowIcon>
    <circle cx="5" cy="3.5" r="1.4" />
    <circle cx="5" cy="12.5" r="1.4" />
    <circle cx="11.5" cy="5" r="1.4" />
    <path d="M5 4.9v6.2M6.4 5h3.7a1.4 1.4 0 0 1 1.4 1.4v0" />
  </RowIcon>
);
const WorktreeIcon = () => (
  <RowIcon>
    <path d="M2.5 8.5 8 3l5.5 5.5M4 7.5V13h8V7.5" />
  </RowIcon>
);
const PlayIcon = () => (
  <RowIcon>
    <path d="M5 3.5 12 8l-7 4.5z" />
  </RowIcon>
);

export function SessionInfoRail({
  environment,
  onOpenProject,
  onOpenChanges,
  onStopDevServer,
}: SessionInfoRailProps) {
  const t = useT();
  const preview = previewScene() === "ref";

  const env = environment === undefined ? (preview ? sessionInfoScene.environment : null) : environment;

  const hasEnv = !!env && !!env.projectName;
  const projectPath = env?.path ? splitPath(env.path) : null;
  const changeMeta = env?.changeCount == null ? null : t("rail.info.changesCount", { count: env.changeCount });

  if (!hasEnv || !env) return null;

  return (
    <section className="rail-sec si-sec" aria-label={t("rail.info.environment")}>
          <div className="rail-sh">
            <span>{t("rail.info.environment")}</span>
          </div>
          <button
            type="button"
            className="si-row si-env__project"
            title={onOpenProject ? t("rail.info.openProject") : (env.path ?? undefined)}
            onClick={onOpenProject}
          >
            <ProjectIcon />
            <span className="si-env__name">{env.projectName}</span>
            {projectPath ? (
              <span className="si-env__path">
                <span className="si-env__dir">{projectPath.dir}</span>
                <span className="si-env__base">{projectPath.base}</span>
              </span>
            ) : null}
          </button>
          {env.branch || changeMeta ? (
            <button
              type="button"
              className="si-row si-env__branch"
              title={onOpenChanges ? t("rail.info.openChanges") : undefined}
              onClick={onOpenChanges}
            >
              <BranchIcon />
              <span className="si-env__name">{env.branch ?? "—"}</span>
              {changeMeta ? <span className="si-env__meta">{changeMeta}</span> : null}
            </button>
          ) : null}
          {env.worktree ? (
            <div className="si-row si-env__worktree" title={t("rail.info.worktree", { name: env.worktree })}>
              <WorktreeIcon />
              <span className="si-env__name">{env.worktree}</span>
            </div>
          ) : null}
          {env.devServers.map((server) => (
            <div className="si-row si-env__dev" key={`${server.label}:${server.port}`}>
              <PlayIcon />
              <span className="si-dev__label">
                {server.label} · :{server.port}
              </span>
              {onStopDevServer ? (
                <button
                  type="button"
                  className="si-dev__stop"
                  title={t("rail.info.stopServer", { label: server.label })}
                  aria-label={t("rail.info.stopServer", { label: server.label })}
                  onClick={() => onStopDevServer(server)}
                >
                  ■
                </button>
              ) : null}
            </div>
          ))}
    </section>
  );
}
