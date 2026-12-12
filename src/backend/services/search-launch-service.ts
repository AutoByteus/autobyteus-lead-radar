import { randomUUID } from "node:crypto";
import { buildEffectiveAgentRunLaunch } from "@autobyteus/application-backend-sdk";
import {
  LEAD_FINDER_SLOT_KEY,
  MAX_REQUEST_LENGTH,
  SEARCH_CHANGED_TOPIC,
  type SearchRow,
} from "../domain/lead-radar-model.js";
import { REQUEST_PREFIX, SETTINGS_HEADING } from "../domain/launch-message.js";
import { domainsOf } from "../domain/platforms.js";
import type { LeadRadarContext } from "../domain/lead-radar-context.js";
import { withAppDatabase } from "../repositories/app-database.js";
import { createSearchRepository } from "../repositories/search-repository.js";
import { domainOf, websiteIn } from "./quote-matcher.js";
import { createSearchLifecycleService } from "./search-lifecycle-service.js";
import { createSearchSettingsService } from "./search-settings-service.js";
import { unwatchSearchRun, watchSearchRun } from "./search-run-monitor.js";
import { runInSearchQueue } from "./search-work-queue.js";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The first message of the run, built from the stored search only: the row is the one source of the settings. */
export const buildLaunchMessage = (search: Pick<SearchRow, "request" | "settings">): string => {
  const { settings } = search;
  const disclosure = settings.disclosureName
    ? `naming yourself as ${settings.disclosureName}, who works on the product`
    : "saying you work on the product";
  return [
    `${REQUEST_PREFIX}${search.request}`,
    SETTINGS_HEADING,
    `- Sites to search: ${domainsOf(settings.platforms).join(", ")}`,
    `- Maximum leads: ${settings.maxLeads}`,
    `- Draft tone: ${settings.draftTone}`,
    `- Disclosure line: put a line starting "disclosure:" in every draft, ${disclosure}.`,
    "- Web access: only Lead Radar's tools read_web_page and search_tavily. Do not use any other web search or page reader.",
  ].join("\n");
};

/**
 * Starts a search (DS-001): the user's sentence (the request) and the settings are checked and the slot must be
 * runnable, each refusing without writing a row; then the row is written with the settings snapshot, then the agent
 * starts with the search ID as `launchRequestId`, so every binding names its search. A web address in the sentence is
 * the product's site (else the agent's profile gives it). In the search's queue the run starts without input, the worker
 * follows it, and only then is the launch message sent (CRR-003 CR-004): a first turn that ends at once is still seen,
 * and its end is handled after the launch. A refused first message fails the launch with the node's words and ends the run.
 */
export const createSearchLaunchService = (context: LeadRadarContext) => ({
  async start(rawRequest: string): Promise<{ searchId: string }> {
    const request = String(rawRequest ?? "").trim();
    if (request.length === 0) throw new Error("Write a website, a product name or a sentence about it.");
    if (request.length > MAX_REQUEST_LENGTH) {
      throw new Error(`That is ${request.length.toLocaleString("en-US")} characters. Keep it to ${MAX_REQUEST_LENGTH.toLocaleString("en-US")}.`);
    }
    // A refusal here (settings, key or setup missing or invalid) returns to the form and writes nothing.
    const settings = await createSearchSettingsService(context).forNewSearch();
    const slot = await context.agentResources.requireRunnable(LEAD_FINDER_SLOT_KEY);

    const searchId = randomUUID();
    const search = withAppDatabase(context.storage.appDatabasePath, (db) => {
      const searches = createSearchRepository(db);
      const website = websiteIn(request);
      searches.insertRunning({
        searchId,
        request,
        targetDomain: website ? domainOf(website) : null,
        createdAt: new Date().toISOString(),
        settings,
      });
      return searches.getById(searchId)!;
    });
    const lifecycle = createSearchLifecycleService(context);

    await runInSearchQueue(searchId, async () => {
      let binding;
      try {
        binding = await context.agentExecution.startAgent({
          launchRequestId: searchId,
          executionResourceRef: slot.executionResourceRef,
          launch: buildEffectiveAgentRunLaunch({ configuration: slot }),
        });
      } catch (error) {
        // startAgent can throw after the framework already made the binding: the binding decides.
        binding = await context.agentExecution.findByLaunchRequestId(searchId);
        if (!binding) {
          await lifecycle.failLaunch(searchId, messageOf(error));
          return;
        }
      }

      const followed = await watchSearchRun({
        agentExecution: context.agentExecution, searchId, bindingId: binding.bindingId, receiver: lifecycle,
      });
      if (!followed) return; // the queued `followFailed` fails the search and ends the run
      try {
        await context.agentExecution.sendInput({
          address: { bindingId: binding.bindingId, memberAddress: null },
          input: { text: buildLaunchMessage(search) },
        });
      } catch (error) {
        await lifecycle.failLaunch(searchId, messageOf(error));
        await context.agentExecution.terminate(binding.bindingId);
        await unwatchSearchRun(searchId);
        return;
      }
      await context.publishNotification(SEARCH_CHANGED_TOPIC, { searchId });
    });
    return { searchId };
  },
});
