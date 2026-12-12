import type { ApplicationAgentToolHandler } from "@autobyteus/application-backend-sdk";
import { createSearchResultService } from "../services/search-result-service.js";
import { toToolResult } from "./tool-result.js";

export const rankLeads: ApplicationAgentToolHandler = async (input, context) =>
  toToolResult(
    await createSearchResultService(context).rankLeads(context.caller.bindingId, input as { leadUrls: string[] }),
  );
