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
import { createTavilyQueryRepository, type RecordedResult } from "../repositories/tavily-query-repository.js";
import { domainOf, isOnDomain, namesProduct, normalizeUrl, quoteFound } from "./quote-matcher.js";
import { createSearchLifecycleService } from "./search-lifecycle-service.js";
import { accept, loadSearch, NOT_RUNNING, refuse, searchIdOfCaller, type ToolOutcome } from "./tool-call.js";

/**
 * The recorded `posts` results a lead may come from: those for its URL that do not name the product. A URL that was
 * recorded more than once (from different queries, with different excerpts) is accepted when at least one of its
 * results does not name the product, as the hack day accepted it; only a URL whose every result names the product
 * is refused. The quote check uses the same results.
 */
const eligibleResults = (url: string, recorded: readonly RecordedResult[], productName: string): RecordedResult[] => {
  const wanted = normalizeUrl(url);
  return recorded.filter(
    (result) =>
      result.scope === "posts" &&
      normalizeUrl(result.url) === wanted &&
      !namesProduct(`${result.title} ${result.content}`, productName),
  );
};

/** `verified` when the quote is in the title and text of one of the lead's eligible results, else `unverified`. */
const quoteCheckOf = (quote: string, eligible: readonly RecordedResult[]): QuoteCheck =>
  eligible.some((result) => quoteFound(quote, `${result.title} ${result.content}`)) ? "verified" : "unverified";

/** The first refusal of a lead list's source rules (after the profile and the count), or null. */
const sourceRefusal = (
  leads: readonly LeadInput[],
  recorded: readonly RecordedResult[],
  search: { targetDomain: string | null; productName: string },
): string | null => {
  const posts = new Set(recorded.filter((result) => result.scope === "posts").map((result) => normalizeUrl(result.url)));
  const unsourced = leads.find((lead) => !posts.has(normalizeUrl(lead.url)));
  if (unsourced) return `Not from your posts searches: ${unsourced.url}. Use a url from search_tavily scope posts.`;
  // Without a target domain there is nothing to compare: the own-site check is skipped.
  const { targetDomain } = search;
  const own = targetDomain ? leads.find((lead) => isOnDomain(lead.url, targetDomain)) : undefined;
  if (own) return `This post is on the product's own site: ${own.url}`;
  const aware = leads.find((lead) => eligibleResults(lead.url, recorded, search.productName).length === 0);
  if (aware) return `This post already names the product: ${aware.url}`;
  return null;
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
          searches.setProfile(searchId, profile, profile.website ? domainOf(profile.website) : null);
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
            if (seen.has(normalizeUrl(lead.url))) return refuse(`Duplicate url: ${lead.url}`);
            seen.add(normalizeUrl(lead.url));
          }
          const recorded = tavily.listResults(searchId);
          const refusal = sourceRefusal(input.leads, recorded, { targetDomain: search.targetDomain, productName: search.profile.productName });
          if (refusal) return refuse(refusal);
          if (input.leads.length === 0) {
            if (input.queriesRun.length === 0) {
              return refuse("Run your searches first: an empty list needs the queries you ran.");
            }
            if (!tavily.hasPostsQuery(searchId)) {
              return refuse("Search with search_tavily scope posts before reporting no leads.");
            }
          }
          const rows: LeadRow[] = input.leads.map((lead, position) => ({
            leadId: randomUUID(),
            searchId,
            position,
            url: lead.url,
            platform: lead.platform,
            title: lead.title,
            kind: lead.kind,
            author: lead.author ?? null,
            postedAt: lead.postedAt ?? null,
            quote: lead.quote,
            score: lead.score,
            reason: lead.reason,
            quoteCheck: quoteCheckOf(lead.quote, eligibleResults(lead.url, recorded, search.profile!.productName)),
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
    async reportFailure(bindingId: string, input: { message: string }): Promise<ToolOutcome> {
      const searchId = await searchIdOfCaller(context, bindingId);
      const changed = await createSearchLifecycleService(context).reportAgentFailure(searchId, input.message);
      return changed ? accept("The failure was reported. Stop now.") : refuse(NOT_RUNNING);
    },
  };
};
