import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  History,
  X,
  Loader2,
  Zap,
  Sparkles,
  Gauge,
  Eye,
  MousePointerClick,
  Trash2,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { StartStrategyOpts, StrategyHistoryItem } from "../types";
import { useI18n } from "../i18n";
import { formatErrorMessage } from "../utils/error";

/**
 * Strategy history: the deliberate switches recorded by the backend
 * (engine/history.rs), newest first, grouped by day. «Включить» re-applies
 * a strategy and tags the switch as coming from the history.
 */

export interface StrategyHistoryModalProps {
  open: boolean;
  onClose: () => void;
  onApply?: (strategyId: string, opts?: StartStrategyOpts) => void;
  /** Running strategy, if the engine is up: marks the «Сейчас» entry. */
  activeStrategyId: string | null;
  /** Disables «Включить» while the engine is switching. */
  busy?: boolean;
}

type Source = StrategyHistoryItem["source"];

const SOURCE_ICON: Record<Source, React.FC<{ className?: string }>> = {
  manual: MousePointerClick,
  auto_tune: Sparkles,
  ping_tune: Gauge,
  watchdog: Eye,
  history: History,
};

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export const StrategyHistoryModal: React.FC<StrategyHistoryModalProps> = ({
  open,
  onClose,
  onApply,
  activeStrategyId,
  busy = false,
}) => {
  const { t, language } = useI18n();
  const th = t.strategyHistory;
  const locale = language === "en" ? "en-GB" : language === "uk" ? "uk-UA" : "ru-RU";

  const [items, setItems] = useState<StrategyHistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const list = await invoke<StrategyHistoryItem[]>("get_strategy_history");
      setItems(Array.isArray(list) ? list : []);
    } catch (err) {
      console.error("Strategy history load error:", err);
      setError(`${th.loadError}: ${formatErrorMessage(err)}`);
      setItems([]);
    }
  }, [th.loadError]);

  useEffect(() => {
    if (!open) return;
    setItems(null);
    setConfirmClear(false);
    void load();
  }, [open, load]);

  const handleClear = useCallback(async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    try {
      await invoke("clear_strategy_history");
      setItems([]);
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setConfirmClear(false);
    }
  }, [confirmClear]);

  const sourceLabel = useCallback(
    (s: Source): string => {
      switch (s) {
        case "auto_tune":
          return th.sourceAutoTune;
        case "ping_tune":
          return th.sourcePingTune;
        case "watchdog":
          return th.sourceWatchdog;
        case "history":
          return th.sourceHistory;
        default:
          return th.sourceManual;
      }
    },
    [th]
  );

  const dayLabel = useCallback(
    (ms: number): string => {
      const today = new Date();
      const yesterday = new Date(today);
      yesterday.setDate(today.getDate() - 1);
      if (dayKey(ms) === dayKey(today.getTime())) return th.today;
      if (dayKey(ms) === dayKey(yesterday.getTime())) return th.yesterday;
      return new Date(ms).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
    },
    [th, locale]
  );

  // Groups in display order (the list is already newest first).
  const groups = useMemo(() => {
    const out: { key: string; label: string; entries: StrategyHistoryItem[] }[] = [];
    for (const it of items ?? []) {
      const key = dayKey(it.at_ms);
      const last = out[out.length - 1];
      if (last && last.key === key) last.entries.push(it);
      else out.push({ key, label: dayLabel(it.at_ms), entries: [it] });
    }
    return out;
  }, [items, dayLabel]);

  // Only the newest entry can be «Сейчас»: older entries of the same
  // strategy are past periods, not the current one.
  const currentIndex =
    activeStrategyId && items && items.length > 0 && items[0].strategy_id === activeStrategyId
      ? 0
      : -1;

  const metricText = (it: StrategyHistoryItem): string | null => {
    if (it.ok == null || it.total == null) return null;
    const tpl = it.source === "auto_tune" ? th.metricScore : th.metricDomains;
    return tpl.replace("{ok}", String(it.ok)).replace("{total}", String(it.total));
  };

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex bg-overlay backdrop-blur-md p-4 overflow-y-auto no-scrollbar modal-backdrop-enter">
      <div className="m-auto w-full max-w-lg rounded-card border border-line bg-card p-5 shadow-2xl modal-panel-enter">
        <div className="flex items-start justify-between pb-3 border-b border-raise">
          <div className="flex items-start gap-2">
            <History className="mt-0.5 h-5 w-5 text-accent" />
            <div>
              <h3 className="text-sm font-semibold text-ink">{th.title}</h3>
              <p className="text-[11px] text-ink4">{th.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-control p-1 text-ink4 hover:text-ink hover:bg-raise transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && <p className="mt-3 text-[11px] text-rose-400">{error}</p>}

        <div className="mt-3 max-h-[26rem] overflow-y-auto pr-1 space-y-4">
          {items === null && (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-accent" />
            </div>
          )}

          {items !== null && items.length === 0 && !error && (
            <p className="py-4 text-xs text-ink4 leading-relaxed">{th.empty}</p>
          )}

          {groups.map((g) => (
            <div key={g.key}>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink4">
                {g.label}
              </div>
              <div className="space-y-1.5">
                {g.entries.map((it) => {
                  const isCurrent = currentIndex === 0 && items !== null && it === items[0];
                  const Icon = SOURCE_ICON[it.source] ?? MousePointerClick;
                  const metric = metricText(it);
                  const time = new Date(it.at_ms).toLocaleTimeString(locale, {
                    hour: "2-digit",
                    minute: "2-digit",
                  });
                  return (
                    <div
                      key={`${it.at_ms}-${it.strategy_id}`}
                      className={`flex items-center gap-3 rounded-panel border p-2.5 ${
                        isCurrent
                          ? "border-emerald-500/50 bg-emerald-950/25"
                          : "border-raise bg-cardin/40"
                      }`}
                    >
                      <div
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-panel bg-raise/60 border border-line text-ink3"
                        title={sourceLabel(it.source)}
                      >
                        <Icon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div
                          className={`truncate text-xs font-semibold ${
                            it.available ? "text-ink" : "text-ink4 line-through"
                          }`}
                          title={it.available ? it.strategy_name : th.removed}
                        >
                          {it.strategy_name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-ink4">
                          <span className="font-mono">{time}</span>
                          <span>·</span>
                          <span>{sourceLabel(it.source)}</span>
                          {it.ping_ms != null && (
                            <>
                              <span>·</span>
                              <span className="font-mono text-accent">{it.ping_ms} ms</span>
                            </>
                          )}
                          {metric && (
                            <>
                              <span>·</span>
                              <span>{metric}</span>
                            </>
                          )}
                        </div>
                      </div>
                      {isCurrent ? (
                        <span className="shrink-0 rounded-full bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          {th.current}
                        </span>
                      ) : (
                        onApply && (
                          <button
                            type="button"
                            disabled={!it.available || busy}
                            title={it.available ? undefined : th.removed}
                            onClick={() => {
                              onApply(it.strategy_id, { source: "history" });
                              onClose();
                            }}
                            className="flex shrink-0 items-center gap-1 rounded-control border border-line px-2.5 py-1 text-[11px] font-semibold text-ink3 hover:text-ink hover:bg-hovert cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Zap className="h-3 w-3" />
                            <span>{th.enable}</span>
                          </button>
                        )
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 flex items-center justify-between gap-2">
          {items && items.length > 0 ? (
            <button
              type="button"
              onClick={handleClear}
              onMouseLeave={() => setConfirmClear(false)}
              className={`flex items-center gap-1 rounded-control px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                confirmClear
                  ? "border border-rose-500/50 bg-rose-500/15 text-rose-300"
                  : "text-ink4 hover:text-ink hover:bg-hovert"
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{confirmClear ? th.clearConfirm : th.clear}</span>
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-control border border-linestrong bg-raise px-4 py-1.5 text-xs font-semibold text-ink2 hover:bg-linestrong cursor-pointer"
          >
            {th.close}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
