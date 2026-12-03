import type { ApplicationHandlerContext } from "@autobyteus/application-backend-sdk";

/** What every Lead Radar service needs from the handler context (also what `lifecycle.onStart` receives). */
export type LeadRadarContext = Pick<
  ApplicationHandlerContext,
  "storage" | "publishNotification" | "agentExecution" | "agentResources" | "configuration"
>;
