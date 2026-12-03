import { DRAFT_DECISIONS, SEARCH_CHANGED_TOPIC, type DraftDecision } from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase } from "../repositories/app-database.js";
import { createDraftRepository } from "../repositories/draft-repository.js";

/** The user's edits and decisions on drafts; they may change at any time after the search is done. */
export const createDraftDecisionService = (context: LeadRadarContext) => {
  const change = async (draftId: string, write: (drafts: ReturnType<typeof createDraftRepository>) => void) => {
    const searchId = withAppDatabase(context.storage.appDatabasePath, (db) => {
      const drafts = createDraftRepository(db);
      const owner = drafts.findSearchId(draftId);
      if (owner === null) throw new Error("This draft does not exist.");
      write(drafts);
      return owner;
    });
    await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
  };

  return {
    saveDraftEdit: (input: { draftId: string; text: string }): Promise<void> => {
      if (input.text.trim().length === 0) throw new Error("A draft cannot be empty.");
      return change(input.draftId, (drafts) => drafts.saveEditedText(input.draftId, input.text));
    },

    setDraftDecision: (input: { draftId: string; decision: DraftDecision }): Promise<void> => {
      if (!DRAFT_DECISIONS.includes(input.decision)) {
        throw new Error(`Unknown decision: ${String(input.decision)}.`);
      }
      const decidedAt = input.decision === "pending" ? null : new Date().toISOString();
      return change(input.draftId, (drafts) => drafts.setDecision(input.draftId, input.decision, decidedAt));
    },
  };
};
