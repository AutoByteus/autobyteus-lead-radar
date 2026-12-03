import { randomUUID } from "node:crypto";
import { buildEffectiveAgentRunLaunch } from "@autobyteus/application-backend-sdk";
import {
  LEAD_FINDER_SLOT_KEY,
  SEARCH_CHANGED_TOPIC,
} from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase } from "../repositories/app-database.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { createSearchLifecycleService } from "./search-lifecycle-service.js";
import { watchSearchRun } from "./search-run-monitor.js";

const MAX_TARGET_LENGTH = 300;

/**
 * Starts a search (DS-001): the slot must be runnable, then the row is written, then the agent starts with the
 * search ID as `launchRequestId`, so every binding names its search.
 */
export const createSearchLaunchService = (context: LeadRadarContext) => ({
  async start(rawTarget: string): Promise<{ searchId: string }> {
    const target = rawTarget.trim();
    if (target.length === 0 || target.length > MAX_TARGET_LENGTH) {
      throw new Error(`Enter a company website or a product name (1 to ${MAX_TARGET_LENGTH} characters).`);
    }
    // A refusal here (setup missing or invalid) returns to the form and writes nothing.
    const slot = await context.agentResources.requireRunnable(LEAD_FINDER_SLOT_KEY);

    const searchId = randomUUID();
    withAppDatabase(context.storage.appDatabasePath, (db) =>
      createSearchRepository(db).insertRunning({ searchId, target, createdAt: new Date().toISOString() }),
    );
    const lifecycle = createSearchLifecycleService(context);

    let binding;
    try {
      binding = await context.agentExecution.startAgent({
        launchRequestId: searchId,
        executionResourceRef: slot.executionResourceRef,
        launch: buildEffectiveAgentRunLaunch({ configuration: slot }),
        initialInput: { text: `Find leads for this target: ${target}` },
      });
    } catch (error) {
      // startAgent can throw after the framework already made the binding: the binding decides.
      binding = await context.agentExecution.findByLaunchRequestId(searchId);
      if (!binding) {
        await lifecycle.failLaunch(searchId, error instanceof Error ? error.message : String(error));
        return { searchId };
      }
    }

    await watchSearchRun({
      agentExecution: context.agentExecution,
      searchId,
      bindingId: binding.bindingId,
      receiver: lifecycle,
    });
    await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
    return { searchId };
  },
});
