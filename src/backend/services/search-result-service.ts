import { randomUUID } from "node:crypto";
import {
  MAX_DRAFTS_PER_SEARCH,
  MIN_DRAFT_SCORE,
  SEARCH_CHANGED_TOPIC,
  type LeadInput,
  type LeadRow,
  type QuoteCheck,
  type SearchProfile,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase, withTransaction } from "../repositories/app-database.js";
import { createDraftRepository } from "../repositories/draft-repository.js";
import { createLeadRepository } from "../repositories/lead-repository.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { createTavilyQueryRepository, type TavilyResultRow } from "../repositories/tavily-query-repository.js";
import { normalizeUrl, quoteFound } from "./quote-matcher.js";
import { createSearchLifecycleService } from "./search-lifecycle-service.js";
import { accept, loadSearch, NOT_RUNNING, refuse, searchIdOfCaller, type ToolOutcome } from "./tool-call.js";

/** The check of one lead's quote against what Lead Radar's own search returned for that URL. */
const quoteCheckOf = (lead: LeadInput, recorded: readonly TavilyResultRow[]): QuoteCheck => {
  const wanted = normalizeUrl(lead.url);
  const sameUrl = recorded.filter((result) => normalizeUrl(result.url) === wanted);
  if (sameUrl.length === 0) return "unchecked";
  return sameUrl.some((result) => quoteFound(lead.quote, result.content)) ? "verified" : "unverified";
};

/**
 * Owns which result the agent may deliver when, and their writes. A refusal writes nothing. The search is found
 * from the caller's binding; the model never passes an ID. Companies are in `company-result-service.ts`.
 */
export const createSearchResultService = (context: LeadRadarContext) => {
  const notifyIfAccepted = async (searchId: string, outcome: ToolOutcome): Promise<ToolOutcome> => {
    if (outcome.accepted) await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
    return outcome;
  };

  return {
    async submitProfile(bindingId: string, profile: SearchProfile): Promise<ToolOutcome> {
      const searchId = await searchIdOfCaller(context, bindingId);
      const outcome = withAppDatabase(context.storage.appDatabasePath, (db) =>
        withTransaction(db, () => {
          const searches = createSearchRepository(db);
          const search = loadSearch(searches, searchId);
          if (search.status !== "running") return refuse(NOT_RUNNING);
          if (search.leadsSubmittedAt !== null) return refuse("Leads were already submitted.");
          searches.setProfile(searchId, profile);
          return accept("Profile saved. Next, find the posts and call submit_leads.");
        }),
      );
      return notifyIfAccepted(searchId, outcome);
    },

    async submitLeads(
      bindingId: string,
      input: { leads: readonly LeadInput[]; queriesRun: readonly string[] },
    ): Promise<ToolOutcome> {
      const searchId = await searchIdOfCaller(context, bindingId);
      const outcome = withAppDatabase(context.storage.appDatabasePath, (db) =>
        withTransaction(db, () => {
          const searches = createSearchRepository(db);
          const tavily = createTavilyQueryRepository(db);
          const search = loadSearch(searches, searchId);
          if (search.status !== "running") return refuse(NOT_RUNNING);
          if (search.profile === null) return refuse("Submit the profile first.");
          const { maxLeads } = search.settings;
          if (input.leads.length > maxLeads) return refuse(`At most ${maxLeads} leads; you sent ${input.leads.length}.`);
          const seen = new Set<string>();
          for (const lead of input.leads) {
            if (seen.has(lead.url)) return refuse(`Duplicate url: ${lead.url}`);
            seen.add(lead.url);
          }
          if (input.leads.length === 0) {
            if (input.queriesRun.length === 0) {
              return refuse("Run your searches first: an empty list needs the queries you ran.");
            }
            if (search.searchMode === "tavily" && !tavily.hasPostsQuery(searchId)) {
              return refuse("Search with search_tavily (scope posts) before reporting no leads.");
            }
          }
          const recorded = tavily.listResults(searchId);
          const rows: LeadRow[] = input.leads.map((lead, position) => ({
            leadId: randomUUID(),
            searchId,
            position,
            url: lead.url,
            platform: lead.platform,
            title: lead.title,
            author: lead.author ?? null,
            postedAt: lead.postedAt ?? null,
            quote: lead.quote,
            score: lead.score,
            reason: lead.reason,
            quoteCheck: quoteCheckOf(lead, recorded),
          }));
          createLeadRepository(db).replaceForSearch(searchId, rows);
          searches.markLeadsSubmitted(searchId, new Date().toISOString(), input.queriesRun);
          const eligible = rows.filter((lead) => lead.score >= MIN_DRAFT_SCORE).length;
          return accept(
            `${rows.length} leads saved (${eligible} score ${MIN_DRAFT_SCORE} or more). Next, optionally call submit_companies, then call submit_drafts.`,
          );
        }),
      );
      return notifyIfAccepted(searchId, outcome);
    },

    async submitDrafts(
      bindingId: string,
      input: { drafts: ReadonlyArray<{ leadUrl: string; text: string }> },
    ): Promise<ToolOutcome> {
      const searchId = await searchIdOfCaller(context, bindingId);
      const outcome = withAppDatabase(context.storage.appDatabasePath, (db) =>
        withTransaction(db, () => {
          const searches = createSearchRepository(db);
          const search = loadSearch(searches, searchId);
          if (search.status !== "running") return refuse(NOT_RUNNING);
          if (search.leadsSubmittedAt === null) return refuse("Submit the leads first.");
          const leads = createLeadRepository(db).listBySearch(searchId);
          const leadByUrl = new Map(leads.map((lead) => [lead.url, lead]));
          const draftedUrls = new Set<string>();
          for (const draft of input.drafts) {
            const lead = leadByUrl.get(draft.leadUrl);
            if (!lead) return refuse(`Unknown leadUrl: ${draft.leadUrl}`);
            if (lead.score < MIN_DRAFT_SCORE) return refuse(`Lead ${draft.leadUrl} scores below ${MIN_DRAFT_SCORE}.`);
            if (draftedUrls.has(draft.leadUrl)) return refuse(`Duplicate draft for leadUrl: ${draft.leadUrl}`);
            draftedUrls.add(draft.leadUrl);
          }
          if (input.drafts.some((draft) => !draft.text.toLowerCase().includes("disclosure"))) {
            return refuse("Each draft needs a disclosure line containing the word 'disclosure'.");
          }
          const { disclosureName } = search.settings;
          if (disclosureName && input.drafts.some((draft) => !draft.text.toLowerCase().includes(disclosureName.toLowerCase()))) {
            return refuse(`Each draft's disclosure line must name ${disclosureName}.`);
          }
          const expected = Math.min(
            MAX_DRAFTS_PER_SEARCH,
            leads.filter((lead) => lead.score >= MIN_DRAFT_SCORE).length,
          );
          if (input.drafts.length !== expected) {
            return refuse(
              `Write exactly ${expected} drafts, one for each of the best leads scoring ${MIN_DRAFT_SCORE} or more.`,
            );
          }
          createDraftRepository(db).insertPending(
            input.drafts.map((draft) => ({
              draftId: randomUUID(),
              leadId: leadByUrl.get(draft.leadUrl)!.leadId,
              text: draft.text,
            })),
          );
          searches.complete(searchId, new Date().toISOString());
          return accept(`${input.drafts.length} drafts saved. The search is complete; do not call any more tools.`);
        }),
      );
      return notifyIfAccepted(searchId, outcome);
    },

    /** The failure is written by the lifecycle service's single conditional writer, which also notifies. */
    async reportFailure(
      bindingId: string,
      input: { reason: "no_web_search" | "other"; message: string },
    ): Promise<ToolOutcome> {
      const searchId = await searchIdOfCaller(context, bindingId);
      const changed = await createSearchLifecycleService(context).reportAgentFailure(searchId, input.reason, input.message);
      return changed ? accept("The failure was reported. Stop now.") : refuse(NOT_RUNNING);
    },
  };
};
