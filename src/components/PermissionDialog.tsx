import { useRef } from "react";
import { useModalFocus } from "./DialogShell";
import { ShieldAlert } from "lucide-react";
import { oneTimeRefusal, permissionOptionTone } from "../lib/permissionPlan";
import { useT } from "../lib/i18n";

export type PermissionOption = {
  optionId: string;
  name: string;
  kind: string;
};

export type PermissionPrompt = {
  requestId: string;
  sessionId: string;
  title: string;
  detail?: string | null;
  /** Unwrapped ExitPlanMode markdown (Claude Code "Approve Plan"). */
  planMarkdown?: string | null;
  options: PermissionOption[];
};

type PermissionDialogProps = {
  prompt: PermissionPrompt;
  busy?: boolean;
  failed?: boolean;
  onChoose: (optionId: string) => void;
  /** Keep session and agent identity visible even when workspace focus moves. */
  sourceLabel?: string | null;
};

/**
 * Button order: refusals on the left, then standing grants, and the one-time
 * allow last (rightmost) as the primary choice. The agent's own order breaks ties.
 */
function optionRank(opt: PermissionOption): number {
  const tone = permissionOptionTone(opt.kind, opt.name);
  if (tone === "deny") return 0;
  if (tone !== "allow") return 1;
  return /always/i.test(`${opt.kind} ${opt.name}`) ? 2 : 3;
}

export function PermissionDialog({
  prompt,
  busy = false,
  failed = false,
  onChoose,
  sourceLabel = null,
}: PermissionDialogProps) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const once = oneTimeRefusal(prompt.options);
  // Esc may only invoke a structured, one-time refusal. Unknown provider
  // choices always need an explicit selection, regardless of their order.
  useModalFocus(root, () => {
    if (!busy && once) onChoose(once.optionId);
  });
  const options = (
    prompt.options.length > 0
      ? prompt.options
      : [
          { optionId: "allow", name: t("perm.once"), kind: "allow_once" },
          { optionId: "reject", name: t("perm.deny"), kind: "reject_once" },
        ]
  )
    .map((opt, index) => ({ opt, index }))
    .sort((a, b) => optionRank(a.opt) - optionRank(b.opt) || a.index - b.index)
    .map(({ opt }) => opt);
  const firstAllow = options.findIndex((opt) => optionRank(opt) >= 1);

  return (
    <div className="permission-dialog-backdrop" role="presentation">
      <div
        ref={root}
        tabIndex={-1}
        className="permission-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="permission-dialog-title"
        aria-describedby={prompt.detail ? "permission-dialog-desc" : undefined}
      >
        <div className="permission-dialog__scroll">
          <div className="permission-dialog__header">
            <ShieldAlert size={18} aria-hidden />
            <div>
              <span className="permission-dialog__eyebrow">{t("perm.eyebrow")}</span>
              <strong id="permission-dialog-title">{prompt.title || t("v2dialogs.permFallback")}</strong>
              {sourceLabel && (
                <span className="permission-dialog__source">
                  {t("perm.fromSession", { label: sourceLabel })}
                </span>
              )}
            </div>
          </div>
          {prompt.detail && (
            <pre className="permission-dialog__detail" id="permission-dialog-desc">{prompt.detail}</pre>
          )}
        </div>
        {options.some(o => o.kind === "allow_always") && options.some(o => o.kind === "allow_once") && (
          <p className="permission-dialog__scope">{t("perm.scopeAlways")}</p>
        )}
        {failed && <p role="alert" className="prompt-submit-error">{t("stream.replyFailed")}</p>}
        <div className="permission-dialog__actions">
          {options.map((opt, index) => {
            // Localize generic ACP labels only. Provider-specific scopes must remain intact.
            const generic = /^(?:allow once|allow|approve once|deny|reject|reject once|always allow|allow always|always deny)$/i.test(opt.name.trim());
            const standard: Record<string, string> = {
              allow_once: t("perm.once"), allow_always: t("perm.always"),
              reject_once: t("perm.deny"), reject_always: t("perm.denyAlways"),
            };
            const tone = permissionOptionTone(opt.kind, opt.name);
            // The allow group starts after the refusals; that gap is the split.
            const split = index === firstAllow && firstAllow > 0;
            return (
              <button
                key={opt.optionId}
                type="button"
                className={`permission-dialog__btn permission-dialog__btn--${tone}${split ? " is-split" : ""}`}
                disabled={busy}
                onClick={() => onChoose(opt.optionId)}
              >
                {((!opt.name || generic) && standard[opt.kind]) || opt.name || opt.optionId}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
