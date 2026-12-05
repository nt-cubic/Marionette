import { useCallback, useEffect, useState } from "react";
import { Row, Switch } from "./prefsKit";
import {
  telegramAcceptPairing,
  telegramDismissPairing,
  telegramResetPairing,
  telegramSave,
  telegramStatus,
  type TelegramPrefs,
  type TelegramStatus,
} from "../lib/api";
import { useT, type DictKey } from "../lib/i18n";

/**
 * Telegram 远程桥（docs/plans/telegram-bridge.md）的面板内容。
 * token 粘贴（getMe 校验）→ 配对确认（bot 收到第一条私聊消息后挂起，
 * 1Hz 轮询把它带进面板）→ 通知偏好开关。挂载期间持续轮询，卸载即停。
 */
export function TelegramSettingsBody({
  onStatusChange,
}: {
  onStatusChange?: (status: TelegramStatus | null) => void;
}) {
  const t = useT();
  const [tgState, setTgState] = useState<TelegramStatus | null>(null);
  const [tgTokenDraft, setTgTokenDraft] = useState("");
  const [tgPrefsDraft, setTgPrefsDraft] = useState<TelegramPrefs | null>(null);
  const [tgBusy, setTgBusy] = useState<"save" | "pair" | "prefs" | null>(null);
  const [tgError, setTgError] = useState<string | null>(null);

  const applyStatus = useCallback(
    (next: TelegramStatus) => {
      setTgState(next);
      onStatusChange?.(next);
    },
    [onStatusChange],
  );

  const refreshTg = useCallback(() => {
    void telegramStatus().then((next) => {
      if (!next) return;
      applyStatus(next);
      // 偏好草稿只在面板关闭时跟随外部变化（和 proxy 草稿同款约定）。
      setTgPrefsDraft((current) => current ?? { ...next.prefs });
    });
  }, [applyStatus]);

  useEffect(() => {
    refreshTg();
    const timer = window.setInterval(refreshTg, 1000);
    return () => window.clearInterval(timer);
  }, [refreshTg]);

  const tgSaveToken = async () => {
    const token = tgTokenDraft.trim();
    if (!token) {
      setTgError(t("shelf.tgNeedToken"));
      return;
    }
    setTgBusy("save");
    setTgError(null);
    try {
      const next = await telegramSave({ token });
      applyStatus(next);
      setTgTokenDraft("");
      setTgPrefsDraft({ ...next.prefs });
    } catch (error) {
      setTgError(error instanceof Error ? error.message : String(error));
    } finally {
      setTgBusy(null);
    }
  };

  const tgSetEnabled = async (enabled: boolean) => {
    setTgBusy("save");
    setTgError(null);
    try {
      const next = await telegramSave({ enabled });
      applyStatus(next);
    } catch (error) {
      setTgError(error instanceof Error ? error.message : String(error));
    } finally {
      setTgBusy(null);
    }
  };

  const tgSavePrefs = async (patch: Partial<TelegramPrefs>) => {
    if (!tgPrefsDraft) return;
    const prefs = { ...tgPrefsDraft, ...patch };
    setTgPrefsDraft(prefs);
    setTgBusy("prefs");
    setTgError(null);
    try {
      const next = await telegramSave({ prefs });
      applyStatus(next);
    } catch (error) {
      setTgError(error instanceof Error ? error.message : String(error));
    } finally {
      setTgBusy(null);
    }
  };

  const tgPair = async (accept: boolean) => {
    setTgBusy("pair");
    setTgError(null);
    try {
      const next = accept ? await telegramAcceptPairing() : await telegramDismissPairing();
      applyStatus(next);
    } catch (error) {
      setTgError(error instanceof Error ? error.message : String(error));
    } finally {
      setTgBusy(null);
    }
  };

  const tgUnpair = async () => {
    setTgBusy("pair");
    setTgError(null);
    try {
      const next = await telegramResetPairing();
      applyStatus(next);
    } catch (error) {
      setTgError(error instanceof Error ? error.message : String(error));
    } finally {
      setTgBusy(null);
    }
  };

  const errorText = tgError ?? (tgState?.lastError ? t("shelf.tgLastError", { error: tgState.lastError }) : null);
  const prefs = tgPrefsDraft ?? tgState?.prefs ?? null;
  return (
    <>
      {!tgState?.configured ? (
        <section className="prefs-sec is-first">
          <label className="prefs-field">
            <span className="prefs-sec__title">{t("v2shelf.botToken")}</span>
            <input
              className="prefs-input"
              type="text"
              spellCheck={false}
              placeholder={t("shelf.tgTokenPlaceholder")}
              value={tgTokenDraft}
              onChange={(event) => setTgTokenDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void tgSaveToken();
              }}
            />
          </label>
          <p className="prefs-note">{t("shelf.tgSetupHint")}</p>
          <div className="prefs-inline-actions">
            <button
              type="button"
              className="prefs-btn is-primary"
              disabled={tgBusy !== null || !tgTokenDraft.trim()}
              onClick={() => void tgSaveToken()}
            >
              {tgBusy === "save" ? <span className="prefs-spinner" aria-hidden /> : null}
              {t("shelf.tgSaveToken")}
            </button>
          </div>
        </section>
      ) : !tgState.paired ? (
        <section className="prefs-sec is-first">
          <Row
            title={
              tgState.pendingPairing
                ? t("shelf.tgPairRequest", {
                    user: tgState.pendingPairing.username || tgState.pendingPairing.firstName,
                  })
                : t("shelf.tgWaitingFirstMessage", { bot: tgState.botUsername ?? "bot" })
            }
            hint={t("shelf.tgPairHint")}
          >
            {tgState.pendingPairing ? (
              <>
                <button
                  type="button"
                  className="prefs-btn"
                  disabled={tgBusy !== null}
                  onClick={() => void tgPair(false)}
                >
                  {t("shelf.tgIgnore")}
                </button>
                <button
                  type="button"
                  className="prefs-btn is-primary"
                  disabled={tgBusy !== null}
                  onClick={() => void tgPair(true)}
                >
                  {t("shelf.tgAccept")}
                </button>
              </>
            ) : null}
          </Row>
        </section>
      ) : (
        <>
          <div className="prefs-master">
            <Row
              title={t("shelf.tgRemote")}
              hint={`${tgState.enabled ? t("shelf.tgEnabled") : t("shelf.tgPaused")}${
                tgState.pairedUsername ? ` · @${tgState.pairedUsername}` : ""
              }`}
            >
              <Switch
                on={tgState.enabled}
                label={t("shelf.tgRemote")}
                disabled={tgBusy !== null}
                onChange={(next) => void tgSetEnabled(next)}
              />
            </Row>
          </div>
          {prefs && (
            <section className="prefs-sec">
              <div className="prefs-sec__title">{t("prefs.tgNotifyTitle")}</div>
              {(
                [
                  ["notifyTurn", "shelf.tgNotifyTurn"],
                  ["notifyWait", "shelf.tgNotifyWait"],
                  ["notifyError", "shelf.tgNotifyError"],
                  ["contentPreview", "shelf.tgNotifyPreview"],
                ] as [keyof TelegramPrefs, DictKey][]
              ).map(([key, label]) => (
                <Row key={key} title={t(label)} dim={!tgState.enabled}>
                  <Switch
                    on={prefs[key]}
                    label={t(label)}
                    disabled={tgBusy !== null || !tgState.enabled}
                    onChange={(next) => void tgSavePrefs({ [key]: next })}
                  />
                </Row>
              ))}
            </section>
          )}
          <section className="prefs-sec">
            <Row title={t("shelf.tgUnpair")} hint={t("shelf.tgReplyHint")}>
              <button
                type="button"
                className="prefs-btn"
                disabled={tgBusy !== null}
                onClick={() => void tgUnpair()}
              >
                {t("shelf.tgUnpair")}
              </button>
            </Row>
          </section>
        </>
      )}
      <p className="prefs-note">{t("shelf.tgProxyHint")}</p>
      {errorText ? <p className="prefs-result is-err">{errorText}</p> : null}
    </>
  );
}
