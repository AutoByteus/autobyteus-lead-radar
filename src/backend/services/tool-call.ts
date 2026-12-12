import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import type { SearchRow } from "../domain/lead-radar-model.js";
import type { createSearchRepository } from "../repositories/search-repository.js";

/** What a tool call gets back: the agent reads `text` and corrects itself after a refusal. */
export type ToolOutcome = { accepted: boolean; text: string };

export const accept = (text: string): ToolOutcome => ({ accepted: true, text });
export const refuse = (text: string): ToolOutcome => ({ accepted: false, text });

/** "1 lead", "3 leads": the count with its noun. */
export const countOf = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export const NOT_RUNNING = "This search is no longer running.";
/** The refusal of every tool but report_search_failure when the search has no work open. */
export const WORK_STOPPED = "The work on this search has stopped.";

/**
 * Whether the agent's tools work for this search: during the first search (`running`), or while chat work is open (a
 * chat message on a search that finished). report_search_failure works only during the first search.
 */
export const canWork = (search: Pick<SearchRow, "status" | "chatWorkSince">): boolean =>
  search.status === "running" || search.chatWorkSince !== null;

/** The search of a tool call: the caller's binding names it (`launchRequestId` is the search ID); the model never passes one. */
export const searchIdOfCaller = async (context: Pick<LeadRadarContext, "agentExecution">, bindingId: string): Promise<string> => {
  const binding = await context.agentExecution.get(bindingId);
  if (!binding) throw new Error(`No run is attached to binding ${bindingId}.`);
  return binding.launchRequestId;
};

export const loadSearch = (searches: ReturnType<typeof createSearchRepository>, searchId: string): SearchRow => {
  const search = searches.getById(searchId);
  if (!search) throw new Error(`Search ${searchId} does not exist.`);
  return search;
};
