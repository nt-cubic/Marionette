import { useEffect, useRef, useState } from "react";
import { cancelProjectRemoval, previewProjectRemoval, type ProjectRemovalPreview } from "../lib/api";
import { useT } from "../lib/i18n";
import { isDelegatedWorkerSession } from "../lib/sessionGroups";
import type { Project, Session } from "../lib/types";
import { ConfirmDialog } from "./ConfirmDialog";

type Props = {
  project?: Project;
  name: string;
  sessions: Session[];
  onClose: () => void;
  onRemove: (id: string, ticket: number) => Promise<void>;
};

type Issue = "project.reviewUnavailable" | "project.reviewChanged" | "project.inUse";

export function ProjectRemovalDialog({ project, name, sessions, onClose, onRemove }: Props) {
  const t = useT();
  const id = project?.id;
  const root = project?.rootPath;
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<ProjectRemovalPreview | null>(null);
  const [problem, setProblem] = useState<Issue>();
  const submitted = useRef(false);
  const fixture = useRef(sessions);

  useEffect(() => {
    let live = true;
    let ticket = 0;
    let timer: ReturnType<typeof setTimeout>;
    setPreview(null);
    setProblem(undefined);
    if (!id || !root) {
      setProblem("project.reviewUnavailable");
      return;
    }
    void previewProjectRemoval(id).then(result => {
      ticket = result?.ticket ?? 0;
      if (!live) {
        cancelProjectRemoval(ticket);
        return;
      }
      // The web design preview has no disk or running Agent to inspect.
      if (!result) {
        const rows = fixture.current.filter(row => row.projectId === id);
        const top = rows.filter(row => !isDelegatedWorkerSession(row));
        setPreview({ ticket, rootPath: root, conversations: top.length, workers: rows.length - top.length,
          archived: top.filter(row => row.presentation?.state === "archived").length });
        return;
      }
      if (result.rootPath !== root) {
        cancelProjectRemoval(ticket);
        setProblem("project.reviewChanged");
        return;
      }
      setPreview(result);
      timer = setTimeout(() => {
        if (submitted.current) return;
        cancelProjectRemoval(ticket);
        setPreview(null);
        setProblem("project.reviewChanged");
      }, 290_000);
    }, cause => {
      if (live) setProblem(String(cause).includes("project_session_busy") ? "project.inUse" : "project.reviewUnavailable");
    });
    const release = () => {
      live = false;
      clearTimeout(timer);
      if (!submitted.current) cancelProjectRemoval(ticket);
    };
    window.addEventListener("pagehide", release, { once: true });
    return () => {
      window.removeEventListener("pagehide", release);
      release();
    };
  }, [id, root, attempt]);

  const running = sessions.some(row => row.projectId === id && (row.status === "running" || row.status === "starting"));
  const issue = running ? "project.inUse" : problem;
  const counts = preview && [
    preview.conversations ? t("project.reviewChats", { count: preview.conversations }) : t("project.reviewEmpty"),
    preview.archived ? t("project.reviewArchived", { count: preview.archived }) : "",
    preview.workers ? t("project.reviewWorkers", { count: preview.workers }) : "",
  ].filter(Boolean).join(" · ");
  const confirm = () => {
    if (submitted.current || !id) return;
    if (issue) {
      setAttempt(n => n + 1);
      return;
    }
    if (!preview || preview.rootPath !== root) return;
    submitted.current = true;
    onClose();
    void onRemove(id, preview.ticket).finally(() => cancelProjectRemoval(preview.ticket));
  };

  return (
    <ConfirmDialog title={t("shelf.removeProject")} itemName={name} danger={false}
      description={<span className="project-removal" role="status">
        {root && <span className="project-removal__path" dir="auto">{root}</span>}
        {issue ? <span className="project-removal__issue">{t(issue)}</span> : preview ? <>
          <span className="project-removal__counts">{counts}</span>
          <span>{t("shelf.removeProjectDesc")}</span>
        </> : <span>{t("project.reviewChecking")}</span>}
      </span>}
      confirmDisabled={!id || running || (!issue && !preview)}
      confirmLabel={issue ? t("common.retry") : t("project.removeFromList")}
      onCancel={onClose} onConfirm={confirm}
    />
  );
}
