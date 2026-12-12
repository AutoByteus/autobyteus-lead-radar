import type { LeadInput, SearchProfile, SearchSettings, TavilyScope } from "../../src/backend/domain/lead-radar-model.js";
import { withAppDatabase } from "../../src/backend/repositories/app-database.js";
import { createSearchRepository } from "../../src/backend/repositories/search-repository.js";
import { createTavilyQueryRepository } from "../../src/backend/repositories/tavily-query-repository.js";
import type { LeadRadarContext } from "../../src/backend/domain/lead-radar-context.js";

export const profile: SearchProfile = {
  productName: "Cal.com",
  summary: "Open scheduling infrastructure.",
  problems: ["Back-and-forth to find a meeting time"],
  idealCustomer: "Small teams and freelancers",
  painPhrases: ["I still schedule by hand"],
};

export const lead = (n: number, score: number, extra: Partial<LeadInput> = {}): LeadInput => ({
  url: `https://www.reddit.com/r/smallbusiness/comments/post${n}/`,
  platform: "Reddit",
  title: `Post ${n}`,
  kind: "asking",
  quote: `quote number ${n}`,
  score,
  reason: `reason ${n}`,
  ...extra,
});

export const leadList = (scores: number[]): LeadInput[] => scores.map((score, index) => lead(index + 1, score));

export const queries = ["scheduling tool recommendation", "online booking for small business"];

export const settings: SearchSettings = {
  draftTone: "friendly",
  disclosureName: null,
  platforms: ["reddit", "hackernews"],
  maxLeads: 20,
};

/** Writes a running search row the way `startSearch` does, with the given settings. */
export const insertRunningSearch = (
  context: Pick<LeadRadarContext, "storage">,
  input: { searchId: string; request?: string; createdAt?: string; settings?: Partial<SearchSettings>; targetDomain?: string | null },
): void => {
  withAppDatabase(context.storage.appDatabasePath, (db) =>
    createSearchRepository(db).insertRunning({
      searchId: input.searchId,
      request: input.request ?? "cal.com",
      targetDomain: input.targetDomain === undefined ? "cal.com" : input.targetDomain,
      createdAt: input.createdAt ?? "2026-11-30T10:00:00.000Z",
      settings: { ...settings, ...input.settings },
    }),
  );
};

/** Records an answered Tavily query with its results, the way `search_tavily` does (the unit tests' stand-in). */
export const recordResults = (
  context: Pick<LeadRadarContext, "storage">,
  searchId: string,
  scope: TavilyScope,
  results: ReadonlyArray<{ url: string; title?: string; content: string }>,
  query = "q",
): void => {
  withAppDatabase(context.storage.appDatabasePath, (db) =>
    createTavilyQueryRepository(db).record({
      tavilyQueryId: `q-${Math.random().toString(36).slice(2)}`,
      searchId,
      scope,
      query,
      ranAt: new Date().toISOString(),
      results: results.map((result) => ({ title: "A post", ...result })),
    }),
  );
};

/** Records a `posts` result for each lead, carrying its title and its quote, so the lead has a source and verifies. */
export const recordLeadPosts = (context: Pick<LeadRadarContext, "storage">, searchId: string, leads: readonly LeadInput[]): void =>
  recordResults(
    context,
    searchId,
    "posts",
    leads.map((item) => ({ url: item.url, title: item.title, content: `They wrote: ${item.quote} and asked for tips.` })),
  );
