import { useCallback, useEffect, useRef, useState } from "react";
import { keepAwakeStatus, type KeepAwakeStatus as Status } from "../lib/api";
import { useT, type DictKey } from "../lib/i18n";

const stateLabels: Record<string, DictKey> = {
  idle: "awake.idle", pending: "awake.pending", active: "awake.active", grace: "awake.grace",
  timeLimit: "awake.timeLimit", battery: "awake.battery", powerUnknown: "awake.powerUnknown",
  unsupported: "awake.unsupported", systemError: "awake.systemError",
  releaseUnconfirmed: "awake.releaseUnconfirmed",
};

export function KeepAwakeStatus() {
  const t = useT();
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);
  const card = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(value => value + 1), []);
  useEffect(() => {
    let inView = false;
    const update = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      update();
    });
    if (card.current) observer.observe(card.current);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    let timer: number | undefined;
    const read = () => {
      let settled = false;
      const finish = (result: Status | null) => {
        if (!alive || settled) return;
        settled = true;
        window.clearTimeout(timer);
        setStatus(result);
        setLoading(false);
        // Reading the worker state never asks Windows to stay awake.
        if (result) timer = window.setTimeout(read, result.state === "pending" ? 1500 : 15000);
      };
      timer = window.setTimeout(() => finish(null), 5000);
      void keepAwakeStatus().then(finish, () => finish(null));
    };
    setLoading(true);
    read();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [visible, version]);
  const state = status ? stateLabels[status.state] : undefined;
  return (
    <section ref={card} className="prefs-sec" data-keep-awake>
      <div className="prefs-sec__title">{t("awake.title")}</div>
      <div className="prefs-row">
        <div>
          <div className="prefs-row__title" role="status">{loading ? t("awake.loading") : t(state ?? "awake.unknown")}</div>
          <div className="prefs-row__hint">{t("awake.policy")}</div>
        </div>
        <button className="prefs-btn" type="button" disabled={loading} onClick={refresh}>{t("awake.refresh")}</button>
      </div>
    </section>
  );
}
