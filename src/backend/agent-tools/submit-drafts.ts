import type { ApplicationAgentToolHandler } from "@autobyteus/application-backend-sdk";
import { createSearchResultService } from "../services/search-result-service.js";
import { toToolResult } from "./tool-result.js";

export const submitDrafts: ApplicationAgentToolHandler = async (input, context) =>
  toToolResult(
    await createSearchResultService(context).submitDrafts(
      context.caller.bindingId,
      input as { drafts: Array<{ leadUrl: string; text: string }> },
    ),
  );
