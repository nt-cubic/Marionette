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

export function SessionInfoRail({
  environment,
  context,
  stats,
  onOpenProject,
  onOpenChanges,
  onStopDevServer,
}: SessionInfoRailProps) {
  const t = useT();
  const [detailOpen, setDetailOpen] = useState(false);
  const preview = previewScene() === "ref";

  const env = environment === undefined ? (preview ? sessionInfoScene.environment : null) : environment;
  const ctx = context === undefined ? (preview ? sessionInfoScene.context : null) : context;
  const session = stats === undefined ? (preview ? sessionInfoScene.stats : EMPTY_STATS) : (stats ?? EMPTY_STATS);

  const hasEnv = !!env && !!env.projectName;
  const hasReading =
    !!ctx && (ctx.used != null || ctx.size != null || (ctx.categories?.length ?? 0) > 0);
  const contextPercent =
    ctx && ctx.used != null && ctx.size != null && ctx.size > 0
      ? Math.round((ctx.used / ctx.size) * 100)
      : null;
  const barTone =
    contextPercent == null ? "" : contextPercent >= 95 ? " is-full" : contextPercent >= 80 ? " is-warn" : "";
  const remainingTokens =
    ctx && ctx.used != null && ctx.size != null ? Math.max(0, ctx.size - ctx.used) : null;
  const anyEstimated = ctx?.categories?.some((category) => category.estimated) ?? false;
  const contextMeta =
    ctx && ctx.used != null && ctx.size != null
      ? `${formatContextTokens(ctx.used)} / ${formatContextTokens(ctx.size)}${
          contextPercent != null ? ` · ${contextPercent}%` : ""
        }`
      : null;

  const sessionMeta = [session.agentLabel, session.modelLabel].filter(Boolean).join(" · ");
  const decodeValue = session.decodeTps == null ? "—" : `${trimNumber(session.decodeTps)} tok/s`;
  const prefillValue = session.prefillTps == null ? "—" : `${trimNumber(session.prefillTps)}/s`;
  const firstTokenValue =
    session.firstTokenMs == null
      ? "—"
      : t("rail.info.seconds", { value: trimNumber(session.firstTokenMs / 1000) });
  const cacheHitValue = session.cacheHit == null ? "—" : `${trimNumber(session.cacheHit)}%`;
  const turnsStepsValue =
    session.turns == null && session.steps == null
      ? "—"
      : `${session.turns ?? "—"} · ${session.steps ?? "—"}`;
  const changesValue =
    session.added == null && session.removed == null
      ? "—"
      : `+${session.added ?? "—"} −${session.removed ?? "—"}`;
  const tokenDetail = session.tokenDetail ?? null;
  const detailText = tokenDetail
    ? [
        `${t("rail.info.tokenInput")} ${formatTokenDetail(tokenDetail.input)}`,
        `${t("rail.info.tokenOutput")} ${formatTokenDetail(tokenDetail.output)}`,
        `${t("rail.info.tokenRead")} ${formatTokenDetail(tokenDetail.cacheRead)}`,
        `${t("rail.info.tokenWrite")} ${formatTokenDetail(tokenDetail.cacheWrite)}`,
      ].join(" · ")
    : null;

  const projectPath = env?.path ? splitPath(env.path) : null;
  const changeMeta =
    env?.changeCount == null ? null : t("rail.info.changesCount", { count: env.changeCount });

  return (
    <>
      {hasEnv && env ? (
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
      ) : null}

      <section className="rail-sec si-sec" aria-label={t("rail.info.context")}>
        <div className="rail-sh">
          <span>{t("rail.info.context")}</span>
          {contextMeta ? <span className="rail-sh__meta">{contextMeta}</span> : null}
        </div>
        {hasReading && ctx ? (
          <>
            <div className="si-bar" aria-hidden>
              <div
                className={`si-bar__fill${barTone}`}
                style={{ width: `${Math.min(100, Math.max(0, contextPercent ?? 0))}%` }}
              />
            </div>
            {(ctx.categories ?? []).map((category, index) => (
              <CategoryRow key={category.key} category={category} index={index} total={ctx.size} />
            ))}
            {remainingTokens != null ? (
              <div className="si-cat si-cat--rest">
                <span className="si-cat__sw is-rest" aria-hidden />
                <span className="si-cat__label">{t("rail.info.remaining")}</span>
                <span className="si-cat__tok">{formatContextTokens(remainingTokens)}</span>
                <span className="si-cat__pct">{percentOf(remainingTokens, ctx.size)}</span>
              </div>
            ) : null}
            <p className="si-note">
              {t("rail.info.compactNote")}
              {anyEstimated ? ` · ${t("rail.info.estimated")}` : ""}
            </p>
          </>
        ) : (
          <p className="si-empty">{t("rail.info.noReading")}</p>
        )}
      </section>

      <section className="rail-sec si-sec" aria-label={t("rail.info.session")}>
        <div className="rail-sh">
          <span>{t("rail.info.session")}</span>
          {sessionMeta ? <span className="rail-sh__meta">{sessionMeta}</span> : null}
        </div>
        <div className="si-grid">
          <div className="si-stat">
            <span className="si-stat__label">{t("rail.info.decode")}</span>
            <span className="si-stat__value">{decodeValue}</span>
          </div>
          <div className="si-stat">
            <span className="si-stat__label">{t("rail.info.firstToken")}</span>
            <span className="si-stat__value">{firstTokenValue}</span>
          </div>
          <div className="si-stat">
            <span className="si-stat__label">{t("rail.info.prefill")}</span>
            <span className="si-stat__value">{prefillValue}</span>
          </div>
          <div className="si-stat">
            <span className="si-stat__label">{t("rail.info.cacheHit")}</span>
            <span className="si-stat__value">{cacheHitValue}</span>
          </div>
          <div className="si-stat">
            <span className="si-stat__label">{t("rail.info.turnsSteps")}</span>
            <span className="si-stat__value">{turnsStepsValue}</span>
          </div>
          <div className="si-stat">
            <span className="si-stat__label">{t("rail.info.changes")}</span>
            <span className="si-stat__value">{changesValue}</span>
          </div>
          <div className="si-detail">
            <button
              type="button"
              className="si-detail__toggle"
              aria-expanded={detailOpen}
              onClick={() => setDetailOpen((open) => !open)}
            >
              <span className="si-detail__caret" aria-hidden>
                {detailOpen ? "▾" : "▸"}
              </span>
              {t("rail.info.tokenDetail")}
            </button>
            {detailOpen && detailText ? <div className="si-detail__body">{detailText}</div> : null}
          </div>
        </div>
      </section>
    </>
  );
}
