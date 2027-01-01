import { useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { ChevronRight, Folder, Search } from "lucide-react";
import type { StaffProjectLimit } from "../../lib/api";
import type { Project } from "../../lib/types";
import { useT } from "../../lib/i18n";
import {
  permittedStaffModes, staffModeLabel, staffProjectAccess,
  type StaffHireDraft, type StaffProjectDraftPolicy,
} from "../../lib/staffEditor";

type Props = {
  projects: Project[];
  draft: StaffHireDraft;
  setDraft: Dispatch<SetStateAction<StaffHireDraft>>;
  limits: ReadonlyMap<string, StaffProjectLimit> | null;
  failed: boolean;
  initiallyOpen?: boolean;
  retry: () => void;
};

export function StaffProjectAccess({ projects, draft, setDraft, limits, failed, initiallyOpen = false, retry }: Props) {
  const t = useT();
  const [open, setOpen] = useState(initiallyOpen);
  const [filter, setFilter] = useState("");
  const [extra] = useState(() => draft.allowedProjectIds.filter(id => !projects.some(row => row.id === id)));
  const rows = useMemo(() => [
    ...projects,
    ...extra.filter(id => !projects.some(row => row.id === id)).map(id => ({ id, name: id, rootPath: "" })),
  ], [projects, extra]);
  const ids = draft.allowedProjectIds;
  const query = filter.trim().toLowerCase();
  const visible = query ? rows.filter(row => (row.name + " " + row.rootPath).toLowerCase().includes(query)) : rows;
  const access = (id: string) => staffProjectAccess(draft.projectPolicies[id], limits?.get(id));
  const blocked = limits && ids.some(id => !access(id));
  const first = ids[0];
  const selected = first && rows.find(row => row.id === first);
  const policy = first ? access(first) : null;
  const summary = !rows.length || !ids.length ? t("hire.noAccess")
    : failed ? t("hire.unconfirmed")
    : !limits ? t("composer.preparing")
    : blocked ? t("hire.reviewAccess")
    : ids.length === 1 && selected && policy
      ? selected.name + " · " + t(staffModeLabel[policy.remoteMode])
      : t("staff.projectsCount", { n: ids.length });

  const toggle = (projectId: string, checked: boolean) => {
    setDraft(prev => ({
      ...prev,
      allowedProjectIds: checked ? [...prev.allowedProjectIds, projectId]
        : prev.allowedProjectIds.filter(id => id !== projectId),
    }));
  };
  const change = (id: string, previous: StaffProjectDraftPolicy, patch: Partial<StaffProjectDraftPolicy>) => {
    setDraft(prev => ({ ...prev, projectPolicies: { ...prev.projectPolicies, [id]: { ...previous, ...patch } } }));
  };

  return (
    <details className="staff-dialog__fold staff-dialog__access" open={open}
      onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <Folder aria-hidden size={15} />
        <span>{t("staff.projectMode")}</span>
        <span className="staff-dialog__hint" title={summary}>{summary}</span>
        <ChevronRight aria-hidden size={14} />
      </summary>
      {!rows.length ? <p>{t("staff.noProjects")}</p> : (
        <div className="staff-dialog__access-body">
          {failed ? (
            <p role="alert">{t("hire.loadLimits")} <button type="button" className="staff-dialog__link" onClick={retry}>{t("common.retry")}</button></p>
          ) : <p>{t("hire.accessHint")}</p>}
          {rows.length > 5 && (
            <label className="staff-dialog__filter">
              <Search size={14} aria-hidden />
              <input type="search" value={filter} onChange={e => setFilter(e.target.value)}
                placeholder={t("hire.findProject")} aria-label={t("hire.findProject")} />
            </label>
          )}
          <div className="staff-dialog__projects custom-scrollbar">
            {!visible.length ? <p>{t("hire.noResults")}</p> : visible.map(row => {
              const checked = ids.includes(row.id);
              const limit = limits?.get(row.id);
              const current = access(row.id);
              const modes = permittedStaffModes(limit);
              return (
                <div className="staff-project-access" key={row.id}>
                  <div className="staff-project-access__row">
                    <label title={row.rootPath || row.name}>
                      <input type="checkbox" checked={checked} disabled={!checked && (!limits || !current || ids.length >= 128)}
                        onChange={e => toggle(row.id, e.target.checked)} />
                      <span>{row.name}</span>
                    </label>
                    {!limits || !current || modes.length < 2 || !checked ? (
                      <span>{!limits ? t("hire.unconfirmed") : !current ? t("hire.blocked") : checked || modes.length === 1 ? t("staff.projectModeReadOnly") : ""}</span>
                    ) : (
                      <select aria-label={row.name + " " + t("staff.projectMode")} value={current.remoteMode}
                        onChange={e => change(row.id, current, { remoteMode: e.target.value as StaffProjectDraftPolicy["remoteMode"] })}>
                        {modes.map(mode => <option key={mode} value={mode}>{t(staffModeLabel[mode])}</option>)}
                      </select>
                    )}
                  </div>
                  {checked && current && limits && (limit?.allowComputerUse || limit?.selfModification) && (
                    <div className="staff-project-access__policy">
                      {(["allowComputerUse", "selfModification"] as const).map(key => limit[key] && (
                        <label key={key}>
                          <input type="checkbox" checked={current[key]}
                            onChange={e => change(row.id, current, { [key]: e.target.checked })} />
                          {t(key === "selfModification" ? "staff.selfModification" : "staff.allowComputerUse")}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {ids.length >= 128 && <p>{t("hire.projectCap")}</p>}
        </div>
      )}
    </details>
  );
}
