import type { ApplicationAgentBinding, ApplicationAgentTeamBinding } from "@autobyteus/application-backend-sdk";
import {
  SEARCH_CHANGED_TOPIC,
  type FailureKind,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase } from "../repositories/app-database.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { unwatchSearchRun, type SearchStreamSignal } from "./search-run-monitor.js";

export const INTERRUPTED_MESSAGE =
  "The search was interrupted: AutoByteus or the Lead Radar app restarted while it was running.";

type Failure = { kind: FailureKind; message: string };

const failureForSignal = (signal: SearchStreamSignal): Failure | null => {
  switch (signal.kind) {
    case "turnCompleted":
      return { kind: "incomplete", message: "The agent finished without delivering results." };
    case "turnInterrupted":
      return { kind: "stopped", message: "The run was interrupted." };
    case "error":
      return { kind: "run_failed", message: signal.message };
    case "closed":
      return { kind: "run_failed", message: `The run ended before delivering results (stream closed: ${signal.reason}).` };
    case "followFailed":
      return { kind: "run_failed", message: "Lead Radar could not follow the run." };
  }
};

export type SearchRunEnd = "failed" | "terminated" | "orphaned";

/**
 * Owns the failure rules: one cause, one kind. Every rule is one conditional UPDATE on a `running` search, so a
 * repeated or late signal changes nothing, and a notification goes out only when a row changed.
 */
export const createSearchLifecycleService = (context: LeadRadarContext) => {
  /** The single conditional writer of `failed`; true when a row changed (the page is told only then). */
  const failRunning = async (searchId: string, failure: Failure): Promise<boolean> => {
    const changed = withAppDatabase(context.storage.appDatabasePath, (db) =>
      createSearchRepository(db).fail({
        searchId,
        kind: failure.kind,
        message: failure.message,
        finishedAt: new Date().toISOString(),
      }),
    );
    if (changed) await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
    return changed;
  };

  const terminateBinding = async (binding: ApplicationAgentBinding | ApplicationAgentTeamBinding | null): Promise<void> => {
    if (binding?.status === "ATTACHED") await context.agentExecution.terminate(binding.bindingId);
  };

  const terminateRunOf = async (searchId: string): Promise<void> => {
    await terminateBinding(await context.agentExecution.findByLaunchRequestId(searchId));
  };

  const endRun = async (searchId: string): Promise<void> => {
    await terminateRunOf(searchId);
    await unwatchSearchRun(searchId);
  };

  return {
    /** The launch could not start a run (DS-001). */
    async failLaunch(searchId: string, message: string): Promise<void> {
      await failRunning(searchId, { kind: "launch_failed", message });
    },

    /** `search_tavily` found the key unusable (missing, refused or out of credits); the run ends at its turn end. */
    async failTavily(searchId: string, message: string): Promise<void> {
      await failRunning(searchId, { kind: "tavily_failed", message });
    },

    /** The agent reported that it cannot do the search. False when the search was no longer running. */
    reportAgentFailure: (searchId: string, reason: "no_web_search" | "other", message: string): Promise<boolean> =>
      failRunning(searchId, { kind: reason === "no_web_search" ? "no_web_search" : "agent_reported", message }),

    /** A framework run event ended the run of a search (it is delivered at least once). */
    async onRunEnded(binding: ApplicationAgentBinding | ApplicationAgentTeamBinding, end: SearchRunEnd): Promise<void> {
      const searchId = binding.launchRequestId;
      if (end === "orphaned") {
        await failRunning(searchId, { kind: "interrupted", message: INTERRUPTED_MESSAGE });
      } else if (end === "failed") {
        await failRunning(searchId, {
          kind: "run_failed",
          message: binding.lastErrorMessage ?? "The run failed.",
        });
      } else {
        await failRunning(searchId, { kind: "run_failed", message: "The run ended before delivering results." });
      }
    },

    /** A stream signal of a watched run. After a terminal state a turn end only frees the run. */
    async onStreamSignal(searchId: string, signal: SearchStreamSignal): Promise<void> {
      const failure = failureForSignal(signal);
      if (failure) await failRunning(searchId, failure);
      await endRun(searchId);
    },

    /** The user stopped the search: write first, then terminate the run (AR-003). */
    async stop(searchId: string): Promise<void> {
      await failRunning(searchId, { kind: "stopped", message: "You stopped this search." });
      await endRun(searchId);
    },

    /**
     * Worker start (DS-006). After an AutoByteus restart or an app reload the framework restores runs idle with
     * their bindings still ATTACHED, so nothing would ever arrive: fail every running search and free the runs.
     */
    async recoverOnStart(): Promise<void> {
      const running = withAppDatabase(context.storage.appDatabasePath, (db) =>
        createSearchRepository(db).listRunning(),
      );
      for (const search of running) {
        await failRunning(search.searchId, { kind: "interrupted", message: INTERRUPTED_MESSAGE });
      }
      const attached = await context.agentExecution.list({ status: "ATTACHED" });
      for (const binding of attached) {
        await terminateBinding(binding);
      }
    },
  };
};

export type SearchLifecycleService = ReturnType<typeof createSearchLifecycleService>;
