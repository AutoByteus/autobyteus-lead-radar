import { randomUUID } from "node:crypto";
import { buildEffectiveAgentRunLaunch } from "@autobyteus/application-backend-sdk";
import {
  LEAD_FINDER_SLOT_KEY,
  SEARCH_CHANGED_TOPIC,
  type SearchRow,
} from "../domain/lead-radar-model.js";
import { domainsOf } from "../domain/platforms.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase } from "../repositories/app-database.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { createSearchLifecycleService } from "./search-lifecycle-service.js";
import { createSearchSettingsService } from "./search-settings-service.js";
import { watchSearchRun } from "./search-run-monitor.js";

const MAX_TARGET_LENGTH = 300;

/** The first message of the run, built from the stored search only: the row is the one source of the settings. */
export const buildLaunchMessage = (search: Pick<SearchRow, "target" | "settings" | "searchMode">): string => {
  const { settings } = search;
  const disclosure = settings.disclosureName
    ? `naming yourself as ${settings.disclosureName}, who works on the product`
    : "saying you work on the product";
  const searchLine =
    search.searchMode === "tavily"
      ? 'use the tool search_tavily (scope "posts" for posts, "web" for the product and companies). Do not use any other web search.'
      : "use your own web search tool.";
  return [
    `Find leads for this target: ${search.target}`,
    "Settings for this search:",
    `- Sites to search: ${domainsOf(settings.platforms).join(", ")}`,
    `- Maximum leads: ${settings.maxLeads}`,
    `- Draft tone: ${settings.draftTone}`,
    `- Disclosure line: put a line starting "disclosure:" in every draft, ${disclosure}.`,
    `- Search: ${searchLine}`,
  ].join("\n");
};

/**
 * Starts a search (DS-001): the target and settings are checked and the slot must be runnable, each refusing
 * without writing a row; then the row is written with the settings snapshot, then the agent starts with the search
 * ID as `launchRequestId`, so every binding names its search.
 */
export const createSearchLaunchService = (context: LeadRadarContext) => ({
  async start(rawTarget: string): Promise<{ searchId: string }> {
    const target = rawTarget.trim();
    if (target.length === 0 || target.length > MAX_TARGET_LENGTH) {
      throw new Error(`Type a website or product name, up to ${MAX_TARGET_LENGTH} characters.`);
    }
    // A refusal here (settings, key or setup missing or invalid) returns to the form and writes nothing.
    const { settings, searchMode } = await createSearchSettingsService(context).forNewSearch();
    const slot = await context.agentResources.requireRunnable(LEAD_FINDER_SLOT_KEY);

    const searchId = randomUUID();
    const search = withAppDatabase(context.storage.appDatabasePath, (db) => {
      const searches = createSearchRepository(db);
      searches.insertRunning({ searchId, target, createdAt: new Date().toISOString(), settings, searchMode });
      return searches.getById(searchId)!;
    });
    const lifecycle = createSearchLifecycleService(context);

    let binding;
    try {
      binding = await context.agentExecution.startAgent({
        launchRequestId: searchId,
        executionResourceRef: slot.executionResourceRef,
        launch: buildEffectiveAgentRunLaunch({ configuration: slot }),
        initialInput: { text: buildLaunchMessage(search) },
      });
    } catch (error) {
      // startAgent can throw after the framework already made the binding: the binding decides.
      binding = await context.agentExecution.findByLaunchRequestId(searchId);
      if (!binding) {
        await lifecycle.failLaunch(searchId, error instanceof Error ? error.message : String(error));
        return { searchId };
      }
    }

    await watchSearchRun({
      agentExecution: context.agentExecution,
      searchId,
      bindingId: binding.bindingId,
      receiver: lifecycle,
    });
    await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
    return { searchId };
  },
});
