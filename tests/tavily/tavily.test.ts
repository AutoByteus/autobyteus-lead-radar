import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSearchLifecycleService } from "../../src/backend/services/search-lifecycle-service.js";
import { unwatchSearchRun } from "../../src/backend/services/search-run-monitor.js";
import { createSearchLaunchService } from "../../src/backend/services/search-launch-service.js";
import {
  createTavilyClient,
  type TavilyClient,
  type TavilyExtractOutcome,
  type TavilySearchOutcome,
  type TavilySearchRequest,
  toPublishedDate,
} from "../../src/backend/services/tavily-client.js";
import { createTavilySearchService } from "../../src/backend/services/tavily-search-service.js";
import { createFakeAppContext, type FakeAppContext } from "../support/fake-app-context.js";
import { insertRunningSearch } from "../support/sample-results.js";

const KEY = "tvly-synthetic-key-000";
const results = [
  { url: "https://www.reddit.com/r/a/comments/1/x/", title: "Tools for time zones", content: "we keep double-booking calls", publishedDate: "2026-11-02" },
  { url: "https://news.ycombinator.com/item?id=2", title: "Ask HN", content: "how do you schedule across zones", publishedDate: null },
];
/** What Tavily answers for `results`: its own field names. */
const tavilyResults = [
  { url: results[0]!.url, title: results[0]!.title, content: results[0]!.content, published_date: "2026-11-02T08:30:00Z" },
  { url: results[1]!.url, title: results[1]!.title, content: results[1]!.content },
];

describe("Tavily client (the I/O boundary)", () => {
  const answer = (status: number, body: unknown = {}) => async () => new Response(JSON.stringify(body), { status });
  const clientWith = (fetchFn: unknown) => createTavilyClient(fetchFn as typeof fetch);
  const request: TavilySearchRequest = { apiKey: KEY, query: "q", searchDepth: "advanced", maxResults: 8, includeDomains: ["reddit.com", "x.com"], timeRange: "year" };
  const bodyOf = (fetchFn: ReturnType<typeof vi.fn>) => JSON.parse((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);

  it("sends the request's parameters and the key as a bearer token, and returns the answer", async () => {
    const fetchFn = vi.fn(answer(200, { results: tavilyResults }));
    const outcome = await clientWith(fetchFn).search(request);
    expect(outcome).toEqual({ kind: "answered", results });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.tavily.com/search");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(bodyOf(fetchFn)).toEqual({
      query: "q",
      search_depth: "advanced",
      max_results: 8,
      include_published_date: true,
      include_domains: ["reddit.com", "x.com"],
      time_range: "year",
    });
  });

  it("sends only the parameters it was given: a basic news search has no domains and no time range", async () => {
    const fetchFn = vi.fn(answer(200, { results: [] }));
    const outcome = await clientWith(fetchFn).search({ apiKey: KEY, query: "q", searchDepth: "basic", maxResults: 8, topic: "news" });
    expect(outcome).toEqual({ kind: "answered", results: [] });
    expect(bodyOf(fetchFn)).toEqual({ query: "q", search_depth: "basic", max_results: 8, include_published_date: true, topic: "news" });
  });

  it("keeps only what the agent may see: url, title, content and the source's date", async () => {
    const outcome = await clientWith(
      answer(200, { results: [{ url: "https://a.test/1", title: "T", content: "C", raw_content: "RAW", score: 0.9 }, { title: "no url" }] }),
    ).search(request);
    expect(outcome).toEqual({ kind: "answered", results: [{ url: "https://a.test/1", title: "T", content: "C", publishedDate: null }] });
  });

  it("gives the source's date as YYYY-MM-DD, or null when there is none or it is not a date (REQ-003)", () => {
    expect(toPublishedDate("2026-11-02")).toBe("2026-11-02");
    expect(toPublishedDate("2026-11-02T23:59:00+02:00")).toBe("2026-11-02");
    expect(toPublishedDate("Mon, 02 Nov 2026 08:30:00 GMT")).toBe("2026-11-02");
    expect(toPublishedDate("")).toBeNull();
    expect(toPublishedDate("yesterday")).toBeNull();
    expect(toPublishedDate(null)).toBeNull();
    expect(toPublishedDate(20261102)).toBeNull();
  });

  it("extracts one page at basic depth and returns its raw content", async () => {
    const fetchFn = vi.fn(answer(200, { results: [{ url: "https://cal.com", raw_content: "Cal.com is scheduling" }] }));
    const outcome = await clientWith(fetchFn).extract({ apiKey: KEY, url: "https://cal.com" });
    expect(outcome).toEqual({ kind: "answered", text: "Cal.com is scheduling" });
    expect((fetchFn.mock.calls[0] as unknown as [string])[0]).toBe("https://api.tavily.com/extract");
    expect(bodyOf(fetchFn)).toEqual({ urls: ["https://cal.com"], extract_depth: "basic" });
  });

  it("answers an extract with no result as an empty text", async () => {
    expect(await clientWith(answer(200, { results: [] })).extract({ apiKey: KEY, url: "https://cal.com" })).toEqual({ kind: "answered", text: "" });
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
  ])("maps HTTP %i to %s, for a search and for an extract", async (status, kind) => {
    const fetchFn = answer(status, { detail: { error: `secret ${KEY}` } });
    expect(await clientWith(fetchFn).search(request)).toEqual({ kind });
    expect(await clientWith(fetchFn).extract({ apiKey: KEY, url: "https://cal.com" })).toEqual({ kind });
  });

  it("maps a network error, a timeout and an unparsable body to unavailable", async () => {
    const failing = async () => { throw new Error(`connect failed for ${KEY}`); };
    expect(await clientWith(failing).search(request)).toEqual({ kind: "unavailable" });
    const timeout = async () => { throw new DOMException("timed out", "TimeoutError"); };
    expect(await clientWith(timeout).search(request)).toEqual({ kind: "unavailable" });
    const notJson = async () => new Response("<html>", { status: 200 });
    expect(await clientWith(notJson).search(request)).toEqual({ kind: "unavailable" });
    expect(await clientWith(notJson).extract({ apiKey: KEY, url: "https://cal.com" })).toEqual({ kind: "unavailable" });
    expect(await clientWith(answer(200, { results: "no" })).search(request)).toEqual({ kind: "unavailable" });
  });

  it("sends a timeout signal with the request", async () => {
    const fetchFn = vi.fn(answer(200, { results: [] }));
    await clientWith(fetchFn).search(request);
    expect((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].signal instanceof AbortSignal).toBe(true);
  });
});

describe("search_tavily and read_web_page (TavilySearchService)", () => {
  let fake: FakeAppContext;
  let searched: TavilySearchRequest[];
  let extracted: Array<{ apiKey: string; url: string }>;
  let reply: (request: TavilySearchRequest) => TavilySearchOutcome;
  let page: TavilyExtractOutcome;
  const searchId = "search-1";
  const stubClient: TavilyClient = {
    search: async (request) => {
      searched.push(request);
      return reply(request);
    },
    extract: async (request) => {
      extracted.push(request);
      return page;
    },
  };
  let bindingId: string;
  const tool = () => createTavilySearchService(fake.context, stubClient);
  const state = () =>
    fake.query<{ status: string; failure_kind: string | null; failure_message: string | null }>(
      "SELECT status, failure_kind, failure_message FROM searches WHERE search_id = ?",
      searchId,
    )[0]!;
  const queryRows = () => fake.query<{ scope: string; query: string }>("SELECT scope, query FROM tavily_queries ORDER BY rowid");
  const resultRows = () => fake.query<{ url: string; content: string }>("SELECT url, content FROM tavily_results ORDER BY rowid");

  const begin = (platforms: string[] = ["reddit", "x", "linkedin"], targetDomain: string | null = "cal.com") => {
    insertRunningSearch(fake.context, { searchId, targetDomain, settings: { platforms: platforms as never } });
    bindingId = fake.addBinding(searchId).bindingId;
  };
  const restart = (platforms?: string[], targetDomain?: string | null) => {
    fake.dispose();
    fake = createFakeAppContext();
    begin(platforms, targetDomain);
  };

  beforeEach(() => {
    fake = createFakeAppContext();
    searched = [];
    extracted = [];
    reply = () => ({ kind: "answered", results });
    page = { kind: "answered", text: "Cal.com is open scheduling infrastructure." };
    begin();
  });
  afterEach(() => fake.dispose());

  describe("the hack day's request for each scope (AC-004)", () => {
    const withoutKey = ({ apiKey: _apiKey, ...request }: TavilySearchRequest) => request;

    it("posts: two grouped requests over the search's own sites, discussion 8 and article 4, advanced, last year", async () => {
      await tool().search(bindingId, { query: "time zone tool", scope: "posts" });
      expect(searched.map(withoutKey)).toEqual([
        { query: "time zone tool", searchDepth: "advanced", maxResults: 8, includeDomains: ["reddit.com", "x.com", "twitter.com"], timeRange: "year" },
        { query: "time zone tool", searchDepth: "advanced", maxResults: 4, includeDomains: ["linkedin.com"], timeRange: "year" },
      ]);
      expect(searched.every((request) => request.apiKey === KEY)).toBe(true);
      expect(fake.calls.resolvedSecrets).toEqual(["tavilyApiKey"]);
    });

    it("posts: a group with no selected site is skipped", async () => {
      restart(["devto", "medium"]);
      await tool().search(bindingId, { query: "q", scope: "posts" });
      expect(searched.map(withoutKey)).toEqual([
        { query: "q", searchDepth: "advanced", maxResults: 4, includeDomains: ["dev.to", "medium.com"], timeRange: "year" },
      ]);
    });

    it("site: the product's own domain, 5 results, basic", async () => {
      await tool().search(bindingId, { query: "cal.com product", scope: "site" });
      expect(searched.map(withoutKey)).toEqual([{ query: "cal.com product", searchDepth: "basic", maxResults: 5, includeDomains: ["cal.com"] }]);
    });

    it("news: topic news, 8 results, basic, no domains", async () => {
      await tool().search(bindingId, { query: "q", scope: "news" });
      expect(searched.map(withoutKey)).toEqual([{ query: "q", searchDepth: "basic", maxResults: 8, topic: "news" }]);
    });

    it("web: unrestricted, 8 results, basic", async () => {
      await tool().search(bindingId, { query: "q", scope: "web" });
      expect(searched.map(withoutKey)).toEqual([{ query: "q", searchDepth: "basic", maxResults: 8 }]);
    });

    it("timeRange narrows posts and news; site and web ignore it (UC-003)", async () => {
      await tool().search(bindingId, { query: "p", scope: "posts", timeRange: "month" });
      await tool().search(bindingId, { query: "n", scope: "news", timeRange: "week" });
      await tool().search(bindingId, { query: "w", scope: "web", timeRange: "day" });
      expect(searched.map(withoutKey)).toEqual([
        { query: "p", searchDepth: "advanced", maxResults: 8, includeDomains: ["reddit.com", "x.com", "twitter.com"], timeRange: "month" },
        { query: "p", searchDepth: "advanced", maxResults: 4, includeDomains: ["linkedin.com"], timeRange: "month" },
        { query: "n", searchDepth: "basic", maxResults: 8, topic: "news", timeRange: "week" },
        { query: "w", searchDepth: "basic", maxResults: 8 },
      ]);
    });
  });

  describe("recording", () => {
    it("records one query with the results of both posts requests, discussion group first, and returns them in that order", async () => {
      const discussion = { url: "https://www.reddit.com/r/a/1", title: "D", content: "discussion", publishedDate: "2026-10-01" };
      const article = { url: "https://www.linkedin.com/pulse/x", title: "A", content: "article", publishedDate: null };
      reply = (request) => ({ kind: "answered", results: [request.maxResults === 8 ? discussion : article] });
      const outcome = await tool().search(bindingId, { query: "q", scope: "posts" });
      expect(outcome).toEqual({ accepted: true, text: JSON.stringify([discussion, article]) });
      expect(queryRows()).toEqual([{ scope: "posts", query: "q" }]);
      expect(resultRows().map((row) => row.url)).toEqual([discussion.url, article.url]);
      expect(fake.calls.notifications).toEqual([{ topic: "search-changed", payload: { searchId } }]);
    });

    it("records the scope of each call", async () => {
      for (const scope of ["site", "news", "web"] as const) await tool().search(bindingId, { query: "q", scope });
      expect(queryRows().map((row) => row.scope)).toEqual(["site", "news", "web"]);
    });

    it("records an empty answer as a valid answer", async () => {
      reply = () => ({ kind: "answered", results: [] });
      expect(await tool().search(bindingId, { query: "nothing", scope: "web" })).toEqual({ accepted: true, text: "[]" });
      expect(queryRows()).toEqual([{ scope: "web", query: "nothing" }]);
    });

    it("records nothing for a page read", async () => {
      await tool().readWebPage(bindingId, { url: "https://cal.com" });
      expect(queryRows()).toEqual([]);
      expect(resultRows()).toEqual([]);
      expect(fake.calls.notifications).toEqual([]);
    });
  });

  describe("a posts call whose two requests end differently (AR-014)", () => {
    const discussion = { url: "https://www.reddit.com/r/a/1", title: "D", content: "discussion", publishedDate: null };
    const byGroup = (discussionOutcome: TavilySearchOutcome, articleOutcome: TavilySearchOutcome) => {
      reply = (request) => (request.maxResults === 8 ? discussionOutcome : articleOutcome);
    };

    it("counts as answered when one request answered and the other was unavailable or a bad query", async () => {
      byGroup({ kind: "answered", results: [discussion] }, { kind: "unavailable" });
      expect(await tool().search(bindingId, { query: "q", scope: "posts" })).toEqual({ accepted: true, text: JSON.stringify([discussion]) });
      byGroup({ kind: "bad_query" }, { kind: "answered", results: [discussion] });
      expect((await tool().search(bindingId, { query: "q2", scope: "posts" })).accepted).toBe(true);
      expect(state().status).toBe("running");
    });

    it("fails the search tavily_failed when either request was refused for the key, even if the other answered", async () => {
      byGroup({ kind: "answered", results: [discussion] }, { kind: "key_refused" });
      expect(await tool().search(bindingId, { query: "q", scope: "posts" })).toEqual({
        accepted: false,
        text: "The search has stopped: Tavily refused your API key. Replace it in Lead Radar's settings.",
      });
      expect(state()).toMatchObject({ status: "failed", failure_kind: "tavily_failed" });
      expect(queryRows()).toEqual([]);
    });

    it("fails the search tavily_failed when either request had no credits left, even if the other answered", async () => {
      byGroup({ kind: "no_credits" }, { kind: "answered", results: [discussion] });
      expect((await tool().search(bindingId, { query: "q", scope: "posts" })).text).toMatch(/no credits left/);
      expect(state()).toMatchObject({ status: "failed", failure_kind: "tavily_failed" });
      expect(queryRows()).toEqual([]);
    });

    it("a key refusal wins over no credits in the other request", async () => {
      byGroup({ kind: "no_credits" }, { kind: "key_refused" });
      expect((await tool().search(bindingId, { query: "q", scope: "posts" })).text).toMatch(/refused your API key/);
    });

    it("refuses with the retry text when neither request answered, and with the query text when one was a bad query", async () => {
      byGroup({ kind: "unavailable" }, { kind: "unavailable" });
      expect((await tool().search(bindingId, { query: "q", scope: "posts" })).text).toMatch(/^Tavily did not answer/);
      byGroup({ kind: "bad_query" }, { kind: "unavailable" });
      expect((await tool().search(bindingId, { query: "q", scope: "posts" })).text).toBe("Tavily could not run this query; change the query.");
      expect(state().status).toBe("running");
      expect(queryRows()).toEqual([]);
    });
  });

  describe("refusals write nothing", () => {
    it("refuses when the work on the search has stopped, and does not call Tavily", async () => {
      await createSearchLifecycleService(fake.context).reportAgentFailure(searchId, "x");
      const notRunning = { accepted: false, text: "The work on this search has stopped." };
      expect(await tool().search(bindingId, { query: "q", scope: "posts" })).toEqual(notRunning);
      expect(await tool().readWebPage(bindingId, { url: "https://cal.com" })).toEqual(notRunning);
      expect(searched).toEqual([]);
      expect(extracted).toEqual([]);
    });

    it("refuses a query of more than 400 characters", async () => {
      expect(await tool().search(bindingId, { query: "q".repeat(401), scope: "posts" })).toEqual({
        accepted: false,
        text: "The query is longer than 400 characters.",
      });
      expect((await tool().search(bindingId, { query: "q".repeat(400), scope: "posts" })).accepted).toBe(true);
    });

    it("refuses scope site while the product's website is not known, and does not call Tavily", async () => {
      restart(["reddit"], null);
      expect(await tool().search(bindingId, { query: "q", scope: "site" })).toEqual({
        accepted: false,
        text: "The product's website is not known yet: search the web for it, or put it in your profile.",
      });
      expect(searched).toEqual([]);
      expect(fake.calls.resolvedSecrets).toEqual([]);
      expect(state().status).toBe("running");
    });

    it("throws for an unknown binding", async () => {
      await expect(tool().search("nope", { query: "q", scope: "posts" })).rejects.toThrow("No run is attached");
      await expect(tool().readWebPage("nope", { url: "https://cal.com" })).rejects.toThrow("No run is attached");
    });
  });

  describe("outcomes that stop the search (tavily_failed), for a search and for a page read", () => {
    const calls = [
      ["search_tavily", (service: ReturnType<typeof tool>, id: string) => service.search(id, { query: "q", scope: "web" })],
      ["read_web_page", (service: ReturnType<typeof tool>, id: string) => service.readWebPage(id, { url: "https://cal.com" })],
    ] as const;

    describe.each(calls)("%s", (_name, run) => {
      const stoppedWith = async (message: string) => {
        expect(await run(tool(), bindingId)).toEqual({ accepted: false, text: `The search has stopped: ${message}` });
        expect(state()).toEqual({ status: "failed", failure_kind: "tavily_failed", failure_message: message });
        expect(queryRows()).toEqual([]);
      };

      it("401: Tavily refused the key", async () => {
        reply = () => ({ kind: "key_refused" });
        page = { kind: "key_refused" };
        await stoppedWith("Tavily refused your API key. Replace it in Lead Radar's settings.");
      });

      it("432 and 433: no credits left", async () => {
        reply = () => ({ kind: "no_credits" });
        page = { kind: "no_credits" };
        await stoppedWith("Your Tavily plan has no credits left. Add credits at Tavily, or try again when your credits renew.");
      });

      it("the key was removed during the search", async () => {
        fake.behavior.tavilyKey = "NOT_SET";
        await stoppedWith("Lead Radar could not read your Tavily key during this search. Check it in Lead Radar's settings.");
        expect(searched).toEqual([]);
        expect(extracted).toEqual([]);
      });

      it("the vault cannot be read", async () => {
        fake.behavior.tavilyKey = "VAULT_UNAVAILABLE";
        await stoppedWith("Lead Radar could not read your Tavily key during this search. Check it in Lead Radar's settings.");
      });
    });

    it("notifies the page once, and a second call finds the work stopped", async () => {
      reply = () => ({ kind: "key_refused" });
      await tool().search(bindingId, { query: "q", scope: "web" });
      expect(fake.calls.notifications).toHaveLength(1);
      expect(await tool().search(bindingId, { query: "q", scope: "web" })).toEqual({ accepted: false, text: "The work on this search has stopped." });
    });

    it("no message offers a way around Tavily", async () => {
      reply = () => ({ kind: "key_refused" });
      await tool().search(bindingId, { query: "q", scope: "web" });
      expect(state().failure_message).not.toMatch(/runtime/i);
    });
  });

  describe("outcomes the agent can retry (the search goes on)", () => {
    it("400: change the query", async () => {
      reply = () => ({ kind: "bad_query" });
      expect(await tool().search(bindingId, { query: "q", scope: "web" })).toEqual({
        accepted: false,
        text: "Tavily could not run this query; change the query.",
      });
      expect(state().status).toBe("running");
      expect(queryRows()).toEqual([]);
    });

    it("any other status, a timeout or an unparsable body: try again, then report", async () => {
      reply = () => ({ kind: "unavailable" });
      expect(await tool().search(bindingId, { query: "q", scope: "web" })).toEqual({
        accepted: false,
        text: "Tavily did not answer; try again in a moment. After three failed tries, call report_search_failure.",
      });
      expect(state().status).toBe("running");
      expect(queryRows()).toEqual([]);
      expect(fake.calls.notifications).toEqual([]);
    });
  });

  describe("read_web_page", () => {
    it("returns the page text from Tavily's extract, with the resolved key", async () => {
      expect(await tool().readWebPage(bindingId, { url: "https://cal.com" })).toEqual({ accepted: true, text: "Cal.com is open scheduling infrastructure." });
      expect(extracted).toEqual([{ apiKey: KEY, url: "https://cal.com" }]);
    });

    it("cuts the text to 7,000 characters", async () => {
      page = { kind: "answered", text: "x".repeat(9_000) };
      const outcome = await tool().readWebPage(bindingId, { url: "https://cal.com" });
      expect(outcome.accepted).toBe(true);
      expect(outcome.text).toHaveLength(7_000);
    });

    it("says it could not read a page that has no content or that Tavily could not read, and retries on no answer", async () => {
      page = { kind: "answered", text: "  " };
      expect(await tool().readWebPage(bindingId, { url: "https://cal.com" })).toEqual({ accepted: false, text: "Tavily could not read this page." });
      page = { kind: "bad_query" };
      expect(await tool().readWebPage(bindingId, { url: "https://cal.com" })).toEqual({ accepted: false, text: "Tavily could not read this page." });
      page = { kind: "unavailable" };
      expect((await tool().readWebPage(bindingId, { url: "https://cal.com" })).text).toMatch(/^Tavily did not answer/);
      expect(state().status).toBe("running");
    });
  });

  it("writes nothing when the search ended while Tavily was answering", async () => {
    const slow: TavilyClient = {
      ...stubClient,
      search: async () => {
        await createSearchLifecycleService(fake.context).stop(searchId);
        return { kind: "answered", results };
      },
    };
    const outcome = await createTavilySearchService(fake.context, slow).search(bindingId, { query: "q", scope: "web" });
    expect(outcome).toEqual({ accepted: false, text: "The work on this search has stopped." });
    expect(queryRows()).toEqual([]);
    expect(resultRows()).toEqual([]);
  });

  it("frees the run at the turn end after a Tavily failure", async () => {
    restart();
    const { searchId: startedId } = await createSearchLaunchService(fake.context).start("cal.com");
    const binding = [...fake.bindings.values()].find((candidate) => candidate.launchRequestId === startedId)!;
    const failing: TavilyClient = { ...stubClient, search: async () => ({ kind: "key_refused" }) };
    await createTavilySearchService(fake.context, failing).search(binding.bindingId, { query: "q", scope: "web" });
    expect(fake.query<{ failure_kind: string }>("SELECT failure_kind FROM searches WHERE search_id = ?", startedId)[0]!.failure_kind).toBe("tavily_failed");
    await fake.observers.get(binding.bindingId)!.onEvent({ event: { type: "TURN_COMPLETED" } } as never);
    expect(fake.calls.shutDownIfIdle).toContain(binding.bindingId);
    expect(fake.bindings.get(binding.bindingId)!.status).toBe("TERMINATED");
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
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      }),
    );
    try {
      const outputs: string[] = [];
      // Tavily's own error bodies and network errors echo the key.
      const answerWith = (status: number) => (async () => new Response(JSON.stringify({ detail: { error: `bad key ${KEY}` } }), { status })) as unknown as typeof fetch;
      const crash = (async () => { throw new Error(`socket closed ${KEY}`); }) as unknown as typeof fetch;
      const ok = (async () => new Response(JSON.stringify({ results }), { status: 200 })) as unknown as typeof fetch;
      const cases: Array<[string, typeof fetch]> = [
        ["401", answerWith(401)], ["432", answerWith(432)], ["400", answerWith(400)],
        ["429", answerWith(429)], ["500", answerWith(500)], ["crash", crash], ["ok", ok],
      ];
      for (const [name, fetchFn] of cases) {
        for (const kind of ["search", "page"] as const) {
          const id = `search-${name}-${kind}`;
          insertRunningSearch(fake.context, { searchId: id });
          const { bindingId } = fake.addBinding(id);
          const service = createTavilySearchService(fake.context, createTavilyClient(fetchFn));
          const outcome =
            kind === "search"
              ? await service.search(bindingId, { query: "q", scope: "posts" })
              : await service.readWebPage(bindingId, { url: "https://cal.com" });
          outputs.push(outcome.text);
        }
      }
      const stored = JSON.stringify([
        fake.query("SELECT * FROM searches"),
        fake.query("SELECT * FROM tavily_queries"),
        fake.query("SELECT * FROM tavily_results"),
      ]);
      const everything = JSON.stringify({ outputs, notifications: fake.calls.notifications, stored, logged });
      expect(everything).not.toContain(KEY);
      expect(everything).not.toContain("tvly");
      expect(everything).not.toContain("bad key");
      expect(everything).not.toContain("socket closed");
      expect(outputs).toHaveLength(cases.length * 2);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
