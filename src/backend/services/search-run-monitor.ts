import type {
  ApplicationAgentEventStreamClose,
  ApplicationAgentExecution,
  ApplicationAgentEventStreamSubscription,
} from "@autobyteus/application-backend-sdk";

/**
 * What a followed run tells Lead Radar about itself; SearchLifecycleService decides what each one means
 * (autobyteus-789, "Lead Radar run-end rules"). A turn ends with exactly one of `TURN_COMPLETED`, `TURN_INTERRUPTED` or
 * `ERROR` (the failed turn's end; contract A, "Turn ends"): each is one `turnEnded`, with `errorMessage` set for `ERROR`.
 * A `closed` carries the stream's last error, if it reported one.
 */
export type SearchStreamSignal =
  | { kind: "turnEnded"; interrupted: boolean; errorMessage: string | null }
  | { kind: "closed"; reason: ApplicationAgentEventStreamClose["reason"]; errorMessage: string | null }
  | { kind: "followFailed" };

export type SearchStreamSignalReceiver = {
  onStreamSignal: (searchId: string, signal: SearchStreamSignal) => Promise<void>;
};

type Watch = { subscription: ApplicationAgentEventStreamSubscription | null; streamError: string | null };

/**
 * The open stream subscriptions of the worker process, one per watched search. The map is the one process-wide
 * owner Lead Radar keeps (design: Principle 16 deviation): the engine closes every subscription when the worker
 * stops, so the worker's lifetime is the subscriptions' lifetime. Only `watchSearchRun` fills it, and a stream
 * callback acts only while its own entry is still the current one.
 */
const watches = new Map<string, Watch>();

/** Whether the worker follows the search's run now (a chat send watches again after a reopen). */
export const isWatched = (searchId: string): boolean => watches.has(searchId);

/**
 * Follows the search's run. Resolves whether it does: when the stream cannot be subscribed, the `followFailed` signal is
 * queued, not awaited, because callers run in the search's queue (`search-work-queue.ts`) and the signal runs there too,
 * after the caller's step; awaiting it would wait for itself. A caller that gets `false` does not send to the run.
 */
export const watchSearchRun = async (input: {
  agentExecution: ApplicationAgentExecution;
  searchId: string;
  bindingId: string;
  receiver: SearchStreamSignalReceiver;
}): Promise<boolean> => {
  const { agentExecution, searchId, bindingId, receiver } = input;
  const watch: Watch = { subscription: null, streamError: null };
  watches.set(searchId, watch);

  const forward = async (signal: SearchStreamSignal): Promise<void> => {
    if (watches.get(searchId) !== watch) return;
    try {
      await receiver.onStreamSignal(searchId, signal);
    } catch (error) {
      console.error(`Lead Radar could not handle a ${signal.kind} signal of search ${searchId}:`, error);
    }
  };
  try {
    watch.subscription = await agentExecution.subscribeEventStream(
      { bindingId, memberAddress: null },
      {
        onEvent: async ({ event }) => {
          if (event.type === "TURN_COMPLETED") await forward({ kind: "turnEnded", interrupted: false, errorMessage: null });
          else if (event.type === "TURN_INTERRUPTED") await forward({ kind: "turnEnded", interrupted: true, errorMessage: null });
          else if (event.type === "ERROR") await forward({ kind: "turnEnded", interrupted: false, errorMessage: event.message });
        },
        onError: (error) => {
          watch.streamError = error.message;
        },
        onClosed: (close) => forward({ kind: "closed", reason: close.reason, errorMessage: watch.streamError }),
      },
    );
  } catch (error) {
    console.error(`Lead Radar could not subscribe to the run of search ${searchId}:`, error);
    void forward({ kind: "followFailed" });
    return false;
  }
  return true;
};

/** Stops watching; a search that is not watched is a normal case on every terminal path. */
export const unwatchSearchRun = async (searchId: string): Promise<void> => {
  const watch = watches.get(searchId);
  if (!watch) return;
  watches.delete(searchId);
  await watch.subscription?.unsubscribe();
};
