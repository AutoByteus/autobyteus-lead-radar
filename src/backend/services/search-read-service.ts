import type {
  CompanyView,
  LeadView,
  SearchDetail,
  SearchListItem,
  SearchRow,
  SearchStage,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase } from "../repositories/app-database.js";
import { createCompanyRepository } from "../repositories/company-repository.js";
import { createDraftRepository } from "../repositories/draft-repository.js";
import { createLeadRepository } from "../repositories/lead-repository.js";
import { createSearchRepository } from "../repositories/search-repository.js";

/** The one place the stage is derived: from what the agent has delivered so far. */
const stageOf = (search: SearchRow): SearchStage => {
  if (search.profile === null) return "reading_product";
  if (search.leadsSubmittedAt === null) return "finding_posts";
  return "writing_drafts";
};

export const createSearchReadService = (context: LeadRadarContext) => ({
  listSearches(): SearchListItem[] {
    return withAppDatabase(context.storage.appDatabasePath, (db) =>
      createSearchRepository(db).listWithLeadCounts(),
    );
  },

  /** The search with its results in the agent's order, whether chat work is open, and its conversation's binding. */
  async getSearch(searchId: string): Promise<SearchDetail> {
    const binding = await context.agentExecution.findByLaunchRequestId(searchId);
    return withAppDatabase(context.storage.appDatabasePath, (db) => {
      const search = createSearchRepository(db).getById(searchId);
      if (!search) throw new Error("This search does not exist.");
      const draftByLeadId = new Map(
        createDraftRepository(db).listBySearch(searchId).map((draft) => [draft.leadId, draft]),
      );
      const leads: LeadView[] = createLeadRepository(db)
        .listBySearch(searchId)
        .map(({ searchId: _searchId, position: _position, ...lead }) => {
          const draft = draftByLeadId.get(lead.leadId);
          return {
            ...lead,
            draft: draft
              ? {
                  draftId: draft.draftId,
                  text: draft.text,
                  editedText: draft.editedText,
                  decision: draft.decision,
                  decidedAt: draft.decidedAt,
                }
              : null,
          };
        });
      const companies: CompanyView[] = createCompanyRepository(db)
        .listBySearch(searchId)
        .map(({ searchId: _searchId, position: _position, ...company }) => company);
      return {
        searchId: search.searchId,
        request: search.request,
        status: search.status,
        stage: stageOf(search),
        createdAt: search.createdAt,
        finishedAt: search.finishedAt,
        failureKind: search.failureKind,
        failureMessage: search.failureMessage,
        settings: search.settings,
        profile: search.profile,
        queriesRun: search.queriesRun,
        leads,
        companies,
        working: search.chatWorkSince !== null,
        conversation: binding ? { bindingId: binding.bindingId } : null,
      };
    });
  },
});
