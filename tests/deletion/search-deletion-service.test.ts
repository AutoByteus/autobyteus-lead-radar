import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCompanyResultService } from "../../src/backend/services/company-result-service.js";
import { createSearchDeletionService } from "../../src/backend/services/search-deletion-service.js";
import { createSearchLaunchService } from "../../src/backend/services/search-launch-service.js";
import { createSearchLifecycleService } from "../../src/backend/services/search-lifecycle-service.js";
import { createSearchReadService } from "../../src/backend/services/search-read-service.js";
import { createSearchResultService } from "../../src/backend/services/search-result-service.js";
import { unwatchSearchRun } from "../../src/backend/services/search-run-monitor.js";
import { createFakeAppContext, type FakeAppContext } from "../support/fake-app-context.js";
import { insertRunningSearch, lead, profile, queries, recordLeadPosts, recordResults } from "../support/sample-results.js";

const TABLES = ["searches", "leads", "drafts", "companies", "tavily_queries", "tavily_results"] as const;

/**
 * autobyteus-80 UC-001 (DEC-002): the user deletes a search, in any state, after confirming on the page. Its run goes
 * first through AutoByteus (`agentExecution.delete`), then the search's rows in one transaction, then the page is told.
 */
describe("Deleting a search (autobyteus-80 UC-001)", () => {
  let fake: FakeAppContext;
  const startedSearchIds: string[] = [];

  const counts = () => Object.fromEntries(TABLES.map((table) => [table, fake.query<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)[0]!.n]));
  const bindingOf = (searchId: string) => [...fake.bindings.values()].find((binding) => binding.launchRequestId === searchId) ?? null;
  const listed = () => createSearchReadService(fake.context).listSearches().map((search) => search.searchId);

  /** A finished search with everything a search stores: profile, leads, a draft, a company and Tavily rows. */
  const doneSearch = async (searchId: string) => {
    insertRunningSearch(fake.context, { searchId, request: `${searchId}.com`, createdAt: "2026-12-09T09:00:00.000Z" });
    const bindingId = fake.addBinding(searchId).bindingId;
    const results = createSearchResultService(fake.context);
    await results.submitProfile(bindingId, profile);
    recordResults(fake.context, searchId, "news", [{ url: "https://news.example/1", content: "Company 1 is hiring" }]);
    await createCompanyResultService(fake.context).submitCompanies(bindingId, { companies: [{
      name: "Company 1", reason: "is hiring", signal: "hiring", sourceUrl: "https://news.example/1", website: "https://company1.example",
    }] });
    recordLeadPosts(fake.context, searchId, [lead(1, 9)]);
    await results.submitLeads(bindingId, { leads: [lead(1, 9)], queriesRun: queries });
    await results.submitDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 9).url, text: "a draft (disclosure: I work on Cal.com)" }] });
    return bindingId;
  };

  beforeEach(() => {
    fake = createFakeAppContext();
  });
  afterEach(async () => {
    for (const searchId of startedSearchIds.splice(0)) await unwatchSearchRun(searchId);
    fake.dispose();
  });

  it("AC-001: deletes a done search's run, then every row it stored, and tells the page", async () => {
    const bindingId = await doneSearch("s1");
    await doneSearch("s2");
    expect((await createSearchReadService(fake.context).getSearch("s1")).status).toBe("done");
    const before = counts();
    expect(Object.values(before).every((count) => count >= 2)).toBe(true);
    fake.calls.notifications.length = 0;

    await createSearchDeletionService(fake.context).delete("s1");

    expect(fake.calls.delete).toEqual([bindingId]);
    expect(bindingOf("s1")).toBeNull();
    expect(listed()).toEqual(["s2"]);
    expect(counts()).toEqual(Object.fromEntries(TABLES.map((table) => [table, before[table]! / 2])));
    expect(fake.calls.notifications).toEqual([{ topic: "search-changed", payload: { searchId: "s1" } }]);
  });

  it("AC-002: deletes a running search: AutoByteus stops and deletes its run, the watch ends, and a late run event changes nothing", async () => {
    const { searchId } = await createSearchLaunchService(fake.context).start("cal.com");
    startedSearchIds.push(searchId);
    const binding = bindingOf(searchId)!;
    expect(fake.calls.subscribe).toEqual([binding.bindingId]);

    await createSearchDeletionService(fake.context).delete(searchId);

    expect(fake.calls.delete).toEqual([binding.bindingId]);
    expect(fake.calls.unsubscribe).toEqual([binding.bindingId]);
    expect(listed()).toEqual([]);
    fake.calls.notifications.length = 0;
    await createSearchLifecycleService(fake.context).onRunEnded({ ...binding, status: "TERMINATED" }, { family: "terminated", reason: "user_stopped" });
    expect(listed()).toEqual([]);
    expect(fake.calls.notifications).toEqual([]);
  });

  it("AC-003: deletes a search whose launch failed (no run) without asking AutoByteus", async () => {
    insertRunningSearch(fake.context, { searchId: "no-run", request: "cal.com", createdAt: "2026-12-09T09:00:00.000Z" });
    await createSearchLifecycleService(fake.context).failLaunch("no-run", "No runtime");

    await createSearchDeletionService(fake.context).delete("no-run");

    expect(fake.calls.delete).toEqual([]);
    expect(listed()).toEqual([]);
  });

  it("AC-004: when AutoByteus refuses the run's delete, the search stays with all its data; a retry after it recovers deletes it", async () => {
    const bindingId = await doneSearch("s1");
    const before = counts();
    fake.calls.notifications.length = 0;
    fake.behavior.deleteError = new Error("This run can't be deleted while a run it delegated to is working.");

    await expect(createSearchDeletionService(fake.context).delete("s1")).rejects.toThrow("a run it delegated to is working");

    expect(counts()).toEqual(before);
    expect(bindingOf("s1")?.bindingId).toBe(bindingId);
    expect(fake.calls.notifications).toEqual([]);

    fake.behavior.deleteError = null;
    await createSearchDeletionService(fake.context).delete("s1");
    expect(listed()).toEqual([]);
    expect(fake.calls.delete).toEqual([bindingId, bindingId]);
  });

  it("AC-004: when the rows cannot be deleted after the run was, the search stays listed with its rows; deleting again completes", async () => {
    const bindingId = await doneSearch("s1");
    const before = counts();
    // The search's Tavily rows cannot be deleted (their table is renamed away): the transaction rolls back.
    fake.query("ALTER TABLE tavily_results RENAME TO tavily_results_held");

    await expect(createSearchDeletionService(fake.context).delete("s1")).rejects.toThrow();

    expect(bindingOf("s1")).toBeNull();
    expect(listed()).toEqual(["s1"]);
    fake.query("ALTER TABLE tavily_results_held RENAME TO tavily_results");
    expect(counts()).toEqual(before);

    await createSearchDeletionService(fake.context).delete("s1");
    expect(listed()).toEqual([]);
    expect(Object.values(counts()).every((count) => count === 0)).toBe(true);
    expect(fake.calls.delete).toEqual([bindingId]);
  });
});
