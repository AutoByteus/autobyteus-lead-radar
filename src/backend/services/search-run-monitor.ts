import type { ApplicationAgentExecution, ApplicationAgentEventStreamSubscription } from "@autobyteus/application-backend-sdk";

/** What a followed run tells Lead Radar about itself; SearchLifecycleService decides what each one means. */
export type SearchStreamSignal =
  | { kind: "turnCompleted" }
  | { kind: "turnInterrupted" }
  | { kind: "error"; message: string }
  | { kind: "closed"; reason: string }
  | { kind: "followFailed" };

export type SearchStreamSignalReceiver = {
  onStreamSignal: (searchId: string, signal: SearchStreamSignal) => Promise<void>;
};

type Watch = { subscription: ApplicationAgentEventStreamSubscription | null };

/**
 * The open stream subscriptions of the worker process, one per watched search. The map is the one process-wide
 * owner Lead Radar keeps (design: Principle 16 deviation): the engine closes every subscription when the worker
 * stops, so the worker's lifetime is the subscriptions' lifetime. Only `watchSearchRun` fills it, and a stream
 * callback acts only while its own entry is still the current one.
 */
const watches = new Map<string, Watch>();

export const watchSearchRun = async (input: {
  agentExecution: ApplicationAgentExecution;
  searchId: string;
  bindingId: string;
  receiver: SearchStreamSignalReceiver;
}): Promise<void> => {
  const { agentExecution, searchId, bindingId, receiver } = input;
  const watch: Watch = { subscription: null };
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
          if (event.type === "TURN_COMPLETED") await forward({ kind: "turnCompleted" });
          else if (event.type === "TURN_INTERRUPTED") await forward({ kind: "turnInterrupted" });
          else if (event.type === "ERROR") await forward({ kind: "error", message: event.message });
        },
        onError: (error) => forward({ kind: "error", message: error.message }),
        onClosed: (close) => forward({ kind: "closed", reason: close.reason }),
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
