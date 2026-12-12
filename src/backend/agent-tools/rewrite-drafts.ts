import type { ApplicationAgentToolHandler } from "@autobyteus/application-backend-sdk";
import { createSearchResultService } from "../services/search-result-service.js";
import { toToolResult } from "./tool-result.js";

export const rewriteDrafts: ApplicationAgentToolHandler = async (input, context) =>
  toToolResult(
    await createSearchResultService(context).rewriteDrafts(
      context.caller.bindingId,
      input as { drafts: Array<{ leadUrl: string; text: string }> },
    ),
  );
