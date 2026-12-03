import { randomUUID } from "node:crypto";
import { ApplicationConfigurationError } from "@autobyteus/application-backend-sdk";
import {
  MAX_QUERY_LENGTH,
  SEARCH_CHANGED_TOPIC,
  TAVILY_KEY_FIELD,
  type TavilyScope,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { domainsOf } from "../domain/platforms.js";
import { withAppDatabase, withTransaction } from "../repositories/app-database.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { createTavilyQueryRepository } from "../repositories/tavily-query-repository.js";
import { createSearchLifecycleService } from "./search-lifecycle-service.js";
import { createTavilyClient, type TavilyClient } from "./tavily-client.js";
import { accept, loadSearch, NOT_RUNNING, refuse, searchIdOfCaller, type ToolOutcome } from "./tool-call.js";

const MESSAGE_KEY_UNREADABLE =
  "Lead Radar could not read your Tavily key during this search. Check it in Lead Radar's settings, or remove it to use your runtime's own search.";
const MESSAGE_KEY_REFUSED =
  "Tavily refused your API key. Replace it in Lead Radar's settings, or remove it to use your runtime's own search.";
const MESSAGE_NO_CREDITS =
  "Your Tavily plan has no credits left. Add credits at Tavily, or remove the key in Lead Radar's settings to use your runtime's own search.";

const stopped = (message: string): ToolOutcome => refuse(`The search has stopped: ${message}`);

/**
 * The only code that resolves the Tavily key and calls Tavily (DS-008). The key lives in this function between
 * `resolveSecret` and the request; it is never stored, logged, returned or put in a message. Every Tavily outcome
 * maps to a fixed text, so Tavily's own error text never reaches the agent or the page.
 */
export const createTavilySearchService = (
  context: LeadRadarContext,
  client: TavilyClient = createTavilyClient(),
) => {
  const lifecycle = createSearchLifecycleService(context);

  return {
    async search(bindingId: string, input: { query: string; scope: TavilyScope }): Promise<ToolOutcome> {
      const searchId = await searchIdOfCaller(context, bindingId);
      const search = withAppDatabase(context.storage.appDatabasePath, (db) => loadSearch(createSearchRepository(db), searchId));
      if (search.status !== "running") return refuse(NOT_RUNNING);
      if (search.searchMode !== "tavily") return refuse("This search does not use Tavily; use your own web search.");
      if (input.query.length > MAX_QUERY_LENGTH) return refuse(`The query is longer than ${MAX_QUERY_LENGTH} characters.`);

      let apiKey: string;
      try {
        apiKey = (await context.configuration.resolveSecret(TAVILY_KEY_FIELD)).reveal();
      } catch (error) {
        if (!(error instanceof ApplicationConfigurationError)) throw error;
        await lifecycle.failTavily(searchId, MESSAGE_KEY_UNREADABLE);
        return stopped(MESSAGE_KEY_UNREADABLE);
      }

      const outcome = await client.search({
        apiKey,
        query: input.query,
        scope: input.scope,
        domains: domainsOf(search.settings.platforms),
      });
      switch (outcome.kind) {
        case "key_refused":
          await lifecycle.failTavily(searchId, MESSAGE_KEY_REFUSED);
          return stopped(MESSAGE_KEY_REFUSED);
        case "no_credits":
          await lifecycle.failTavily(searchId, MESSAGE_NO_CREDITS);
          return stopped(MESSAGE_NO_CREDITS);
        case "bad_query":
          return refuse("Tavily could not run this query; change the query.");
        case "unavailable":
          return refuse(
            "Tavily did not answer; try again in a moment. After three failed tries, call report_search_failure with reason other.",
          );
        case "answered":
          break;
      }

      // The search may have ended while Tavily answered: write only while it still runs.
      const recorded = withAppDatabase(context.storage.appDatabasePath, (db) =>
        withTransaction(db, () => {
          if (createSearchRepository(db).getById(searchId)?.status !== "running") return false;
          createTavilyQueryRepository(db).record({
            tavilyQueryId: randomUUID(),
            searchId,
            scope: input.scope,
            query: input.query,
            ranAt: new Date().toISOString(),
            results: outcome.results,
          });
          return true;
        }),
      );
      if (!recorded) return refuse(NOT_RUNNING);
      await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
      return accept(JSON.stringify(outcome.results));
    },
  };
};
