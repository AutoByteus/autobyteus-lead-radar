import type { ApplicationAgentToolHandler } from "@autobyteus/application-backend-sdk";
import { createSearchResultService } from "../services/search-result-service.js";
import { toToolResult } from "./tool-result.js";

export const reportSearchFailure: ApplicationAgentToolHandler = async (input, context) =>
  toToolResult(
    await createSearchResultService(context).reportFailure(
      context.caller.bindingId,
      input as { reason: "no_web_search" | "other"; message: string },
    ),
  );
