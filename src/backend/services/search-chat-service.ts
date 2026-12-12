import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { createSearchLifecycleService, FOLLOW_FAILED } from "./search-lifecycle-service.js";
import { isWatched, watchSearchRun } from "./search-run-monitor.js";
import { runInSearchQueue } from "./search-work-queue.js";

export const NO_CONVERSATION = "This search has no conversation.";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Sends a chat message to a search's agent (autobyteus-789, DS-L2), in the search's queue: chat work opens, a stopped
 * run is reopened with its conversation, the worker follows it again, then the message goes in (a working run queues
 * it). When the node refuses the reopen or the message, chat work ends and the command rejects with the node's words
 * (e.g. a runtime that is not signed in). The turn end and the run's end are SearchLifecycleService's.
 */
export const createSearchChatService = (context: LeadRadarContext) => {
  const lifecycle = createSearchLifecycleService(context);
  const { agentExecution } = context;

  return {
    send: (searchId: string, rawText: string): Promise<{ accepted: true }> =>
      runInSearchQueue(searchId, async () => {
        const text = rawText.trim();
        if (!text) throw new Error("Write a message first.");
        const binding = await agentExecution.findByLaunchRequestId(searchId);
        if (!binding) throw new Error(NO_CONVERSATION);
        await lifecycle.beginChatWork(searchId);
        try {
          if (binding.status === "TERMINATED") await agentExecution.reopen(binding.bindingId);
          if (!isWatched(searchId)
            && !(await watchSearchRun({ agentExecution, searchId, bindingId: binding.bindingId, receiver: lifecycle }))) {
            throw new Error(FOLLOW_FAILED);
          }
          await agentExecution.sendInput({ address: { bindingId: binding.bindingId, memberAddress: null }, input: { text } });
        } catch (error) {
          await lifecycle.endChatWork(searchId);
          throw new Error(messageOf(error));
        }
        return { accepted: true };
      }),
  };
};
