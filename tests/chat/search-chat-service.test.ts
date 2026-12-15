import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSearchChatService, NO_CONVERSATION } from "../../src/backend/services/search-chat-service.js";
import { createSearchLaunchService } from "../../src/backend/services/search-launch-service.js";
import { createSearchLifecycleService, FOLLOW_FAILED, IDLE_SHUTDOWN_REASON } from "../../src/backend/services/search-lifecycle-service.js";
import { createSearchResultService } from "../../src/backend/services/search-result-service.js";
import { isWatched, unwatchSearchRun } from "../../src/backend/services/search-run-monitor.js";
import { runInSearchQueue } from "../../src/backend/services/search-work-queue.js";
import { createFakeAppContext, type FakeAppContext } from "../support/fake-app-context.js";
import { insertRunningSearch, lead, queries, profile, recordLeadPosts } from "../support/sample-results.js";

describe("SearchChatService: a chat message to a search's agent (autobyteus-789, DS-L2)", () => {
  let fake: FakeAppContext;
  let searchId: string;
  let bindingId: string;
  const chat = () => createSearchChatService(fake.context);
  const row = () =>
    fake.query<{ status: string; chat_work_since: string | null; failure_kind: string | null }>(
      "SELECT status, chat_work_since, failure_kind FROM searches WHERE search_id = ?",
      searchId,
    )[0]!;
  const observer = () => fake.observers.get(bindingId)!;

  /** A search the agent finished: its turn ended idle, so its run was shut down (TERMINATED) and the watch ended. */
  const finishedSearch = async () => {
    ({ searchId } = await createSearchLaunchService(fake.context).start("cal.com"));
    bindingId = [...fake.bindings.values()].find((binding) => binding.launchRequestId === searchId)!.bindingId;
    const tools = createSearchResultService(fake.context);
    await tools.submitProfile(bindingId, profile);
    recordLeadPosts(fake.context, searchId, [lead(1, 9)]);
    await tools.submitLeads(bindingId, { leads: [lead(1, 9)], queriesRun: queries });
    await tools.submitDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 9).url, text: "d (disclosure: I work on Cal.com)" }] });
    await observer().onEvent({ event: { type: "TURN_COMPLETED" } } as never);
    expect(fake.bindings.get(bindingId)!.status).toBe("TERMINATED");
    expect(isWatched(searchId)).toBe(false);
    fake.calls.subscribe.length = 0;
    fake.calls.sendInput.length = 0;
    fake.calls.notifications.length = 0;
  };

  beforeEach(() => {
    fake = createFakeAppContext();
  });
  afterEach(async () => {
    if (searchId) await unwatchSearchRun(searchId);
    fake.dispose();
  });

  const from = { runtimeKind: "codex_app_server", llmModelIdentifier: "gpt" };
  const switchTo = { runtimeKind: "autobyteus", llmModelIdentifier: "local", llmConfig: null };
  const turnId = "turn:1";

  it("switches before opening work, then reopens and follows before continuing; it never resends", async () => {
    await finishedSearch();
    const address = { bindingId, memberAddress: null };
    fake.context.agentExecution.switchModel = async (input) => {
      expect(input).toEqual({ address, turnId, from, to: switchTo });
      expect(row().chat_work_since).toBeNull();
      return { outcome: "SWITCHED", reason: null };
    };
    fake.context.agentExecution.continueTurn = async (input) => {
      expect(input).toEqual({ address, turnId });
      expect(fake.calls.reopen).toEqual([bindingId]);
      expect(isWatched(searchId)).toBe(true);
      expect(row().chat_work_since).not.toBeNull();
      return { outcome: "ACCEPTED", reason: null };
    };
    expect(await chat().continueChat({ searchId, turnId, from, switchTo })).toMatchObject({
      switched: { outcome: "SWITCHED" }, continued: { outcome: "ACCEPTED" },
    });
    expect(fake.calls.sendInput).toEqual([]);
    await observer().onEvent({ event: { type: "TURN_COMPLETED" } } as never);
    expect(row().chat_work_since).toBeNull();
  });

  it("a refused switch does not open work, and a refused continue ends only its own work", async () => {
    await finishedSearch();
    fake.context.agentExecution.switchModel = async () => ({ outcome: "REFUSED", reason: "blocked" });
    fake.context.agentExecution.continueTurn = async () => ({ outcome: "ALREADY_CONTINUED", reason: null });
    expect(await chat().continueChat({ searchId, from, turnId, switchTo })).toEqual({
      switched: { outcome: "REFUSED", reason: "blocked" }, continued: null,
    });
    expect(fake.calls.notifications).toEqual([]);
    expect(fake.calls.reopen).toEqual([]);
    const request = { searchId, from, turnId, switchTo: null };
    expect(await chat().continueChat(request)).toMatchObject({ continued: { outcome: "ALREADY_CONTINUED" } });
    expect(row().chat_work_since).toBeNull();
    fake.context.agentExecution.continueTurn = async () => ({ outcome: "ACCEPTED", reason: null });
    await chat().continueChat(request);
    fake.context.agentExecution.continueTurn = async () => ({ outcome: "ALREADY_CONTINUED", reason: null });
    await chat().continueChat(request);
    expect(row().chat_work_since).not.toBeNull();
  });

  it("reports the committed switch even when the continue throws", async () => {
    await finishedSearch();
    fake.context.agentExecution.switchModel = async () => ({ outcome: "SWITCHED", reason: null });
    fake.context.agentExecution.continueTurn = async () => { throw new Error("offline"); };
    expect(await chat().continueChat({ searchId, from, turnId, switchTo })).toMatchObject({
      switched: { outcome: "SWITCHED" }, continued: { outcome: "NOT_ACCEPTED", reason: "offline" },
    });
    expect(row().chat_work_since).toBeNull();
  });

  it("reopens an ended run, follows it again, sends the message and opens chat work", async () => {
    await finishedSearch();
    expect(await chat().send(searchId, "  Find 3 more  ")).toEqual({ accepted: true });
    expect(fake.calls.reopen).toEqual([bindingId]);
    expect(fake.calls.subscribe).toEqual([bindingId]);
    expect(fake.calls.sendInput).toEqual([{ bindingId, text: "Find 3 more" }]);
    expect(row()).toMatchObject({ status: "done", failure_kind: null });
    expect(row().chat_work_since).not.toBeNull();
    expect(fake.calls.notifications).toEqual([{ topic: "search-changed", payload: { searchId } }]);
  });

  it("lets the tools work during chat work, and ends it at the idle turn end; the search stays done", async () => {
    await finishedSearch();
    await chat().send(searchId, "Find 3 more");
    recordLeadPosts(fake.context, searchId, [lead(2, 8)]);
    expect((await createSearchResultService(fake.context).submitLeads(bindingId, { leads: [lead(2, 8)], queriesRun: queries })).accepted).toBe(true);

    await observer().onEvent({ event: { type: "TURN_COMPLETED" } } as never);

    expect(row()).toMatchObject({ status: "done", chat_work_since: null, failure_kind: null });
    expect(fake.bindings.get(bindingId)!.status).toBe("TERMINATED");
    // The shutdown's own end event changes nothing.
    const before = fake.calls.notifications.length;
    await createSearchLifecycleService(fake.context).onRunEnded(fake.bindings.get(bindingId)!, { family: "terminated", reason: IDLE_SHUTDOWN_REASON });
    expect(fake.calls.notifications).toHaveLength(before);
    // A later tool call (a late one of the same turn) is refused.
    expect(await createSearchResultService(fake.context).rankLeads(bindingId, { leadUrls: [lead(1, 9).url, lead(2, 8).url] })).toEqual({
      accepted: false,
      text: "The work on this search has stopped.",
    });
  });

  it("keeps chat work open while a message waits (the run is not idle at the turn end)", async () => {
    await finishedSearch();
    await chat().send(searchId, "first");
    await chat().send(searchId, "second");
    fake.behavior.idleAtTurnEnd = false;
    await observer().onEvent({ event: { type: "TURN_COMPLETED" } } as never);
    expect(row().chat_work_since).not.toBeNull();
    fake.behavior.idleAtTurnEnd = true;
    await observer().onEvent({ event: { type: "TURN_COMPLETED" } } as never);
    expect(row().chat_work_since).toBeNull();
  });

  it("sends to a run that is still attached and followed without reopening or subscribing again", async () => {
    ({ searchId } = await createSearchLaunchService(fake.context).start("cal.com"));
    bindingId = [...fake.bindings.values()].find((binding) => binding.launchRequestId === searchId)!.bindingId;
    fake.calls.subscribe.length = 0;
    fake.calls.sendInput.length = 0;
    await chat().send(searchId, "Focus on agencies");
    expect(fake.calls.reopen).toEqual([]);
    expect(fake.calls.subscribe).toEqual([]);
    expect(fake.calls.sendInput).toEqual([{ bindingId, text: "Focus on agencies" }]);
    expect(row()).toMatchObject({ status: "running" });
  });

  it.each([
    ["the reopen", "reopenError", "The runtime could not restore this run."],
    ["the message", "sendInputError", "Codex is not signed in."],
  ] as const)("when the node refuses %s, chat work ends and the node's words come back", async (_name, key, message) => {
    await finishedSearch();
    fake.behavior[key] = new Error(message);
    await expect(chat().send(searchId, "more")).rejects.toThrow(message);
    expect(row()).toMatchObject({ status: "done", chat_work_since: null });
    // opened, then closed: the page was told both times
    expect(fake.calls.notifications).toHaveLength(2);
  });

  it("when the reopened run cannot be followed, the message is not sent, chat work ends and the run is ended", async () => {
    await finishedSearch();
    fake.behavior.subscribeError = new Error("transport");
    await expect(chat().send(searchId, "more")).rejects.toThrow(FOLLOW_FAILED);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.calls.sendInput).toEqual([]);
    expect(row()).toMatchObject({ status: "done", chat_work_since: null });
    expect(fake.calls.terminate).toEqual([bindingId]);
  });

  it("refuses an empty message and a search without a conversation, writing nothing", async () => {
    insertRunningSearch(fake.context, { searchId: "no-run" });
    searchId = "no-run";
    await expect(chat().send("no-run", "   ")).rejects.toThrow("Write a message first.");
    await expect(chat().send("no-run", "hello")).rejects.toThrow(NO_CONVERSATION);
    expect(row().chat_work_since).toBeNull();
    expect(fake.calls.sendInput).toEqual([]);
  });

  it("Stop during chat work ends it and terminates the run; the next message reopens it", async () => {
    await finishedSearch();
    await chat().send(searchId, "more");
    await createSearchLifecycleService(fake.context).stop(searchId);
    expect(row()).toMatchObject({ status: "done", chat_work_since: null });
    expect(fake.calls.terminate).toEqual([bindingId]);
    expect(isWatched(searchId)).toBe(false);

    await chat().send(searchId, "go on");
    expect(fake.calls.reopen).toEqual([bindingId, bindingId]);
    expect(isWatched(searchId)).toBe(true);
    expect(row().chat_work_since).not.toBeNull();
  });
});

describe("the per-search queue", () => {
  it("runs one search's steps one after another, in order, and other searches beside them", async () => {
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = runInSearchQueue("a", async () => { log.push("a1 start"); await gate; log.push("a1 end"); });
    const second = runInSearchQueue("a", async () => { log.push("a2"); });
    const other = runInSearchQueue("b", async () => { log.push("b1"); });
    await other;
    expect(log).toEqual(["a1 start", "b1"]);
    release();
    await Promise.all([first, second]);
    expect(log).toEqual(["a1 start", "b1", "a1 end", "a2"]);
  });

  it("a failed step rejects its caller and does not block the next", async () => {
    const failed = runInSearchQueue("c", async () => { throw new Error("boom"); });
    const next = runInSearchQueue("c", async () => "ran");
    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ran");
  });
});
