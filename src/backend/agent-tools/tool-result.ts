import type { ApplicationAgentToolResult } from "@autobyteus/application-backend-sdk";
import type { ToolOutcome } from "../services/search-result-service.js";

/** A refusal is a tool error carrying its reason, so the agent can correct its input. */
export const toToolResult = (outcome: ToolOutcome): ApplicationAgentToolResult => ({
  content: [{ type: "text", text: outcome.text }],
  ...(outcome.accepted ? {} : { isError: true }),
});
