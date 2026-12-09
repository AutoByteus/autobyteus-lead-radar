import { SEARCH_CHANGED_TOPIC } from "../domain/lead-radar-model.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase, withTransaction } from "../repositories/app-database.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { unwatchSearchRun } from "./search-run-monitor.js";

/**
 * Owns deleting a search (DEC-002): any search, running or not. Its run goes first, through AutoByteus
 * (`agentExecution.delete` stops a running one, then deletes its binding, run, folder and memory), then the search's own
 * rows in one write transaction. A run that cannot be deleted rejects before any row is touched, so the search stays as
 * it was and the page shows why; rows that cannot be deleted after the run was leave the search listed, and deleting it
 * again completes (the run's delete then finds nothing and resolves).
 */
export const createSearchDeletionService = (context: LeadRadarContext) => ({
  async delete(searchId: string): Promise<void> {
    const binding = await context.agentExecution.findByLaunchRequestId(searchId);
    if (binding) await context.agentExecution.delete(binding.bindingId);
    await unwatchSearchRun(searchId);
    withAppDatabase(context.storage.appDatabasePath, (db) =>
      withTransaction(db, () => createSearchRepository(db).deleteSearch(searchId)),
    );
    await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
  },
});
