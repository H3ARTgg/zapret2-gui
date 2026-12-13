import React, { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import {
  Gauge,
  Zap,
  Loader2,
  X,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Lightbulb,
  History,
  ArrowLeft,
  Trash2,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { LuaStrategy, PingTuneDomains, StartStrategyOpts, StrategyPingResult } from "../types";
import { ProbeStatusBadge } from "./ProbeStatusBadge";
import { AUTO_TUNE_CANDIDATES } from "./AutoTuneModal";
import { NavTab } from "./Sidebar";
import { useI18n } from "../i18n";
import { formatErrorMessage } from "../utils/error";
import {
  isProbeCycleRunning,
  setPingTuneModalOpenFlag,
  setProbeCycleRunning,
} from "../utils/watchdog";
import {
  ProbeStartState,
  readProbeStartState,
  restoreAfterProbeCycle,
} from "../utils/probeCycle";
import {
  countArgs,
  createRng,
  GenCore,
  GeneratedStrategy,
  GenLength,
  generateUnique,
  loadSeenSignatures,
  saveSeenSignatures,
} from "../utils/strategyGenerator";
import {
  clearGeneratedHistory,
  compareGenerated,
  GeneratedHistoryEntry,
  loadGeneratedHistory,
  measurementOf,
  upsertGenerated,
} from "../utils/generatedHistory";

/**
 * Ping tune: start the engine on each candidate strategy and time the
 * chosen domains (base set + the user's list-general-user.txt) over
 * fresh connections. Ranked by reachability, then lost samples, then
 * median latency — the canonical comparator lives in Rust
 * (probes.rs: compare_ping_results, pinned by unit tests); this file
 * mirrors it because the loop runs here.
 *
 * Shares the probe-cycle lock with auto-tune and the watchdog: every
 * probe restarts the engine, so two loops must never interleave.
 */

/** "Main" scope: the proven shipped engines, without the imported
 *  collections (Flowseal 2.0 has its own scope; the kinlay0 pool exists
 *  for providers where everything else fails). Same order as auto-tune. */
export const PING_TUNE_MAIN_CANDIDATES = AUTO_TUNE_CANDIDATES.filter(
  (id) => !id.startsWith("kinlay0-") && !id.startsWith("flowseal2-")
);

/** "Flowseal 2.0" scope: the official 2.0.0 strategies only. */
export const PING_TUNE_FLOWSEAL2_CANDIDATES = AUTO_TUNE_CANDIDATES.filter((id) =>
  id.startsWith("flowseal2-")
);

const MAX_DOMAINS = 40; // mirrors PING_TUNE_MAX_DOMAINS in probes.rs
const CONCURRENCY = 6; // mirrors PING_TUNE_CONCURRENCY in probes.rs

type Scope = "main" | "flowseal2" | "all";
type Mode = "check" | "generate";
/** What one probe cycle runs: the preset scope, newly invented
 *  strategies, or stored invented ones measured again. */
type Job =
  | { kind: "check" }
  | { kind: "generate" }
  | { kind: "retest"; strategies: GeneratedStrategy[] };
/** History rows rendered at once. */
const MAX_RENDERED_HISTORY = 100;
/** Generation count: a number, or Infinity for «until I stop». */
type GenCount = number;

/** Carrier preset a generated (custom-args) probe runs under — mirrors
 *  probe_carrier_for_engine in commands.rs; the restore step compares
 *  against it. */
const CARRIER_BY_ENGINE: Record<GeneratedStrategy["engine"], string> = {
  winws: "flowseal-alt",
  winws2: "zapret2-ru-ultimate",
};
/** Results rendered at once (an «until I stop» run can produce hundreds). */
const MAX_RENDERED_RESULTS = 50;
const MAX_CUSTOM_COUNT = 1000;

/** App listens for this to refresh its strategy list after a save. */
export const STRATEGIES_UPDATED_EVENT = "zapret2:strategies-updated";

function isViable(r: StrategyPingResult): boolean {
  return r.engine_running && r.error == null && r.reachable > 0;
}

function lossBucket(lossPct: number): number {
  return Math.floor(Math.max(0, lossPct) / 5);
}

export function comparePingResults(a: StrategyPingResult, b: StrategyPingResult): number {
  return (
    Number(isViable(b)) - Number(isViable(a)) ||
    b.reachable - a.reachable ||
    lossBucket(a.loss_pct) - lossBucket(b.loss_pct) ||
    (a.median_ms ?? Number.MAX_SAFE_INTEGER) - (b.median_ms ?? Number.MAX_SAFE_INTEGER)
  );
}

/** Rough run time in minutes: engine start + settle per strategy, plus
 *  batches of concurrently pinged domains. Best case: everything
 *  answers fast; worst case: blocked domains run into timeouts. */
function estimateMinutes(strategies: number, domains: number, samples: number): [number, number] {
  const batches = Math.max(1, Math.ceil(domains / CONCURRENCY));
  const best = strategies * (2.5 + batches * samples * 0.4);
  const worst = strategies * (4 + batches * Math.max(2, samples) * 3.6);
  return [Math.max(1, Math.round(best / 60)), Math.max(1, Math.round(worst / 60))];
}

function fill(template: string, vars: Record<string, string | number>): string {
  return Object.entries(vars).reduce(
    (acc, [k, v]) => acc.split(`{${k}}`).join(String(v)),
    template
  );
}

export interface UsePingTuneOptions {
  onSelectAndStartStrategy?: (strategyId: string, opts?: StartStrategyOpts) => void;
  onNavigateTab?: (tab: NavTab) => void;
  /** Sink for errors that belong next to the launch button. */
  onError?: (message: string | null) => void;
}

export interface UsePingTuneResult {
  isPingTuning: boolean;
  openPingTune: () => void;
  pingTuneModal: React.ReactNode;
}

export function usePingTune({
  onSelectAndStartStrategy,
  onNavigateTab,
  onError,
}: UsePingTuneOptions): UsePingTuneResult {
  const { t } = useI18n();
  const tp = t.pingTune;

  const [isOpen, setIsOpen] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Setup
  const [domainSets, setDomainSets] = useState<PingTuneDomains | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [samples, setSamples] = useState(3);
  const [scope, setScope] = useState<Scope>("main");
  const [mode, setMode] = useState<Mode>("check");
  const [genCore, setGenCore] = useState<GenCore>("zapret2");
  const [genCount, setGenCount] = useState<GenCount>(10);
  const [genCustomCount, setGenCustomCount] = useState("50");
  const [genLength, setGenLength] = useState<GenLength>("mixed");
  // Setup sub-view: the settings, or the list of invented strategies.
  const [view, setView] = useState<"setup" | "history">("setup");
  const [history, setHistory] = useState<GeneratedHistoryEntry[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  // Generated strategies of this run, by id: needed to save the one the
  // user enables (its arguments live only here until then).
  const generatedRef = useRef<Map<string, { strategy: GeneratedStrategy; args: string[] }>>(
    new Map()
  );

  // Run
  const [progress, setProgress] = useState<{
    index: number;
    total: number;
    id: string;
    generating: boolean;
  } | null>(null);
  const [results, setResults] = useState<StrategyPingResult[] | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const runningRef = useRef(false);
  const cancelRef = useRef(false);

  // The watchdog and the other engine-restarting flows wait while this
  // modal is open, exactly as they do for the auto-tune modal. Only the
  // open instance touches the flag: the hook also lives in hosts whose
  // modal stays closed, and their mount must not clear it.
  useEffect(() => {
    if (!isOpen) return;
    setPingTuneModalOpenFlag(true);
    return () => setPingTuneModalOpenFlag(false);
  }, [isOpen]);

  const loadDomains = useCallback(async () => {
    try {
      const sets = await invoke<PingTuneDomains>("get_ping_tune_domains");
      setDomainSets(sets);
      // Everything checked by default; capped like the backend.
      setSelected(new Set([...sets.base, ...sets.custom].slice(0, MAX_DOMAINS)));
    } catch (err) {
      console.error("Ping tune domains error:", err);
      setModalError(`${tp.loadDomainsError}: ${formatErrorMessage(err)}`);
      setDomainSets({ base: [], custom: [] });
    }
  }, [tp.loadDomainsError]);

  const openPingTune = useCallback(() => {
    if (runningRef.current) {
      setIsOpen(true);
      return;
    }
    setModalError(null);
    setResults(null);
    setExpanded(new Set());
    setView("setup");
    setConfirmClear(false);
    setHistory(loadGeneratedHistory());
    setIsOpen(true);
    void loadDomains();
  }, [loadDomains]);

  const effectiveGenCount: number =
    genCount === -1
      ? Math.max(1, Math.min(MAX_CUSTOM_COUNT, Math.floor(Number(genCustomCount) || 0)))
      : genCount;
  const candidates =
    scope === "all"
      ? AUTO_TUNE_CANDIDATES
      : scope === "flowseal2"
        ? PING_TUNE_FLOWSEAL2_CANDIDATES
        : PING_TUNE_MAIN_CANDIDATES;
  const chosenDomains = useMemo(() => {
    if (!domainSets) return [];
    return [...domainSets.base, ...domainSets.custom].filter((d) => selected.has(d));
  }, [domainSets, selected]);

  const toggleDomain = useCallback((domain: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(domain)) {
        next.delete(domain);
      } else if (next.size < MAX_DOMAINS) {
        next.add(domain);
      }
      return next;
    });
  }, []);

  const toggleGroup = useCallback((group: string[], on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const d of group) {
        if (on) {
          if (next.size >= MAX_DOMAINS) break;
          next.add(d);
        } else {
          next.delete(d);
        }
      }
      return next;
    });
  }, []);

  const runCycle = useCallback(async (job: Job) => {
    if (runningRef.current) return;
    if (chosenDomains.length === 0) {
      setModalError(tp.selectAtLeastOne);
      return;
    }
    if (isProbeCycleRunning()) {
      setModalError(t.diagnostics.autoTuneBusy);
      return;
    }
    setProbeCycleRunning(true);
    runningRef.current = true;
    cancelRef.current = false;
    setModalError(null);
    onError?.(null);

    let start: ProbeStartState;
    try {
      const st = await readProbeStartState();
      if (st === "busy") {
        setModalError(t.diagnostics.autoTuneBusy);
        runningRef.current = false;
        setProbeCycleRunning(false);
        return;
      }
      start = st;
    } catch (err) {
      console.error("Ping tune pre-check error:", err);
      setModalError(formatErrorMessage(err));
      runningRef.current = false;
      setProbeCycleRunning(false);
      return;
    }

    const domains = [...chosenDomains];
    const generating = job.kind === "generate";
    const list = job.kind === "check" ? [...candidates] : [];
    const total =
      job.kind === "generate"
        ? effectiveGenCount
        : job.kind === "retest"
          ? job.strategies.length
          : list.length;
    const rng = createRng((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0);
    const seen = generating ? loadSeenSignatures() : new Set<string>();
    const collected: StrategyPingResult[] = [];
    let lastStartedId: string | null = null;
    generatedRef.current = new Map();
    setIsRunning(true);
    setResults([]);
    setExpanded(new Set());

    try {
      for (let i = 0; i < total; i++) {
        if (cancelRef.current) break;
        // Check mode probes a preset by id; generate mode invents the
        // next unique strategy, expands its %LISTS% paths the same way
        // a pasted custom profile is expanded, and probes the arguments.
        let id: string;
        let probeArgs: Record<string, unknown>;
        let invented: GeneratedStrategy | null = null;
        if (job.kind !== "check") {
          let gen: GeneratedStrategy | null;
          if (job.kind === "generate") {
            gen = generateUnique(genCore, rng, seen, genLength);
            if (!gen) {
              setModalError(tp.genExhausted);
              break;
            }
            saveSeenSignatures(seen);
            // In the history from the moment it exists: a run stopped
            // mid-probe still keeps what it invented.
            setHistory(upsertGenerated(gen, null));
          } else {
            gen = job.strategies[i];
          }
          invented = gen;
          let args: string[];
          try {
            args = await invoke<string[]>("parse_args_string", { raw: gen.commandLine });
          } catch (err) {
            console.error("Generated strategy parse error:", err);
            continue;
          }
          generatedRef.current.set(gen.id, { strategy: gen, args });
          id = gen.id;
          probeArgs = {
            strategyId: gen.id,
            domains,
            samples,
            customArgs: args,
            engine: gen.engine,
            displayName: gen.name,
          };
          lastStartedId = CARRIER_BY_ENGINE[gen.engine];
        } else {
          id = list[i];
          probeArgs = { strategyId: id, domains, samples };
          lastStartedId = id;
        }
        setProgress({ index: i + 1, total, id, generating: job.kind !== "check" });
        try {
          const res = await invoke<StrategyPingResult>("probe_strategy_ping", probeArgs);
          if (res == null || typeof res !== "object") {
            throw new Error("Проверка не вернула результат");
          }
          if (invented) setHistory(upsertGenerated(invented, measurementOf(res)));
          collected.push(res);
          setResults([...collected]);
          // Without elevation (Windows) or a reachable svc (Linux) no
          // probe can measure anything: stop instead of repeating it.
          if (res.error && res.error.includes("SVC_UNREACHABLE")) {
            setModalError(res.error);
            break;
          }
          if (res.error && res.error.includes("ADMIN_REQUIRED")) {
            setModalError(t.adminGate.message);
            break;
          }
        } catch (err) {
          console.error("Ping tune probe error:", err);
          collected.push({
            strategy_id: id,
            strategy_name: id,
            domains: [],
            reachable: 0,
            total: domains.length,
            loss_pct: 100,
            median_ms: null,
            engine_running: false,
            error: formatErrorMessage(err),
          });
          setResults([...collected]);
        }
      }
    } finally {
      if (lastStartedId !== null) {
        const restoreError = await restoreAfterProbeCycle(
          start,
          lastStartedId,
          onSelectAndStartStrategy
        );
        if (restoreError) setModalError(restoreError);
      }
      setIsRunning(false);
      setProgress(null);
      runningRef.current = false;
      setProbeCycleRunning(false);
    }
  }, [
    chosenDomains,
    candidates,
    samples,
    genCore,
    genLength,
    effectiveGenCount,
    onSelectAndStartStrategy,
    onError,
    t,
    tp,
  ]);

  const handleStart = useCallback(() => {
    void runCycle(mode === "generate" ? { kind: "generate" } : { kind: "check" });
  }, [runCycle, mode]);

  const handleRetest = useCallback(
    (strategy: GeneratedStrategy) => {
      void runCycle({ kind: "retest", strategies: [strategy] });
    },
    [runCycle]
  );

  const handleClearHistory = useCallback(() => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    clearGeneratedHistory();
    setHistory([]);
    setConfirmClear(false);
  }, [confirmClear]);

  const handleCancel = useCallback(() => {
    cancelRef.current = true;
  }, []);

  const handleClose = useCallback(() => {
    // Closing mid-run stops the loop; the finally block still restores.
    if (runningRef.current) cancelRef.current = true;
    setIsOpen(false);
  }, []);

  const sorted = useMemo(
    () =>
      (results ?? [])
        .filter((r): r is StrategyPingResult => r != null && typeof r === "object")
        .sort(comparePingResults),
    [results]
  );
  const winner = sorted.length > 0 && isViable(sorted[0]) ? sorted[0] : null;

  /** Saves an invented strategy as a custom profile («Свои конфиги») so
   *  it can be enabled by id like any other. Returns false on failure. */
  const saveGenerated = useCallback(
    async (
      gen: GeneratedStrategy,
      m: { median_ms: number | null; reachable: number; total: number } | null
    ): Promise<boolean> => {
      let args: string[];
      try {
        args =
          generatedRef.current.get(gen.id)?.args ??
          (await invoke<string[]>("parse_args_string", { raw: gen.commandLine }));
      } catch (err) {
        setModalError(`${tp.saveError}: ${formatErrorMessage(err)}`);
        return false;
      }
      const measured =
        m && m.median_ms !== null
          ? ` Замер при подборе: ${m.median_ms} мс, ${m.reachable}/${m.total} доменов.`
          : "";
      const profile: LuaStrategy = {
        id: gen.id,
        name: gen.name,
        filename: "",
        path: "",
        size_bytes: gen.commandLine.length,
        description: `Придумана подбором по пингу (${gen.core}). ${gen.summary}.${measured}`,
        engine: gen.engine,
        category: "custom",
        custom_args: args,
      };
      try {
        const updated = await invoke<LuaStrategy[]>("save_custom_profile", { strategy: profile });
        window.dispatchEvent(new CustomEvent(STRATEGIES_UPDATED_EVENT, { detail: updated }));
      } catch (err) {
        console.error("Generated strategy save error:", err);
        setModalError(`${tp.saveError}: ${formatErrorMessage(err)}`);
        return false;
      }
      return true;
    },
    [tp.saveError]
  );

  const applyStrategy = useCallback(
    async (id: string) => {
      const res = (results ?? []).find((r) => r.strategy_id === id);
      const generated = generatedRef.current.get(id);
      if (generated && !(await saveGenerated(generated.strategy, res ?? null))) return;
      onSelectAndStartStrategy?.(id, {
        source: "ping_tune",
        pingMs: res?.median_ms ?? null,
        ok: res?.reachable,
        total: res?.total,
      });
      setIsOpen(false);
    },
    [onSelectAndStartStrategy, results, saveGenerated]
  );

  const applyFromHistory = useCallback(
    async (entry: GeneratedHistoryEntry) => {
      if (!(await saveGenerated(entry.strategy, entry.last))) return;
      onSelectAndStartStrategy?.(entry.strategy.id, {
        source: "ping_tune",
        pingMs: entry.last?.median_ms ?? null,
        ok: entry.last?.reachable,
        total: entry.last?.total,
      });
      setIsOpen(false);
    },
    [onSelectAndStartStrategy, saveGenerated]
  );

  const sortedHistory = useMemo(() => [...history].sort(compareGenerated), [history]);

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const etaStrategies = mode === "generate" ? effectiveGenCount : candidates.length;
  const [etaMin, etaMax] = estimateMinutes(
    Number.isFinite(etaStrategies) ? etaStrategies : 1,
    chosenDomains.length,
    samples
  );
  const showEta = chosenDomains.length > 0 && Number.isFinite(etaStrategies);
  const showSetup = !isRunning && results === null;

  const renderDomainGroup = (title: string, group: string[]) => {
    const allOn = group.length > 0 && group.every((d) => selected.has(d));
    return (
      <div className="rounded-panel border border-raise bg-cardin/40 p-3">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={allOn}
            disabled={group.length === 0}
            onChange={(e) => toggleGroup(group, e.target.checked)}
            className="h-4 w-4 rounded accent-accent cursor-pointer"
          />
          <span className="text-xs font-semibold text-ink">{title}</span>
          <span className="text-[11px] text-ink4">
            {group.filter((d) => selected.has(d)).length}/{group.length}
          </span>
        </label>
        {group.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {group.map((d) => {
              const on = selected.has(d);
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => toggleDomain(d)}
                  className={`rounded-chip border px-2 py-0.5 font-mono text-[11px] transition-colors cursor-pointer ${
                    on
                      ? "border-accent-line bg-accent-wash text-accent-soft"
                      : "border-line text-ink4 hover:text-ink2"
                  }`}
                >
                  {d}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderResult = (res: StrategyPingResult) => {
    const isWinner = winner?.strategy_id === res.strategy_id;
    const viable = isViable(res);
    const open = expanded.has(res.strategy_id);
    return (
      <div
        key={res.strategy_id}
        className={`rounded-panel border p-3 text-xs transition-all ${
          isWinner
            ? "border-emerald-500/60 bg-emerald-950/30"
            : viable
              ? "border-raise bg-cardin/40"
              : "border-raise bg-cardin/40 opacity-70"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-ink truncate">
            {res.strategy_name}
            {generatedRef.current.has(res.strategy_id) && (
              <span className="ml-2 rounded-full bg-sky-500/15 border border-sky-500/40 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                {tp.generatedBadge}
              </span>
            )}
            {isWinner && (
              <span className="ml-2 rounded-full bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                {tp.winner}
              </span>
            )}
          </span>
          {res.median_ms !== null && (
            <span className="font-mono text-[11px] text-accent shrink-0">{res.median_ms} ms</span>
          )}
        </div>

        {res.error ? (
          <p className="mt-1.5 text-[11px] text-rose-400">
            {tp.engineFailed}: {res.error}
          </p>
        ) : (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-ink4">
            <span>
              {tp.reachable}:{" "}
              <span className="font-mono text-ink2">
                {res.reachable}/{res.total}
              </span>
            </span>
            <span>
              {tp.median}:{" "}
              <span className="font-mono text-ink2">
                {res.median_ms !== null ? `${res.median_ms} ms` : "—"}
              </span>
            </span>
            <span>
              {tp.loss}:{" "}
              <span className="font-mono text-ink2">{Math.round(res.loss_pct)}%</span>
            </span>
          </div>
        )}

        <div className="mt-2 flex items-center gap-2">
          {viable && onSelectAndStartStrategy && !isRunning && (
            <button
              type="button"
              onClick={() => void applyStrategy(res.strategy_id)}
              className="flex items-center gap-1 rounded-control bg-emerald-600/30 border border-emerald-500/50 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-600/50 cursor-pointer transition-colors"
            >
              <Zap className="h-3 w-3" />
              <span>{tp.apply}</span>
            </button>
          )}
          {res.domains.length > 0 && (
            <button
              type="button"
              onClick={() => toggleExpanded(res.strategy_id)}
              className="flex items-center gap-1 rounded-control px-2 py-1 text-[11px] text-ink4 hover:text-ink hover:bg-raise cursor-pointer transition-colors"
            >
              {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              <span>{open ? tp.hideDomains : tp.showDomains}</span>
            </button>
          )}
        </div>

        {open && (
          <div className="mt-2 space-y-1 border-t border-raise pt-2">
            {res.domains.map((d) => (
              <div
                key={d.domain}
                className="flex items-center justify-between gap-2"
                title={d.message || undefined}
              >
                <span className="font-mono text-[11px] text-ink3 truncate">{d.domain}</span>
                <span className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-[11px] text-ink4">
                    {d.median_ms !== null ? `${d.median_ms} ms` : "—"} · {d.ok_samples}/
                    {d.total_samples}
                  </span>
                  <ProbeStatusBadge status={d.status} />
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderHistory = () => {
    const shown = sortedHistory.slice(0, MAX_RENDERED_HISTORY);
    const canProbe = chosenDomains.length > 0 && !isRunning;
    return (
      <div className="mt-3 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setView("setup")}
            className="flex items-center gap-1 rounded-control px-2 py-1 text-xs font-medium text-ink3 hover:text-ink hover:bg-hovert cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{tp.historyBack}</span>
          </button>
          <span className="text-xs font-semibold text-ink">
            {tp.historyTitle} ({history.length})
          </span>
          {history.length > 0 ? (
            <button
              type="button"
              onClick={handleClearHistory}
              onMouseLeave={() => setConfirmClear(false)}
              title={tp.historyClearHint}
              className={`flex items-center gap-1 rounded-control px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                confirmClear
                  ? "border border-rose-500/50 bg-rose-500/15 text-rose-300"
                  : "text-ink4 hover:text-ink hover:bg-hovert"
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{confirmClear ? tp.historyClearConfirm : tp.historyClear}</span>
            </button>
          ) : (
            <span />
          )}
        </div>

        {history.length === 0 ? (
          <p className="py-4 text-xs text-ink4 leading-relaxed">{tp.historyEmpty}</p>
        ) : (
          <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
            {shown.map((entry) => {
              const st = entry.strategy;
              const m = entry.last;
              const good = m != null && m.engine_running && m.error == null && m.reachable > 0;
              const args = st.argCount ?? countArgs(st.commandLine);
              return (
                <div
                  key={st.id}
                  className={`rounded-panel border p-3 text-xs ${
                    good ? "border-raise bg-cardin/40" : "border-raise bg-cardin/40 opacity-75"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-ink" title={st.name}>
                      {st.name}
                    </span>
                    {m?.median_ms != null && (
                      <span className="shrink-0 font-mono text-[11px] text-accent">{m.median_ms} ms</span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ink4">
                    <span className="rounded-chip border border-line px-1.5 py-0.5 font-mono text-[10px]">
                      {st.core === "zapret2" ? "zapret 2" : "zapret 1"}
                    </span>
                    {st.short && (
                      <span className="rounded-chip border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                        {tp.shortBadge}
                      </span>
                    )}
                    <span className="font-mono">{fill(tp.argsCount, { n: args })}</span>
                    <span>·</span>
                    {m == null ? (
                      <span>{tp.notTested}</span>
                    ) : m.error ? (
                      <span className="text-rose-400">{tp.engineFailed}</span>
                    ) : (
                      <span>
                        {tp.reachable}: <span className="font-mono text-ink2">{m.reachable}/{m.total}</span>
                        {" · "}
                        {tp.loss}: <span className="font-mono text-ink2">{Math.round(m.loss_pct)}%</span>
                      </span>
                    )}
                    {m != null && (
                      <span>
                        · {fill(tp.testedAt, { date: new Date(m.at).toLocaleString() })}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-ink3">{st.summary}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!canProbe}
                      onClick={() => handleRetest(st)}
                      className="flex items-center gap-1 rounded-control border border-line px-2.5 py-1 text-[11px] font-semibold text-ink3 hover:text-ink hover:bg-hovert cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>{tp.retest}</span>
                    </button>
                    {onSelectAndStartStrategy && (
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => void applyFromHistory(entry)}
                        className="flex items-center gap-1 rounded-control bg-emerald-600/30 border border-emerald-500/50 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-600/50 cursor-pointer transition-colors disabled:opacity-40"
                      >
                        <Zap className="h-3 w-3" />
                        <span>{tp.apply}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {sortedHistory.length > MAX_RENDERED_HISTORY && (
              <p className="text-[11px] text-ink4">
                {fill(tp.shownTop, { n: MAX_RENDERED_HISTORY, total: sortedHistory.length })}
              </p>
            )}
          </div>
        )}
        {history.length > 0 && chosenDomains.length === 0 && (
          <p className="text-[11px] text-ink4">{tp.selectAtLeastOne}</p>
        )}
      </div>
    );
  };

  const pingTuneModal =
    isOpen &&
    createPortal(
      <div className="fixed inset-0 z-50 flex bg-overlay backdrop-blur-md p-4 overflow-y-auto no-scrollbar modal-backdrop-enter">
        <div className="m-auto w-full max-w-lg rounded-card border border-line bg-card p-5 shadow-2xl modal-panel-enter">
          <div className="flex items-center justify-between pb-3 border-b border-raise">
            <div className="flex items-center gap-2">
              <Gauge className="h-5 w-5 text-accent" />
              <h3 className="text-sm font-semibold text-ink">{tp.modalTitle}</h3>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="rounded-control p-1 text-ink4 hover:text-ink hover:bg-raise transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {modalError && <p className="mt-3 text-[11px] text-rose-400">{modalError}</p>}

          {showSetup && view === "history" && renderHistory()}

          {showSetup && view === "setup" && (
            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-1 rounded-control border border-line bg-cardin/60 p-1">
                {(["check", "generate"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`flex items-center justify-center gap-1.5 rounded-control px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      mode === m ? "bg-accent text-white" : "text-ink3 hover:text-ink hover:bg-hovert"
                    }`}
                  >
                    {m === "check" ? <Gauge className="h-3.5 w-3.5" /> : <Lightbulb className="h-3.5 w-3.5" />}
                    <span>{m === "check" ? tp.modeCheck : tp.modeGenerate}</span>
                  </button>
                ))}
              </div>
              <p className="text-xs text-ink3">{mode === "check" ? tp.desc : tp.generateDesc}</p>

              {domainSets === null ? (
                <div className="flex items-center gap-2 text-xs text-ink4">
                  <Loader2 className="h-4 w-4 animate-spin text-accent" />
                </div>
              ) : (
                <>
                  {renderDomainGroup(tp.domainsBase, domainSets.base)}
                  {renderDomainGroup(tp.domainsCustom, domainSets.custom)}
                  {domainSets.custom.length === 0 && (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-ink4">
                      <span>{tp.customEmpty}</span>
                      {onNavigateTab && (
                        <button
                          type="button"
                          onClick={() => {
                            setIsOpen(false);
                            onNavigateTab("presets");
                          }}
                          className="shrink-0 rounded-control border border-line px-2 py-0.5 text-[11px] text-ink3 hover:text-ink hover:bg-hovert cursor-pointer"
                        >
                          {tp.openLists}
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-[11px] text-ink4">{tp.samplesLabel}</span>
                  <select
                    value={samples}
                    onChange={(e) => setSamples(Number(e.target.value))}
                    className="mt-1 w-full rounded-control border border-line bg-cardin px-2 py-1 text-xs text-ink cursor-pointer"
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
{mode === "check" ? (
                                <label className="block">
                  <span className="text-[11px] text-ink4">{tp.scopeLabel}</span>
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value as Scope)}
                    className="mt-1 w-full rounded-control border border-line bg-cardin px-2 py-1 text-xs text-ink cursor-pointer"
                  >
                    <option value="main">
                      {fill(tp.scopeMain, { n: PING_TUNE_MAIN_CANDIDATES.length })}
                    </option>
                    <option value="flowseal2">
                      {fill(tp.scopeFlowseal2, { n: PING_TUNE_FLOWSEAL2_CANDIDATES.length })}
                    </option>
                    <option value="all">{fill(tp.scopeAll, { n: AUTO_TUNE_CANDIDATES.length })}</option>
                  </select>
                </label>
                ) : (
                <label className="block">
                  <span className="text-[11px] text-ink4">{tp.coreLabel}</span>
                  <select
                    value={genCore}
                    onChange={(e) => setGenCore(e.target.value as GenCore)}
                    className="mt-1 w-full rounded-control border border-line bg-cardin px-2 py-1 text-xs text-ink cursor-pointer"
                  >
                    <option value="zapret2">{tp.coreZapret2}</option>
                    <option value="zapret1">{tp.coreZapret1}</option>
                  </select>
                </label>
                )}
              </div>

              {mode === "generate" && (
                <div>
                  <span className="text-[11px] text-ink4">{tp.countLabel}</span>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {([10, 20, -1, Infinity] as const).map((n) => (
                      <button
                        key={String(n)}
                        type="button"
                        onClick={() => setGenCount(n)}
                        className={`rounded-chip border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                          genCount === n
                            ? "border-accent-line bg-accent-wash text-accent-soft"
                            : "border-line text-ink4 hover:text-ink2"
                        }`}
                      >
                        {n === Infinity ? tp.countInfinite : n === -1 ? tp.countCustom : n}
                      </button>
                    ))}
                    {genCount === -1 && (
                      <input
                        type="number"
                        min={1}
                        max={MAX_CUSTOM_COUNT}
                        value={genCustomCount}
                        onChange={(e) => setGenCustomCount(e.target.value)}
                        className="w-20 rounded-control border border-line bg-cardin px-2 py-1 text-xs text-ink"
                      />
                    )}
                  </div>
                </div>
              )}

              {mode === "generate" && (
                <div>
                  <span className="text-[11px] text-ink4">{tp.lengthLabel}</span>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {(["mixed", "short"] as const).map((len) => (
                      <button
                        key={len}
                        type="button"
                        onClick={() => setGenLength(len)}
                        className={`rounded-chip border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                          genLength === len
                            ? "border-accent-line bg-accent-wash text-accent-soft"
                            : "border-line text-ink4 hover:text-ink2"
                        }`}
                      >
                        {len === "mixed" ? tp.lengthMixed : tp.lengthShort}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {mode === "generate" && (
                <button
                  type="button"
                  onClick={() => {
                    setHistory(loadGeneratedHistory());
                    setConfirmClear(false);
                    setView("history");
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-control border border-line px-3 py-1.5 text-xs font-medium text-ink3 hover:text-ink hover:bg-hovert cursor-pointer transition-colors"
                >
                  <History className="h-3.5 w-3.5" />
                  <span>{fill(tp.historyBtn, { n: history.length })}</span>
                </button>
              )}

              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] text-ink4">
                  {showEta && fill(tp.etaHint, { min: etaMin, max: etaMax })}
                </span>
                <button
                  type="button"
                  onClick={handleStart}
                  disabled={domainSets === null || chosenDomains.length === 0}
                  className="flex items-center gap-1.5 rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer transition-opacity disabled:opacity-50"
                >
                  {mode === "generate" ? <Lightbulb className="h-3.5 w-3.5" /> : <Gauge className="h-3.5 w-3.5" />}
                  <span>{mode === "generate" ? tp.startGenerate : tp.start}</span>
                </button>
              </div>
            </div>
          )}

          {isRunning && progress && (
            <div className="mt-4 space-y-3">
              <div className="flex items-center gap-2 text-xs text-ink2">
                <Loader2 className="h-4 w-4 animate-spin text-accent" />
                <span className="truncate">
                  {progress.generating
                    ? fill(tp.progressGenerate, {
                        i: progress.index,
                        of: Number.isFinite(progress.total) ? `/${progress.total}` : "",
                        name: generatedRef.current.get(progress.id)?.strategy.name ?? progress.id,
                      })
                    : fill(tp.progress, { i: progress.index, n: progress.total, name: progress.id })}
                </span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-raise">
                <div
                  className="h-full bg-accent transition-all"
                  style={{
                    width: Number.isFinite(progress.total)
                      ? `${(100 * (progress.index - 1)) / progress.total}%`
                      : "100%",
                  }}
                />
              </div>
              <button
                type="button"
                onClick={handleCancel}
                className="rounded-control border border-linestrong bg-raise px-4 py-1.5 text-xs font-semibold text-ink2 hover:bg-linestrong cursor-pointer"
              >
                {tp.cancel}
              </button>
            </div>
          )}

          {!showSetup && (
            <>
              {!isRunning && winner && onSelectAndStartStrategy && (
                <button
                  type="button"
                  onClick={() => void applyStrategy(winner.strategy_id)}
                  className="mt-3 flex items-center gap-1 rounded-control bg-emerald-600/30 border border-emerald-500/50 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-600/50 cursor-pointer transition-colors"
                >
                  <Zap className="h-3 w-3" />
                  <span>
                    {tp.applyBest}: {winner.strategy_name}
                    {winner.median_ms !== null && ` (${winner.median_ms} ms)`}
                  </span>
                </button>
              )}

              <div className="mt-3 space-y-2 max-h-80 overflow-y-auto pr-1">
                {!isRunning && sorted.length > 0 && !winner && (
                  <p className="text-xs text-ink4">{tp.noWinner}</p>
                )}
                {sorted.slice(0, MAX_RENDERED_RESULTS).map(renderResult)}
                {sorted.length > MAX_RENDERED_RESULTS && (
                  <p className="text-[11px] text-ink4">
                    {fill(tp.shownTop, { n: MAX_RENDERED_RESULTS, total: sorted.length })}
                  </p>
                )}
              </div>

              {!isRunning && (
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setResults(null);
                      setModalError(null);
                    }}
                    className="flex items-center gap-1 rounded-control border border-line px-3 py-1.5 text-xs font-medium text-ink3 hover:text-ink hover:bg-hovert cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{tp.again}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleClose}
                    className="rounded-control border border-linestrong bg-raise px-4 py-1.5 text-xs font-semibold text-ink2 hover:bg-linestrong cursor-pointer"
                  >
                    {tp.close}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>,
      document.body
    );

  return { isPingTuning: isRunning, openPingTune, pingTuneModal: pingTuneModal || null };
}
