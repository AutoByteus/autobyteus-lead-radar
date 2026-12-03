import { randomUUID } from "node:crypto";
import {
  MAX_COMPANIES_PER_SEARCH,
  SEARCH_CHANGED_TOPIC,
  type CompanyInput,
  type CompanyRow,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase, withTransaction } from "../repositories/app-database.js";
import { createCompanyRepository } from "../repositories/company-repository.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { createTavilyQueryRepository } from "../repositories/tavily-query-repository.js";
import { normalizeUrl } from "./quote-matcher.js";
import { accept, loadSearch, NOT_RUNNING, refuse, searchIdOfCaller, type ToolOutcome } from "./tool-call.js";

/**
 * The `submit_companies` rule. Companies are optional: the search completes without them. In `tavily` mode every
 * source link must be one of this search's recorded results, so a company is never shown with an invented source.
 */
export const createCompanyResultService = (context: LeadRadarContext) => ({
  async submitCompanies(bindingId: string, input: { companies: readonly CompanyInput[] }): Promise<ToolOutcome> {
    const searchId = await searchIdOfCaller(context, bindingId);
    const outcome = withAppDatabase(context.storage.appDatabasePath, (db) =>
      withTransaction(db, () => {
        const search = loadSearch(createSearchRepository(db), searchId);
        if (search.status !== "running") return refuse(NOT_RUNNING);
        if (search.profile === null) return refuse("Submit the profile first.");
        if (input.companies.length > MAX_COMPANIES_PER_SEARCH) {
          return refuse(`At most ${MAX_COMPANIES_PER_SEARCH} companies; you sent ${input.companies.length}.`);
        }
        if (search.searchMode === "tavily") {
          const recorded = new Set(createTavilyQueryRepository(db).listResults(searchId).map((result) => normalizeUrl(result.url)));
          const unknown = input.companies.find((company) => !recorded.has(normalizeUrl(company.sourceUrl)));
          if (unknown) return refuse(`Use a source link from your search results: ${unknown.sourceUrl}`);
        }
        const rows: CompanyRow[] = input.companies.map((company, position) => ({
          companyId: randomUUID(),
          searchId,
          position,
          name: company.name,
          website: company.website ?? null,
          signal: company.signal,
          reason: company.reason,
          sourceUrl: company.sourceUrl,
        }));
        createCompanyRepository(db).replaceForSearch(searchId, rows);
        return accept(`${rows.length} companies saved. Next, call submit_drafts.`);
      }),
    );
    if (outcome.accepted) await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
    return outcome;
  },
});
