import type { ApplicationAgentToolHandler } from "@autobyteus/application-backend-sdk";
import type { SearchProfile } from "../domain/lead-radar-model.js";
import { createSearchResultService } from "../services/search-result-service.js";
import { toToolResult } from "./tool-result.js";

export const submitProfile: ApplicationAgentToolHandler = async (input, context) =>
  toToolResult(
    await createSearchResultService(context).submitProfile(context.caller.bindingId, input as SearchProfile),
  );
