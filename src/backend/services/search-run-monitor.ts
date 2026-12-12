import type {
  ApplicationAgentEventStreamClose,
  ApplicationAgentExecution,
  ApplicationAgentEventStreamSubscription,
} from "@autobyteus/application-backend-sdk";

/**
 * What a followed run tells Lead Radar about itself; SearchLifecycleService decides what each one means
 * (autobyteus-789, "Lead Radar run-end rules"). `errorMessage`: the last error of the current turn (a failed turn sends
 * `ERROR`, then the event that ends it), or null.
 */
export type SearchStreamSignal =
  | { kind: "turnEnded"; interrupted: boolean; errorMessage: string | null }
  | { kind: "closed"; reason: ApplicationAgentEventStreamClose["reason"]; errorMessage: string | null }
  | { kind: "followFailed" };

export type SearchStreamSignalReceiver = {
  onStreamSignal: (searchId: string, signal: SearchStreamSignal) => Promise<void>;
};

type Watch = { subscription: ApplicationAgentEventStreamSubscription | null; lastError: string | null };

/**
 * The open stream subscriptions of the worker process, one per watched search. The map is the one process-wide
 * owner Lead Radar keeps (design: Principle 16 deviation): the engine closes every subscription when the worker
 * stops, so the worker's lifetime is the subscriptions' lifetime. Only `watchSearchRun` fills it, and a stream
 * callback acts only while its own entry is still the current one.
 */
const watches = new Map<string, Watch>();

/** Whether the worker follows the search's run now (a chat send watches again after a reopen). */
export const isWatched = (searchId: string): boolean => watches.has(searchId);

export const watchSearchRun = async (input: {
  agentExecution: ApplicationAgentExecution;
  searchId: string;
  bindingId: string;
  receiver: SearchStreamSignalReceiver;
}): Promise<void> => {
  const { agentExecution, searchId, bindingId, receiver } = input;
  const watch: Watch = { subscription: null, lastError: null };
  watches.set(searchId, watch);

  const forward = async (signal: SearchStreamSignal): Promise<void> => {
    if (watches.get(searchId) !== watch) return;
    try {
      await receiver.onStreamSignal(searchId, signal);
    } catch (error) {
      console.error(`Lead Radar could not handle a ${signal.kind} signal of search ${searchId}:`, error);
    }
  };
  const endTurn = (interrupted: boolean): Promise<void> => {
    const errorMessage = watch.lastError;
    watch.lastError = null;
    return forward({ kind: "turnEnded", interrupted, errorMessage });
  };

  try {
    watch.subscription = await agentExecution.subscribeEventStream(
      { bindingId, memberAddress: null },
      {
        onEvent: async ({ event }) => {
          if (event.type === "TURN_STARTED") watch.lastError = null;
          else if (event.type === "ERROR") watch.lastError = event.message;
          else if (event.type === "TURN_COMPLETED") await endTurn(false);
          else if (event.type === "TURN_INTERRUPTED") await endTurn(true);
        },
        onError: (error) => {
          watch.lastError = error.message;
        },
        onClosed: (close) => forward({ kind: "closed", reason: close.reason, errorMessage: watch.lastError }),
      },
    );
  } catch (error) {
    console.error(`Lead Radar could not subscribe to the run of search ${searchId}:`, error);
    await forward({ kind: "followFailed" });
  }
};

/** Stops watching; a search that is not watched is a normal case on every terminal path. */
export const unwatchSearchRun = async (searchId: string): Promise<void> => {
  const watch = watches.get(searchId);
  if (!watch) return;
  watches.delete(searchId);
  await watch.subscription?.unsubscribe();
};
