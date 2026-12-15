import { describe, expect, it } from "vitest";
import { requestOfLaunchMessage } from "../../src/backend/domain/launch-message.js";
import type { SearchDetail } from "../../src/backend/domain/lead-radar-model.js";
import { buildLaunchMessage } from "../../src/backend/services/search-launch-service.js";
import { changeNotes } from "../../src/frontend/change-notes.js";
import { postAge } from "../../src/frontend/post-age.js";
import { describeLeadRadarStep, searchConversation } from "../../src/frontend/search-chat.js";
import { settings } from "../support/sample-results.js";

describe("the chat's first message is the user's sentence (DC-L10, DEC-011)", () => {
  it("drops the prefix and the settings lines of the launch message", () => {
    const sentence = "cal.com, focus on small agencies\nand freelancers";
    expect(requestOfLaunchMessage(buildLaunchMessage({ request: sentence, settings }))).toBe(sentence);
  });

  it("does the same for a search started by 1.1.0", () => {
    expect(requestOfLaunchMessage("Find leads for this target: cal.com\nSettings for this search:\n- Maximum leads: 20")).toBe("cal.com");
  });

  it("leaves any other message as it is", () => {
    expect(requestOfLaunchMessage("Find 5 more from the last month")).toBe("Find 5 more from the last month");
  });
});

describe("Lead Radar's step words (DS-F4)", () => {
  const step = (toolName: string, args: Record<string, unknown> | null) => describeLeadRadarStep({ toolName, arguments: args });

  it("names a posts search's query and time window, 12 months unless narrowed", () => {
    expect(step("search_tavily", { query: "client still hasn't paid", scope: "posts" })).toBe("Searching posts for “client still hasn't paid” (last 12 months)");
    expect(step("search_tavily", { query: "late invoices", scope: "posts", timeRange: "month" })).toBe("Searching posts for “late invoices” (last month)");
    expect(step("search_tavily", { query: "hiring", scope: "news", timeRange: "week" })).toBe("Searching news for “hiring” (last week)");
    expect(step("search_tavily", { query: "cal.com", scope: "site" })).toBe("Searching the product's site for “cal.com”");
    expect(step("search_tavily", { query: "Tallyhook", scope: "web" })).toBe("Searching the web for “Tallyhook”");
  });

  it("counts what a result tool delivers, and words a page read by its site", () => {
    expect(step("read_web_page", { url: "https://www.tallyhook.example/pricing" })).toBe("Reading tallyhook.example");
    expect(step("submit_leads", { leads: [{}, {}, {}] })).toBe("Adding 3 leads");
    expect(step("submit_leads", { leads: [{}] })).toBe("Adding 1 lead");
    expect(step("submit_drafts", { drafts: [{}, {}] })).toBe("Writing 2 reply drafts");
    expect(step("rewrite_drafts", { drafts: [{}] })).toBe("Rewriting 1 draft");
    expect(step("rank_leads", { leadUrls: [] })).toBe("Ranking the leads");
    expect(step("submit_profile", {})).toBe("Saving what the product does");
  });

  it("copes with arguments left out for size, and keeps another tool's name", () => {
    expect(step("submit_leads", null)).toBe("Adding leads");
    expect(step("search_tavily", null)).toBe("Searching the web");
    expect(step("read_web_page", { url: "not a url" })).toBe("Reading a web page");
    expect(step("Bash", { command: "ls" })).toBe("Bash");
  });
});

const detail = (overrides: Partial<SearchDetail> = {}): SearchDetail => ({
  searchId: "s1",
  request: "cal.com",
  status: "done",
  stage: "writing_drafts",
  createdAt: "2026-12-01T10:00:00.000Z",
  finishedAt: "2026-12-01T10:04:00.000Z",
  failureKind: null,
  failureMessage: null,
  settings,
  profile: null,
  queriesRun: [],
  leads: [],
  companies: [],
  working: false,
  conversation: { bindingId: "b1" },
  ...overrides,
});
const leadView = (leadId: string, draft: { draftId: string; text: string } | null = null): SearchDetail["leads"][number] => ({
  leadId,
  url: `https://www.reddit.com/r/x/${leadId}`,
  platform: "Reddit",
  title: leadId,
  kind: "asking",
  author: null,
  postedAt: null,
  quote: "q",
  score: 8,
  reason: "r",
  quoteCheck: "verified",
  draft: draft ? { ...draft, editedText: null, decision: "pending", decidedAt: null } : null,
});

describe("the conversation Lead Radar gives the panel", () => {
  it("sends and stops through Lead Radar's own commands, and shows the first message as the sentence", async () => {
    const calls: Array<[string, unknown]> = [];
    const conversation = searchConversation(async (name, input) => { calls.push([name, input]); return {}; }, detail())!;
    expect(conversation.address).toEqual({ bindingId: "b1", memberAddress: null });
    await conversation.send!("Find 5 more");
    await conversation.stop!();
    expect(calls).toEqual([["sendChatMessage", { searchId: "s1", text: "Find 5 more" }], ["stopSearch", { searchId: "s1" }]]);
    expect(conversation.presentUserMessage!({ text: "The user's request: cal.com\nSettings for this search:\n- x", isFirst: true })).toBe("cal.com");
    expect(conversation.presentUserMessage!({ text: "The user's request: later", isFirst: false })).toBe("The user's request: later");
  });

  it("continues on the selected search through the app and returns both outcomes", async () => {
    const input = { turnId: "turn:1", from: { runtimeKind: "codex_app_server", llmModelIdentifier: "gpt" }, switchTo: null };
    const result = { switched: null, continued: { outcome: "ACCEPTED", reason: null } };
    const conversation = searchConversation(async (name, payload) => {
      expect(name).toBe("continueChat");
      expect(payload).toEqual({ searchId: "s1", ...input });
      return result;
    }, detail());
    expect(await conversation!.continueTurn!(input)).toEqual(result);
  });

  it("is none for a search whose agent never started", () => {
    expect(searchConversation(async () => ({}), detail({ conversation: null }))).toBeNull();
  });
});

describe("the chat's notes about what changed (DC-L07, DS-L4)", () => {
  it("notes new leads, pointing at them", () => {
    const before = detail({ leads: [leadView("a")] });
    const after = detail({ leads: [leadView("a"), leadView("b"), leadView("c")] });
    expect(changeNotes(before, after)).toEqual([{ text: "2 new leads added", target: { kind: "leads", leadIds: ["b", "c"] } }]);
  });

  it("notes a new order when no lead was added", () => {
    const before = detail({ leads: [leadView("a"), leadView("b")] });
    expect(changeNotes(before, detail({ leads: [leadView("b"), leadView("a")] }))).toEqual([
      { text: "Leads ranked again", target: { kind: "leads", leadIds: [] } },
    ]);
  });

  it("notes added and rewritten drafts; an edit or a decision by the user is not a change of the agent", () => {
    const before = detail({ leads: [leadView("a", { draftId: "d1", text: "one" }), leadView("b")] });
    const after = detail({ leads: [leadView("a", { draftId: "d1", text: "shorter" }), leadView("b", { draftId: "d2", text: "two" })] });
    expect(changeNotes(before, after)).toEqual([
      { text: "1 reply draft added", target: { kind: "drafts", draftIds: ["d2"] } },
      { text: "1 draft rewritten · waiting for your decision again", target: { kind: "drafts", draftIds: ["d1"] } },
    ]);
    const decided = detail({ leads: [{ ...leadView("a", { draftId: "d1", text: "one" }), draft: { draftId: "d1", text: "one", editedText: "mine", decision: "approved", decidedAt: "x" } }, leadView("b")] });
    expect(changeNotes(before, decided)).toEqual([]);
  });

  it("notes nothing across two searches", () => {
    expect(changeNotes(detail(), detail({ searchId: "s2", leads: [leadView("a")] }))).toEqual([]);
  });
});

describe("a lead's age (DC-L03)", () => {
  const now = new Date(2026, 11, 12, 15, 30).getTime();

  it("says it in calendar days, weeks, months, or over a year, with the exact date", () => {
    expect(postAge("2026-12-12", now)).toEqual({ text: "Today", exact: "December 12, 2026", old: false });
    expect(postAge("2026-12-11", now)?.text).toBe("Yesterday");
    expect(postAge("2026-12-02", now)?.text).toBe("10 days ago");
    expect(postAge("2026-11-14", now)?.text).toBe("4 weeks ago");
    expect(postAge("2026-07-01", now)).toMatchObject({ text: "5 months ago", old: false });
    expect(postAge("2026-06-01", now)).toMatchObject({ text: "6 months ago", old: true });
    expect(postAge("2025-10-01", now)?.text).toBe("Over a year ago");
  });

  it("reads a 1.1.0 date that starts with YYYY-MM-DD, and is unknown otherwise", () => {
    expect(postAge("2026-12-10T08:00:00Z", now)?.text).toBe("2 days ago");
    expect(postAge(null, now)).toBeNull();
    expect(postAge("3 days ago", now)).toBeNull();
  });
});
