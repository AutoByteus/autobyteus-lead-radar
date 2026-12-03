import type { ApplicationEventHandler } from "@autobyteus/application-backend-sdk";
import { createSearchLifecycleService, type SearchRunEnd } from "../services/search-lifecycle-service.js";

const END_BY_FAMILY: Partial<Record<string, SearchRunEnd>> = {
  RUN_FAILED: "failed",
  RUN_TERMINATED: "terminated",
  RUN_ORPHANED: "orphaned",
};

/** One handler for runFailed, runTerminated and runOrphaned: each says its run ended. */
export const onRunEnded: ApplicationEventHandler = async ({ event }, context) => {
  const end = END_BY_FAMILY[event.family];
  if (!end) throw new Error(`Lead Radar does not handle ${event.family} events.`);
  await createSearchLifecycleService(context).onRunEnded(event.binding, end);
};
