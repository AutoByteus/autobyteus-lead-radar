import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSearchLaunchService } from "../src/backend/services/search-launch-service.js";
import { createSearchLifecycleService, INTERRUPTED_MESSAGE } from "../src/backend/services/search-lifecycle-service.js";
import { createSearchResultService } from "../src/backend/services/search-result-service.js";
import { unwatchSearchRun } from "../src/backend/services/search-run-monitor.js";
import { createFakeAppContext, type FakeAppContext } from "./support/fake-app-context.js";
import { insertRunningSearch, lead, queries, profile, recordLeadPosts } from "./support/sample-results.js";

type SearchState = { status: string; failure_kind: string | null; failure_message: string | null };

describe("Search lifecycle: launch, failure rules and startup recovery", () => {
  let fake: FakeAppContext;
  const startedSearchIds: string[] = [];

  const state = (searchId: string) =>
    fake.query<SearchState>("SELECT status, failure_kind, failure_message FROM searches WHERE search_id = ?", searchId)[0]!;
  const startSearch = async (target = "cal.com") => {
    const { searchId } = await createSearchLaunchService(fake.context).start(target);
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
    it("checks the slot, writes the row, starts the agent with the search ID, then watches the run", async () => {
      const searchId = await startSearch("  cal.com  ");
      expect(state(searchId)).toMatchObject({ status: "running", failure_kind: null });
      expect(fake.query<{ target: string }>("SELECT target FROM searches")[0]!.target).toBe("cal.com");
      expect(fake.calls.startAgent).toHaveLength(1);
      expect(fake.calls.startAgent[0]).toMatchObject({ launchRequestId: searchId });
      expect(fake.calls.startAgent[0]!.text).toMatch(/^Find leads for this target: cal\.com\n/);
      expect(fake.calls.subscribe).toEqual([bindingOf(searchId).bindingId]);
      expect(fake.calls.notifications.at(-1)).toEqual({ topic: "search-changed", payload: { searchId } });
    });

    it("never gives the model the search ID", async () => {
      const searchId = await startSearch();
      expect(fake.calls.startAgent[0]!.text).not.toContain(searchId);
    });

    it("refuses an empty target and a too long one, writing nothing", async () => {
      await expect(createSearchLaunchService(fake.context).start("   ")).rejects.toThrow(/Type a website or product name/);
      await expect(createSearchLaunchService(fake.context).start("x".repeat(301))).rejects.toThrow(/up to 300 characters/);
      expect(fake.query("SELECT 1 FROM searches")).toEqual([]);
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
    });

    it("keeps the search running and watches the binding when startAgent threw after the binding was made", async () => {
      fake.behavior.startAgentError = new Error("late failure");
      fake.behavior.bindingBeforeStartAgentThrows = true;
      const searchId = await startSearch();
      expect(state(searchId).status).toBe("running");
      expect(fake.calls.subscribe).toEqual([bindingOf(searchId).bindingId]);
    });

    it("fails the search as run_failed and terminates the run when the stream cannot be followed", async () => {
      fake.behavior.subscribeError = new Error("transport");
      const searchId = await startSearch();
      expect(state(searchId)).toEqual({
        status: "failed",
        failure_kind: "run_failed",
        failure_message: "Lead Radar could not follow the run.",
      });
      expect(fake.calls.terminate).toEqual([bindingOf(searchId).bindingId]);
    });
  });

  describe("DS-003: one cause, one kind (stream signals)", () => {
    it.each([
      ["TURN_COMPLETED", { type: "TURN_COMPLETED" }, "incomplete", "The agent finished without delivering results."],
      ["TURN_INTERRUPTED", { type: "TURN_INTERRUPTED" }, "stopped", "The run was interrupted."],
      ["ERROR", { type: "ERROR", message: "model refused" }, "run_failed", "model refused"],
    ] as const)("%s while running fails the search and terminates the run", async (_name, event, kind, message) => {
      const searchId = await startSearch();
      await observerOf(searchId).onEvent({ event } as never);
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: kind, failure_message: message });
      expect(fake.calls.terminate).toEqual([bindingOf(searchId).bindingId]);
      expect(fake.calls.unsubscribe).toEqual([bindingOf(searchId).bindingId]);
    });

    it("ignores TURN_STARTED and TEXT_DELTA", async () => {
      const searchId = await startSearch();
      await observerOf(searchId).onEvent({ event: { type: "TURN_STARTED" } } as never);
      await observerOf(searchId).onEvent({ event: { type: "TEXT_DELTA", delta: "hi" } } as never);
      expect(state(searchId).status).toBe("running");
      expect(fake.calls.terminate).toEqual([]);
    });

    it("fails the search as run_failed when the stream errors or closes", async () => {
      const first = await startSearch();
      await observerOf(first).onError!({ code: "WORKER_TRANSPORT_FAILED", message: "transport down", recoverable: true });
      expect(state(first)).toEqual({ status: "failed", failure_kind: "run_failed", failure_message: "transport down" });

      const second = await startSearch();
      await observerOf(second).onClosed!({ reason: "RUNTIME_UNAVAILABLE" });
      expect(state(second)).toMatchObject({ status: "failed", failure_kind: "run_failed" });
      expect(state(second).failure_message).toContain("RUNTIME_UNAVAILABLE");
    });

    it("after a search is done, the turn end frees the run and changes nothing else", async () => {
      const searchId = await startSearch();
      const tools = createSearchResultService(fake.context);
      const { bindingId } = bindingOf(searchId);
      await tools.submitProfile(bindingId, profile);
      recordPosts(searchId);
      await tools.submitLeads(bindingId, { leads: [lead(1, 9)], queriesRun: queries });
      await tools.submitDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 9).url, text: "d (disclosure: I work on Cal.com)" }] });
      expect(fake.calls.terminate).toEqual([]);
      const before = changes();

      await observerOf(searchId).onEvent({ event: { type: "TURN_COMPLETED" } } as never);

      expect(state(searchId)).toEqual({ status: "done", failure_kind: null, failure_message: null });
      expect(fake.calls.terminate).toEqual([bindingId]);
      expect(fake.calls.unsubscribe).toEqual([bindingId]);
      expect(changes()).toBe(before);
    });

    it("after the agent reported a failure, the turn end frees the run and keeps the reported kind", async () => {
      const searchId = await startSearch();
      const { bindingId } = bindingOf(searchId);
      await createSearchResultService(fake.context).reportFailure(bindingId, { message: "none" });
      await observerOf(searchId).onEvent({ event: { type: "TURN_COMPLETED" } } as never);
      expect(state(searchId)).toMatchObject({ status: "failed", failure_kind: "agent_reported" });
      expect(fake.calls.terminate).toEqual([bindingId]);
    });

    it("ignores the stream's callbacks once the search is unwatched (the close that our own termination causes)", async () => {
      const searchId = await startSearch();
      const observer = observerOf(searchId);
      await observer.onEvent({ event: { type: "TURN_COMPLETED" } } as never);
      const terminateCalls = fake.calls.terminate.length;
      await observer.onClosed!({ reason: "BINDING_ENDED" });
      await observer.onEvent({ event: { type: "TURN_COMPLETED" } } as never);
      expect(fake.calls.terminate).toHaveLength(terminateCalls);
      expect(state(searchId).failure_kind).toBe("incomplete");
    });

    it("notifies once per change however often a signal repeats", async () => {
      const searchId = await startSearch();
      const before = changes();
      const lifecycle = createSearchLifecycleService(fake.context);
      await lifecycle.onStreamSignal(searchId, { kind: "turnCompleted" });
      await lifecycle.onStreamSignal(searchId, { kind: "turnCompleted" });
      await lifecycle.onStreamSignal(searchId, { kind: "closed", reason: "BINDING_ENDED" });
      expect(changes() - before).toBe(1);
      expect(state(searchId).failure_kind).toBe("incomplete");
    });
  });

  describe("DS-003: one cause, one kind (run events)", () => {
    const ended = (searchId: string, end: "failed" | "terminated" | "orphaned", lastErrorMessage: string | null = null) =>
      createSearchLifecycleService(fake.context).onRunEnded({ ...bindingOf(searchId), lastErrorMessage }, end);

    it("runFailed -> run_failed with the binding's error", async () => {
      const searchId = await startSearch();
      await ended(searchId, "failed", "provider quota exceeded");
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: "run_failed", failure_message: "provider quota exceeded" });
    });

    it("runTerminated -> run_failed", async () => {
      const searchId = await startSearch();
      await ended(searchId, "terminated");
      expect(state(searchId)).toEqual({
        status: "failed",
        failure_kind: "run_failed",
        failure_message: "The run ended before delivering results.",
      });
    });

    it("runOrphaned -> interrupted", async () => {
      const searchId = await startSearch();
      await ended(searchId, "orphaned");
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: "interrupted", failure_message: INTERRUPTED_MESSAGE });
    });

    it("a duplicate (at-least-once) or late run event changes nothing and notifies nothing", async () => {
      const searchId = await startSearch();
      await ended(searchId, "failed", "first cause");
      const before = changes();
      await ended(searchId, "failed", "first cause");
      await ended(searchId, "orphaned");
      await ended(searchId, "terminated");
      expect(state(searchId)).toMatchObject({ failure_kind: "run_failed", failure_message: "first cause" });
      expect(changes()).toBe(before);
    });

    it("the runTerminated that follows a completed search does not turn it into a failure", async () => {
      const searchId = await startSearch();
      const tools = createSearchResultService(fake.context);
      const { bindingId } = bindingOf(searchId);
      await tools.submitProfile(bindingId, profile);
      recordPosts(searchId);
      await tools.submitLeads(bindingId, { leads: [], queriesRun: queries });
      await tools.submitDrafts(bindingId, { drafts: [] });
      await ended(searchId, "terminated");
      expect(state(searchId).status).toBe("done");
    });
  });

  describe("stopSearch", () => {
    it("writes failed/stopped first, then terminates the run", async () => {
      const searchId = await startSearch();
      await createSearchLifecycleService(fake.context).stop(searchId);
      expect(state(searchId)).toEqual({ status: "failed", failure_kind: "stopped", failure_message: "You stopped this search." });
      expect(fake.calls.terminate).toEqual([bindingOf(searchId).bindingId]);
      // the runTerminated event that our termination causes changes nothing
      const before = changes();
      await createSearchLifecycleService(fake.context).onRunEnded(bindingOf(searchId), "terminated");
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
    it("fails every running search as interrupted, terminates attached runs and never re-subscribes", async () => {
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
      fake.calls.subscribe.length = 0;
      fake.calls.terminate.length = 0;

      await createSearchLifecycleService(fake.context).recoverOnStart();

      for (const searchId of [first, second]) {
        expect(state(searchId)).toEqual({ status: "failed", failure_kind: "interrupted", failure_message: INTERRUPTED_MESSAGE });
      }
      expect(state(done).status).toBe("done");
      expect(fake.calls.terminate.sort()).toEqual([bindingOf(first).bindingId, bindingOf(second).bindingId, doneBinding].sort());
      expect(fake.calls.terminate).not.toContain(stale.bindingId);
      expect(fake.calls.subscribe).toEqual([]);
    });

    it("does nothing when nothing is running and nothing is attached", async () => {
      await createSearchLifecycleService(fake.context).recoverOnStart();
      expect(fake.calls.terminate).toEqual([]);
      expect(fake.calls.notifications).toEqual([]);
    });
  });
});
