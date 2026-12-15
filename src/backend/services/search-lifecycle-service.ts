import type { ApplicationAgentBinding, ApplicationAgentTeamBinding } from "@autobyteus/application-backend-sdk";
import {
  SEARCH_CHANGED_TOPIC,
  type FailureKind,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase } from "../repositories/app-database.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { unwatchSearchRun, type SearchStreamSignal } from "./search-run-monitor.js";
import { runInSearchQueue } from "./search-work-queue.js";

export const INTERRUPTED_MESSAGE =
  "The search was interrupted: AutoByteus or the Lead Radar app restarted while it was running.";

/** The text of a search whose run's stream Lead Radar could not subscribe to. */
export const FOLLOW_FAILED = "Lead Radar could not follow the run.";

/** The framework's reason on RUN_TERMINATED when Lead Radar's own idle shutdown ended the run. */
export const IDLE_SHUTDOWN_REASON = "idle_shutdown";

type Failure = { kind: FailureKind; message: string };
type Binding = ApplicationAgentBinding | ApplicationAgentTeamBinding;

/** How a run ended, from its framework event; `reason` is RUN_TERMINATED's `payload.reason`. */
export type SearchRunEnd = { family: "failed" | "terminated" | "orphaned"; reason: string | null };

/** The first search's failure when its turn ended without the search being done (today's kinds and texts). */
const failureOfTurn = (signal: Extract<SearchStreamSignal, { kind: "turnEnded" }>): Failure => {
  if (signal.errorMessage) return { kind: "run_failed", message: signal.errorMessage };
  if (signal.interrupted) return { kind: "stopped", message: "The run was interrupted." };
  return { kind: "incomplete", message: "The agent finished without delivering results." };
};

/**
 * Owns the work of a search and how it ends (autobyteus-789, "Lead Radar run-end rules"): the first search
 * (`status = 'running'`) and chat work (`chat_work_since`). One cause, one kind: every end writes the first search's
 * failure when it still runs and clears chat work, each a conditional UPDATE, so a repeated or late signal changes
 * nothing, and the page is told only when a row changed. Every signal of a search runs in its queue
 * (`search-work-queue.ts`). At a turn end Lead Radar asks the framework to shut the run down if idle; the writes happen
 * only when it did, and that shutdown's own echoes (RUN_TERMINATED `idle_shutdown`, the stream's BINDING_ENDED) write
 * nothing.
 */
export const createSearchLifecycleService = (context: LeadRadarContext) => {
  const notify = (searchId: string): Promise<void> => context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });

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
    if (changed) await notify(searchId);
    return changed;
  };

  /** The end of a search's work: the first search fails with `failure` if it still runs, and chat work is cleared. */
  const endWork = async (searchId: string, failure: Failure | null): Promise<void> => {
    const changed = withAppDatabase(context.storage.appDatabasePath, (db) => {
      const searches = createSearchRepository(db);
      const failed = failure
        ? searches.fail({ searchId, kind: failure.kind, message: failure.message, finishedAt: new Date().toISOString() })
        : false;
      return searches.endChatWork(searchId) || failed;
    });
    if (changed) await notify(searchId);
  };

  /** Ends the binding's run when it may still be live: ATTACHED, or FAILED (a failed run is not necessarily stopped). */
  const terminateBinding = async (binding: Binding | null): Promise<void> => {
    if (binding?.status === "ATTACHED" || binding?.status === "FAILED") await context.agentExecution.terminate(binding.bindingId);
  };

  const terminateRunOf = async (searchId: string): Promise<void> => {
    await terminateBinding(await context.agentExecution.findByLaunchRequestId(searchId));
  };

  /** At a turn end: the run is shut down if it is idle; only then does the work end. */
  const onTurnEnded = async (searchId: string, signal: Extract<SearchStreamSignal, { kind: "turnEnded" }>): Promise<void> => {
    const binding = await context.agentExecution.findByLaunchRequestId(searchId);
    if (!binding) {
      await unwatchSearchRun(searchId);
      return;
    }
    const { shutDown } = await context.agentExecution.shutDownIfIdle(binding.bindingId);
    if (!shutDown) return; // input waits (the next turn end decides), or the run already ended (its end event decides)
    await endWork(searchId, failureOfTurn(signal));
    await unwatchSearchRun(searchId);
  };

  const onStreamSignal = async (searchId: string, signal: SearchStreamSignal): Promise<void> => {
    if (signal.kind === "turnEnded") return onTurnEnded(searchId, signal);
    // The binding ended: its end event decides (the framework delivers it at least once).
    if (signal.kind === "closed" && signal.reason === "BINDING_ENDED") return unwatchSearchRun(searchId);
    const message = signal.kind === "followFailed"
      ? FOLLOW_FAILED
      : signal.errorMessage ?? `The run ended before delivering results (stream closed: ${signal.reason}).`;
    await endWork(searchId, { kind: "run_failed", message });
    await terminateRunOf(searchId);
    await unwatchSearchRun(searchId);
  };

  const failureOfRunEnd = (binding: Binding, end: SearchRunEnd): Failure => {
    if (end.family === "orphaned") return { kind: "interrupted", message: INTERRUPTED_MESSAGE };
    if (end.family === "failed") return { kind: "run_failed", message: binding.lastErrorMessage ?? "The run failed." };
    return { kind: "run_failed", message: "The run ended before delivering results." };
  };

  return {
    /** The launch could not start a run (DS-001). */
    async failLaunch(searchId: string, message: string): Promise<void> {
      await failRunning(searchId, { kind: "launch_failed", message });
    },

    /** `search_tavily` or `read_web_page` found the key unusable (missing, refused or out of credits); the run ends at its turn end. */
    async failTavily(searchId: string, message: string): Promise<void> {
      await failRunning(searchId, { kind: "tavily_failed", message });
    },

    /** The agent reported that it cannot do the search. False when the search was no longer running. */
    reportAgentFailure: (searchId: string, message: string): Promise<boolean> =>
      failRunning(searchId, { kind: "agent_reported", message }),

    /** Opens chat work for a chat message (a set one keeps its start); the page is told when it opened. */
    async beginChatWork(searchId: string): Promise<boolean> {
      const opened = withAppDatabase(context.storage.appDatabasePath, (db) =>
        createSearchRepository(db).beginChatWork(searchId, new Date().toISOString()));
      if (opened) await notify(searchId);
      return opened;
    },

    /** Ends chat work without a run end (a chat message the node refused). */
    endChatWork: (searchId: string): Promise<void> => endWork(searchId, null),

    /** A stream signal of a watched run (turn end, close, a failed follow). */
    onStreamSignal: (searchId: string, signal: SearchStreamSignal): Promise<void> =>
      runInSearchQueue(searchId, () => onStreamSignal(searchId, signal)),

    /**
     * A framework run event ended the run of a search (delivered at least once). The idle shutdown's own end writes
     * nothing (the turn end did), and an end of a run that has been reopened since belongs to an earlier period of the
     * conversation. Every other end ends the work. A failed run may still be live: after the writes it is shut down if
     * idle (U-003); while a turn still runs the watch stays, and that turn's end shuts it down.
     */
    onRunEnded: (binding: Binding, end: SearchRunEnd): Promise<void> =>
      runInSearchQueue(binding.launchRequestId, async () => {
        if (end.family === "terminated" && end.reason === IDLE_SHUTDOWN_REASON) return;
        const current = await context.agentExecution.get(binding.bindingId);
        if (end.family !== "failed" && current?.status === "ATTACHED") return;
        await endWork(binding.launchRequestId, failureOfRunEnd(binding, end));
        if (end.family === "failed") {
          const { shutDown } = await context.agentExecution.shutDownIfIdle(binding.bindingId);
          if (!shutDown) return;
        }
        await unwatchSearchRun(binding.launchRequestId);
      }),

    /** The user stopped the search's work (the first search, or chat work): write first, then terminate the run (AR-003). */
    stop: (searchId: string): Promise<void> =>
      runInSearchQueue(searchId, async () => {
        await endWork(searchId, { kind: "stopped", message: "You stopped this search." });
        await terminateRunOf(searchId);
        await unwatchSearchRun(searchId);
      }),

    /**
     * Worker start (DS-006). After an AutoByteus restart or an app reload the framework restores runs idle with
     * their bindings still ATTACHED, so nothing would ever arrive: fail every running search, end every chat work and
     * free the runs, the ATTACHED ones and the FAILED ones (a failed run may still be live).
     */
    async recoverOnStart(): Promise<void> {
      const running = withAppDatabase(context.storage.appDatabasePath, (db) =>
        createSearchRepository(db).listRunning(),
      );
      for (const search of running) {
        await failRunning(search.searchId, { kind: "interrupted", message: INTERRUPTED_MESSAGE });
      }
      const cleared = withAppDatabase(context.storage.appDatabasePath, (db) => createSearchRepository(db).clearAllChatWork());
      for (const searchId of cleared) await notify(searchId);
      for (const status of ["ATTACHED", "FAILED"] as const) {
        for (const binding of await context.agentExecution.list({ status })) await terminateBinding(binding);
      }
    },
  };
};

export type SearchLifecycleService = ReturnType<typeof createSearchLifecycleService>;
