import type { ApplicationEventHandler } from "@autobyteus/application-backend-sdk";
import { createSearchLifecycleService, type SearchRunEnd } from "../services/search-lifecycle-service.js";

const END_BY_FAMILY: Partial<Record<string, SearchRunEnd["family"]>> = {
  RUN_FAILED: "failed",
  RUN_TERMINATED: "terminated",
  RUN_ORPHANED: "orphaned",
};

/** The `reason` of a run end's payload (RUN_TERMINATED: why it ended, e.g. `idle_shutdown`), or null. */
const reasonOf = (payload: unknown): string | null => {
  const reason = (payload as { reason?: unknown } | null)?.reason;
  return typeof reason === "string" ? reason : null;
};

/** One handler for runFailed, runTerminated and runOrphaned: each says its run ended. */
export const onRunEnded: ApplicationEventHandler = async ({ event }, context) => {
  const family = END_BY_FAMILY[event.family];
  if (!family) throw new Error(`Lead Radar does not handle ${event.family} events.`);
  await createSearchLifecycleService(context).onRunEnded(event.binding, { family, reason: reasonOf(event.payload) });
};
