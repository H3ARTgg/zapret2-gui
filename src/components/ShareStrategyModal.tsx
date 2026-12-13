import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Share2, X, Loader2, Copy, Check, FolderDown, Router } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { RouterExport, StrategyShareExport } from "../types";
import { useI18n } from "../i18n";
import { formatErrorMessage } from "../utils/error";

/**
 * «Поделиться стратегией»: the share code (for another zapret2-gui), the
 * readable command line, and the zapret2 router export (OpenWrt) with a
 * one-folder bundle and the two commands that apply it.
 */

type Tab = "code" | "cmd" | "router";

export interface ShareStrategyModalProps {
  open: boolean;
  strategyId: string | null;
  onClose: () => void;
}

function CopyButton({ text, label, done }: { text: string; label: string; done: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch (err) {
          console.error("Clipboard error:", err);
        }
      }}
      className="flex items-center gap-1 rounded-control border border-line px-2.5 py-1 text-[11px] font-semibold text-ink3 hover:text-ink hover:bg-hovert cursor-pointer transition-colors"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
      <span>{copied ? done : label}</span>
    </button>
  );
}

export const ShareStrategyModal: React.FC<ShareStrategyModalProps> = ({ open, strategyId, onClose }) => {
  const { t } = useI18n();
  const ts = t.share;
  const [tab, setTab] = useState<Tab>("code");
  const [share, setShare] = useState<StrategyShareExport | null>(null);
  const [router, setRouter] = useState<RouterExport | null>(null);
  const [routerError, setRouterError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [routerIp, setRouterIp] = useState("192.168.1.1");

  useEffect(() => {
    if (!open || !strategyId) return;
    setTab("code");
    setShare(null);
    setRouter(null);
    setRouterError(null);
    setError(null);
    setSavedPath(null);
    invoke<StrategyShareExport>("export_strategy_share", { strategyId })
      .then(setShare)
      .catch((err) => setError(formatErrorMessage(err)));
    invoke<RouterExport>("export_strategy_router", { strategyId })
      .then(setRouter)
      .catch((err) => setRouterError(formatErrorMessage(err)));
  }, [open, strategyId]);

  const saveBundle = useCallback(async () => {
    if (!strategyId) return;
    try {
      const dir = await openDialog({ directory: true, multiple: false });
      if (!dir || Array.isArray(dir)) return;
      setSaving(true);
      const path = await invoke<string>("save_strategy_router_bundle", { strategyId, dir });
      setSavedPath(path);
    } catch (err) {
      setRouterError(formatErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }, [strategyId]);

  if (!open) return null;

  const folder = savedPath ? savedPath.split(/[\\/]/).pop() ?? "" : "";
  const ip = routerIp.trim() || "192.168.1.1";
  const commands = savedPath
    ? `scp -O -r "${folder}" root@${ip}:/tmp/\nssh root@${ip} "sh /tmp/${folder}/apply.sh"`
    : "";

  const tabs: { id: Tab; label: string }[] = [
    { id: "code", label: ts.tabCode },
    { id: "cmd", label: ts.tabCmd },
    { id: "router", label: ts.tabRouter },
  ];

  return createPortal(
    <div className="fixed inset-0 z-50 flex bg-overlay backdrop-blur-md p-4 overflow-y-auto no-scrollbar modal-backdrop-enter">
      <div className="m-auto w-full max-w-lg rounded-card border border-line bg-card p-5 shadow-2xl modal-panel-enter">
        <div className="flex items-center justify-between pb-3 border-b border-raise">
          <div className="flex min-w-0 items-center gap-2">
            <Share2 className="h-5 w-5 shrink-0 text-accent" />
            <h3 className="truncate text-sm font-semibold text-ink">
              {ts.title}
              {share && <span className="font-normal text-ink3"> · {share.name}</span>}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-control p-1 text-ink4 hover:text-ink hover:bg-raise transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-1 rounded-control border border-line bg-cardin/60 p-1">
          {tabs.map((x) => (
            <button
              key={x.id}
              type="button"
              onClick={() => setTab(x.id)}
              className={`rounded-control px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                tab === x.id ? "bg-accent text-white" : "text-ink3 hover:text-ink hover:bg-hovert"
              }`}
            >
              {x.label}
            </button>
          ))}
        </div>

        {error && tab !== "router" && <p className="mt-3 text-[11px] text-rose-400">{error}</p>}
        {!share && !error && tab !== "router" && (
          <div className="mt-4 flex items-center gap-2 text-xs text-ink4">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            <span>{ts.loading}</span>
          </div>
        )}

        {tab === "code" && share && (
          <div className="mt-3 space-y-2">
            <p className="text-xs text-ink3">{ts.codeHint}</p>
            <textarea
              readOnly
              value={share.code}
              onFocus={(e) => e.currentTarget.select()}
              className="h-28 w-full resize-none rounded-control border border-line bg-cardin p-2 font-mono text-[10px] text-ink2 break-all"
            />
            <div className="flex justify-end">
              <CopyButton text={share.code} label={ts.copy} done={ts.copied} />
            </div>
          </div>
        )}

        {tab === "cmd" && share && (
          <div className="mt-3 space-y-2">
            <p className="text-xs text-ink3">{ts.cmdHint}</p>
            <textarea
              readOnly
              value={share.command_line}
              onFocus={(e) => e.currentTarget.select()}
              className="h-40 w-full resize-none rounded-control border border-line bg-cardin p-2 font-mono text-[10px] text-ink2"
            />
            <div className="flex justify-end">
              <CopyButton text={share.command_line} label={ts.copy} done={ts.copied} />
            </div>
          </div>
        )}

        {tab === "router" && (
          <div className="mt-3 space-y-3">
            <p className="text-xs text-ink3">{ts.routerHint}</p>
            {routerError && <p className="text-[11px] text-rose-400">{routerError}</p>}
            {!router && !routerError && (
              <div className="flex items-center gap-2 text-xs text-ink4">
                <Loader2 className="h-4 w-4 animate-spin text-accent" />
                <span>{ts.loading}</span>
              </div>
            )}
            {router && (
              <>
                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-ink4">{ts.routerSnippet}</span>
                    <CopyButton text={router.snippet} label={ts.copy} done={ts.copied} />
                  </div>
                  <textarea
                    readOnly
                    value={router.snippet}
                    className="h-32 w-full resize-none rounded-control border border-line bg-cardin p-2 font-mono text-[10px] text-ink2"
                  />
                  <p className="mt-1 text-[11px] text-ink4">
                    {ts.routerFiles.replace("{n}", String(router.files.length))}
                  </p>
                  {router.warnings.map((w) => (
                    <p key={w} className="mt-1 text-[11px] text-amber-400">
                      {w}
                    </p>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void saveBundle()}
                    className="flex items-center gap-1.5 rounded-control bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer disabled:opacity-50"
                  >
                    {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderDown className="h-3.5 w-3.5" />}
                    <span>{ts.routerSave}</span>
                  </button>
                  <label className="flex items-center gap-1.5 text-[11px] text-ink4">
                    <Router className="h-3.5 w-3.5" />
                    <span>{ts.routerIp}</span>
                    <input
                      value={routerIp}
                      onChange={(e) => setRouterIp(e.target.value)}
                      className="w-28 rounded-control border border-line bg-cardin px-2 py-0.5 font-mono text-[11px] text-ink"
                    />
                  </label>
                </div>

                {savedPath && (
                  <div className="space-y-1.5 rounded-panel border border-emerald-500/40 bg-emerald-950/20 p-3">
                    <p className="text-[11px] text-emerald-300">
                      {ts.routerSaved} <span className="font-mono break-all">{savedPath}</span>
                    </p>
                    <p className="text-[11px] text-ink3">{ts.routerSteps}</p>
                    <pre className="whitespace-pre-wrap break-all rounded-control bg-cardin p-2 font-mono text-[10px] text-ink2">
                      {commands}
                    </pre>
                    <div className="flex justify-end">
                      <CopyButton text={commands} label={ts.copy} done={ts.copied} />
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};
