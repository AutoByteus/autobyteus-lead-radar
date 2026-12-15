import type {
  ApplicationAgentModelChoice, ApplicationAgentModelRef, ApplicationAgentContinueResult, ApplicationAgentSwitchResult,
} from "@autobyteus/application-backend-sdk";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { createSearchLifecycleService, FOLLOW_FAILED } from "./search-lifecycle-service.js";
import { isWatched, unwatchSearchRun, watchSearchRun } from "./search-run-monitor.js";
import { runInSearchQueue } from "./search-work-queue.js";

export type ContinueChat = {
  searchId: string;
  turnId: string;
  from: ApplicationAgentModelRef;
  switchTo: ApplicationAgentModelChoice | null;
};

type ContinueResult = {
  switched: ApplicationAgentSwitchResult | null;
  continued: ApplicationAgentContinueResult | null;
};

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

  const bindingOf = async (searchId: string) => {
    const binding = await agentExecution.findByLaunchRequestId(searchId);
    if (!binding) throw new Error(NO_CONVERSATION);
    return binding;
  };

  // Both entry points must have chat work and a subscription before the agent can start calling tools.
  const follow = async (searchId: string, bindingId: string, reopen: boolean) => {
    if (reopen) {
      await unwatchSearchRun(searchId);
      await agentExecution.reopen(bindingId);
    }
    if (!isWatched(searchId) && !(await watchSearchRun({ agentExecution, searchId, bindingId, receiver: lifecycle }))) {
      throw new Error(FOLLOW_FAILED);
    }
  };

  return {
    send: (searchId: string, rawText: string): Promise<{ accepted: true }> =>
      runInSearchQueue(searchId, async () => {
        const text = rawText.trim();
        if (!text) throw new Error("Write a message first.");
        const { bindingId, status } = await bindingOf(searchId);
        const opened = await lifecycle.beginChatWork(searchId);
        try {
          await follow(searchId, bindingId, status === "TERMINATED");
          await agentExecution.sendInput({ address: { bindingId, memberAddress: null }, input: { text } });
        } catch (error) {
          if (opened) await lifecycle.endChatWork(searchId);
          throw new Error(messageOf(error));
        }
        return { accepted: true };
      }),

    continueChat: ({ searchId, from, turnId, switchTo }: ContinueChat): Promise<ContinueResult> =>
      runInSearchQueue(searchId, async () => {
        if (!agentExecution.continueTurn || (switchTo && !agentExecution.switchModel)) {
          throw new Error("This AutoByteus cannot continue failed turns.");
        }
        const { bindingId, status } = await bindingOf(searchId);
        const address = { bindingId, memberAddress: null };
        const switched = switchTo
          ? await agentExecution.switchModel!({ address, from, to: switchTo, turnId })
          : null;
        if (switched && switched.outcome !== "SWITCHED") return { switched, continued: null };

        let opened = false;
        let continued: ApplicationAgentContinueResult;
        try {
          opened = await lifecycle.beginChatWork(searchId);
          await follow(searchId, bindingId, switched !== null || status === "TERMINATED");
          continued = await agentExecution.continueTurn({ address, turnId });
        } catch (error) {
          // A committed switch stays committed even if the reopen, follow or continue failed.
          continued = { outcome: "NOT_ACCEPTED", reason: messageOf(error) };
        }
        // A second device losing the claim must not close the winner's work.
        if (opened && continued.outcome !== "ACCEPTED") await lifecycle.endChatWork(searchId);
        return { switched, continued };
      }),
  };
};
