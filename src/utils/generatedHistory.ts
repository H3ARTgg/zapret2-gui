/**
 * History of strategies invented by the ping tune's «Придумать
 * стратегии» mode: every generated strategy with its latest measurement,
 * so the user can come back to them, re-measure («Проверить пинг снова»)
 * and enable one later.
 *
 * Stored in the webview's localStorage next to the generator's signature
 * memory (strategyGenerator.ts). The two are separate on purpose:
 * clearing this list does NOT clear the signature memory, so a cleared
 * history still never brings back a strategy that was already tried.
 * Best effort: storage can be unavailable or full, and then the history
 * lives only for this session.
 */

import type { StrategyPingResult } from "../types";
import type { GeneratedStrategy } from "./strategyGenerator";

export interface GeneratedMeasurement {
  reachable: number;
  total: number;
  loss_pct: number;
  median_ms: number | null;
  error: string | null;
  engine_running: boolean;
  /** Unix ms. */
  at: number;
}

export interface GeneratedHistoryEntry {
  strategy: GeneratedStrategy;
  /** Unix ms. */
  createdAt: number;
  /** Latest measurement; null until the first probe finishes. */
  last: GeneratedMeasurement | null;
}

const KEY = "zapret2_generated_history";
/** Newest entries kept (~1.5 KB each). */
export const GENERATED_HISTORY_CAP = 500;

function isEntry(x: unknown): x is GeneratedHistoryEntry {
  if (x == null || typeof x !== "object") return false;
  const e = x as GeneratedHistoryEntry;
  return (
    e.strategy != null &&
    typeof e.strategy.id === "string" &&
    typeof e.strategy.commandLine === "string" &&
    (e.strategy.engine === "winws" || e.strategy.engine === "winws2") &&
    typeof e.createdAt === "number"
  );
}

/** All entries, newest first. */
export function loadGeneratedHistory(): GeneratedHistoryEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter(isEntry) : [];
  } catch {
    return [];
  }
}

function save(list: GeneratedHistoryEntry[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, GENERATED_HISTORY_CAP)));
  } catch {
    // Storage unavailable or full: the history stays per session.
  }
}

export function measurementOf(res: StrategyPingResult): GeneratedMeasurement {
  return {
    reachable: res.reachable,
    total: res.total,
    loss_pct: res.loss_pct,
    median_ms: res.median_ms,
    error: res.error,
    engine_running: res.engine_running,
    at: Date.now(),
  };
}

/** Adds a strategy (newest first) or updates its measurement. Returns
 *  the new list. */
export function upsertGenerated(
  strategy: GeneratedStrategy,
  last: GeneratedMeasurement | null
): GeneratedHistoryEntry[] {
  const list = loadGeneratedHistory();
  const i = list.findIndex((e) => e.strategy.id === strategy.id);
  if (i >= 0) {
    list[i] = { ...list[i], strategy, last: last ?? list[i].last };
  } else {
    list.unshift({ strategy, createdAt: Date.now(), last });
  }
  save(list);
  return list;
}

export function clearGeneratedHistory(): void {
  save([]);
}

/** Viable = measured, engine ran, nothing failed, something answered —
 *  the same rule as the ping tune's ranking (isViable). */
function viable(m: GeneratedMeasurement | null): boolean {
  return m != null && m.engine_running && m.error == null && m.reachable > 0;
}

/** Ranking for the history list: the ping tune's order (viable, more
 *  reachable, fewer lost samples in 5% buckets, lower median), then
 *  unmeasured entries, newest first. */
export function compareGenerated(a: GeneratedHistoryEntry, b: GeneratedHistoryEntry): number {
  const am = a.last;
  const bm = b.last;
  return (
    Number(viable(bm)) - Number(viable(am)) ||
    (bm?.reachable ?? -1) - (am?.reachable ?? -1) ||
    Math.floor((am?.loss_pct ?? 100) / 5) - Math.floor((bm?.loss_pct ?? 100) / 5) ||
    (am?.median_ms ?? Number.MAX_SAFE_INTEGER) - (bm?.median_ms ?? Number.MAX_SAFE_INTEGER) ||
    b.createdAt - a.createdAt
  );
}
