import { randomUUID } from "node:crypto";
import {
  MAX_DRAFTS_PER_SEARCH,
  MAX_LEADS_PER_SEARCH,
  MIN_DRAFT_SCORE,
  SEARCH_CHANGED_TOPIC,
  type LeadInput,
  type LeadRow,
  type SearchProfile,
  type SearchRow,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase, withTransaction } from "../repositories/app-database.js";
import { createDraftRepository } from "../repositories/draft-repository.js";
import { createLeadRepository } from "../repositories/lead-repository.js";
import { createSearchRepository } from "../repositories/search-repository.js";

/** What a tool call gets back: the agent reads `text` and corrects itself after a refusal. */
export type ToolOutcome = { accepted: boolean; text: string };

const accept = (text: string): ToolOutcome => ({ accepted: true, text });
const refuse = (text: string): ToolOutcome => ({ accepted: false, text });

const NOT_RUNNING = "This search is no longer running.";

/**
 * Owns which result the agent may deliver when, and their writes. A refusal writes nothing. The search is found
 * from the caller's binding (`launchRequestId` is the search ID); the model never passes an ID.
 */
export const createSearchResultService = (context: LeadRadarContext) => {
  const searchIdOf = async (bindingId: string): Promise<string> => {
    const binding = await context.agentExecution.get(bindingId);
    if (!binding) throw new Error(`No run is attached to binding ${bindingId}.`);
    return binding.launchRequestId;
  };

  const loadSearch = (searches: ReturnType<typeof createSearchRepository>, searchId: string): SearchRow => {
    const search = searches.getById(searchId);
    if (!search) throw new Error(`Search ${searchId} does not exist.`);
    return search;
  };

  const notifyIfAccepted = async (searchId: string, outcome: ToolOutcome): Promise<ToolOutcome> => {
    if (outcome.accepted) await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
    return outcome;
  };

  return {
    async submitProfile(bindingId: string, profile: SearchProfile): Promise<ToolOutcome> {
      const searchId = await searchIdOf(bindingId);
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

    async submitLeads(bindingId: string, input: { leads: readonly LeadInput[] }): Promise<ToolOutcome> {
      const searchId = await searchIdOf(bindingId);
      const outcome = withAppDatabase(context.storage.appDatabasePath, (db) =>
        withTransaction(db, () => {
          const searches = createSearchRepository(db);
          const search = loadSearch(searches, searchId);
          if (search.status !== "running") return refuse(NOT_RUNNING);
          if (search.profile === null) return refuse("Submit the profile first.");
          if (input.leads.length > MAX_LEADS_PER_SEARCH) {
            return refuse(`At most ${MAX_LEADS_PER_SEARCH} leads; you sent ${input.leads.length}.`);
          }
          const seen = new Set<string>();
          for (const lead of input.leads) {
            if (seen.has(lead.url)) return refuse(`Duplicate url: ${lead.url}`);
            seen.add(lead.url);
          }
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
          }));
          createLeadRepository(db).replaceForSearch(searchId, rows);
          searches.markLeadsSubmitted(searchId, new Date().toISOString());
          const eligible = rows.filter((lead) => lead.score >= MIN_DRAFT_SCORE).length;
          return accept(
            `${rows.length} leads saved (${eligible} score ${MIN_DRAFT_SCORE} or more). Next, call submit_drafts.`,
          );
        }),
      );
      return notifyIfAccepted(searchId, outcome);
    },

    async submitDrafts(
      bindingId: string,
      input: { drafts: ReadonlyArray<{ leadUrl: string; text: string }> },
    ): Promise<ToolOutcome> {
      const searchId = await searchIdOf(bindingId);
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

    async reportFailure(
      bindingId: string,
      input: { reason: "no_web_search" | "other"; message: string },
    ): Promise<ToolOutcome> {
      const searchId = await searchIdOf(bindingId);
      const changed = withAppDatabase(context.storage.appDatabasePath, (db) =>
        createSearchRepository(db).fail({
          searchId,
          kind: input.reason === "no_web_search" ? "no_web_search" : "agent_reported",
          message: input.message,
          finishedAt: new Date().toISOString(),
        }),
      );
      return notifyIfAccepted(
        searchId,
        changed ? accept("The failure was reported. Stop now.") : refuse(NOT_RUNNING),
      );
    },
  };
};
