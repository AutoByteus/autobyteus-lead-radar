import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSearchResultService } from "../src/backend/services/search-result-service.js";
import { createFakeAppContext, type FakeAppContext } from "./support/fake-app-context.js";
import { insertRunningSearch, lead, queries, leadList, profile, recordLeadPosts } from "./support/sample-results.js";

type SearchState = { status: string; failure_kind: string | null; failure_message: string | null; finished_at: string | null };

describe("SearchResultService: which result is accepted when", () => {
  let fake: FakeAppContext;
  let tools: ReturnType<typeof createSearchResultService>;
  let bindingId: string;
  const searchId = "search-1";

  const startRunning = () => {
    insertRunningSearch(fake.context, { searchId });
    bindingId = fake.addBinding(searchId).bindingId;
    // Every lead must come from a recorded posts result: the default leads (post1..post25) have one.
    recordLeadPosts(fake.context, searchId, leadList(Array.from({ length: 25 }, () => 5)));
  };
  const state = () =>
    fake.query<SearchState>("SELECT status, failure_kind, failure_message, finished_at FROM searches WHERE search_id = ?", searchId)[0]!;
  const leadCount = () => fake.query<{ n: number }>("SELECT COUNT(*) AS n FROM leads")[0]!.n;
  const draftCount = () => fake.query<{ n: number }>("SELECT COUNT(*) AS n FROM drafts")[0]!.n;

  beforeEach(() => {
    fake = createFakeAppContext();
    tools = createSearchResultService(fake.context);
    startRunning();
  });
  afterEach(() => fake.dispose());

  describe("submit_profile", () => {
    it("saves the profile found from the caller's binding and notifies", async () => {
      expect(await tools.submitProfile(bindingId, profile)).toMatchObject({ accepted: true });
      const [row] = fake.query<{ product_name: string; problems_json: string }>("SELECT product_name, problems_json FROM searches");
      expect(row).toEqual({ product_name: "Cal.com", problems_json: JSON.stringify(profile.problems) });
      expect(fake.calls.notifications).toEqual([{ topic: "search-changed", payload: { searchId } }]);
    });

    it("replaces the profile on a repeated call", async () => {
      await tools.submitProfile(bindingId, profile);
      await tools.submitProfile(bindingId, { ...profile, productName: "Cal.com v2" });
      expect(fake.query<{ product_name: string }>("SELECT product_name FROM searches")[0]!.product_name).toBe("Cal.com v2");
    });

    it("refuses after the leads were submitted, and writes nothing", async () => {
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: leadList([9]), queriesRun: queries });
      fake.calls.notifications.length = 0;
      expect(await tools.submitProfile(bindingId, { ...profile, productName: "Other" })).toEqual({
        accepted: false,
        text: "Leads were already submitted.",
      });
      expect(fake.query<{ product_name: string }>("SELECT product_name FROM searches")[0]!.product_name).toBe("Cal.com");
      expect(fake.calls.notifications).toEqual([]);
    });

    it("refuses when the search is not running", async () => {
      await tools.reportFailure(bindingId, { message: "x" });
      expect(await tools.submitProfile(bindingId, profile)).toEqual({ accepted: false, text: "This search is no longer running." });
    });

    it("throws when the binding is unknown (the model can never address another search)", async () => {
      await expect(tools.submitProfile("no-such-binding", profile)).rejects.toThrow(/No run is attached/);
    });
  });

  describe("submit_leads", () => {
    it("refuses before the profile", async () => {
      expect(await tools.submitLeads(bindingId, { leads: leadList([9]), queriesRun: queries })).toEqual({ accepted: false, text: "Submit the profile first." });
      expect(leadCount()).toBe(0);
    });

    it("saves the leads, records their arrival and keeps the submitted optional fields", async () => {
      await tools.submitProfile(bindingId, profile);
      const outcome = await tools.submitLeads(bindingId, {
        leads: [lead(1, 9, { author: "u/a", postedAt: "2026-11-09" }), lead(2, 3)],
        queriesRun: queries,
      });
      expect(outcome.accepted).toBe(true);
      expect(fake.query<{ author: string | null; posted_at: string | null }>("SELECT author, posted_at FROM leads ORDER BY position")).toEqual([
        { author: "u/a", posted_at: "2026-11-09" },
        { author: null, posted_at: null },
      ]);
      expect(fake.query<{ leads_submitted_at: string | null }>("SELECT leads_submitted_at FROM searches")[0]!.leads_submitted_at).not.toBeNull();
    });

    it("accepts exactly 20 leads and refuses 21 with nothing written", async () => {
      await tools.submitProfile(bindingId, profile);
      expect((await tools.submitLeads(bindingId, { leads: leadList(Array(20).fill(5)), queriesRun: queries })).accepted).toBe(true);
      expect(leadCount()).toBe(20);
      expect(await tools.submitLeads(bindingId, { leads: leadList(Array(21).fill(5)), queriesRun: queries })).toEqual({
        accepted: false,
        text: "At most 20 leads; you sent 21.",
      });
      expect(leadCount()).toBe(20);
    });

    it("refuses a duplicate url and names it", async () => {
      await tools.submitProfile(bindingId, profile);
      const outcome = await tools.submitLeads(bindingId, { leads: [lead(1, 9), lead(2, 8), lead(1, 7)], queriesRun: queries });
      expect(outcome).toEqual({ accepted: false, text: `Duplicate url: ${lead(1, 9).url}` });
      expect(leadCount()).toBe(0);
    });

    it("replaces the list on a repeated call, and accepts an empty list", async () => {
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: leadList([9, 8]), queriesRun: queries });
      await tools.submitLeads(bindingId, { leads: leadList([7]), queriesRun: queries });
      expect(leadCount()).toBe(1);
      await tools.submitLeads(bindingId, { leads: [], queriesRun: queries });
      expect(leadCount()).toBe(0);
    });
  });

  describe("submit_drafts", () => {
    const readyWith = async (scores: number[]) => {
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: leadList(scores), queriesRun: queries });
      fake.calls.notifications.length = 0;
    };
    const draftFor = (n: number) => ({ leadUrl: lead(n, 0).url, text: `draft ${n} (disclosure: I work on Cal.com)` });

    it("refuses before the leads", async () => {
      await tools.submitProfile(bindingId, profile);
      expect(await tools.submitDrafts(bindingId, { drafts: [] })).toEqual({ accepted: false, text: "Submit the leads first." });
    });

    it("completes the search with one pending draft per lead and notifies once", async () => {
      await readyWith([9, 8, 7, 3]);
      const outcome = await tools.submitDrafts(bindingId, { drafts: [draftFor(1), draftFor(2), draftFor(3)] });
      expect(outcome.accepted).toBe(true);
      expect(state()).toMatchObject({ status: "done", failure_kind: null });
      expect(state().finished_at).not.toBeNull();
      expect(fake.query<{ decision: string }>("SELECT decision FROM drafts").map((d) => d.decision)).toEqual(["pending", "pending", "pending"]);
      expect(fake.calls.notifications).toHaveLength(1);
    });

    it("refuses an unknown leadUrl, a lead below 5, and a repeated lead, writing nothing", async () => {
      await readyWith([9, 4, 8]);
      expect(await tools.submitDrafts(bindingId, { drafts: [{ leadUrl: "https://x.test/none", text: "t" }] })).toEqual({
        accepted: false,
        text: "Unknown leadUrl: https://x.test/none",
      });
      expect(await tools.submitDrafts(bindingId, { drafts: [draftFor(2)] })).toEqual({
        accepted: false,
        text: `Lead ${lead(2, 0).url} scores below 5.`,
      });
      expect(await tools.submitDrafts(bindingId, { drafts: [draftFor(1), draftFor(1)] })).toEqual({
        accepted: false,
        text: `Duplicate draft for leadUrl: ${lead(1, 0).url}`,
      });
      expect(draftCount()).toBe(0);
      expect(state().status).toBe("running");
    });

    it("requires min(5, leads scoring 5 or more) drafts", async () => {
      await readyWith([9, 8, 7, 6, 5, 5, 5, 2]);
      const wrong = await tools.submitDrafts(bindingId, { drafts: [draftFor(1), draftFor(2)] });
      expect(wrong).toEqual({ accepted: false, text: "Write exactly 5 drafts, one for each of the best leads scoring 5 or more." });
      expect((await tools.submitDrafts(bindingId, { drafts: [1, 2, 3, 4, 5].map(draftFor) })).accepted).toBe(true);
      expect(draftCount()).toBe(5);
    });

    it("accepts an empty list exactly when no lead scores 5 or more", async () => {
      await readyWith([4, 2]);
      expect((await tools.submitDrafts(bindingId, { drafts: [draftFor(1)] })).accepted).toBe(false);
      expect((await tools.submitDrafts(bindingId, { drafts: [] })).accepted).toBe(true);
      expect(state().status).toBe("done");
    });

    it("accepts nothing found: no leads and no drafts", async () => {
      await readyWith([]);
      expect((await tools.submitDrafts(bindingId, { drafts: [] })).accepted).toBe(true);
      expect(state().status).toBe("done");
    });

    it("refuses every later result once the search is done", async () => {
      await readyWith([9]);
      await tools.submitDrafts(bindingId, { drafts: [draftFor(1)] });
      const refusal = { accepted: false, text: "This search is no longer running." };
      expect(await tools.submitProfile(bindingId, profile)).toEqual(refusal);
      expect(await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).toEqual(refusal);
      expect(await tools.submitDrafts(bindingId, { drafts: [draftFor(1)] })).toEqual(refusal);
      expect(await tools.reportFailure(bindingId, { message: "late" })).toEqual(refusal);
      expect(state().status).toBe("done");
    });
  });

  describe("report_search_failure", () => {
    it("fails the search as agent_reported, with the agent's message", async () => {
      expect((await tools.reportFailure(bindingId, { message: "Tavily did not answer three times" })).accepted).toBe(true);
      expect(state()).toMatchObject({ status: "failed", failure_kind: "agent_reported", failure_message: "Tavily did not answer three times" });
    });

    it("keeps the message as sent", async () => {
      await tools.reportFailure(bindingId, { message: "site is down" });
      expect(state()).toMatchObject({ status: "failed", failure_kind: "agent_reported", failure_message: "site is down" });
    });

    it("refuses a second report and notifies only for the first", async () => {
      await tools.reportFailure(bindingId, { message: "first" });
      expect((await tools.reportFailure(bindingId, { message: "second" })).accepted).toBe(false);
      expect(state().failure_message).toBe("first");
      expect(fake.calls.notifications).toHaveLength(1);
    });
  });
});
