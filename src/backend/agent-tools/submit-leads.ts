import type { ApplicationAgentToolHandler } from "@autobyteus/application-backend-sdk";
import type { LeadInput } from "../domain/lead-radar-model.js";
import { createSearchResultService } from "../services/search-result-service.js";
import { toToolResult } from "./tool-result.js";

export const submitLeads: ApplicationAgentToolHandler = async (input, context) =>
  toToolResult(
    await createSearchResultService(context).submitLeads(
      context.caller.bindingId,
      input as { leads: LeadInput[]; queriesRun: string[] },
    ),
  );
