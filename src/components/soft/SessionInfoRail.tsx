import { useState, type ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { previewScene } from "../../lib/mockScene";
import {
  sessionInfoScene,
  type SessionInfoCategory,
  type SessionInfoContext,
  type SessionInfoDevServer,
  type SessionInfoEnvironment,
  type SessionInfoStats,
} from "../../lib/scene/sessionInfoScene";

export type SessionInfoRailProps = {
  environment?: SessionInfoEnvironment | null;
  context?: SessionInfoContext | null;
  stats?: SessionInfoStats | null;
  onOpenProject?: () => void;
  onOpenChanges?: () => void;
  onStopDevServer?: (server: SessionInfoDevServer) => void;
};

const EMPTY_STATS: SessionInfoStats = {
  agentLabel: null,
  modelLabel: null,
  decodeTps: null,
  prefillTps: null,
  firstTokenMs: null,
  cacheHit: null,
  turns: null,
  steps: null,
  added: null,
  removed: null,
  tokenDetail: null,
};

function trimNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatContextTokens(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1_000_000) return `${trimNumber(value / 1_000_000)}M`;
  if (Math.abs(value) >= 1_000) return `${trimNumber(value / 1_000)}k`;
  return String(Math.round(value));
}

function formatTokenDetail(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1_000_000) return `${trimNumber(value / 1_000_000)}M`;
  if (Math.abs(value) >= 1_000) return `${trimNumber(value / 1_000)}K`;
  return String(Math.round(value));
}

function percentOf(part: number | null, total: number | null): string {
  if (part == null || total == null || total <= 0) return "—";
  return `${Math.round((part / total) * 100)}%`;
}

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

function CategoryRow({ category, index, total }: { category: SessionInfoCategory; index: number; total: number | null }) {
  const swatch = index < 4 ? `is-c${index}` : "is-c3";
  return (
    <div className="si-cat">
      <span className={`si-cat__sw ${swatch}`} aria-hidden />
      <span className="si-cat__label">{category.label}</span>
      <span className="si-cat__tok">{formatContextTokens(category.tokens)}</span>
      <span className="si-cat__pct">{percentOf(category.tokens, total)}</span>
    </div>
  );
}

const FOLD_KEY = "marionette-soft-info-open";

function readFoldOpen(): boolean {
  try {
    return window.localStorage.getItem(FOLD_KEY) === "1";
  } catch {
    return false;
  }
}

function contextFigures(ctx: SessionInfoContext | null) {
  const percent =
    ctx && ctx.used != null && ctx.size != null && ctx.size > 0
      ? Math.round((ctx.used / ctx.size) * 100)
      : null;
  const tone = percent == null ? "" : percent >= 95 ? " is-full" : percent >= 80 ? " is-warn" : "";
  const remaining = ctx && ctx.used != null && ctx.size != null ? Math.max(0, ctx.size - ctx.used) : null;
  const meta =
    ctx && ctx.used != null && ctx.size != null
      ? `${formatContextTokens(ctx.used)} / ${formatContextTokens(ctx.size)}${percent != null ? ` · ${percent}%` : ""}`
      : null;
  return { percent, tone, remaining, meta };
}

/**
 * 上下文 + 本会话, shared by the right rail's fold and the composer ring's
 * popover (docs/design/soft-theme/current-tab-info.md). Headers carry their
 * figures on the right; no footnotes.
 */
export function SessionInfoBlocks({
  context,
  stats,
}: {
  context: SessionInfoContext | null;
  stats: SessionInfoStats | null;
}) {
  const t = useT();
  const ctx = context;
  const session = stats ?? EMPTY_STATS;
  const hasReading = !!ctx && (ctx.used != null || ctx.size != null || (ctx.categories?.length ?? 0) > 0);
  const fig = contextFigures(ctx);

  const sessionMeta = [session.agentLabel, session.modelLabel].filter(Boolean).join(" · ");
  const firstToken =
    session.firstTokenMs == null ? "—" : t("rail.info.seconds", { value: trimNumber(session.firstTokenMs / 1000) });
  const detail = session.tokenDetail ?? null;
  const cells: [string, string][] = [
    [t("rail.info.decode"), session.decodeTps == null ? "—" : `${trimNumber(session.decodeTps)} tok/s`],
    [t("rail.info.firstToken"), firstToken],
    [t("rail.info.prefill"), session.prefillTps == null ? "—" : `${trimNumber(session.prefillTps)}/s`],
    [t("rail.info.cacheHit"), session.cacheHit == null ? "—" : `${trimNumber(session.cacheHit)}%`],
    [
      t("rail.info.turnsSteps"),
      session.turns == null && session.steps == null ? "—" : `${session.turns ?? "—"} · ${session.steps ?? "—"}`,
    ],
    [
      t("rail.info.changes"),
      session.added == null && session.removed == null ? "—" : `+${session.added ?? "—"} −${session.removed ?? "—"}`,
    ],
    [t("rail.info.tokenInput"), formatTokenDetail(detail?.input ?? null)],
    [t("rail.info.tokenOutput"), formatTokenDetail(detail?.output ?? null)],
    [t("rail.info.tokenRead"), formatTokenDetail(detail?.cacheRead ?? null)],
    [t("rail.info.tokenWrite"), formatTokenDetail(detail?.cacheWrite ?? null)],
  ];

  return (
    <>
      <div className="si-block" role="group" aria-label={t("rail.info.context")}>
        <div className="si-head">
          <span>{t("rail.info.context")}</span>
          {fig.meta ? <span className="si-head__meta">{fig.meta}</span> : null}
        </div>
        {hasReading && ctx ? (
          <>
            <div className="si-bar" aria-hidden>
              <div
                className={`si-bar__fill${fig.tone}`}
                style={{ width: `${Math.min(100, Math.max(0, fig.percent ?? 0))}%` }}
              />
            </div>
            {(ctx.categories ?? []).map((category, index) => (
              <CategoryRow key={category.key} category={category} index={index} total={ctx.size} />
            ))}
            {fig.remaining != null && (ctx.categories?.length ?? 0) > 0 ? (
              <div className="si-cat si-cat--rest">
                <span className="si-cat__sw is-rest" aria-hidden />
                <span className="si-cat__label">{t("rail.info.remaining")}</span>
                <span className="si-cat__tok">{formatContextTokens(fig.remaining)}</span>
                <span className="si-cat__pct">{percentOf(fig.remaining, ctx.size)}</span>
              </div>
            ) : null}
          </>
        ) : (
          <p className="si-empty">{t("rail.info.noReading")}</p>
        )}
      </div>

      <div className="si-block" role="group" aria-label={t("rail.info.session")}>
        <div className="si-head">
          <span>{t("rail.info.session")}</span>
          {sessionMeta ? (
            <span className="si-head__meta" title={sessionMeta}>
              {sessionMeta}
            </span>
          ) : null}
        </div>
        <div className="si-grid">
          {cells.map(([label, value]) => (
            <div className="si-stat" key={label}>
              <span className="si-stat__label">{label}</span>
              <span className="si-stat__value">{value}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

export function SessionInfoRail({
  environment,
  context,
  stats,
  onOpenProject,
  onOpenChanges,
  onStopDevServer,
}: SessionInfoRailProps) {
  const t = useT();
  const [foldOpen, setFoldOpen] = useState(readFoldOpen);
  const preview = previewScene() === "ref";

  const env = environment === undefined ? (preview ? sessionInfoScene.environment : null) : environment;
  const ctx = context === undefined ? (preview ? sessionInfoScene.context : null) : context;
  const session = stats === undefined ? (preview ? sessionInfoScene.stats : EMPTY_STATS) : (stats ?? EMPTY_STATS);

  const hasEnv = !!env && !!env.projectName;
  const fig = contextFigures(ctx);
  const projectPath = env?.path ? splitPath(env.path) : null;
  const changeMeta = env?.changeCount == null ? null : t("rail.info.changesCount", { count: env.changeCount });

  const toggleFold = () => {
    setFoldOpen((open) => {
      const next = !open;
      try {
        window.localStorage.setItem(FOLD_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  return (
    <section className="rail-sec si-sec" aria-label={t("rail.info.environment")}>
      {hasEnv && env ? (
        <>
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
        </>
      ) : null}
      <button
        type="button"
        className={`si-row si-fold${foldOpen ? " is-open" : ""}`}
        aria-expanded={foldOpen}
        onClick={toggleFold}
      >
        <span className="si-ico si-fold__caret" aria-hidden>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth={1.4}>
            <path d="M3.5 2 6.5 5l-3 3" />
          </svg>
        </span>
        <span className="si-env__name">{t("rail.info.more")}</span>
        {fig.percent != null ? <span className="si-env__meta">{fig.percent}%</span> : null}
      </button>
      {foldOpen ? (
        <div className="si-fold__body">
          <SessionInfoBlocks context={ctx} stats={session} />
        </div>
      ) : null}
    </section>
  );
}
