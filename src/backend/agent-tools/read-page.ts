import type { ApplicationAgentToolHandler } from "@autobyteus/application-backend-sdk";
import { createTavilySearchService } from "../services/tavily-search-service.js";
import { toToolResult } from "./tool-result.js";

export const readPage: ApplicationAgentToolHandler = async (input, context) =>
  toToolResult(await createTavilySearchService(context).readPage(context.caller.bindingId, input as { url: string }));
