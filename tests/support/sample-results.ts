import type { LeadInput, SearchMode, SearchProfile, SearchSettings } from "../../src/backend/domain/lead-radar-model.js";
import { withAppDatabase } from "../../src/backend/repositories/app-database.js";
import { createSearchRepository } from "../../src/backend/repositories/search-repository.js";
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
  quote: `quote ${n}`,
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
  input: { searchId: string; target?: string; createdAt?: string; settings?: Partial<SearchSettings>; searchMode?: SearchMode },
): void => {
  withAppDatabase(context.storage.appDatabasePath, (db) =>
    createSearchRepository(db).insertRunning({
      searchId: input.searchId,
      target: input.target ?? "cal.com",
      createdAt: input.createdAt ?? "2026-11-30T10:00:00.000Z",
      settings: { ...settings, ...input.settings },
      searchMode: input.searchMode ?? "runtime",
    }),
  );
};
