import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ClipboardPaste, X, Loader2, ShieldCheck, Zap, Plus } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { LuaStrategy, SharedStrategyPreview } from "../types";
import { useI18n } from "../i18n";
import { formatErrorMessage } from "../utils/error";
import { STRATEGIES_UPDATED_EVENT } from "./PingTuneModal";

/**
 * «Импорт стратегии по коду»: decodes a Z2GUI1: share code (the backend
 * validates every argument against the allowlist in engine/share.rs),
 * shows what it is, and saves it as a custom profile.
 */

export interface ImportStrategyModalProps {
  open: boolean;
  onClose: () => void;
  /** Enables the imported strategy (App.handleStartStrategy). */
  onStart?: (id: string) => void;
}

export const ImportStrategyModal: React.FC<ImportStrategyModalProps> = ({ open, onClose, onStart }) => {
  const { t } = useI18n();
  const ts = t.share;
  const [code, setCode] = useState("");
  const [preview, setPreview] = useState<SharedStrategyPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCode("");
    setPreview(null);
    setError(null);
    setDone(false);
  }, [open]);

  const check = useCallback(async () => {
    setError(null);
    setPreview(null);
    setDone(false);
    setBusy(true);
    try {
      setPreview(await invoke<SharedStrategyPreview>("decode_strategy_share", { code }));
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }, [code]);

  const add = useCallback(
    async (start: boolean) => {
      if (!preview) return;
      setBusy(true);
      setError(null);
      const profile: LuaStrategy = {
        id: preview.id,
        name: preview.name,
        filename: "",
        path: "",
        size_bytes: preview.args.join(" ").length,
        description: preview.description || ts.importTitle,
        engine: preview.engine,
        category: "custom",
        custom_args: preview.args,
      };
      try {
        const updated = await invoke<LuaStrategy[]>("save_custom_profile", { strategy: profile });
        window.dispatchEvent(new CustomEvent(STRATEGIES_UPDATED_EVENT, { detail: updated }));
        setDone(true);
        if (start && onStart) {
          onStart(preview.id);
          onClose();
        }
      } catch (err) {
        setError(formatErrorMessage(err));
      } finally {
        setBusy(false);
      }
    },
    [preview, onStart, onClose, ts.importTitle]
  );

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex bg-overlay backdrop-blur-md p-4 overflow-y-auto no-scrollbar modal-backdrop-enter">
      <div className="m-auto w-full max-w-lg rounded-card border border-line bg-card p-5 shadow-2xl modal-panel-enter">
        <div className="flex items-center justify-between pb-3 border-b border-raise">
          <div className="flex items-center gap-2">
            <ClipboardPaste className="h-5 w-5 text-accent" />
            <h3 className="text-sm font-semibold text-ink">{ts.importTitle}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-control p-1 text-ink4 hover:text-ink hover:bg-raise transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 space-y-3">
          <textarea
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setPreview(null);
              setDone(false);
            }}
            placeholder={ts.importPlaceholder}
            className="h-28 w-full resize-none rounded-control border border-line bg-cardin p-2 font-mono text-[10px] text-ink2 break-all"
          />
          <p className="flex items-start gap-1.5 text-[11px] text-ink4">
            <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>{ts.importSafety}</span>
          </p>
          {error && <p className="text-[11px] text-rose-400">{error}</p>}

          {!preview && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy || code.trim().length === 0}
                onClick={() => void check()}
                className="flex items-center gap-1.5 rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer disabled:opacity-50"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{ts.importCheck}</span>
              </button>
            </div>
          )}

          {preview && (
            <div className="space-y-2 rounded-panel border border-raise bg-cardin/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-ink">{preview.name}</span>
                <span className="shrink-0 rounded-chip border border-line px-1.5 py-0.5 font-mono text-[10px] text-ink3">
                  {preview.engine === "winws" ? ts.engineZ1 : ts.engineZ2}
                </span>
              </div>
              {preview.description && <p className="text-[11px] text-ink3">{preview.description}</p>}
              <p className="font-mono text-[11px] text-ink4">
                {ts.importArgs.replace("{n}", String(preview.arg_count))}
              </p>
              {done ? (
                <p className="text-[11px] text-emerald-300">{ts.importAdded}</p>
              ) : (
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void add(false)}
                    className="flex items-center gap-1 rounded-control border border-line px-3 py-1.5 text-xs font-semibold text-ink3 hover:text-ink hover:bg-hovert cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{ts.importAdd}</span>
                  </button>
                  {onStart && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void add(true)}
                      className="flex items-center gap-1 rounded-control bg-emerald-600/30 border border-emerald-500/50 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-600/50 cursor-pointer disabled:opacity-50"
                    >
                      <Zap className="h-3.5 w-3.5" />
                      <span>{ts.importAddStart}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
