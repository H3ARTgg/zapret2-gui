/**
 * Shared bookends for a frontend probe cycle that restarts the engine
 * per strategy (ping tune). Same rules as the auto-tune loop in
 * AutoTuneModal.tsx, which keeps its own inline copy for now:
 *
 * - Pre-check: wait out Starting/Stopping (up to ~5s), then record
 *   whether the engine was running and on which strategy. A probe
 *   started mid-transition would measure the wrong engine.
 * - Restore: put back only what the loop itself left behind. If the
 *   user started, stopped or switched the engine by hand while a probe
 *   was in flight, their choice wins.
 */

import { invoke } from "@tauri-apps/api/core";
import type { StartStrategyOpts, SupervisorStatusResponse } from "../types";
import { formatErrorMessage } from "./error";

export interface ProbeStartState {
  wasRunning: boolean;
  originalId: string | null;
}

/** Returns the starting state, or "busy" when the engine stayed in a
 *  transition. Throws on IPC failure (the caller reports it). */
export async function readProbeStartState(): Promise<ProbeStartState | "busy"> {
  let st = await invoke<SupervisorStatusResponse>("get_supervisor_status");
  for (
    let i = 0;
    i < 10 && (st.supervisor.state === "starting" || st.supervisor.state === "stopping");
    i++
  ) {
    await new Promise((r) => setTimeout(r, 500));
    st = await invoke<SupervisorStatusResponse>("get_supervisor_status");
  }
  if (st.supervisor.state === "starting" || st.supervisor.state === "stopping") {
    return "busy";
  }
  return {
    wasRunning: st.supervisor.state === "running",
    originalId: st.supervisor.active_strategy ?? null,
  };
}

/** Restores the pre-cycle state. Returns an error message for the UI,
 *  or null. Never throws. */
export async function restoreAfterProbeCycle(
  start: ProbeStartState,
  lastStartedId: string | null,
  onSelectAndStartStrategy?: (strategyId: string, opts?: StartStrategyOpts) => void
): Promise<string | null> {
  const { wasRunning, originalId } = start;
  try {
    const current = await invoke<SupervisorStatusResponse>("get_supervisor_status");
    const curState = current.supervisor.state;
    const curStrategy = current.supervisor.active_strategy ?? null;
    // A generated strategy runs as custom args under a carrier preset
    // id, which can equal the original id: the custom flag, not the id,
    // then says the engine is still on the probe.
    const onProbeArgs = current.supervisor.active_custom_args === true;
    if (wasRunning && originalId) {
      if (
        curState === "running" &&
        curStrategy === lastStartedId &&
        (lastStartedId !== originalId || onProbeArgs)
      ) {
        onSelectAndStartStrategy?.(originalId, { source: "restore" });
      }
      // Already on the original, or the user stopped/switched: leave it.
    } else if (!wasRunning) {
      if (curState === "running" && curStrategy === lastStartedId) {
        try {
          await invoke("stop_supervisor");
        } catch (err) {
          console.error("Probe cycle restore stop error:", err);
        }
        try {
          await invoke("set_last_strategy", { strategyId: originalId });
        } catch (err) {
          console.error("Probe cycle restore settings error:", err);
        }
      } else if (curState === "stopped" || curState === "stopping") {
        // Engine already down: only the persisted last strategy still
        // points at a probed one.
        try {
          await invoke("set_last_strategy", { strategyId: originalId });
        } catch (err) {
          console.error("Probe cycle restore settings error:", err);
        }
      }
      // Running on another strategy or starting: the user took over.
    }
    // Running with no recorded strategy: leave the engine as-is.
    return null;
  } catch (err) {
    console.error("Probe cycle restore error:", err);
    return formatErrorMessage(err);
  }
}
