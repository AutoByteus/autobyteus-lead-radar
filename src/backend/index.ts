import { defineApplication } from "@autobyteus/application-backend-sdk";
import { rankLeads } from "./agent-tools/rank-leads.js";
import { readWebPage } from "./agent-tools/read-web-page.js";
import { reportSearchFailure } from "./agent-tools/report-search-failure.js";
import { rewriteDrafts } from "./agent-tools/rewrite-drafts.js";
import { searchTavily } from "./agent-tools/search-tavily.js";
import { submitCompanies } from "./agent-tools/submit-companies.js";
import { submitDrafts } from "./agent-tools/submit-drafts.js";
import { submitLeads } from "./agent-tools/submit-leads.js";
import { submitProfile } from "./agent-tools/submit-profile.js";
import type { DraftDecision } from "./domain/lead-radar-model.js";
import { onRunEnded } from "./event-handlers/on-run-ended.js";
import { createDraftDecisionService } from "./services/draft-decision-service.js";
import { createSearchChatService, type ContinueChat } from "./services/search-chat-service.js";
import { createSearchDeletionService } from "./services/search-deletion-service.js";
import { createSearchLaunchService } from "./services/search-launch-service.js";
import { createSearchLifecycleService } from "./services/search-lifecycle-service.js";
import { createSearchReadService } from "./services/search-read-service.js";
import { createSearchSettingsService } from "./services/search-settings-service.js";

export default defineApplication({
  definitionContractVersion: "7",
  lifecycle: {
    onStart: (context) => createSearchLifecycleService(context).recoverOnStart(),
  },
  queries: {
    getSettings: (_input, context) => createSearchSettingsService(context).summary(),
    listSearches: (_input, context) => createSearchReadService(context).listSearches(),
    getSearch: (input, context) =>
      createSearchReadService(context).getSearch((input as { searchId: string }).searchId),
  },
  commands: {
    startSearch: (input, context) =>
      createSearchLaunchService(context).start((input as { request: string }).request),
    continueChat: (input, context) =>
      createSearchChatService(context).continueChat(input as ContinueChat),
    sendChatMessage: (input, context) => {
      const { searchId, text } = input as { searchId: string; text: string };
      return createSearchChatService(context).send(searchId, text);
    },
    stopSearch: (input, context) =>
      createSearchLifecycleService(context).stop((input as { searchId: string }).searchId),
    deleteSearch: async (input, context) => {
      await createSearchDeletionService(context).delete((input as { searchId: string }).searchId);
      return null;
    },
    saveDraftEdit: (input, context) =>
      createDraftDecisionService(context).saveDraftEdit(input as { draftId: string; text: string }),
    setDraftDecision: (input, context) =>
      createDraftDecisionService(context).setDraftDecision(
        input as { draftId: string; decision: DraftDecision },
      ),
  },
  agentToolHandlers: {
    submit_profile: submitProfile,
    read_web_page: readWebPage,
    search_tavily: searchTavily,
    submit_leads: submitLeads,
    submit_companies: submitCompanies,
    submit_drafts: submitDrafts,
    rank_leads: rankLeads,
    rewrite_drafts: rewriteDrafts,
    report_search_failure: reportSearchFailure,
  },
  eventHandlers: {
    runFailed: onRunEnded,
    runTerminated: onRunEnded,
    runOrphaned: onRunEnded,
  },
});
