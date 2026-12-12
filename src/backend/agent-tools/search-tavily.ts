import type { ApplicationAgentToolHandler } from "@autobyteus/application-backend-sdk";
import type { TavilyScope, TavilyTimeRange } from "../domain/lead-radar-model.js";
import { createTavilySearchService } from "../services/tavily-search-service.js";
import { toToolResult } from "./tool-result.js";

export const searchTavily: ApplicationAgentToolHandler = async (input, context) =>
  toToolResult(
    await createTavilySearchService(context).search(
      context.caller.bindingId,
      input as { query: string; scope: TavilyScope; timeRange?: TavilyTimeRange },
    ),
  );
