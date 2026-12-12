import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MAX_DRAFTS_PER_SEARCH,
  MIN_DRAFT_SCORE,
  SEARCH_CHANGED_TOPIC,
  type LeadInput,
  type QuoteCheck,
  type SearchProfile,
  type SearchRow,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase, withTransaction } from "../repositories/app-database.js";
import { createDraftRepository } from "../repositories/draft-repository.js";
import { createLeadRepository } from "../repositories/lead-repository.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { createTavilyQueryRepository, type RecordedResult } from "../repositories/tavily-query-repository.js";
import { domainOf, isOnDomain, namesProduct, normalizeUrl, quoteFound } from "./quote-matcher.js";
import { createSearchLifecycleService } from "./search-lifecycle-service.js";
import { disclosureRefusal } from "./draft-rules.js";
import { accept, canWork, countOf, loadSearch, NOT_RUNNING, refuse, searchIdOfCaller, WORK_STOPPED, type ToolOutcome } from "./tool-call.js";

/**
 * The recorded `posts` results a lead may come from: those for its URL that do not name the product. A URL that was
 * recorded more than once (from different queries, with different excerpts) is accepted when at least one of its
 * results does not name the product, as the hack day accepted it; only a URL whose every result names the product
 * is refused. The quote check uses the same results.
 */
/**
 * The end of the first search's turn, in the first `submit_drafts` reply (CRR-005 CR-008). It ends only this turn: the
 * reply stays in the run's context, and the chat that follows uses the tools ("The chat" in `agent.md`).
 */
export const FIRST_SEARCH_COMPLETE =
  "The first search is complete: end this turn now and write nothing more in it. When the user writes in the chat later, use the tools as the chat asks.";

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

/** The first URL that appears twice, or null. */
const repeatedUrl = (urls: readonly string[], key: (url: string) => string = (url) => url): string | null => {
  const seen = new Set<string>();
  for (const url of urls) {
    if (seen.has(key(url))) return url;
    seen.add(key(url));
  }
  return null;
};

/**
 * Owns which result the agent may deliver when, and their writes. A refusal writes nothing. The search is found
 * from the caller's binding; the model never passes an ID. Every tool works while the search has work open (`canWork`:
 * the first search, or chat work). The first lead list and the first drafts follow the first search's rules; later
 * calls add to them (autobyteus-789), `rank_leads` reorders and `rewrite_drafts` replaces texts. Companies are in
 * `company-result-service.ts`.
 */
export const createSearchResultService = (context: LeadRadarContext) => {
  const notifyIfAccepted = async (searchId: string, outcome: ToolOutcome): Promise<ToolOutcome> => {
    if (outcome.accepted) await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
    return outcome;
  };

  /** One tool call's transaction on the caller's search: refused when it has no work open. */
  const withWork = async (
    bindingId: string,
    fn: (db: DatabaseSync, search: SearchRow, searches: ReturnType<typeof createSearchRepository>) => ToolOutcome,
  ): Promise<ToolOutcome> => {
    const searchId = await searchIdOfCaller(context, bindingId);
    const outcome = withAppDatabase(context.storage.appDatabasePath, (db) =>
      withTransaction(db, () => {
        const searches = createSearchRepository(db);
        const search = loadSearch(searches, searchId);
        return canWork(search) ? fn(db, search, searches) : refuse(WORK_STOPPED);
      }),
    );
    return notifyIfAccepted(searchId, outcome);
  };

  return {
    submitProfile: (bindingId: string, profile: SearchProfile): Promise<ToolOutcome> =>
      withWork(bindingId, (_db, search, searches) => {
        if (search.leadsSubmittedAt !== null) return refuse("Leads were already submitted.");
        searches.setProfile(search.searchId, profile, profile.website ? domainOf(profile.website) : null);
        return accept("Profile saved. Next, find the posts and call submit_leads.");
      }),

    /**
     * The first call delivers the first list (the empty-list rules apply); once leads were submitted, a call adds
     * 1..maxLeads leads whose URLs are new to the search, after the others.
     */
    submitLeads: (bindingId: string, input: { leads: readonly LeadInput[]; queriesRun: readonly string[] }): Promise<ToolOutcome> =>
      withWork(bindingId, (db, search, searches) => {
        const { searchId } = search;
        const tavily = createTavilyQueryRepository(db);
        if (search.profile === null) return refuse("Submit the profile first.");
        const { maxLeads } = search.settings;
        if (input.leads.length > maxLeads) return refuse(`At most ${maxLeads} leads; you sent ${input.leads.length}.`);
        const duplicate = repeatedUrl(input.leads.map((lead) => lead.url), normalizeUrl);
        if (duplicate) return refuse(`Duplicate url: ${duplicate}`);
        const adding = search.leadsSubmittedAt !== null;
        const leads = createLeadRepository(db);
        if (adding) {
          if (input.leads.length === 0) return refuse("Send at least one new lead.");
          const known = new Set(leads.listBySearch(searchId).map((lead) => normalizeUrl(lead.url)));
          const old = input.leads.find((lead) => known.has(normalizeUrl(lead.url)));
          if (old) return refuse(`Already in this search: ${old.url}. Send only new posts.`);
        }
        const recorded = tavily.listResults(searchId);
        const refusal = sourceRefusal(input.leads, recorded, { targetDomain: search.targetDomain, productName: search.profile.productName });
        if (refusal) return refuse(refusal);
        if (!adding && input.leads.length === 0) {
          if (input.queriesRun.length === 0) return refuse("Run your searches first: an empty list needs the queries you ran.");
          if (!tavily.hasPostsQuery(searchId)) return refuse("Search with search_tavily scope posts before reporting no leads.");
        }
        const rows = input.leads.map((lead) => ({
          leadId: randomUUID(),
          searchId,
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
        leads.appendForSearch(searchId, rows);
        const eligible = rows.filter((lead) => lead.score >= MIN_DRAFT_SCORE).length;
        if (adding) {
          return accept(
            `${countOf(rows.length, "lead", "leads")} added after the others (${eligible} score ${MIN_DRAFT_SCORE} or more). To change the order, call rank_leads.`,
          );
        }
        searches.markLeadsSubmitted(searchId, new Date().toISOString(), input.queriesRun);
        return accept(
          `${rows.length} leads saved (${eligible} score ${MIN_DRAFT_SCORE} or more). Next, optionally call submit_companies, then call submit_drafts.`,
        );
      }),

    /** Every lead of the search exactly once, in the agent's new order. */
    rankLeads: (bindingId: string, input: { leadUrls: readonly string[] }): Promise<ToolOutcome> =>
      withWork(bindingId, (db, search) => {
        const leads = createLeadRepository(db);
        const current = leads.listBySearch(search.searchId);
        if (current.length === 0) return refuse("This search has no leads to rank.");
        const twice = repeatedUrl(input.leadUrls);
        if (twice) return refuse(`Every lead exactly once; twice: ${twice}.`);
        const leadByUrl = new Map(current.map((lead) => [lead.url, lead]));
        const unknown = input.leadUrls.find((url) => !leadByUrl.has(url));
        if (unknown) return refuse(`Not a lead of this search: ${unknown}.`);
        const ranked = new Set(input.leadUrls);
        const missing = current.find((lead) => !ranked.has(lead.url));
        if (missing) return refuse(`Every lead exactly once; missing: ${missing.url}.`);
        leads.setOrder(search.searchId, input.leadUrls.map((url) => leadByUrl.get(url)!.leadId));
        return accept(`${current.length} leads put in your order.`);
      }),

    /**
     * The first drafts of a running first search follow its exact rule and complete it. Otherwise a call adds drafts for
     * leads that have none: each scoring 5 or more, at most 5 per call.
     */
    submitDrafts: (bindingId: string, input: { drafts: ReadonlyArray<{ leadUrl: string; text: string }> }): Promise<ToolOutcome> =>
      withWork(bindingId, (db, search, searches) => {
        const { searchId } = search;
        if (search.leadsSubmittedAt === null) return refuse("Submit the leads first.");
        const leads = createLeadRepository(db).listBySearch(searchId);
        const leadByUrl = new Map(leads.map((lead) => [lead.url, lead]));
        const drafts = createDraftRepository(db);
        const drafted = new Set(drafts.listBySearch(searchId).map((draft) => draft.leadId));
        const first = search.status === "running" && drafted.size === 0;
        for (const draft of input.drafts) {
          const lead = leadByUrl.get(draft.leadUrl);
          if (!lead) return refuse(`Unknown leadUrl: ${draft.leadUrl}`);
          if (lead.score < MIN_DRAFT_SCORE) return refuse(`Lead ${draft.leadUrl} scores below ${MIN_DRAFT_SCORE}.`);
          if (drafted.has(lead.leadId)) return refuse(`This lead already has a draft: ${draft.leadUrl}. To change it, call rewrite_drafts.`);
        }
        const duplicate = repeatedUrl(input.drafts.map((draft) => draft.leadUrl));
        if (duplicate) return refuse(`Duplicate draft for leadUrl: ${duplicate}`);
        const disclosure = disclosureRefusal(input.drafts.map((draft) => draft.text), search.settings);
        if (disclosure) return refuse(disclosure);
        if (first) {
          const expected = Math.min(MAX_DRAFTS_PER_SEARCH, leads.filter((lead) => lead.score >= MIN_DRAFT_SCORE).length);
          if (input.drafts.length !== expected) {
            return refuse(`Write exactly ${expected} drafts, one for each of the best leads scoring ${MIN_DRAFT_SCORE} or more.`);
          }
        } else if (input.drafts.length === 0 || input.drafts.length > MAX_DRAFTS_PER_SEARCH) {
          return refuse(`Send 1 to ${MAX_DRAFTS_PER_SEARCH} drafts, for leads without one scoring ${MIN_DRAFT_SCORE} or more.`);
        }
        drafts.insertPending(
          input.drafts.map((draft) => ({ draftId: randomUUID(), leadId: leadByUrl.get(draft.leadUrl)!.leadId, text: draft.text })),
        );
        if (!first) return accept(`${countOf(input.drafts.length, "draft", "drafts")} added.`);
        searches.complete(searchId, new Date().toISOString());
        return accept(`${input.drafts.length} drafts saved. ${FIRST_SEARCH_COMPLETE}`);
      }),

    /** Replaces the text of existing drafts; each waits for the user's decision again (DEC-007). */
    rewriteDrafts: (bindingId: string, input: { drafts: ReadonlyArray<{ leadUrl: string; text: string }> }): Promise<ToolOutcome> =>
      withWork(bindingId, (db, search) => {
        if (input.drafts.length === 0) return refuse("Send at least one draft to rewrite.");
        const leadByUrl = new Map(createLeadRepository(db).listBySearch(search.searchId).map((lead) => [lead.url, lead]));
        const drafts = createDraftRepository(db);
        const draftByLeadId = new Map(drafts.listBySearch(search.searchId).map((draft) => [draft.leadId, draft]));
        for (const draft of input.drafts) {
          const lead = leadByUrl.get(draft.leadUrl);
          if (!lead) return refuse(`Unknown leadUrl: ${draft.leadUrl}`);
          if (!draftByLeadId.has(lead.leadId)) return refuse(`This lead has no draft: ${draft.leadUrl}. To write one, call submit_drafts.`);
        }
        const duplicate = repeatedUrl(input.drafts.map((draft) => draft.leadUrl));
        if (duplicate) return refuse(`Duplicate draft for leadUrl: ${duplicate}`);
        const disclosure = disclosureRefusal(input.drafts.map((draft) => draft.text), search.settings);
        if (disclosure) return refuse(disclosure);
        for (const draft of input.drafts) {
          drafts.rewrite(draftByLeadId.get(leadByUrl.get(draft.leadUrl)!.leadId)!.draftId, draft.text);
        }
        return accept(`${countOf(input.drafts.length, "draft", "drafts")} rewritten; each waits for the user's decision again.`);
      }),

    /** The failure is written by the lifecycle service's single conditional writer, which also notifies. */
    async reportFailure(bindingId: string, input: { message: string }): Promise<ToolOutcome> {
      const searchId = await searchIdOfCaller(context, bindingId);
      const changed = await createSearchLifecycleService(context).reportAgentFailure(searchId, input.message);
      return changed ? accept("The failure was reported. Stop now.") : refuse(NOT_RUNNING);
    },
  };
};
