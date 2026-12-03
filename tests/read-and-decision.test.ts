import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDraftDecisionService } from "../src/backend/services/draft-decision-service.js";
import { createSearchReadService } from "../src/backend/services/search-read-service.js";
import { createSearchResultService } from "../src/backend/services/search-result-service.js";
import { createSearchRepository } from "../src/backend/repositories/search-repository.js";
import { withAppDatabase } from "../src/backend/repositories/app-database.js";
import { createFakeAppContext, type FakeAppContext } from "./support/fake-app-context.js";
import { lead, profile } from "./support/sample-results.js";

describe("Search read and draft decisions", () => {
  let fake: FakeAppContext;
  const insertSearch = (searchId: string, createdAt: string) => {
    withAppDatabase(fake.context.storage.appDatabasePath, (db) =>
      createSearchRepository(db).insertRunning({ searchId, target: searchId, createdAt }),
    );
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
    expect(read.getSearch("s1")).toMatchObject({ stage: "reading_product", profile: null, leads: [] });
    await tools.submitProfile(bindingId, profile);
    expect(read.getSearch("s1")).toMatchObject({ stage: "finding_posts", profile });
    await tools.submitLeads(bindingId, { leads: [lead(1, 9)] });
    expect(read.getSearch("s1").stage).toBe("writing_drafts");
  });

  it("lists leads by score then by submitted order, each with its draft", async () => {
    const bindingId = insertSearch("s1", "2026-11-30T10:00:00.000Z");
    const tools = createSearchResultService(fake.context);
    await tools.submitProfile(bindingId, profile);
    await tools.submitLeads(bindingId, { leads: [lead(1, 6), lead(2, 9), lead(3, 6), lead(4, 2)] });
    await tools.submitDrafts(bindingId, {
      drafts: [lead(2, 9), lead(1, 6), lead(3, 6)].map((l) => ({ leadUrl: l.url, text: `draft for ${l.title}` })),
    });
    const detail = createSearchReadService(fake.context).getSearch("s1");
    expect(detail.status).toBe("done");
    expect(detail.leads.map((l) => l.title)).toEqual(["Post 2", "Post 1", "Post 3", "Post 4"]);
    expect(detail.leads.map((l) => l.draft?.text ?? null)).toEqual([
      "draft for Post 2",
      "draft for Post 1",
      "draft for Post 3",
      null,
    ]);
    expect(detail.leads[0]).not.toHaveProperty("searchId");
    expect(detail.leads[0]!.draft).toMatchObject({ decision: "pending", editedText: null, decidedAt: null });
  });

  it("lists searches newest first with their lead counts and refuses an unknown search", async () => {
    const older = insertSearch("older", "2026-11-30T09:00:00.000Z");
    insertSearch("newer", "2026-11-30T10:00:00.000Z");
    const tools = createSearchResultService(fake.context);
    await tools.submitProfile(older, profile);
    await tools.submitLeads(older, { leads: [lead(1, 9), lead(2, 3)] });
    const list = createSearchReadService(fake.context).listSearches();
    expect(list.map((s) => [s.searchId, s.leadCount, s.productName])).toEqual([
      ["newer", 0, null],
      ["older", 2, "Cal.com"],
    ]);
    expect(() => createSearchReadService(fake.context).getSearch("nope")).toThrow("This search does not exist.");
  });

  describe("draft decisions", () => {
    let draftId: string;
    const draft = () => createSearchReadService(fake.context).getSearch("s1").leads[0]!.draft!;

    beforeEach(async () => {
      const bindingId = insertSearch("s1", "2026-11-30T10:00:00.000Z");
      const tools = createSearchResultService(fake.context);
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: [lead(1, 9)] });
      await tools.submitDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 9).url, text: "original" }] });
      draftId = draft().draftId;
      fake.calls.notifications.length = 0;
    });

    it("saves an edit next to the original and notifies the owning search", async () => {
      await createDraftDecisionService(fake.context).saveDraftEdit({ draftId, text: "edited" });
      expect(draft()).toMatchObject({ text: "original", editedText: "edited" });
      expect(fake.calls.notifications).toEqual([{ topic: "search-changed", payload: { searchId: "s1" } }]);
    });

    it("saves approve, reject and back to pending, with the decision time", async () => {
      const decisions = createDraftDecisionService(fake.context);
      await decisions.setDraftDecision({ draftId, decision: "approved" });
      expect(draft().decision).toBe("approved");
      expect(draft().decidedAt).not.toBeNull();
      await decisions.setDraftDecision({ draftId, decision: "rejected" });
      expect(draft().decision).toBe("rejected");
      await decisions.setDraftDecision({ draftId, decision: "pending" });
      expect(draft()).toMatchObject({ decision: "pending", decidedAt: null });
    });

    it("refuses an empty edit, an unknown draft and an unknown decision", async () => {
      const decisions = createDraftDecisionService(fake.context);
      expect(() => decisions.saveDraftEdit({ draftId, text: "   " })).toThrow("A draft cannot be empty.");
      await expect(decisions.saveDraftEdit({ draftId: "nope", text: "x" })).rejects.toThrow("This draft does not exist.");
      expect(() => decisions.setDraftDecision({ draftId, decision: "sent" as never })).toThrow(/Unknown decision/);
      expect(draft()).toMatchObject({ editedText: null, decision: "pending" });
    });
  });
});
