import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDraftDecisionService } from "../../src/backend/services/draft-decision-service.js";
import { createSearchReadService } from "../../src/backend/services/search-read-service.js";
import { createSearchResultService } from "../../src/backend/services/search-result-service.js";
import { createFakeAppContext, type FakeAppContext } from "../support/fake-app-context.js";
import { insertRunningSearch, lead, queries, profile, recordLeadPosts } from "../support/sample-results.js";

describe("Search read and draft decisions", () => {
  let fake: FakeAppContext;
  const insertSearch = (searchId: string, createdAt: string) => {
    insertRunningSearch(fake.context, { searchId, request: searchId, createdAt });
    return fake.addBinding(searchId).bindingId;
  };

  beforeEach(() => {
    fake = createFakeAppContext();
  });
  afterEach(() => fake.dispose());

  it("derives the stage from what has been delivered", async () => {
    const bindingId = insertSearch("s1", "2026-11-30T10:00:00.000Z");
    const tools = createSearchResultService(fake.context);
    const read = createSearchReadService(fake.context);
    expect(await read.getSearch("s1")).toMatchObject({ stage: "reading_product", profile: null, leads: [] });
    await tools.submitProfile(bindingId, profile);
    expect(await read.getSearch("s1")).toMatchObject({ stage: "finding_posts", profile });
    recordLeadPosts(fake.context, "s1", [lead(1, 9)]);
    await tools.submitLeads(bindingId, { leads: [lead(1, 9)], queriesRun: queries });
    expect((await read.getSearch("s1")).stage).toBe("writing_drafts");
  });

  it("lists leads in the agent's order (not by score), each with its draft (DEC-003)", async () => {
    const bindingId = insertSearch("s1", "2026-11-30T10:00:00.000Z");
    const tools = createSearchResultService(fake.context);
    await tools.submitProfile(bindingId, profile);
    const leads = [lead(1, 6), lead(2, 9), lead(3, 6), lead(4, 2)];
    recordLeadPosts(fake.context, "s1", leads);
    await tools.submitLeads(bindingId, { leads, queriesRun: queries });
    await tools.submitDrafts(bindingId, {
      drafts: [lead(2, 9), lead(1, 6), lead(3, 6)].map((l) => ({ leadUrl: l.url, text: `draft for ${l.title} (disclosure: I work on Cal.com)` })),
    });
    const detail = await createSearchReadService(fake.context).getSearch("s1");
    expect(detail.status).toBe("done");
    expect(detail.leads.map((l) => l.title)).toEqual(["Post 1", "Post 2", "Post 3", "Post 4"]);
    expect(detail.leads.map((l) => l.draft?.text ?? null)).toEqual([
      "draft for Post 1 (disclosure: I work on Cal.com)",
      "draft for Post 2 (disclosure: I work on Cal.com)",
      "draft for Post 3 (disclosure: I work on Cal.com)",
      null,
    ]);
    expect(detail.leads[0]).not.toHaveProperty("searchId");
    expect(detail.leads[0]!.draft).toMatchObject({ decision: "pending", editedText: null, decidedAt: null });
  });

  it("gives the user's request, whether chat work is open and the search's conversation", async () => {
    const bindingId = insertSearch("s1", "2026-11-30T10:00:00.000Z");
    insertRunningSearch(fake.context, { searchId: "never-started", request: "cal.com, focus on agencies" });
    const read = createSearchReadService(fake.context);
    expect(await read.getSearch("s1")).toMatchObject({ request: "s1", working: false, conversation: { bindingId } });
    expect(await read.getSearch("never-started")).toMatchObject({ request: "cal.com, focus on agencies", conversation: null });
    fake.query("UPDATE searches SET chat_work_since = '2026-11-30T11:00:00.000Z' WHERE search_id = 's1'");
    expect(await read.getSearch("s1")).toMatchObject({ working: true });
    expect(read.listSearches().find((item) => item.searchId === "s1")).toMatchObject({ working: true, stopped: false });
  });

  it("lists searches newest first with their lead counts and refuses an unknown search", async () => {
    const older = insertSearch("older", "2026-11-30T09:00:00.000Z");
    insertSearch("newer", "2026-11-30T10:00:00.000Z");
    const tools = createSearchResultService(fake.context);
    await tools.submitProfile(older, profile);
    recordLeadPosts(fake.context, "older", [lead(1, 9), lead(2, 3)]);
    await tools.submitLeads(older, { leads: [lead(1, 9), lead(2, 3)], queriesRun: queries });
    const list = createSearchReadService(fake.context).listSearches();
    expect(list.map((s) => [s.searchId, s.request, s.leadCount, s.productName, s.working, s.stopped])).toEqual([
      ["newer", "newer", 0, null, false, false],
      ["older", "older", 2, "Cal.com", false, false],
    ]);
    await expect(createSearchReadService(fake.context).getSearch("nope")).rejects.toThrow("This search does not exist.");
  });

  describe("draft decisions", () => {
    let draftId: string;
    const draft = async () => (await createSearchReadService(fake.context).getSearch("s1")).leads[0]!.draft!;

    beforeEach(async () => {
      const bindingId = insertSearch("s1", "2026-11-30T10:00:00.000Z");
      const tools = createSearchResultService(fake.context);
      await tools.submitProfile(bindingId, profile);
      recordLeadPosts(fake.context, "s1", [lead(1, 9)]);
      await tools.submitLeads(bindingId, { leads: [lead(1, 9)], queriesRun: queries });
      await tools.submitDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 9).url, text: "original (disclosure: I work on Cal.com)" }] });
      draftId = (await draft()).draftId;
      fake.calls.notifications.length = 0;
    });

    it("saves an edit next to the original and notifies the owning search", async () => {
      await createDraftDecisionService(fake.context).saveDraftEdit({ draftId, text: "edited" });
      expect(await draft()).toMatchObject({ text: "original (disclosure: I work on Cal.com)", editedText: "edited" });
      expect(fake.calls.notifications).toEqual([{ topic: "search-changed", payload: { searchId: "s1" } }]);
    });

    it("saves approve, reject and back to pending, with the decision time", async () => {
      const decisions = createDraftDecisionService(fake.context);
      await decisions.setDraftDecision({ draftId, decision: "approved" });
      expect((await draft()).decision).toBe("approved");
      expect((await draft()).decidedAt).not.toBeNull();
      await decisions.setDraftDecision({ draftId, decision: "rejected" });
      expect((await draft()).decision).toBe("rejected");
      await decisions.setDraftDecision({ draftId, decision: "pending" });
      expect(await draft()).toMatchObject({ decision: "pending", decidedAt: null });
    });

    it("refuses an empty edit, an unknown draft and an unknown decision", async () => {
      const decisions = createDraftDecisionService(fake.context);
      expect(() => decisions.saveDraftEdit({ draftId, text: "   " })).toThrow("A draft cannot be empty.");
      await expect(decisions.saveDraftEdit({ draftId: "nope", text: "x" })).rejects.toThrow("This draft does not exist.");
      expect(() => decisions.setDraftDecision({ draftId, decision: "sent" as never })).toThrow(/Unknown decision/);
      expect(await draft()).toMatchObject({ editedText: null, decision: "pending" });
    });
  });
});
