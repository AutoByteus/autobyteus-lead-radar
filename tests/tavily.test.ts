import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSearchLifecycleService } from "../src/backend/services/search-lifecycle-service.js";
import { unwatchSearchRun } from "../src/backend/services/search-run-monitor.js";
import { createSearchLaunchService } from "../src/backend/services/search-launch-service.js";
import { createTavilyClient, type TavilyClient, type TavilyOutcome } from "../src/backend/services/tavily-client.js";
import { createTavilySearchService } from "../src/backend/services/tavily-search-service.js";
import { createFakeAppContext, DEFAULT_SNAPSHOT, type FakeAppContext } from "./support/fake-app-context.js";
import { insertRunningSearch } from "./support/sample-results.js";

const KEY = "tvly-synthetic-key-000";
const results = [
  { url: "https://www.reddit.com/r/a/comments/1/x/", title: "Tools for time zones", content: "we keep double-booking calls" },
  { url: "https://news.ycombinator.com/item?id=2", title: "Ask HN", content: "how do you schedule across zones" },
];

describe("Tavily client (the I/O boundary)", () => {
  const answer = (status: number, body: unknown = {}) => async () => new Response(JSON.stringify(body), { status });
  const clientWith = (fetchFn: typeof fetch) => createTavilyClient(fetchFn);
  const request = { apiKey: KEY, query: "q", scope: "posts" as const, domains: ["reddit.com", "x.com", "twitter.com"] };

  it("asks for advanced depth, 8 results, the platform domains and the last year for scope posts", async () => {
    const fetchFn = vi.fn(answer(200, { results }));
    const outcome = await clientWith(fetchFn as unknown as typeof fetch).search(request);
    expect(outcome).toEqual({ kind: "answered", results });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.tavily.com/search");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(init.body as string)).toEqual({
      query: "q",
      search_depth: "advanced",
      max_results: 8,
      include_domains: ["reddit.com", "x.com", "twitter.com"],
      time_range: "year",
    });
  });

  it("searches the whole web for scope web", async () => {
    const fetchFn = vi.fn(answer(200, { results: [] }));
    const outcome = await clientWith(fetchFn as unknown as typeof fetch).search({ ...request, scope: "web" });
    expect(outcome).toEqual({ kind: "answered", results: [] });
    const body = JSON.parse((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toEqual({ query: "q", search_depth: "advanced", max_results: 8 });
  });

  it("keeps only what the agent may see: url, title and content", async () => {
    const outcome = await clientWith(
      answer(200, { results: [{ url: "https://a.test/1", title: "T", content: "C", raw_content: "RAW", score: 0.9 }, { title: "no url" }] }) as unknown as typeof fetch,
    ).search(request);
    expect(outcome).toEqual({ kind: "answered", results: [{ url: "https://a.test/1", title: "T", content: "C" }] });
  });

  it.each([
    [401, "key_refused"],
    [432, "no_credits"],
    [433, "no_credits"],
    [400, "bad_query"],
    [403, "unavailable"],
    [429, "unavailable"],
    [500, "unavailable"],
    [503, "unavailable"],
  ])("maps HTTP %i to %s", async (status, kind) => {
    expect(await clientWith(answer(status, { detail: { error: `secret ${KEY}` } }) as unknown as typeof fetch).search(request)).toEqual({ kind });
  });

  it("maps a network error, a timeout and an unparsable body to unavailable", async () => {
    const failing = (async () => { throw new Error(`connect failed for ${KEY}`); }) as unknown as typeof fetch;
    expect(await clientWith(failing).search(request)).toEqual({ kind: "unavailable" });
    const timeout = (async () => { throw new DOMException("timed out", "TimeoutError"); }) as unknown as typeof fetch;
    expect(await clientWith(timeout).search(request)).toEqual({ kind: "unavailable" });
    const notJson = (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    expect(await clientWith(notJson).search(request)).toEqual({ kind: "unavailable" });
    expect(await clientWith(answer(200, { results: "no" }) as unknown as typeof fetch).search(request)).toEqual({ kind: "unavailable" });
  });

  it("sends a timeout signal with the request", async () => {
    const fetchFn = vi.fn(answer(200, { results: [] }));
    await clientWith(fetchFn as unknown as typeof fetch).search(request);
    expect(((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].signal) instanceof AbortSignal).toBe(true);
  });
});

describe("search_tavily (TavilySearchService)", () => {
  let fake: FakeAppContext;
  let calls: Array<{ query: string; scope: string; domains: readonly string[]; apiKey: string }>;
  let next: TavilyOutcome;
  const searchId = "search-1";
  const stubClient: TavilyClient = {
    search: async (request) => {
      calls.push({ query: request.query, scope: request.scope, domains: request.domains, apiKey: request.apiKey });
      return next;
    },
  };
  let bindingId: string;
  const tool = () => createTavilySearchService(fake.context, stubClient);
  const state = () => fake.query<{ status: string; failure_kind: string | null; failure_message: string | null }>(
    "SELECT status, failure_kind, failure_message FROM searches WHERE search_id = ?", searchId)[0]!;
  const queryRows = () => fake.query<{ scope: string; query: string }>("SELECT scope, query FROM tavily_queries");
  const resultRows = () => fake.query<{ url: string; content: string }>("SELECT url, content FROM tavily_results");

  const startTavilySearch = () => {
    insertRunningSearch(fake.context, { searchId, searchMode: "tavily", settings: { platforms: ["reddit", "x"] } });
    bindingId = fake.addBinding(searchId).bindingId;
  };

  beforeEach(() => {
    fake = createFakeAppContext();
    calls = [];
    next = { kind: "answered", results };
    startTavilySearch();
  });
  afterEach(() => fake.dispose());

  it("calls Tavily with the resolved key and the search's own domains, records the query and returns the results", async () => {
    const outcome = await tool().search(bindingId, { query: "time zone tool", scope: "posts" });
    expect(outcome).toEqual({ accepted: true, text: JSON.stringify(results) });
    expect(calls).toEqual([{ query: "time zone tool", scope: "posts", domains: ["reddit.com", "x.com", "twitter.com"], apiKey: KEY }]);
    expect(fake.calls.resolvedSecrets).toEqual(["tavilyApiKey"]);
    expect(queryRows()).toEqual([{ scope: "posts", query: "time zone tool" }]);
    expect(resultRows()).toEqual(results.map(({ url, content }) => ({ url, content })));
    expect(fake.calls.notifications).toEqual([{ topic: "search-changed", payload: { searchId } }]);
  });

  it("records an empty answer as a valid answer", async () => {
    next = { kind: "answered", results: [] };
    expect(await tool().search(bindingId, { query: "nothing", scope: "web" })).toEqual({ accepted: true, text: "[]" });
    expect(queryRows()).toEqual([{ scope: "web", query: "nothing" }]);
  });

  describe("refusals write nothing and do not call Tavily", () => {
    it("refuses when the search is no longer running", async () => {
      await createSearchLifecycleService(fake.context).reportAgentFailure(searchId, "other", "x");
      expect(await tool().search(bindingId, { query: "q", scope: "posts" })).toEqual({ accepted: false, text: "This search is no longer running." });
      expect(calls).toEqual([]);
    });

    it("refuses in runtime mode", async () => {
      fake.dispose();
      fake = createFakeAppContext();
      insertRunningSearch(fake.context, { searchId, searchMode: "runtime" });
      bindingId = fake.addBinding(searchId).bindingId;
      expect(await tool().search(bindingId, { query: "q", scope: "posts" })).toEqual({
        accepted: false,
        text: "This search does not use Tavily; use your own web search.",
      });
      expect(calls).toEqual([]);
      expect(fake.calls.resolvedSecrets).toEqual([]);
    });

    it("refuses a query of more than 400 characters", async () => {
      expect(await tool().search(bindingId, { query: "q".repeat(401), scope: "posts" })).toEqual({
        accepted: false,
        text: "The query is longer than 400 characters.",
      });
      expect((await tool().search(bindingId, { query: "q".repeat(400), scope: "posts" })).accepted).toBe(true);
    });

    it("throws for an unknown binding", async () => {
      await expect(tool().search("nope", { query: "q", scope: "posts" })).rejects.toThrow("No run is attached");
    });
  });

  describe("outcomes that stop the search (tavily_failed)", () => {
    const stoppedWith = async (message: string) => {
      const outcome = await tool().search(bindingId, { query: "q", scope: "posts" });
      expect(outcome).toEqual({ accepted: false, text: `The search has stopped: ${message}` });
      expect(state()).toEqual({ status: "failed", failure_kind: "tavily_failed", failure_message: message });
      expect(queryRows()).toEqual([]);
    };

    it("401: Tavily refused the key", async () => {
      next = { kind: "key_refused" };
      await stoppedWith("Tavily refused your API key. Replace it in Lead Radar's settings, or remove it to use your runtime's own search.");
    });

    it("432 and 433: no credits left", async () => {
      next = { kind: "no_credits" };
      await stoppedWith("Your Tavily plan has no credits left. Add credits at Tavily, or remove the key in Lead Radar's settings to use your runtime's own search.");
    });

    it("the key was removed during the search", async () => {
      fake.behavior.tavilyKey = "NOT_SET";
      await stoppedWith("Lead Radar could not read your Tavily key during this search. Check it in Lead Radar's settings, or remove it to use your runtime's own search.");
      expect(calls).toEqual([]);
    });

    it("the vault cannot be read", async () => {
      fake.behavior.tavilyKey = "VAULT_UNAVAILABLE";
      await stoppedWith("Lead Radar could not read your Tavily key during this search. Check it in Lead Radar's settings, or remove it to use your runtime's own search.");
    });

    it("notifies the page once, and a second call finds the search no longer running", async () => {
      next = { kind: "key_refused" };
      await tool().search(bindingId, { query: "q", scope: "posts" });
      expect(fake.calls.notifications).toHaveLength(1);
      expect(await tool().search(bindingId, { query: "q", scope: "posts" })).toEqual({ accepted: false, text: "This search is no longer running." });
    });
  });

  describe("outcomes the agent can retry (the search goes on)", () => {
    it("400: change the query", async () => {
      next = { kind: "bad_query" };
      expect(await tool().search(bindingId, { query: "q", scope: "posts" })).toEqual({
        accepted: false,
        text: "Tavily could not run this query; change the query.",
      });
      expect(state().status).toBe("running");
      expect(queryRows()).toEqual([]);
    });

    it("any other status, a timeout or an unparsable body: try again, then report", async () => {
      next = { kind: "unavailable" };
      expect(await tool().search(bindingId, { query: "q", scope: "posts" })).toEqual({
        accepted: false,
        text: "Tavily did not answer; try again in a moment. After three failed tries, call report_search_failure with reason other.",
      });
      expect(state().status).toBe("running");
      expect(queryRows()).toEqual([]);
      expect(fake.calls.notifications).toEqual([]);
    });
  });

  it("writes nothing when the search ended while Tavily was answering", async () => {
    const slow: TavilyClient = {
      search: async () => {
        await createSearchLifecycleService(fake.context).stop(searchId);
        return { kind: "answered", results };
      },
    };
    const outcome = await createTavilySearchService(fake.context, slow).search(bindingId, { query: "q", scope: "posts" });
    expect(outcome).toEqual({ accepted: false, text: "This search is no longer running." });
    expect(queryRows()).toEqual([]);
    expect(resultRows()).toEqual([]);
  });

  it("frees the run at the turn end after a Tavily failure", async () => {
    // A real launch, so the monitor watches the run.
    fake.dispose();
    fake = createFakeAppContext();
    fake.behavior.snapshot = { values: DEFAULT_SNAPSHOT.values, secrets: { tavilyApiKey: "SET" } } as never;
    const { searchId: startedId } = await createSearchLaunchService(fake.context).start("cal.com");
    const binding = [...fake.bindings.values()][0]!;
    await createTavilySearchService(fake.context, { search: async () => ({ kind: "key_refused" }) }).search(binding.bindingId, { query: "q", scope: "web" });
    expect(fake.query<{ failure_kind: string }>("SELECT failure_kind FROM searches WHERE search_id = ?", startedId)[0]!.failure_kind).toBe("tavily_failed");
    expect(fake.calls.terminate).toEqual([]);
    await fake.observers.get(binding.bindingId)!.onEvent({ event: { type: "TURN_COMPLETED" } } as never);
    expect(fake.calls.terminate).toEqual([binding.bindingId]);
    await unwatchSearchRun(startedId);
  });
});

describe("the Tavily key appears nowhere outside the request (AC-003)", () => {
  let fake: FakeAppContext;

  beforeEach(() => {
    fake = createFakeAppContext();
  });
  afterEach(() => fake.dispose());

  it("is absent from tool results, notifications, stored rows, logs and failure messages on every outcome", async () => {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(" ")); }),
    );
    try {
      const outputs: string[] = [];
      const secretEverywhere = {
        // Tavily's own error bodies and network errors echo the key.
        answer: (status: number) => (async () => new Response(JSON.stringify({ detail: { error: `bad key ${KEY}` } }), { status })) as unknown as typeof fetch,
        crash: (async () => { throw new Error(`socket closed ${KEY}`); }) as unknown as typeof fetch,
      };
      const cases: Array<[string, typeof fetch]> = [
        ["401", secretEverywhere.answer(401)], ["432", secretEverywhere.answer(432)], ["400", secretEverywhere.answer(400)],
        ["429", secretEverywhere.answer(429)], ["500", secretEverywhere.answer(500)], ["crash", secretEverywhere.crash],
        ["ok", (async () => new Response(JSON.stringify({ results }), { status: 200 })) as unknown as typeof fetch],
      ];
      for (const [name, fetchFn] of cases) {
        const searchId = `search-${name}`;
        insertRunningSearch(fake.context, { searchId, searchMode: "tavily" });
        const { bindingId } = fake.addBinding(searchId);
        const outcome = await createTavilySearchService(fake.context, createTavilyClient(fetchFn)).search(bindingId, { query: "q", scope: "posts" });
        outputs.push(outcome.text);
      }
      const stored = JSON.stringify([
        fake.query("SELECT * FROM searches"), fake.query("SELECT * FROM tavily_queries"), fake.query("SELECT * FROM tavily_results"),
      ]);
      const everything = JSON.stringify({ outputs, notifications: fake.calls.notifications, stored, logged });
      expect(everything).not.toContain(KEY);
      expect(everything).not.toContain("tvly");
      expect(everything).not.toContain("bad key");
      expect(everything).not.toContain("socket closed");
      expect(outputs).toHaveLength(cases.length);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
