import type { ApplicationAgentToolHandler } from "@autobyteus/application-backend-sdk";
import type { CompanyInput } from "../domain/lead-radar-model.js";
import { createCompanyResultService } from "../services/company-result-service.js";
import { toToolResult } from "./tool-result.js";

export const submitCompanies: ApplicationAgentToolHandler = async (input, context) =>
  toToolResult(
    await createCompanyResultService(context).submitCompanies(
      context.caller.bindingId,
      input as { companies: CompanyInput[] },
    ),
  );
