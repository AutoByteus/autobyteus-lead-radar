import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSearchResultService, FIRST_SEARCH_COMPLETE } from "../../src/backend/services/search-result-service.js";
import { createFakeAppContext, type FakeAppContext } from "../support/fake-app-context.js";
import { insertRunningSearch, lead, queries, leadList, profile, recordLeadPosts } from "../support/sample-results.js";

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
  const leadUrls = () => fake.query<{ url: string }>("SELECT url FROM leads ORDER BY position").map((row) => row.url);
  /** Chat work is open: the user sent a chat message on this search (the lifecycle service sets it). */
  const openChatWork = () => fake.query("UPDATE searches SET chat_work_since = '2026-11-30T11:00:00.000Z' WHERE search_id = ?", searchId);
  const WORK_STOPPED = { accepted: false, text: "The work on this search has stopped." };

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

    it("refuses when the work on the search has stopped", async () => {
      await tools.reportFailure(bindingId, { message: "x" });
      expect(await tools.submitProfile(bindingId, profile)).toEqual(WORK_STOPPED);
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

    it("keeps the agent's order, not the score order (DEC-003)", async () => {
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: [lead(1, 3), lead(2, 9), lead(3, 6)], queriesRun: queries });
      expect(leadUrls()).toEqual([lead(1, 0).url, lead(2, 0).url, lead(3, 0).url]);
    });

    it("adds new leads after the others on a later call, and refuses an empty or a known one (UC-006)", async () => {
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: leadList([9, 8]), queriesRun: queries });
      expect(await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).toEqual({ accepted: false, text: "Send at least one new lead." });
      const known = { ...lead(2, 5), url: "https://reddit.com/r/smallbusiness/comments/post2" };
      expect(await tools.submitLeads(bindingId, { leads: [lead(3, 7), known], queriesRun: queries })).toEqual({
        accepted: false,
        text: `Already in this search: ${known.url}. Send only new posts.`,
      });
      expect(leadCount()).toBe(2);
      const added = await tools.submitLeads(bindingId, { leads: [lead(3, 7), lead(4, 2)], queriesRun: queries });
      expect(added).toEqual({
        accepted: true,
        text: "2 leads added after the others (1 score 5 or more). To change the order, call rank_leads.",
      });
      expect(leadUrls()).toEqual([1, 2, 3, 4].map((n) => lead(n, 0).url));
    });

    it("accepts an empty first list", async () => {
      await tools.submitProfile(bindingId, profile);
      expect((await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).accepted).toBe(true);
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
      expect(outcome).toEqual({ accepted: true, text: `3 drafts saved. ${FIRST_SEARCH_COMPLETE}` });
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

    it("refuses every later result once the search is done and no chat work is open", async () => {
      await readyWith([9]);
      await tools.submitDrafts(bindingId, { drafts: [draftFor(1)] });
      expect(await tools.submitProfile(bindingId, profile)).toEqual(WORK_STOPPED);
      expect(await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).toEqual(WORK_STOPPED);
      expect(await tools.submitDrafts(bindingId, { drafts: [draftFor(1)] })).toEqual(WORK_STOPPED);
      expect(await tools.rankLeads(bindingId, { leadUrls: [lead(1, 0).url] })).toEqual(WORK_STOPPED);
      expect(await tools.rewriteDrafts(bindingId, { drafts: [draftFor(1)] })).toEqual(WORK_STOPPED);
      expect(await tools.reportFailure(bindingId, { message: "late" })).toEqual({ accepted: false, text: "This search is no longer running." });
      expect(state().status).toBe("done");
    });

    it("adds 1 to 5 drafts during chat work, for leads without one, and keeps the search done", async () => {
      await readyWith([9, 8, 7, 6, 6, 6, 6]);
      await tools.submitDrafts(bindingId, { drafts: [1, 2, 3, 4, 5].map(draftFor) });
      openChatWork();
      expect(await tools.submitDrafts(bindingId, { drafts: [draftFor(1)] })).toEqual({
        accepted: false,
        text: `This lead already has a draft: ${lead(1, 0).url}. To change it, call rewrite_drafts.`,
      });
      expect(await tools.submitDrafts(bindingId, { drafts: [] })).toEqual({
        accepted: false,
        text: "Send 1 to 5 drafts, for leads without one scoring 5 or more.",
      });
      expect(await tools.submitDrafts(bindingId, { drafts: [draftFor(6)] })).toEqual({ accepted: true, text: "1 draft added." });
      expect(draftCount()).toBe(6);
      expect(state().status).toBe("done");
    });

    it("checks the disclosure of added drafts too", async () => {
      await readyWith([9, 8]);
      await tools.submitDrafts(bindingId, { drafts: [draftFor(1), draftFor(2)] });
      fake.query("DELETE FROM drafts WHERE lead_id = (SELECT lead_id FROM leads WHERE url = ?)", lead(2, 0).url);
      openChatWork();
      expect((await tools.submitDrafts(bindingId, { drafts: [{ leadUrl: lead(2, 0).url, text: "no word here" }] })).accepted).toBe(false);
    });
  });

  describe("chat work (autobyteus-789: a chat message on a finished search)", () => {
    beforeEach(async () => {
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: leadList([9, 8, 7]), queriesRun: queries });
      await tools.submitDrafts(bindingId, { drafts: [1, 2, 3].map((n) => ({ leadUrl: lead(n, 0).url, text: `draft ${n} (disclosure: I work on Cal.com)` })) });
      openChatWork();
      fake.calls.notifications.length = 0;
    });

    it("lets the tools work on a done search while chat work is open, and notifies each accepted call", async () => {
      expect((await tools.submitLeads(bindingId, { leads: [lead(4, 6)], queriesRun: queries })).accepted).toBe(true);
      expect(fake.calls.notifications).toEqual([{ topic: "search-changed", payload: { searchId } }]);
      expect(state().status).toBe("done");
    });

    it("refuses a new profile once leads exist", async () => {
      expect(await tools.submitProfile(bindingId, profile)).toEqual({ accepted: false, text: "Leads were already submitted." });
    });

    it("rank_leads puts every lead in the agent's order", async () => {
      const order = [3, 1, 2].map((n) => lead(n, 0).url);
      expect(await tools.rankLeads(bindingId, { leadUrls: order })).toEqual({ accepted: true, text: "3 leads put in your order." });
      expect(leadUrls()).toEqual(order);
    });

    it("rank_leads refuses a missing, a repeated or an unknown lead, writing nothing", async () => {
      const [one, two, three] = [1, 2, 3].map((n) => lead(n, 0).url);
      expect(await tools.rankLeads(bindingId, { leadUrls: [two, one] })).toEqual({ accepted: false, text: `Every lead exactly once; missing: ${three}.` });
      expect(await tools.rankLeads(bindingId, { leadUrls: [two, one, two, three] })).toEqual({ accepted: false, text: `Every lead exactly once; twice: ${two}.` });
      expect(await tools.rankLeads(bindingId, { leadUrls: [two, one, three, "https://x.test/other"] })).toEqual({
        accepted: false,
        text: "Not a lead of this search: https://x.test/other.",
      });
      expect(leadUrls()).toEqual([one, two, three]);
      expect(fake.calls.notifications).toEqual([]);
    });

    it("rank_leads refuses a search without leads", async () => {
      fake.query("DELETE FROM drafts");
      fake.query("DELETE FROM leads");
      expect(await tools.rankLeads(bindingId, { leadUrls: [] })).toEqual({ accepted: false, text: "This search has no leads to rank." });
    });

    it("rewrite_drafts replaces the text, drops the user's edit and decision, and the draft waits again (DEC-007)", async () => {
      const draftId = fake.query<{ draft_id: string }>("SELECT draft_id FROM drafts d JOIN leads l ON l.lead_id = d.lead_id WHERE l.url = ?", lead(1, 0).url)[0]!.draft_id;
      fake.query("UPDATE drafts SET edited_text = 'mine', decision = 'approved', decided_at = '2026-11-30T12:00:00.000Z' WHERE draft_id = ?", draftId);
      const outcome = await tools.rewriteDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 0).url, text: "shorter (disclosure: I work on Cal.com)" }] });
      expect(outcome).toEqual({ accepted: true, text: "1 draft rewritten; each waits for the user's decision again." });
      expect(fake.query("SELECT text, edited_text, decision, decided_at FROM drafts WHERE draft_id = ?", draftId)).toEqual([
        { text: "shorter (disclosure: I work on Cal.com)", edited_text: null, decision: "pending", decided_at: null },
      ]);
    });

    it("rewrite_drafts refuses an empty call, a lead without a draft, an unknown lead and a missing disclosure", async () => {
      await tools.submitLeads(bindingId, { leads: [lead(4, 6)], queriesRun: queries });
      expect(await tools.rewriteDrafts(bindingId, { drafts: [] })).toEqual({ accepted: false, text: "Send at least one draft to rewrite." });
      expect(await tools.rewriteDrafts(bindingId, { drafts: [{ leadUrl: lead(4, 0).url, text: "x disclosure" }] })).toEqual({
        accepted: false,
        text: `This lead has no draft: ${lead(4, 0).url}. To write one, call submit_drafts.`,
      });
      expect(await tools.rewriteDrafts(bindingId, { drafts: [{ leadUrl: "https://x.test/none", text: "x disclosure" }] })).toEqual({
        accepted: false,
        text: "Unknown leadUrl: https://x.test/none",
      });
      expect((await tools.rewriteDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 0).url, text: "no word" }] })).accepted).toBe(false);
    });

    it("report_search_failure is for the first search only", async () => {
      expect(await tools.reportFailure(bindingId, { message: "chat" })).toEqual({ accepted: false, text: "This search is no longer running." });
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
