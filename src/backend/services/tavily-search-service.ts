import { randomUUID } from "node:crypto";
import { ApplicationConfigurationError } from "@autobyteus/application-backend-sdk";
import {
  MAX_QUERY_LENGTH,
  SEARCH_CHANGED_TOPIC,
  TAVILY_KEY_FIELD,
  type SearchRow,
  type TavilyScope,
  type TavilyTimeRange,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { domainsOf, type PlatformGroup } from "../domain/platforms.js";
import { withAppDatabase, withTransaction } from "../repositories/app-database.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { createTavilyQueryRepository } from "../repositories/tavily-query-repository.js";
import { createSearchLifecycleService } from "./search-lifecycle-service.js";
import {
  createTavilyClient,
  type TavilyAnsweredResult,
  type TavilyClient,
  type TavilyFailure,
  type TavilySearchRequest,
} from "./tavily-client.js";
import { accept, canWork, loadSearch, refuse, searchIdOfCaller, WORK_STOPPED, type ToolOutcome } from "./tool-call.js";

const MESSAGE_KEY_UNREADABLE =
  "Lead Radar could not read your Tavily key during this search. Check it in Lead Radar's settings.";
const MESSAGE_KEY_REFUSED = "Tavily refused your API key. Replace it in Lead Radar's settings.";
const MESSAGE_NO_CREDITS =
  "Your Tavily plan has no credits left. Add credits at Tavily, or try again when your credits renew.";
const MESSAGE_BAD_QUERY = "Tavily could not run this query; change the query.";
const MESSAGE_BAD_PAGE = "Tavily could not read this page.";
const MESSAGE_UNAVAILABLE =
  "Tavily did not answer; try again in a moment. After three failed tries, call report_search_failure.";
const MESSAGE_SITE_UNKNOWN =
  "The product's website is not known yet: search the web for it, or put it in your profile.";

/** A page read returns at most this many characters (the hack day cut the profile's page the same way). */
const MAX_PAGE_CHARACTERS = 7_000;

const DISCUSSION_RESULTS = 8;
const ARTICLE_RESULTS = 4;
const SITE_RESULTS = 5;
const OTHER_RESULTS = 8;

const stopped = (message: string): ToolOutcome => refuse(`The search has stopped: ${message}`);

/**
 * The requests of one `search_tavily` call (the hack day's parameters). A `posts` call is the hack day's two grouped
 * requests over the search's own sites, discussion first, so long articles cannot crowd the discussions out. `posts`
 * looks back a year unless the agent narrows it (`timeRange`), which also narrows `news`.
 */
const requestsFor = (
  search: SearchRow,
  scope: TavilyScope,
  query: string,
  timeRange: TavilyTimeRange | undefined,
): Array<Omit<TavilySearchRequest, "apiKey">> => {
  switch (scope) {
    case "posts": {
      const group = (platformGroup: PlatformGroup, maxResults: number) => {
        const includeDomains = domainsOf(search.settings.platforms, platformGroup);
        return includeDomains.length === 0
          ? []
          : [{ query, searchDepth: "advanced" as const, maxResults, includeDomains, timeRange: timeRange ?? "year" }];
      };
      return [...group("discussion", DISCUSSION_RESULTS), ...group("article", ARTICLE_RESULTS)];
    }
    case "site":
      return [{ query, searchDepth: "basic", maxResults: SITE_RESULTS, includeDomains: [search.targetDomain ?? ""] }];
    case "news":
      return [{ query, searchDepth: "basic", maxResults: OTHER_RESULTS, topic: "news", ...(timeRange ? { timeRange } : {}) }];
    case "web":
      return [{ query, searchDepth: "basic", maxResults: OTHER_RESULTS }];
  }
};

/** A key or credit failure of any request fails the whole call, even when another request answered. */
const decisiveFailure = (failures: readonly TavilyFailure[]): TavilyFailure | null =>
  failures.find((failure) => failure.kind === "key_refused") ?? failures.find((failure) => failure.kind === "no_credits") ?? null;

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

  /** The running search of the caller and the key, or the outcome that ends the call. */
  const begin = async (
    bindingId: string,
  ): Promise<{ searchId: string; search: SearchRow; resolveKey: () => Promise<string | ToolOutcome> } | ToolOutcome> => {
    const searchId = await searchIdOfCaller(context, bindingId);
    const search = withAppDatabase(context.storage.appDatabasePath, (db) => loadSearch(createSearchRepository(db), searchId));
    if (!canWork(search)) return refuse(WORK_STOPPED);
    return {
      searchId,
      search,
      resolveKey: async () => {
        try {
          return (await context.configuration.resolveSecret(TAVILY_KEY_FIELD)).reveal();
        } catch (error) {
          if (!(error instanceof ApplicationConfigurationError)) throw error;
          await lifecycle.failTavily(searchId, MESSAGE_KEY_UNREADABLE);
          return stopped(MESSAGE_KEY_UNREADABLE);
        }
      },
    };
  };

  /** The outcome of a key or credit failure: it fails the search; the agent is told the search has stopped. */
  const stopForFailure = async (searchId: string, failure: TavilyFailure): Promise<ToolOutcome | null> => {
    if (failure.kind === "key_refused") {
      await lifecycle.failTavily(searchId, MESSAGE_KEY_REFUSED);
      return stopped(MESSAGE_KEY_REFUSED);
    }
    if (failure.kind === "no_credits") {
      await lifecycle.failTavily(searchId, MESSAGE_NO_CREDITS);
      return stopped(MESSAGE_NO_CREDITS);
    }
    return null;
  };

  return {
    /** The results go to the agent with the date each source reports (`publishedDate`, or null); the date is not recorded. */
    async search(bindingId: string, input: { query: string; scope: TavilyScope; timeRange?: TavilyTimeRange }): Promise<ToolOutcome> {
      const started = await begin(bindingId);
      if ("accepted" in started) return started;
      const { searchId, search, resolveKey } = started;
      if (input.query.length > MAX_QUERY_LENGTH) return refuse(`The query is longer than ${MAX_QUERY_LENGTH} characters.`);
      if (input.scope === "site" && !search.targetDomain) return refuse(MESSAGE_SITE_UNKNOWN);

      const apiKey = await resolveKey();
      if (typeof apiKey !== "string") return apiKey;

      const outcomes = await Promise.all(
        requestsFor(search, input.scope, input.query, input.timeRange).map((request) => client.search({ ...request, apiKey })),
      );
      const failures = outcomes.filter((outcome): outcome is TavilyFailure => outcome.kind !== "answered");
      const decisive = decisiveFailure(failures);
      if (decisive) return (await stopForFailure(searchId, decisive)) ?? refuse(MESSAGE_UNAVAILABLE);

      // Results of the requests in order: for `posts`, the discussion group before the article group.
      const results: TavilyAnsweredResult[] = outcomes.flatMap((outcome) => (outcome.kind === "answered" ? outcome.results : []));
      if (outcomes.every((outcome) => outcome.kind !== "answered")) {
        return refuse(failures.some((failure) => failure.kind === "bad_query") ? MESSAGE_BAD_QUERY : MESSAGE_UNAVAILABLE);
      }

      // The search's work may have ended while Tavily answered: write only while it is still open.
      const recorded = withAppDatabase(context.storage.appDatabasePath, (db) =>
        withTransaction(db, () => {
          const current = createSearchRepository(db).getById(searchId);
          if (!current || !canWork(current)) return false;
          createTavilyQueryRepository(db).record({
            tavilyQueryId: randomUUID(),
            searchId,
            scope: input.scope,
            query: input.query,
            ranAt: new Date().toISOString(),
            results,
          });
          return true;
        }),
      );
      if (!recorded) return refuse(WORK_STOPPED);
      await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
      return accept(JSON.stringify(results));
    },

    /** One page through Tavily's extract, for the profile only: not recorded, so no lead or company can cite it. */
    async readWebPage(bindingId: string, input: { url: string }): Promise<ToolOutcome> {
      const started = await begin(bindingId);
      if ("accepted" in started) return started;
      const { searchId, resolveKey } = started;

      const apiKey = await resolveKey();
      if (typeof apiKey !== "string") return apiKey;

      const outcome = await client.extract({ apiKey, url: input.url });
      if (outcome.kind === "answered") {
        return outcome.text.trim() ? accept(outcome.text.slice(0, MAX_PAGE_CHARACTERS)) : refuse(MESSAGE_BAD_PAGE);
      }
      const stop = await stopForFailure(searchId, outcome);
      if (stop) return stop;
      return refuse(outcome.kind === "bad_query" ? MESSAGE_BAD_PAGE : MESSAGE_UNAVAILABLE);
    },
  };
};
