import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSearchLaunchService } from "../../src/backend/services/search-launch-service.js";
import {
  createSearchLifecycleService,
  IDLE_SHUTDOWN_REASON,
  INTERRUPTED_MESSAGE,
  type SearchRunEnd,
} from "../../src/backend/services/search-lifecycle-service.js";
import { createSearchResultService } from "../../src/backend/services/search-result-service.js";
import { unwatchSearchRun } from "../../src/backend/services/search-run-monitor.js";
import { createFakeAppContext, type FakeAppContext } from "../support/fake-app-context.js";
import { insertRunningSearch, lead, queries, profile, recordLeadPosts } from "../support/sample-results.js";

type SearchState = { status: string; failure_kind: string | null; failure_message: string | null };

describe("Search lifecycle: launch, failure rules and startup recovery", () => {
  let fake: FakeAppContext;
  const startedSearchIds: string[] = [];

  const state = (searchId: string) =>
    fake.query<SearchState>("SELECT status, failure_kind, failure_message FROM searches WHERE search_id = ?", searchId)[0]!;
  const startSearch = async (request = "cal.com") => {
    const { searchId } = await createSearchLaunchService(fake.context).start(request);
    startedSearchIds.push(searchId);
    return searchId;
  };
  const bindingOf = (searchId: string) => [...fake.bindings.values()].find((b) => b.launchRequestId === searchId)!;
  const observerOf = (searchId: string) => fake.observers.get(bindingOf(searchId).bindingId)!;
  const changes = () => fake.calls.notifications.length;
  /** A posts search answered for this search, with the default lead's page: leads and an empty list both need one. */
  const recordPosts = (searchId: string) => recordLeadPosts(fake.context, searchId, [lead(1, 9)]);

  beforeEach(() => {
    fake = createFakeAppContext();
  });
  afterEach(async () => {
    for (const searchId of startedSearchIds.splice(0)) await unwatchSearchRun(searchId);
    fake.dispose();
  });

  describe("DS-001: start a search", () => {
    it("checks the slot, writes the row, starts the agent without input, watches the run, then sends the launch message (CR-004)", async () => {
      const searchId = await startSearch("  cal.com  ");
      expect(state(searchId)).toMatchObject({ status: "running", failure_kind: null });
      expect(fake.query<{ request: string }>("SELECT request FROM searches")[0]!.request).toBe("cal.com");
      expect(fake.calls.startAgent).toEqual([{ launchRequestId: searchId, text: undefined }]);
      expect(fake.calls.sequence).toEqual(["startAgent", "subscribe", "sendInput"]);
      const { bindingId } = bindingOf(searchId);
      expect(fake.calls.subscribe).toEqual([bindingId]);
      expect(fake.calls.sendInput).toHaveLength(1);
      expect(fake.calls.sendInput[0]!.bindingId).toBe(bindingId);
      expect(fake.calls.sendInput[0]!.text).toMatch(/^The user's request: cal\.com\nSettings for this search:\n/);
      expect(fake.calls.notifications.at(-1)).toEqual({ topic: "search-changed", payload: { searchId } });
    });

    it("never gives the model the search ID", async () => {
      const searchId = await startSearch();
      expect(fake.calls.sendInput[0]!.text).not.toContain(searchId);
    });

    it.each([
      ["gives up", { type: "TURN_COMPLETED" }, "incomplete", "The agent finished without delivering results."],
      ["fails", { type: "ERROR", message: "Codex is not signed in." }, "run_failed", "Codex is not signed in."],
    ] as const)("sees a first turn that ends at once (the agent %s): it is handled after the launch", async (_name, event, kind, message) => {
      fake.behavior.turnEndOnSend = event;
      const searchId = await startSearch();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: kind, failure_message: message });
      expect(fake.calls.shutDownIfIdle).toEqual([bindingOf(searchId).bindingId]);
      expect(fake.calls.unsubscribe).toEqual([bindingOf(searchId).bindingId]);
    });

    it("fails the launch with the node's words, ends the run and the watch when the first message is refused", async () => {
      fake.behavior.sendInputError = new Error("The runtime refused the input.");
      const searchId = await startSearch();
      const { bindingId } = bindingOf(searchId);
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: "launch_failed", failure_message: "The runtime refused the input." });
      expect(fake.calls.sequence).toEqual(["startAgent", "subscribe", "sendInput", "terminate"]);
      expect(fake.calls.terminate).toEqual([bindingId]);
      expect(fake.calls.unsubscribe).toEqual([bindingId]);
    });

    it("refuses an empty request and one over 1,000 characters, writing nothing (REQ-001)", async () => {
      await expect(createSearchLaunchService(fake.context).start("   ")).rejects.toThrow("Write a website, a product name or a sentence about it.");
      await expect(createSearchLaunchService(fake.context).start("x".repeat(1_001))).rejects.toThrow("That is 1,001 characters. Keep it to 1,000.");
      expect(fake.query("SELECT 1 FROM searches")).toEqual([]);
    });

    it("keeps a sentence of 1,000 characters, and takes the product's domain from a website in it", async () => {
      const long = await startSearch(`cal.com, ${"x".repeat(991)}`);
      expect(fake.query<{ request: string; target_domain: string | null }>("SELECT request, target_domain FROM searches WHERE search_id = ?", long)[0])
        .toEqual({ request: `cal.com, ${"x".repeat(991)}`, target_domain: "cal.com" });
      const sentence = await startSearch("An invoice reminder tool for freelancers. Look for agencies.");
      expect(fake.query<{ target_domain: string | null }>("SELECT target_domain FROM searches WHERE search_id = ?", sentence)[0]!.target_domain).toBeNull();
    });

    it("returns the framework's refusal to the form and writes no row when the slot is not runnable", async () => {
      fake.behavior.requireRunnableError = new Error("Choose a runtime for Lead Finder.");
      await expect(createSearchLaunchService(fake.context).start("cal.com")).rejects.toThrow("Choose a runtime for Lead Finder.");
      expect(fake.query("SELECT 1 FROM searches")).toEqual([]);
      expect(fake.calls.startAgent).toEqual([]);
    });

    it("fails the search as launch_failed when startAgent throws and no binding exists", async () => {
      fake.behavior.startAgentError = new Error("Codex is not signed in.");
      const searchId = await startSearch();
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: "launch_failed", failure_message: "Codex is not signed in." });
      expect(fake.calls.subscribe).toEqual([]);
      expect(fake.calls.sendInput).toEqual([]);
    });

    it("keeps the search running and watches the binding when startAgent threw after the binding was made", async () => {
      fake.behavior.startAgentError = new Error("late failure");
      fake.behavior.bindingBeforeStartAgentThrows = true;
      const searchId = await startSearch();
      expect(state(searchId).status).toBe("running");
      expect(fake.calls.subscribe).toEqual([bindingOf(searchId).bindingId]);
      expect(fake.calls.sendInput).toHaveLength(1);
    });

    it("fails the search as run_failed and terminates the run when the stream cannot be followed, without sending", async () => {
      fake.behavior.subscribeError = new Error("transport");
      const searchId = await startSearch();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fake.calls.sendInput).toEqual([]);
      expect(state(searchId)).toEqual({
        status: "failed",
        failure_kind: "run_failed",
        failure_message: "Lead Radar could not follow the run.",
      });
      expect(fake.calls.terminate).toEqual([bindingOf(searchId).bindingId]);
    });
  });

  describe("run-end rules: stream signals (autobyteus-789)", () => {
    const turnEnd = (searchId: string, event: Record<string, unknown>) => observerOf(searchId).onEvent({ event } as never);

    it.each([
      ["TURN_COMPLETED", [{ type: "TURN_COMPLETED" }], "incomplete", "The agent finished without delivering results."],
      ["TURN_INTERRUPTED", [{ type: "TURN_INTERRUPTED" }], "stopped", "The run was interrupted."],
      ["ERROR (the failed turn's end)", [{ type: "ERROR", message: "model refused" }], "run_failed", "model refused"],
    ] as const)("%s while running: the idle run is shut down, then the search fails", async (_name, events, kind, message) => {
      const searchId = await startSearch();
      const { bindingId } = bindingOf(searchId);
      for (const event of events) await turnEnd(searchId, event);
      expect(fake.calls.shutDownIfIdle).toEqual([bindingId]);
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: kind, failure_message: message });
      expect(fake.calls.terminate).toEqual([]);
      expect(fake.calls.unsubscribe).toEqual([bindingId]);
    });

    it("each turn end is one turn end, with no pairing: an earlier turn's error does not color the next end", async () => {
      fake.behavior.idleAtTurnEnd = false;
      const searchId = await startSearch();
      await turnEnd(searchId, { type: "ERROR", message: "old" });
      expect(fake.calls.shutDownIfIdle).toHaveLength(1);
      fake.behavior.idleAtTurnEnd = true;
      await turnEnd(searchId, { type: "TURN_STARTED" });
      await turnEnd(searchId, { type: "TURN_COMPLETED" });
      expect(fake.calls.shutDownIfIdle).toHaveLength(2);
      expect(state(searchId)).toMatchObject({ failure_kind: "incomplete" });
    });

    it("writes nothing when the run is not idle at the turn end (input waits, or a background task runs)", async () => {
      fake.behavior.idleAtTurnEnd = false;
      const searchId = await startSearch();
      const before = changes();
      await turnEnd(searchId, { type: "TURN_COMPLETED" });
      expect(fake.calls.shutDownIfIdle).toEqual([bindingOf(searchId).bindingId]);
      expect(state(searchId).status).toBe("running");
      expect(fake.calls.unsubscribe).toEqual([]);
      expect(changes()).toBe(before);
    });

    it("ignores TURN_STARTED and TEXT_DELTA, and a stream error alone", async () => {
      const searchId = await startSearch();
      await turnEnd(searchId, { type: "TURN_STARTED" });
      await turnEnd(searchId, { type: "TEXT_DELTA", delta: "hi" });
      await observerOf(searchId).onError!({ code: "WORKER_TRANSPORT_FAILED", message: "transport down", recoverable: true });
      expect(state(searchId).status).toBe("running");
      expect(fake.calls.shutDownIfIdle).toEqual([]);
      expect(fake.calls.terminate).toEqual([]);
    });

    it("a close for another reason fails the search as run_failed with the stream's error, then terminates the run", async () => {
      const first = await startSearch();
      await observerOf(first).onError!({ code: "WORKER_TRANSPORT_FAILED", message: "transport down", recoverable: true });
      await observerOf(first).onClosed!({ reason: "STREAM_FAILED" });
      expect(state(first)).toEqual({ status: "failed", failure_kind: "run_failed", failure_message: "transport down" });
      expect(fake.calls.terminate).toEqual([bindingOf(first).bindingId]);

      const second = await startSearch();
      await observerOf(second).onClosed!({ reason: "RUNTIME_UNAVAILABLE" });
      expect(state(second)).toMatchObject({ status: "failed", failure_kind: "run_failed" });
      expect(state(second).failure_message).toContain("RUNTIME_UNAVAILABLE");
    });

    it("the close of an ended binding (BINDING_ENDED) only ends the watch: the run's end event decides", async () => {
      const searchId = await startSearch();
      await observerOf(searchId).onClosed!({ reason: "BINDING_ENDED" });
      expect(state(searchId).status).toBe("running");
      expect(fake.calls.unsubscribe).toEqual([bindingOf(searchId).bindingId]);
      expect(fake.calls.terminate).toEqual([]);
    });

    it("after a search is done, the turn end shuts the idle run down and changes nothing else", async () => {
      const searchId = await startSearch();
      const tools = createSearchResultService(fake.context);
      const { bindingId } = bindingOf(searchId);
      await tools.submitProfile(bindingId, profile);
      recordPosts(searchId);
      await tools.submitLeads(bindingId, { leads: [lead(1, 9)], queriesRun: queries });
      await tools.submitDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 9).url, text: "d (disclosure: I work on Cal.com)" }] });
      const before = changes();

      await turnEnd(searchId, { type: "TURN_COMPLETED" });

      expect(state(searchId)).toEqual({ status: "done", failure_kind: null, failure_message: null });
      expect(fake.bindings.get(bindingId)!.status).toBe("TERMINATED");
      expect(fake.calls.terminate).toEqual([]);
      expect(fake.calls.unsubscribe).toEqual([bindingId]);
      expect(changes()).toBe(before);
    });

    it("after the agent reported a failure, the turn end shuts the run down and keeps the reported kind", async () => {
      const searchId = await startSearch();
      const { bindingId } = bindingOf(searchId);
      await createSearchResultService(fake.context).reportFailure(bindingId, { message: "none" });
      await turnEnd(searchId, { type: "TURN_COMPLETED" });
      expect(state(searchId)).toMatchObject({ status: "failed", failure_kind: "agent_reported" });
      expect(fake.calls.shutDownIfIdle).toEqual([bindingId]);
    });

    it("ignores the stream's callbacks once the search is unwatched", async () => {
      const searchId = await startSearch();
      const observer = observerOf(searchId);
      await observer.onEvent({ event: { type: "TURN_COMPLETED" } } as never);
      await observer.onClosed!({ reason: "STREAM_FAILED" });
      await observer.onEvent({ event: { type: "TURN_COMPLETED" } } as never);
      expect(fake.calls.shutDownIfIdle).toHaveLength(1);
      expect(fake.calls.terminate).toEqual([]);
      expect(state(searchId).failure_kind).toBe("incomplete");
    });

    it("notifies once per change however often a signal repeats", async () => {
      const searchId = await startSearch();
      const before = changes();
      const lifecycle = createSearchLifecycleService(fake.context);
      const turnEnded = { kind: "turnEnded", interrupted: false, errorMessage: null } as const;
      await lifecycle.onStreamSignal(searchId, turnEnded);
      await lifecycle.onStreamSignal(searchId, turnEnded);
      await lifecycle.onStreamSignal(searchId, { kind: "closed", reason: "BINDING_ENDED", errorMessage: null });
      expect(changes() - before).toBe(1);
      expect(state(searchId).failure_kind).toBe("incomplete");
    });
  });

  describe("run-end rules: run events", () => {
    /** The run's end event: the binding has ended by the time it arrives (FAILED for a failed run, else TERMINATED). */
    const ended = (searchId: string, family: SearchRunEnd["family"], reason: string | null = null, lastErrorMessage: string | null = null) => {
      const binding = { ...bindingOf(searchId), status: family === "failed" ? "FAILED" as const : "TERMINATED" as const, lastErrorMessage };
      fake.bindings.set(binding.bindingId, binding);
      return createSearchLifecycleService(fake.context).onRunEnded(binding, { family, reason });
    };

    it("RUN_FAILED -> run_failed with the binding's error, then the quiet failed run is shut down and the watch ends", async () => {
      const searchId = await startSearch();
      const { bindingId } = bindingOf(searchId);
      await ended(searchId, "failed", null, "provider quota exceeded");
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: "run_failed", failure_message: "provider quota exceeded" });
      expect(fake.calls.shutDownIfIdle).toEqual([bindingId]);
      expect(fake.bindings.get(bindingId)!.status).toBe("TERMINATED");
      expect(fake.calls.unsubscribe).toEqual([bindingId]);
    });

    it("RUN_FAILED while a turn still runs: the watch stays, and that turn's end shuts the failed run down (U-003)", async () => {
      const searchId = await startSearch();
      const { bindingId } = bindingOf(searchId);
      fake.behavior.idleAtTurnEnd = false;
      await ended(searchId, "failed", null, "runtime lost");
      expect(state(searchId)).toMatchObject({ failure_kind: "run_failed", failure_message: "runtime lost" });
      expect(fake.calls.unsubscribe).toEqual([]);
      fake.behavior.idleAtTurnEnd = true;
      await observerOf(searchId).onEvent({ event: { type: "ERROR", message: "runtime lost" } } as never);
      expect(fake.calls.shutDownIfIdle).toEqual([bindingId, bindingId]);
      expect(fake.bindings.get(bindingId)!.status).toBe("TERMINATED");
      expect(fake.calls.unsubscribe).toEqual([bindingId]);
      expect(state(searchId)).toMatchObject({ failure_kind: "run_failed", failure_message: "runtime lost" });
    });

    it.each(["user_stopped", "application_stopped", "runtime_terminated", null])("RUN_TERMINATED (%s) -> run_failed, watch ends", async (reason) => {
      const searchId = await startSearch();
      await ended(searchId, "terminated", reason);
      expect(state(searchId)).toEqual({
        status: "failed",
        failure_kind: "run_failed",
        failure_message: "The run ended before delivering results.",
      });
      expect(fake.calls.unsubscribe).toEqual([bindingOf(searchId).bindingId]);
    });

    it("RUN_ORPHANED -> interrupted", async () => {
      const searchId = await startSearch();
      await ended(searchId, "orphaned");
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: "interrupted", failure_message: INTERRUPTED_MESSAGE });
    });

    it("Lead Radar's own idle shutdown (RUN_TERMINATED idle_shutdown) writes nothing: the turn end did", async () => {
      const searchId = await startSearch();
      const before = changes();
      await ended(searchId, "terminated", IDLE_SHUTDOWN_REASON);
      expect(state(searchId).status).toBe("running");
      expect(changes()).toBe(before);
    });

    it("a RUN_TERMINATED that arrives after the run was reopened belongs to the earlier run and writes nothing", async () => {
      const searchId = await startSearch();
      const binding = bindingOf(searchId);
      fake.bindings.set(binding.bindingId, { ...binding, status: "ATTACHED" });
      await createSearchLifecycleService(fake.context).onRunEnded(binding, { family: "terminated", reason: "user_stopped" });
      expect(state(searchId).status).toBe("running");
    });

    it("a duplicate (at-least-once) or late run event changes nothing and notifies nothing", async () => {
      const searchId = await startSearch();
      await ended(searchId, "failed", null, "first cause");
      const before = changes();
      await ended(searchId, "failed", null, "first cause");
      await ended(searchId, "orphaned");
      await ended(searchId, "terminated", "user_stopped");
      expect(state(searchId)).toMatchObject({ failure_kind: "run_failed", failure_message: "first cause" });
      expect(changes()).toBe(before);
    });

    it("the RUN_TERMINATED that follows a completed search does not turn it into a failure", async () => {
      const searchId = await startSearch();
      const tools = createSearchResultService(fake.context);
      const { bindingId } = bindingOf(searchId);
      await tools.submitProfile(bindingId, profile);
      recordPosts(searchId);
      await tools.submitLeads(bindingId, { leads: [], queriesRun: queries });
      await tools.submitDrafts(bindingId, { drafts: [] });
      await ended(searchId, "terminated", "user_stopped");
      expect(state(searchId).status).toBe("done");
    });
  });

  describe("chat work ends on every run end (autobyteus-789)", () => {
    /** A done search whose user sent a chat message: chat work is open and the run is attached. */
    const doneWithChatWork = async () => {
      const searchId = await startSearch();
      const tools = createSearchResultService(fake.context);
      const { bindingId } = bindingOf(searchId);
      await tools.submitProfile(bindingId, profile);
      recordPosts(searchId);
      await tools.submitLeads(bindingId, { leads: [], queriesRun: queries });
      await tools.submitDrafts(bindingId, { drafts: [] });
      await createSearchLifecycleService(fake.context).beginChatWork(searchId);
      expect(chatWork(searchId)).not.toBeNull();
      return searchId;
    };
    const chatWork = (searchId: string) =>
      fake.query<{ chat_work_since: string | null }>("SELECT chat_work_since FROM searches WHERE search_id = ?", searchId)[0]!.chat_work_since;

    it("an idle turn end clears it; the search stays done", async () => {
      const searchId = await doneWithChatWork();
      const before = changes();
      await observerOf(searchId).onEvent({ event: { type: "TURN_COMPLETED" } } as never);
      expect(chatWork(searchId)).toBeNull();
      expect(state(searchId).status).toBe("done");
      expect(changes() - before).toBe(1);
    });

    it("a turn end with input waiting keeps it", async () => {
      const searchId = await doneWithChatWork();
      fake.behavior.idleAtTurnEnd = false;
      await observerOf(searchId).onEvent({ event: { type: "TURN_COMPLETED" } } as never);
      expect(chatWork(searchId)).not.toBeNull();
    });

    it.each([
      ["RUN_FAILED", { family: "failed", reason: null }],
      ["RUN_TERMINATED user_stopped", { family: "terminated", reason: "user_stopped" }],
      ["RUN_ORPHANED", { family: "orphaned", reason: null }],
    ] as const)("%s clears it", async (_name, end) => {
      const searchId = await doneWithChatWork();
      const binding = { ...bindingOf(searchId), status: end.family === "failed" ? "FAILED" as const : "TERMINATED" as const };
      fake.bindings.set(binding.bindingId, binding);
      await createSearchLifecycleService(fake.context).onRunEnded(binding, end);
      expect(chatWork(searchId)).toBeNull();
      expect(state(searchId).status).toBe("done");
    });

    it("a failed stream clears it and terminates the run", async () => {
      const searchId = await doneWithChatWork();
      await observerOf(searchId).onClosed!({ reason: "STREAM_FAILED" });
      expect(chatWork(searchId)).toBeNull();
      expect(fake.calls.terminate).toEqual([bindingOf(searchId).bindingId]);
    });

    it("Stop clears it, terminates the run and keeps the search done", async () => {
      const searchId = await doneWithChatWork();
      await createSearchLifecycleService(fake.context).stop(searchId);
      expect(chatWork(searchId)).toBeNull();
      expect(state(searchId).status).toBe("done");
      expect(fake.calls.terminate).toEqual([bindingOf(searchId).bindingId]);
    });
  });

  describe("stopSearch", () => {
    it("writes failed/stopped first, then terminates the run", async () => {
      const searchId = await startSearch();
      await createSearchLifecycleService(fake.context).stop(searchId);
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: "stopped", failure_message: "You stopped this search." });
      expect(fake.calls.terminate).toEqual([bindingOf(searchId).bindingId]);
      // the RUN_TERMINATED event that our termination causes changes nothing
      const before = changes();
      await createSearchLifecycleService(fake.context).onRunEnded(bindingOf(searchId), { family: "terminated", reason: "application_stopped" });
      expect(state(searchId).failure_kind).toBe("stopped");
      expect(changes()).toBe(before);
    });

    it("leaves a done search done", async () => {
      const searchId = await startSearch();
      const tools = createSearchResultService(fake.context);
      const { bindingId } = bindingOf(searchId);
      await tools.submitProfile(bindingId, profile);
      recordPosts(searchId);
      await tools.submitLeads(bindingId, { leads: [], queriesRun: queries });
      await tools.submitDrafts(bindingId, { drafts: [] });
      await createSearchLifecycleService(fake.context).stop(searchId);
      expect(state(searchId).status).toBe("done");
    });
  });

  describe("DS-006: worker start", () => {
    it("fails every running search as interrupted, terminates attached and failed runs and never re-subscribes", async () => {
      const first = await startSearch("a.com");
      const second = await startSearch("b.com");
      const done = await startSearch("c.com");
      const tools = createSearchResultService(fake.context);
      const doneBinding = bindingOf(done).bindingId;
      await tools.submitProfile(doneBinding, profile);
      recordPosts(done);
      await tools.submitLeads(doneBinding, { leads: [], queriesRun: queries });
      await tools.submitDrafts(doneBinding, { drafts: [] });
      const stale = fake.addBinding("some-old-search", "FAILED");
      const ended = fake.addBinding("an-ended-search", "TERMINATED");
      fake.calls.subscribe.length = 0;
      fake.calls.terminate.length = 0;

      await createSearchLifecycleService(fake.context).recoverOnStart();

      for (const searchId of [first, second]) {
        expect(state(searchId)).toEqual({ status: "failed", failure_kind: "interrupted", failure_message: INTERRUPTED_MESSAGE });
      }
      expect(state(done).status).toBe("done");
      expect(fake.calls.terminate.sort())
        .toEqual([bindingOf(first).bindingId, bindingOf(second).bindingId, doneBinding, stale.bindingId].sort());
      expect(fake.calls.terminate).not.toContain(ended.bindingId);
      expect(fake.calls.subscribe).toEqual([]);
    });

    it("ends every open chat work and tells the page", async () => {
      insertRunningSearch(fake.context, { searchId: "chatting" });
      fake.query("UPDATE searches SET status = 'done', chat_work_since = '2026-11-30T11:00:00.000Z' WHERE search_id = 'chatting'");
      await createSearchLifecycleService(fake.context).recoverOnStart();
      expect(fake.query("SELECT chat_work_since FROM searches WHERE search_id = 'chatting'")).toEqual([{ chat_work_since: null }]);
      expect(state("chatting").status).toBe("done");
      expect(fake.calls.notifications).toEqual([{ topic: "search-changed", payload: { searchId: "chatting" } }]);
    });

    it("does nothing when nothing is running and nothing is attached", async () => {
      await createSearchLifecycleService(fake.context).recoverOnStart();
      expect(fake.calls.terminate).toEqual([]);
      expect(fake.calls.notifications).toEqual([]);
    });
  });
});
