/**
 * Lead Radar through a real AutoByteus node (a built `autobyteus-server-ts`), a scripted model and a Tavily stand-in.
 *
 * Purpose: the application where the platform runs it, not a fake context. The release file is imported; its settings
 * and Tavily key go through the node's configuration routes and vault; the application's own worker runs the backend;
 * the node's native runtime runs the agent, whose scripted model calls the seven Lead Radar tools through `call_tool`
 * the way a real model does. Only inference and Tavily are emulated, so each case is deterministic and free.
 *
 * Lead Radar needs a Tavily key for every search (design SR-008/009: no runtime search mode). The stand-in answers
 * `search` and `extract` from a small corpus of fictional posts; a case changes its answers to provoke each outcome.
 *
 * Cases (IDs are the API/E2E case IDs of ticket autobyteus-36):
 *   API-10 install, configuration view, key required   API-11 settings and the refusals at start, in their order
 *   API-12 Tavily journey with custom settings          API-13 no key anywhere (byte search, runs last but one)
 *   API-14 Tavily outcomes                              API-15 every tool refusal at the real boundary
 *   API-16 no key: no search starts                     API-17 failure kinds without Tavily
 *   API-18 stopSearch                                   API-19 settings snapshot is fixed at start
 *   API-20 draft decisions and AutoByteus restarts with a search running     API-21 a slow run (about 3 minutes)
 *   API-22 removing the package removes the key
 *   API-31 writes wait for a reader of the database     API-32 a page that reads at every step of six searches
 *
 * Gate: RUN_LEAD_RADAR_E2E=1. Prerequisites: `npm ci --include=dev && npm run build && npm run package:release`;
 * AUTOBYTEUS_SERVER_DIR = a built `autobyteus-server-ts` (`pnpm -C autobyteus-server-ts build`); a Codex login at
 * ~/.codex/auth.json (or LEAD_RADAR_E2E_CODEX_AUTH): the package's default runtime is Codex, and AutoByteus keeps an
 * application whose default is not runnable out of service, so its slot cannot be changed without it. The login is
 * only read by the node's readiness check; no Codex run is made.
 * Run: RUN_LEAD_RADAR_E2E=1 AUTOBYTEUS_SERVER_DIR=<path> npx vitest run tests/e2e --no-watch --no-file-parallelism
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST_AGE_DAYS, POSTS, PRODUCT_PAGE, dayOf, quoteOf } from "../support/corpus.js";
import {
  ALL_PLATFORMS, PROFILE, PROFILE_WITH_SITE, after, appRows, bindingOf, byRequest, callTool, closing, e2eEnabled, filesHolding, findFiles, gate, heldBy, holdReader, lastToolText,
  makeSyntheticKey, playSteps, runSearch, sleep, startEnvironment, toolTexts, waitFor, waitRunFreed,
  conversationOf, runEventsOf, searchThenChat, sendChat, waitWorkEnded,
  type Environment, type Json, type Step,
} from "../support/harness.js";
import { answerFromCorpus, type TavilyBehavior } from "../support/tavily-stub.js";
import type { ModelReply, ModelRequest } from "../support/scripted-model.js";

const DISCLOSURE = "disclosure: I'm Ryan and I work on Cal.com";
const key = makeSyntheticKey();
const TAVILY_ENDPOINTS = ["https://api.tavily.com/search", "https://api.tavily.com/extract"];
const INTERRUPTED = "The search was interrupted: AutoByteus or the Lead Radar app restarted while it was running.";
const KEY_FIRST = "Add your Tavily API key in Lead Radar's settings.";
const NO_SITE = "Choose at least one site to search in Lead Radar's settings.";
const EMPTY_REQUEST = "Write a website, a product name or a sentence about it.";
const TOO_LONG = "That is 1,001 characters. Keep it to 1,000.";
let environment: Environment;

const KEYS = ["disclosureName", "draftTone", "platforms", "maxLeads", "tavilyApiKey"];
const resetSettings = (): Promise<Json> => environment.configure(KEYS.map((name) => ({ key: name, action: "CLEAR" })));
const setKey = (): Promise<Json> => environment.configure([{ key: "tavilyApiKey", action: "SET_SECRET", secret: key }]);
/** Defaults for everything and the key set: what a search needs to start. */
const freshSettings = async (): Promise<void> => {
  await resetSettings();
  await setKey();
  environment.tavily.setBehavior(answerFromCorpus);
};
const setSettings = (values: Record<string, unknown>): Promise<Json> =>
  environment.configure(Object.entries(values).map(([name, value]) => ({ key: name, action: "SET_VALUE", value })));
const searchCount = async (): Promise<number> => ((await environment.query("listSearches")) as Json[]).length;
const viewConfiguration = async (): Promise<Json> =>
  (await environment.node.rest("GET", `/applications/${encodeURIComponent(environment.applicationId)}/configuration`)).body;

const queries = ["scheduling tool double booking", "calendar back and forth sales calls", "hiring a customer success lead for onboarding calls"];
type Post = { url: string; title: string; content: string };
/** A lead as the agent submits it: `kind` is required, the quote is copied from the post unless a case says otherwise. */
const leadOf = (post: Post, score: number, kind: string, platform: string, quote: string = quoteOf(post, 0, 10)): Json => ({
  url: post.url, platform, title: post.title, quote, reason: `Reason for score ${score}`, score, kind,
});
const draftFor = (url: string, text = `A helpful reply. ${DISCLOSURE}`): Json => ({ leadUrl: url, text });
const threeLeads = (): Json[] => [
  leadOf(POSTS.redditAsk!, 9, "asking", "reddit", quoteOf(POSTS.redditAsk!, 5, 12)),
  leadOf(POSTS.redditPain!, 8, "complaining", "reddit"),
  leadOf(POSTS.hnAsk!, 7, "asking", "hackernews"),
];

/** A complete search: profile, one posts search, three leads, their three drafts. */
const completeTavilyRun = (): ReturnType<typeof playSteps> =>
  playSteps([
    () => callTool("submit_profile", PROFILE),
    () => callTool("search_tavily", { query: queries[0]!, scope: "posts" }),
    () => callTool("submit_leads", { queriesRun: [queries[0]!], leads: threeLeads() }),
    () => callTool("submit_drafts", { drafts: threeLeads().map((lead, index) => draftFor(lead.url, `Reply ${index + 1}. ${DISCLOSURE}`)) }),
    () => closing,
  ]);

describe.skipIf(!e2eEnabled)("Lead Radar in a real AutoByteus node", () => {
  beforeAll(async () => {
    environment = await startEnvironment();
  }, 600_000);
  afterAll(async () => {
    await environment?.cleanup();
  }, 120_000);

  it("API-10: the release file installs Lead Radar and nothing else; the node shows its five settings, and the Tavily key is required", async () => {
    const apps = (await environment.node.graphql("{ listApplications { id localApplicationId name } }")).data.listApplications as Json[];
    expect(apps.map((app) => app.localApplicationId)).toEqual(["lead-radar"]);
    expect(apps[0]!.name).toBe("Lead Radar");

    const view = await viewConfiguration();
    expect(view.fields.map((entry: Json) => entry.field.key)).toEqual(["disclosureName", "draftTone", "platforms", "maxLeads", "tavilyApiKey"]);
    const state = (name: string, from: Json = view): Json => from.fields.find((entry: Json) => entry.field.key === name).state;
    expect(state("draftTone")).toMatchObject({ source: "DEFAULT", value: "friendly" });
    expect(state("platforms").value).toEqual(ALL_PLATFORMS);
    expect(state("platforms").value).toContain("quora");
    expect(state("maxLeads")).toMatchObject({ source: "DEFAULT", value: 20 });
    expect(state("disclosureName").value).toBeNull();
    expect(state("tavilyApiKey")).toEqual({ kind: "SECRET", secretState: "NOT_SET" });
    // The key is required: with it missing the application is not ready (Studio keeps its Enter button off).
    expect(view.readiness.status, JSON.stringify(view.readiness)).toBe("INCOMPLETE");
    expect(view.readiness.issues).toEqual([expect.objectContaining({ fieldKey: "tavilyApiKey", code: "SECRET_NOT_SET" })]);

    // The slot is the one the package declares, and the node can run it (the scripted model was chosen on it).
    const slots = (await environment.node.rest("GET", `/applications/${encodeURIComponent(environment.applicationId)}/execution-resource-configurations`)).body as Json;
    expect(slots.slots.map((entry: Json) => entry.slot.slotKey)).toEqual(["leadFinder"]);
    expect(await environment.query("getSettings")).toEqual({ draftTone: "friendly", disclosureName: null, platforms: ALL_PLATFORMS, maxLeads: 20, tavilyKey: "notSet" });

    // With the key stored the application is ready, and the state shows Set, never the value.
    await setKey();
    const ready = await viewConfiguration();
    expect(ready.readiness).toEqual({ status: "READY", issues: [] });
    expect(state("tavilyApiKey", ready)).toEqual({ kind: "SECRET", secretState: "SET" });
    expect(await environment.query("getSettings")).toMatchObject({ tavilyKey: "set" });
    expect(JSON.stringify(ready).includes(key)).toBe(false);
  });

  it("API-11: invalid settings are refused and change nothing; a search with a bad target, no site or no key writes no row, in that order", async () => {
    await resetSettings();
    const refused: Array<[string, unknown]> = [
      ["maxLeads", 0], ["maxLeads", 21], ["maxLeads", 2.5], ["draftTone", "loud"], ["disclosureName", "x".repeat(121)], ["platforms", ["bogus"]],
    ];
    for (const [name, value] of refused) {
      const reply = await setSettings({ [name]: value });
      expect(reply.status, `${name}=${JSON.stringify(value)}`).toBeGreaterThanOrEqual(400);
    }
    expect(await environment.query("getSettings")).toMatchObject({ draftTone: "friendly", maxLeads: 20, platforms: ALL_PLATFORMS, tavilyKey: "notSet" });

    const before = await searchCount();
    const modelBefore = environment.model.requests.length;
    const tavilyBefore = environment.tavily.calls.length;
    const refusalOf = async (target: string): Promise<string> => {
      const reply = await environment.node.command(environment.applicationId, "startSearch", { request: target });
      expect(reply.status, `startSearch ${JSON.stringify(target)}`).toBeGreaterThanOrEqual(400);
      return JSON.stringify(reply.body);
    };
    // The platform accepts an empty list for a required multiChoice (FW-013); Lead Radar refuses it at the search.
    // The checks run in this order: the target, the sites, the key.
    expect((await setSettings({ platforms: [] })).status).toBe(200);
    expect((await environment.query("getSettings")).platforms).toEqual([]);
    for (const target of ["", "   "]) expect(await refusalOf(target), `request length ${target.length}`).toContain(EMPTY_REQUEST);
    expect(await refusalOf("x".repeat(1_001)), "request of 1,001 characters").toContain(TOO_LONG);
    // 1,000 characters pass the length check: the next check (no site) refuses it.
    expect(await refusalOf("x".repeat(1_000)), "request of 1,000 characters").toContain(NO_SITE);
    expect(await refusalOf("cal.com"), "no site, no key").toContain(NO_SITE);
    await setSettings({ platforms: ALL_PLATFORMS });
    expect(await refusalOf("cal.com"), "all sites, no key").toContain(KEY_FIRST);
    expect(await searchCount()).toBe(before);
    expect(environment.model.requests.length, "no agent was started").toBe(modelBefore);
    expect(environment.tavily.calls.length, "no Tavily call").toBe(tavilyBefore);
  });

  it("API-12: a Tavily search with custom settings reads the page, finds posts by group, and gives checked leads, a company and drafts that follow the settings", async () => {
    await resetSettings();
    await setSettings({ disclosureName: "Ryan", draftTone: "short", platforms: ["reddit", "hackernews", "indiehackers", "medium"], maxLeads: 5 });
    await setKey();
    environment.tavily.setBehavior(answerFromCorpus);
    expect(await environment.query("getSettings")).toEqual({
      draftTone: "short", disclosureName: "Ryan", platforms: ["reddit", "hackernews", "indiehackers", "medium"], maxLeads: 5, tavilyKey: "set",
    });

    const altered = "emails back and forth to agree one call is a nightmare";
    const leads = [
      leadOf(POSTS.redditAsk!, 9, "asking", "reddit", quoteOf(POSTS.redditAsk!, 5, 12)),
      leadOf(POSTS.redditPain!, 8, "complaining", "reddit", altered),
      leadOf(POSTS.hnAsk!, 7, "asking", "hackernews", quoteOf(POSTS.hnAsk!, 4, 12)),
      leadOf(POSTS.mediumTutorial!, 6, "article", "medium"),
      leadOf(POSTS.indieAsk!, 4, "discussing", "indiehackers"),
    ];
    const drafts = leads.filter((lead) => lead.score >= 5).map((lead, position) => draftFor(lead.url, `Reply ${position + 1}. ${DISCLOSURE}`));
    const pageGate = gate();
    environment.model.setScript(
      playSteps([
        heldBy(pageGate, callTool("read_web_page", { url: "https://cal.com/" })),
        after(100, callTool("search_tavily", { query: "cal.com scheduling software", scope: "site" })),
        after(100, callTool("submit_profile", PROFILE_WITH_SITE)),
        after(100, callTool("search_tavily", { query: queries[0]!, scope: "posts" })),
        after(100, callTool("search_tavily", { query: queries[1]!, scope: "posts" })),
        after(100, callTool("search_tavily", { query: queries[2]!, scope: "web" })),
        after(100, callTool("submit_leads", { queriesRun: queries, leads })),
        () => callTool("submit_companies", { companies: [{ name: "Northwind Studio", reason: "Hiring a customer success lead to own onboarding calls", signal: "hiring", sourceUrl: POSTS.companyHiring!.url, website: "https://northwind.example" }] }),
        () => callTool("submit_drafts", { drafts }),
        () => closing,
      ]),
    );
    const callsBefore = environment.tavily.calls.length;
    const started = Date.now();
    const { searchId } = await environment.command("startSearch", { request: "cal.com" });
    // Before the profile arrives the search is reading the product; the model is held so the stage can be seen.
    expect((await environment.detail(searchId)).stage).toBe("reading_product");
    pageGate.release();
    const stages: string[] = ["reading_product"];
    const final = await waitFor("the search to finish", async () => {
      const detail = await environment.detail(searchId);
      if (stages.at(-1) !== detail.stage) stages.push(detail.stage);
      return detail.status === "running" ? null : detail;
    }, 180_000, 100);
    expect(stages).toEqual(expect.arrayContaining(["reading_product", "finding_posts"]));
    expect(final.failureKind, `${final.failureKind}: ${final.failureMessage}`).toBeNull();
    expect(final.status).toBe("done");

    // The launch message is built from the stored search: sites, limit, tone, disclosure and the two Tavily tools.
    const launch = environment.model.requests.find((request) => request.request === "cal.com")!.launchMessage;
    expect(launch.split("\n").slice(0, 2)).toEqual(["The user's request: cal.com", "Settings for this search:"]);
    expect(launch).toContain("- Sites to search: reddit.com, news.ycombinator.com, indiehackers.com, medium.com");
    expect(launch).toContain("- Maximum leads: 5");
    expect(launch).toContain("- Draft tone: short");
    expect(launch).toContain("naming yourself as Ryan, who works on the product");
    expect(launch).toContain("only Lead Radar's tools read_web_page and search_tavily");

    // What the search stored: the settings snapshot, the profile, the queries, the kind and the label of every quote.
    expect(final.settings).toEqual({ draftTone: "short", disclosureName: "Ryan", platforms: ["reddit", "hackernews", "indiehackers", "medium"], maxLeads: 5 });
    expect(final.profile).toMatchObject({ productName: "Cal.com", website: "https://cal.com" });
    expect(final.queriesRun).toEqual(queries);
    expect(final.leads.map((lead: Json) => [lead.score, lead.kind, lead.quoteCheck])).toEqual([
      [9, "asking", "verified"], [8, "complaining", "unverified"], [7, "asking", "verified"], [6, "article", "verified"], [4, "discussing", "verified"],
    ]);
    expect(final.leads.map((lead: Json) => lead.draft !== null)).toEqual([true, true, true, true, false]);
    for (const lead of final.leads) if (lead.draft) expect(lead.draft.text).toContain(DISCLOSURE);
    expect(final.leads.map((lead: Json) => lead.url)).toEqual(leads.map((lead) => lead.url));
    expect(final.companies).toEqual([expect.objectContaining({ name: "Northwind Studio", signal: "hiring", sourceUrl: POSTS.companyHiring!.url })]);
    // The page read came back as text for the agent only: it is not a recorded search, so no lead can cite it.
    expect(toolTexts(environment)[0]).toContain(PRODUCT_PAGE.content);
    const stored = appRows(environment.appDatabasePath(), "select scope, query from tavily_queries where search_id = ? order by ran_at", searchId);
    expect(stored.map((row) => row.scope)).toEqual(["site", "posts", "posts", "web"]);

    // Tavily was called seven times, at its real URLs, with the key as the bearer token and the hack day's parameters.
    const calls = environment.tavily.calls.slice(callsBefore);
    expect(calls).toHaveLength(7);
    for (const call of calls) {
      expect(call.method).toBe("POST");
      expect(call.originalUrl).toBe(`https://api.tavily.com${call.path}`);
      expect(call.authorization).toBe(`Bearer ${key}`);
    }
    const extract = calls.filter((call) => call.path === "/extract");
    expect(extract).toHaveLength(1);
    expect(extract[0]!.body).toMatchObject({ urls: ["https://cal.com/"], extract_depth: "basic" });
    const searches = calls.filter((call) => call.path === "/search").map((call) => call.body);
    const withQuery = (query: string): Json[] => searches.filter((body) => body.query === query);
    expect(withQuery("cal.com scheduling software")).toEqual([expect.objectContaining({ include_domains: ["cal.com"], max_results: 5, search_depth: "basic" })]);
    for (const query of [queries[0]!, queries[1]!]) {
      // A posts search is two requests at once: the discussion sites (up to 8 results) and the article sites (up to 4).
      const grouped = withQuery(query).sort((a, b) => (b.max_results as number) - (a.max_results as number));
      expect(grouped, query).toEqual([
        expect.objectContaining({ include_domains: ["reddit.com", "news.ycombinator.com", "indiehackers.com"], max_results: 8, search_depth: "advanced", time_range: "year", include_published_date: true }),
        expect.objectContaining({ include_domains: ["medium.com"], max_results: 4, search_depth: "advanced", time_range: "year", include_published_date: true }),
      ]);
    }
    const web = withQuery(queries[2]!);
    expect(web).toHaveLength(1);
    expect(web[0]).toMatchObject({ max_results: 8, search_depth: "basic" });
    expect(web[0]!.include_domains).toBeUndefined();
    expect(web[0]!.time_range).toBeUndefined();

    // The run is freed after the search is done, and the search took seconds, not minutes, with the scripted model.
    const binding = await waitRunFreed(environment, searchId);
    expect(binding.status).not.toBe("ATTACHED");
    expect(Date.now() - started).toBeLessThan(120_000);
  }, 300_000);

  it("API-14: Tavily outcomes: a refused key, no credits, a vanished key, one request of two failing, and a service that does not answer", async () => {
    await freshSettings();
    const refusedKey = "Tavily refused your API key. Replace it in Lead Radar's settings.";
    const noCredits = "Your Tavily plan has no credits left. Add credits at Tavily, or try again when your credits renew.";
    const unreadable = "Lead Radar could not read your Tavily key during this search. Check it in Lead Radar's settings.";
    const didNotAnswer = "Tavily did not answer; try again in a moment. After three failed tries, call report_search_failure.";
    const badQuery = "Tavily could not run this query; change the query.";
    const badPage = "Tavily could not read this page.";
    const leak = "UPSTREAM-ERROR-TEXT-MUST-NOT-REACH-THE-AGENT";
    const onePosts = playSteps([() => callTool("submit_profile", PROFILE), () => callTool("search_tavily", { query: queries[0]!, scope: "posts" }), () => closing]);
    const stoppedWith = async (label: string, message: string, script = onePosts): Promise<Json> => {
      environment.model.setScript(script);
      const { searchId, final } = await runSearch(environment, label);
      expect(final.status, label).toBe("failed");
      expect(final.failureKind, `${label}: ${final.failureMessage}`).toBe("tavily_failed");
      expect(final.failureMessage).toBe(message);
      expect(lastToolText(environment.model.requests.at(-1)!)).toBe(`The search has stopped: ${message}`);
      expect(environment.model.requests.at(-1)!.body).not.toContain(leak);
      expect(JSON.stringify(final)).not.toContain(leak);
      await waitRunFreed(environment, searchId);
      return final;
    };

    // 401, 432 and 433 fail the search; both requests of a posts call answer with the status.
    for (const [status, message] of [[401, refusedKey], [432, noCredits], [433, noCredits]] as Array<[number, string]>) {
      environment.tavily.setBehavior(() => ({ status, body: { detail: { error: leak } } }));
      await stoppedWith(`tavily ${status}`, message);
    }
    // The two requests of a posts call may fail differently: a refused key wins over no credits.
    environment.tavily.setBehavior((call) => ({ status: call.body.max_results === 4 ? 401 : 432, body: { detail: leak } }));
    await stoppedWith("tavily 401 beats 432", refusedKey);
    // A request that answers does not hide a refusal in the other.
    environment.tavily.setBehavior((call, corpus) => (call.body.max_results === 4 ? { status: 432, body: {} } : answerFromCorpus(call, corpus)));
    await stoppedWith("tavily one request without credits", noCredits);
    // The page read fails the search the same way.
    environment.tavily.setBehavior(() => ({ status: 401, body: { detail: leak } }));
    await stoppedWith("tavily 401 on a page read", refusedKey, playSteps([() => callTool("read_web_page", { url: "https://cal.com/" }), () => closing]));

    // A key taken away while the search runs: the next Tavily call finds it missing.
    environment.tavily.setBehavior(answerFromCorpus);
    const held = gate();
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), heldBy(held, callTool("search_tavily", { query: queries[0]!, scope: "posts" })), () => closing]));
    const { searchId: removed } = await environment.command("startSearch", { request: "key removed" });
    await waitFor("the profile", async () => (await environment.detail(removed)).profile);
    await environment.configure([{ key: "tavilyApiKey", action: "CLEAR" }]);
    held.release();
    const afterRemoval = await waitFor("the search to fail", async () => {
      const detail = await environment.detail(removed);
      return detail.status === "running" ? null : detail;
    });
    expect(afterRemoval).toMatchObject({ status: "failed", failureKind: "tavily_failed", failureMessage: unreadable });
    await waitRunFreed(environment, removed);
    await setKey();

    // One request of a posts call that does not answer still gives the answer of the other, and it is recorded.
    environment.tavily.setBehavior((call, corpus) => (call.body.max_results === 4 ? { status: 500, body: {} } : answerFromCorpus(call, corpus)));
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: queries[0]!, scope: "posts" }),
      () => callTool("report_search_failure", { message: "Done testing." }),
      () => closing,
    ]));
    const partial = await runSearch(environment, "one request answers");
    const partialResults = JSON.parse(toolTexts(environment)[1]!) as Json[];
    expect(partialResults.length).toBeGreaterThan(0);
    expect(appRows(environment.appDatabasePath(), "select count(*) as n from tavily_queries where search_id = ?", partial.searchId)[0]!.n).toBe(1);
    await waitRunFreed(environment, partial.searchId);

    // A service that does not answer (429, 500, another 4xx, an unreadable body) or rejects the query (400) does not end
    // the search; nothing is recorded. A web search is one request, so each call meets one status.
    const statuses = [{ status: 429, body: {} }, { status: 500, body: {} }, { status: 403, body: {} }, { status: 200, rawBody: "this is not json" }, { status: 400, body: { detail: leak } }];
    let answered = 0;
    environment.tavily.setBehavior(() => statuses[answered++] ?? { status: 200, body: { results: [] } });
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      ...["one", "two", "three", "four", "five"].map((query) => () => callTool("search_tavily", { query, scope: "web" })),
      () => callTool("report_search_failure", { message: "Tavily did not answer after three tries." }),
      () => closing,
    ]));
    const unavailable = await runSearch(environment, "tavily down");
    const texts = toolTexts(environment);
    expect(texts.slice(1, 5)).toEqual([didNotAnswer, didNotAnswer, didNotAnswer, didNotAnswer]);
    expect(texts[5]).toBe(badQuery);
    expect(unavailable.final).toMatchObject({ status: "failed", failureKind: "agent_reported", failureMessage: "Tavily did not answer after three tries." });
    expect(environment.model.requests.at(-1)!.body).not.toContain(leak);
    expect(appRows(environment.appDatabasePath(), "select count(*) as n from tavily_queries where search_id = ?", unavailable.searchId)[0]!.n).toBe(0);
    await waitRunFreed(environment, unavailable.searchId);

    // A page that Tavily cannot read: an empty page and a bad request say so; a service that does not answer asks for a retry.
    for (const [reply, expected] of [
      [{ status: 200, body: { results: [{ url: "https://cal.com/", raw_content: "" }] } }, badPage],
      [{ status: 400, body: {} }, badPage],
      [{ status: 503, body: {} }, didNotAnswer],
    ] as Array<[{ status: number; body: Json }, string]>) {
      environment.tavily.setBehavior(() => reply);
      environment.model.setScript(playSteps([() => callTool("read_web_page", { url: "https://cal.com/" }), () => callTool("report_search_failure", { message: "No page." }), () => closing]));
      const page = await runSearch(environment, `page ${reply.status}`);
      expect(toolTexts(environment)[0]).toBe(expected);
      expect(page.final.failureKind).toBe("agent_reported");
      await waitRunFreed(environment, page.searchId);
    }
    // A long page is cut to 7,000 characters.
    environment.tavily.setBehavior(() => ({ status: 200, body: { results: [{ url: "https://cal.com/", raw_content: "x".repeat(20_000) }] } }));
    environment.model.setScript(playSteps([() => callTool("read_web_page", { url: "https://cal.com/" }), () => callTool("report_search_failure", { message: "Read it." }), () => closing]));
    const long = await runSearch(environment, "a long page");
    expect(toolTexts(environment)[0]).toHaveLength(7_000);
    await waitRunFreed(environment, long.searchId);

    // A service that is slower than the 30 s limit counts as not answering.
    environment.tavily.setBehavior(() => ({ status: 200, body: { results: [] }, delayMs: 31_000 }));
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: "slow", scope: "web" }),
      () => callTool("report_search_failure", { message: "Tavily is too slow." }),
      () => closing,
    ]));
    const slow = await runSearch(environment, "tavily slow");
    expect(toolTexts(environment)[1]).toBe(didNotAnswer);
    expect(slow.final.failureKind).toBe("agent_reported");
    await waitRunFreed(environment, slow.searchId);
    environment.tavily.setBehavior(answerFromCorpus);
  }, 900_000);

  it("API-15: the tools refuse at the real boundary, in the designed order, and an empty list needs the searches behind it", async () => {
    await resetSettings();
    await setSettings({ disclosureName: "Ryan", maxLeads: 2, platforms: ["reddit", "hackernews"] });
    await setKey();
    // Two queries get a different answer, as a real Tavily may give for a broad query: "own site" also returns a page
    // on the product's own site; "company news" also returns a company's post.
    const shaped: TavilyBehavior = async (call, corpus) => {
      const answer = await answerFromCorpus(call, corpus);
      const body = answer.body as Json;
      if (call.path === "/search" && call.body.query === "own site") body.results = [...body.results, { url: POSTS.ownSitePricing!.url, title: POSTS.ownSitePricing!.title, content: POSTS.ownSitePricing!.content, score: 0.5, raw_content: null }];
      if (call.path === "/search" && call.body.query === "company news") body.results = [{ url: POSTS.companyHiring!.url, title: POSTS.companyHiring!.title, content: POSTS.companyHiring!.content, score: 0.9, raw_content: null }, ...body.results.slice(0, 7)];
      return answer;
    };
    environment.tavily.setBehavior(shaped);
    const [first, second, third] = [POSTS.redditAsk!, POSTS.redditPain!, POSTS.hnAsk!];
    const unreturned = "https://www.reddit.com/r/SaaS/comments/lr9999/not_in_any_result/";
    const never = "https://example.org/never-returned";
    const two = (): Json[] => [leadOf(first, 9, "asking", "reddit"), leadOf(second, 3, "complaining", "reddit")];
    type Planned = { reply: ModelReply; refused: boolean; text: string | RegExp };
    const accepted = (reply: ModelReply, text: string | RegExp): Planned => ({ reply, refused: false, text });
    const refusedWith = (reply: ModelReply, text: string | RegExp): Planned => ({ reply, refused: true, text });
    const notFromPosts = (url: string): string => `Not from your posts searches: ${url}. Use a url from search_tavily scope posts.`;
    const plan: Planned[] = [
      /* 0 */ refusedWith(callTool("submit_leads", { leads: [], queriesRun: ["x"] }), "Submit the profile first."),
      /* 1 */ refusedWith(callTool("submit_companies", { companies: [] }), "Submit the profile first."),
      /* 2 */ refusedWith(callTool("search_tavily", { query: "cal.com", scope: "site" }), "The product's website is not known yet: search the web for it, or put it in your profile."),
      /* 3 */ accepted(callTool("submit_profile", PROFILE), /Profile saved/),
      /* 4 */ refusedWith(callTool("submit_leads", { leads: [], queriesRun: [] }), "Run your searches first: an empty list needs the queries you ran."),
      /* 5 */ refusedWith(callTool("submit_leads", { leads: [], queriesRun: ["only a web query"] }), "Search with search_tavily scope posts before reporting no leads."),
      /* 6 */ accepted(callTool("search_tavily", { query: "company news", scope: "web" }), /^\[/),
      /* 7 */ refusedWith(callTool("submit_leads", { leads: [], queriesRun: ["company news"] }), "Search with search_tavily scope posts before reporting no leads."),
      /* 8 */ refusedWith(callTool("search_tavily", { query: "x".repeat(401), scope: "posts" }), "The query is longer than 400 characters."),
      /* 9 */ accepted(callTool("search_tavily", { query: queries[0]!, scope: "posts" }), /^\[/),
      /* 10 */ refusedWith(callTool("submit_leads", { queriesRun: ["q"], leads: [leadOf(first, 9, "asking", "reddit"), leadOf(second, 8, "asking", "reddit"), leadOf(third, 7, "asking", "hackernews")] }), "At most 2 leads; you sent 3."),
      /* 11 */ refusedWith(callTool("submit_leads", { queriesRun: ["q"], leads: [leadOf(first, 9, "asking", "reddit"), leadOf(first, 8, "asking", "reddit")] }), `Duplicate url: ${first.url}`),
      /* 12 */ refusedWith(callTool("submit_leads", { queriesRun: ["q"], leads: [leadOf({ ...first, url: unreturned }, 9, "asking", "reddit")] }), notFromPosts(unreturned)),
      /* 13 recorded, but by a web search only */ refusedWith(callTool("submit_leads", { queriesRun: ["q"], leads: [leadOf(POSTS.indieAsk!, 9, "asking", "indiehackers")] }), notFromPosts(POSTS.indieAsk!.url)),
      /* 14 */ refusedWith(callTool("submit_leads", { queriesRun: ["q"], leads: [leadOf(POSTS.namesProduct!, 9, "asking", "reddit")] }), `This post already names the product: ${POSTS.namesProduct!.url}`),
      /* 15 the website sets the product's own domain */ accepted(callTool("submit_profile", PROFILE_WITH_SITE), /Profile saved/),
      /* 16 */ accepted(callTool("search_tavily", { query: "own site", scope: "posts" }), /^\[/),
      /* 17 */ refusedWith(callTool("submit_leads", { queriesRun: ["q"], leads: [leadOf(POSTS.ownSitePricing!, 9, "asking", "reddit")] }), `This post is on the product's own site: ${POSTS.ownSitePricing!.url}`),
      /* 18 the site search works once the own domain is known */ accepted(callTool("search_tavily", { query: "cal.com", scope: "site" }), /^\[/),
      /* 19 the platform's own schema: score 11 */ refusedWith(callTool("submit_leads", { queriesRun: ["q"], leads: [{ ...leadOf(first, 9, "asking", "reddit"), score: 11 }] }), /submit_leads/),
      /* 20 the platform's own schema: a kind outside the five */ refusedWith(callTool("submit_leads", { queriesRun: ["q"], leads: [{ ...leadOf(first, 9, "asking", "reddit"), kind: "bogus" }] }), /submit_leads/),
      /* 21 */ refusedWith(callTool("submit_drafts", { drafts: [] }), "Submit the leads first."),
      /* 22 */ accepted(callTool("submit_leads", { queriesRun: ["q"], leads: two() }), /2 leads saved \(1 score 5 or more\)/),
      /* 23 */ refusedWith(callTool("submit_profile", PROFILE), "Leads were already submitted."),
      /* 24 */ refusedWith(callTool("submit_companies", { companies: [{ name: "Nowhere Inc", reason: "r", signal: "hiring", sourceUrl: never }] }), `Use a source link from your search results: ${never}`),
      /* 25 */ refusedWith(callTool("submit_companies", { companies: [{ name: "Cal", reason: "r", signal: "adopting", sourceUrl: POSTS.ownSitePricing!.url }] }), `This source is on the product's own site: ${POSTS.ownSitePricing!.url}. Use a result about the company.`),
      /* 26 */ refusedWith(callTool("submit_companies", { companies: Array.from({ length: 6 }, (_, index) => ({ name: `Company ${index}`, reason: "r", signal: "hiring", sourceUrl: POSTS.companyHiring!.url })) }), "At most 5 companies; you sent 6."),
      /* 27 a source from any recorded scope: this one came from the web search */ accepted(callTool("submit_companies", { companies: [{ name: "Northwind Studio", reason: "Hiring", signal: "hiring", sourceUrl: POSTS.companyHiring!.url }] }), /1 companies saved/),
      /* 28 */ refusedWith(callTool("submit_drafts", { drafts: [draftFor(first.url, "A reply with no marker at all.")] }), "Each draft needs a disclosure line containing the word 'disclosure'."),
      /* 29 */ refusedWith(callTool("submit_drafts", { drafts: [draftFor(first.url, "disclosure: I work on the product.")] }), "Each draft's disclosure line must name Ryan."),
      /* 30 */ refusedWith(callTool("submit_drafts", { drafts: [draftFor(second.url)] }), `Lead ${second.url} scores below 5.`),
      /* 31 */ refusedWith(callTool("submit_drafts", { drafts: [draftFor(never)] }), `Unknown leadUrl: ${never}`),
      /* 32 */ refusedWith(callTool("submit_drafts", { drafts: [draftFor(first.url), draftFor(first.url)] }), `Duplicate draft for leadUrl: ${first.url}`),
      /* 33 */ refusedWith(callTool("submit_drafts", { drafts: [] }), "Write exactly 1 drafts, one for each of the best leads scoring 5 or more."),
      /* 34 */ accepted(callTool("submit_drafts", { drafts: [draftFor(first.url)] }), /1 drafts saved/),
      /* 35 after done (no chat work open) */ refusedWith(callTool("submit_leads", { queriesRun: ["late"], leads: [] }), "The work on this search has stopped."),
    ];
    environment.model.setScript(playSteps([...plan.map((entry) => () => entry.reply), () => closing]));
    const { searchId, final } = await runSearch(environment, "refusals");
    expect(final.status, final.failureMessage).toBe("done");
    // The scripted agent makes one more call after the search is done: wait until its conversation has ended.
    await waitRunFreed(environment, searchId);
    const texts = toolTexts(environment);
    expect(texts.length).toBe(plan.length);
    plan.forEach((entry, index) => {
      if (typeof entry.text === "string") expect(texts[index], `step ${index}`).toBe(entry.text);
      else expect(texts[index], `step ${index}`).toMatch(entry.text);
    });
    expect(final.leads).toHaveLength(2);
    expect(final.leads.filter((lead: Json) => lead.draft)).toHaveLength(1);
    expect(final.companies).toHaveLength(1);
    expect(final.profile).toMatchObject({ website: "https://cal.com" });
    // Every refusal came back as an error result (a tool error from the app, or the platform's own text for a call
    // that breaks the tool's input schema); the accepted calls did not.
    const refused = environment.model.requests.at(-1)!.toolResults.map((raw) => raw.startsWith("Error:") || (JSON.parse(raw) as { isError?: boolean }).isError === true);
    expect(refused).toEqual(plan.map((entry) => entry.refused));
    for (const index of [19, 20]) expect(environment.model.requests.at(-1)!.toolResults[index], `step ${index} names the tool`).toContain("submit_leads");

    // With a posts query behind it, an empty list is accepted and the search ends with the queries it tried.
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: "nothing matches this", scope: "posts" }),
      () => callTool("submit_leads", { leads: [], queriesRun: ["nothing matches this", "or this"] }),
      () => callTool("submit_drafts", { drafts: [] }),
      () => closing,
    ]));
    environment.tavily.setBehavior((call) => ({ status: 200, body: { query: call.body.query, results: [] } }));
    const empty = await runSearch(environment, "nothing here");
    environment.tavily.setBehavior(answerFromCorpus);
    expect(empty.final).toMatchObject({ status: "done", leads: [], queriesRun: ["nothing matches this", "or this"] });
    await waitRunFreed(environment, empty.searchId);
  }, 600_000);

  it("API-16: without a Tavily key no search starts: the refusal names the key, and nothing is written, run or called", async () => {
    await resetSettings();
    expect((await environment.query("getSettings")).tavilyKey).toBe("notSet");
    const before = await searchCount();
    const modelBefore = environment.model.requests.length;
    const tavilyBefore = environment.tavily.calls.length;
    for (const target of ["cal.com", "a product name"]) {
      const reply = await environment.node.command(environment.applicationId, "startSearch", { request: target });
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(reply.body)).toContain(KEY_FIRST);
    }
    expect(await searchCount()).toBe(before);
    expect(environment.model.requests.length).toBe(modelBefore);
    expect(environment.tavily.calls.length).toBe(tavilyBefore);
    // Setting the key is the only change that lets a search start.
    await setKey();
    expect((await environment.query("getSettings")).tavilyKey).toBe("set");
    environment.tavily.setBehavior(answerFromCorpus);
    environment.model.setScript(completeTavilyRun());
    const started = await runSearch(environment, "now with a key");
    expect(started.final.status, started.final.failureMessage).toBe("done");
    await waitRunFreed(environment, started.searchId);
  }, 300_000);

  it("API-17: an agent that gives up, an agent that stops early and a provider that fails each end the search with their own reason", async () => {
    await freshSettings();
    const cases: Array<{ target: string; script: ReturnType<typeof playSteps>; kind: string; message: string }> = [
      { target: "gives up at once", kind: "agent_reported", message: "I cannot read the product.", script: playSteps([
        () => callTool("report_search_failure", { message: "I cannot read the product." }), () => closing]) },
      { target: "gives up later", kind: "agent_reported", message: "The product site is down.", script: playSteps([
        () => callTool("submit_profile", PROFILE), () => callTool("report_search_failure", { message: "The product site is down." }), () => closing]) },
      { target: "stops early", kind: "incomplete", message: "The agent finished without delivering results.", script: playSteps([() => ({ kind: "text", text: "I could not do this." })]) },
    ];
    for (const entry of cases) {
      environment.model.setScript(entry.script);
      const { searchId, final } = await runSearch(environment, entry.target, 240_000);
      expect(final.status, entry.target).toBe("failed");
      expect(final.failureKind, `${entry.target}: ${final.failureMessage}`).toBe(entry.kind);
      expect(final.failureMessage).toBe(entry.message);
      expect(final.finishedAt).not.toBeNull();
      expect(JSON.stringify(final)).not.toMatch(/\bat \S+\.(ts|js):\d+/); // no stack trace reaches the page
      await waitRunFreed(environment, searchId, 60_000);
    }

    // A provider that fails the call (refused key, rate limit, broken stream, dropped connection) ends the search and
    // frees the run. What the platform tells an application about such a failure decides the failure kind: today the
    // native runtime reports a completed turn, so the search ends as `incomplete`; a platform that reports the error
    // would end it as `run_failed`. Either way the search ends, with a readable message and the run freed.
    for (const reply of [{ kind: "error", status: 401 }, { kind: "error", status: 429 }, { kind: "garbage" }, { kind: "drop" }] as const) {
      environment.model.setScript(() => reply);
      const label = `provider ${reply.kind}${"status" in reply ? ` ${reply.status}` : ""}`;
      const { searchId, final } = await runSearch(environment, label, 120_000);
      expect(final.status, label).toBe("failed");
      expect(["incomplete", "run_failed"], `${label}: ${final.failureKind}`).toContain(final.failureKind);
      expect(final.failureMessage, label).toMatch(/\S/);
      expect(JSON.stringify(final)).not.toMatch(/\bat \S+\.(ts|js):\d+/);
      await waitRunFreed(environment, searchId, 60_000);
    }
  }, 600_000);

  it("API-18: Stop ends the search at once, frees the run, and a late tool call changes nothing", async () => {
    await freshSettings();
    const held = gate();
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      heldBy(held, callTool("search_tavily", { query: queries[0]!, scope: "posts" })),
      () => closing,
    ]));
    const { searchId } = await environment.command("startSearch", { request: "stop me" });
    await waitFor("the profile", async () => (await environment.detail(searchId)).profile);
    expect((await environment.detail(searchId)).stage).toBe("finding_posts");
    await environment.command("stopSearch", { searchId });
    const stopped = await environment.detail(searchId);
    expect(stopped).toMatchObject({ status: "failed", failureKind: "stopped", failureMessage: "You stopped this search." });
    const binding = await waitRunFreed(environment, searchId);
    expect(binding.status).not.toBe("ATTACHED");
    const callsBefore = environment.tavily.calls.length;
    held.release();
    await sleep(3_000);
    expect(environment.tavily.calls.length, "the late search_tavily call reached Tavily's stand-in").toBe(callsBefore);
    // Stopping again, or stopping a finished search, changes nothing and does not fail.
    await environment.command("stopSearch", { searchId });
    expect(await environment.detail(searchId)).toMatchObject({ status: "failed", failureKind: "stopped" });
    expect((await environment.query("listSearches")).find((entry: Json) => entry.searchId === searchId).status).toBe("failed");
  }, 300_000);

  it("API-19: a search keeps the settings it started with when they are changed while it runs", async () => {
    await resetSettings();
    await setKey();
    environment.tavily.setBehavior(answerFromCorpus);
    await setSettings({ disclosureName: "Ryan", draftTone: "professional", platforms: ["reddit"], maxLeads: 3 });
    const held = gate();
    environment.model.setScript(byRequest({
      "first target": playSteps([() => callTool("submit_profile", PROFILE), heldBy(held, { kind: "text", text: "stop" }), () => closing]),
    }, completeTavilyRun()));
    const { searchId } = await environment.command("startSearch", { request: "first target" });
    await waitFor("the profile", async () => (await environment.detail(searchId)).profile);
    await setSettings({ disclosureName: "Someone Else", draftTone: "short", platforms: ["medium"], maxLeads: 9 });
    expect(await environment.query("getSettings")).toMatchObject({ disclosureName: "Someone Else", draftTone: "short", platforms: ["medium"], maxLeads: 9 });
    expect((await environment.detail(searchId)).settings).toEqual({ draftTone: "professional", disclosureName: "Ryan", platforms: ["reddit"], maxLeads: 3 });
    held.release();
    await waitFor("the first search to end", async () => (await environment.detail(searchId)).status !== "running");
    const second = await environment.command("startSearch", { request: "second target" });
    expect((await environment.detail(second.searchId)).settings).toMatchObject({ draftTone: "short", disclosureName: "Someone Else", platforms: ["medium"], maxLeads: 9 });
    expect(environment.model.requests.at(-1)!.launchMessage).toContain("- Sites to search: medium.com");
    await waitFor("the second search to end", async () => (await environment.detail(second.searchId)).status !== "running");
    await waitRunFreed(environment, searchId);
    await waitRunFreed(environment, second.searchId);
  }, 300_000);

  it("API-20: draft decisions are saved, and a restart of AutoByteus with a search running fails that search and keeps the rest", async () => {
    await freshSettings();
    environment.model.setScript(byRequest({ "finished before restart": completeTavilyRun() }));
    const done = await runSearch(environment, "finished before restart");
    expect(done.final.status).toBe("done");
    const [one, two, three] = done.final.leads.map((lead: Json) => lead.draft.draftId as string);

    await environment.command("setDraftDecision", { draftId: one, decision: "approved" });
    await environment.command("saveDraftEdit", { draftId: two, text: `Edited reply. ${DISCLOSURE}` });
    await environment.command("setDraftDecision", { draftId: two, decision: "approved" });
    await environment.command("setDraftDecision", { draftId: three, decision: "rejected" });
    const decisions = (detail: Json): Json[] => detail.leads.map((lead: Json) => [lead.draft.decision, lead.draft.editedText, lead.draft.decidedAt !== null]);
    const expected = [["approved", null, true], ["approved", `Edited reply. ${DISCLOSURE}`, true], ["rejected", null, true]];
    expect(decisions(await environment.detail(done.searchId))).toEqual(expected);
    await environment.command("setDraftDecision", { draftId: three, decision: "pending" });
    await environment.command("setDraftDecision", { draftId: three, decision: "rejected" });
    // A decision on a draft that does not exist, or an empty edit, is refused and changes nothing.
    expect((await environment.node.command(environment.applicationId, "setDraftDecision", { draftId: "nope", decision: "approved" })).status).toBeGreaterThanOrEqual(400);
    expect((await environment.node.command(environment.applicationId, "saveDraftEdit", { draftId: one, text: "   " })).status).toBeGreaterThanOrEqual(400);
    expect(decisions(await environment.detail(done.searchId))).toEqual(expected);

    const interruptedIds: string[] = [];
    for (const how of ["graceful", "kill"] as const) {
      const held = gate();
      const target = `running during a ${how} restart`;
      environment.model.setScript(byRequest({
        "finished before restart": completeTavilyRun(),
        [target]: playSteps([() => callTool("submit_profile", PROFILE), heldBy(held, callTool("search_tavily", { query: queries[0]!, scope: "posts" })), () => closing]),
      }));
      const { searchId } = await environment.command("startSearch", { request: target });
      interruptedIds.push(searchId);
      await waitFor("the profile", async () => (await environment.detail(searchId)).profile);
      expect((await environment.detail(searchId)).status).toBe("running");
      const runBefore = bindingOf(environment, searchId);
      expect(runBefore?.status).toBe("ATTACHED");

      await environment.restartNode(how);
      held.release();

      const listed = (await environment.query("listSearches")) as Json[];
      expect(listed.find((entry) => entry.searchId === done.searchId)).toMatchObject({ status: "done", leadCount: 3 });
      const interrupted = await waitFor("the running search to be failed", async () => {
        const detail = await environment.detail(searchId);
        return detail.status === "running" ? null : detail;
      });
      expect(interrupted).toMatchObject({ status: "failed", failureKind: "interrupted", failureMessage: INTERRUPTED });
      expect(interrupted.finishedAt).not.toBeNull();
      expect(interrupted.profile).toMatchObject({ productName: "Cal.com" }); // what arrived before the restart is kept
      const runAfter = await waitRunFreed(environment, searchId, 60_000);
      expect(runAfter.status).not.toBe("ATTACHED");
      // The finished search, with its leads, drafts and decisions, is exactly as it was; the key survived the restart.
      const reopened = await environment.detail(done.searchId);
      expect(decisions(reopened)).toEqual(expected);
      expect(reopened.leads.map((lead: Json) => [lead.kind, lead.quoteCheck])).toEqual(done.final.leads.map((lead: Json) => [lead.kind, lead.quoteCheck]));
      expect(reopened.queriesRun).toEqual(done.final.queriesRun);
      expect((await environment.query("getSettings")).tavilyKey).toBe("set");
    }

    // The restarted application takes a new search to its end.
    environment.model.setScript(completeTavilyRun());
    const again = await runSearch(environment, "after the restarts");
    expect(again.final.status, again.final.failureMessage).toBe("done");
    const listedIds = ((await environment.query("listSearches")) as Json[]).map((entry) => entry.searchId);
    expect(listedIds).toEqual(expect.arrayContaining([done.searchId, ...interruptedIds, again.searchId]));
    await waitRunFreed(environment, again.searchId);
  }, 900_000);

  it("API-21: a slow search of about three minutes ends by the monitor's callbacks long after startSearch returned", async () => {
    await freshSettings();
    const slow = (reply: ModelReply) => after(40_000, reply);
    const leads = [leadOf(POSTS.redditAsk!, 9, "asking", "reddit", quoteOf(POSTS.redditAsk!, 0, 8)), leadOf(POSTS.hnAsk!, 7, "asking", "hackernews", quoteOf(POSTS.hnAsk!, 0, 8))];
    environment.model.setScript(playSteps([
      after(6_000, callTool("submit_profile", PROFILE)),
      slow(callTool("search_tavily", { query: queries[0]!, scope: "posts" })),
      slow(callTool("search_tavily", { query: queries[1]!, scope: "posts" })),
      slow(callTool("submit_leads", { queriesRun: queries.slice(0, 2), leads })),
      slow(callTool("submit_drafts", { drafts: [draftFor(POSTS.redditAsk!.url), draftFor(POSTS.hnAsk!.url)] })),
      () => closing,
    ]));
    const started = Date.now();
    const { searchId } = await environment.command("startSearch", { request: "a slow search" });
    expect(Date.now() - started).toBeLessThan(10_000);
    const stages: string[] = [];
    let seenRunning = 0;
    const final = await waitFor("the slow search to finish", async () => {
      const detail = await environment.detail(searchId);
      if (stages.at(-1) !== detail.stage) stages.push(detail.stage);
      if (detail.status === "running") seenRunning += 1;
      return detail.status === "running" ? null : detail;
    }, 400_000, 2_000);
    expect(final.status, final.failureMessage).toBe("done");
    expect(Date.now() - started).toBeGreaterThan(150_000);
    expect(seenRunning).toBeGreaterThan(50);
    expect(stages).toEqual(["reading_product", "finding_posts", "writing_drafts"]);
    const freed = await waitRunFreed(environment, searchId);
    expect(freed.status).not.toBe("ATTACHED");
  }, 600_000);

  it("API-31: writes by the agent's tools, the user's Stop and the monitor wait for a reader of the database instead of failing", async () => {
    await freshSettings();
    // The node reads the application's database on every backend call (its storage check). A read lock held by
    // another process must delay a write, not fail it with "database is locked".
    const toolHeld = gate();
    environment.model.setScript(playSteps([
      heldBy(toolHeld, callTool("submit_profile", PROFILE)),
      () => callTool("report_search_failure", { message: "Ending the search here." }),
      () => closing,
    ]));
    const first = await environment.command("startSearch", { request: "a reader holds the file" });
    const reader = holdReader(environment.appDatabasePath(), 400);
    toolHeld.release();
    await reader.released;
    const ended = await waitFor("the search to end", async () => {
      const detail = await environment.detail(first.searchId);
      return detail.status === "running" ? null : detail;
    });
    expect(toolTexts(environment)[0], "the tool call's own result").toContain("Profile saved");
    expect(ended).toMatchObject({ status: "failed", failureKind: "agent_reported", failureMessage: "Ending the search here." });
    expect(ended.profile).toMatchObject({ productName: "Cal.com" });
    await waitRunFreed(environment, first.searchId);

    const stopHeld = gate();
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), heldBy(stopHeld, closing), () => closing]));
    const second = await environment.command("startSearch", { request: "stop while a reader holds the file" });
    await waitFor("the profile", async () => (await environment.detail(second.searchId)).profile);
    const stopReader = holdReader(environment.appDatabasePath(), 400);
    const stopReply = await environment.node.command(environment.applicationId, "stopSearch", { searchId: second.searchId });
    expect(stopReply.status, JSON.stringify(stopReply.body)).toBe(200);
    await stopReader.released;
    expect(await environment.detail(second.searchId)).toMatchObject({ status: "failed", failureKind: "stopped" });
    stopHeld.release();
    await waitRunFreed(environment, second.searchId);
  }, 300_000);

  it("API-32: a page that reads during every step of six searches never gets an error, and each search ends done", async () => {
    await freshSettings();
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      after(40, callTool("search_tavily", { query: queries[0]!, scope: "posts" })),
      after(40, callTool("submit_leads", { queriesRun: [queries[0]!], leads: [
        leadOf(POSTS.redditAsk!, 9, "asking", "reddit", quoteOf(POSTS.redditAsk!, 5, 12)),
        leadOf(POSTS.hnAsk!, 7, "asking", "hackernews"),
      ] })),
      after(40, callTool("submit_companies", { companies: [{ name: "Northwind Studio", reason: "Hiring a customer success lead", signal: "hiring", sourceUrl: POSTS.companyHiring!.url }] })),
      after(40, callTool("submit_drafts", { drafts: [draftFor(POSTS.redditAsk!.url), draftFor(POSTS.hnAsk!.url)] })),
      () => closing,
    ]));
    const errors: string[] = [];
    let polls = 0;
    let nodeRefusals = 0;
    let reading = true;
    const page = (async () => {
      while (reading) {
        for (const [name, input] of [["listSearches", {}], ["getSettings", {}]] as Array<[string, Json]>) {
          const reply = await environment.node.query(environment.applicationId, name, input);
          polls += 1;
          if (reply.status === 500 && /database is locked/.test(JSON.stringify(reply.body))) nodeRefusals += 1; // the node's own check, FU-005
          else if (reply.status !== 200) errors.push(`${name}: ${reply.status} ${JSON.stringify(reply.body)}`);
        }
        await sleep(5);
      }
    })();
    const outcomes: string[] = [];
    try {
      for (let round = 1; round <= 6; round += 1) {
        const { searchId, final } = await runSearch(environment, `page reads, search ${round}`);
        outcomes.push(`${round}: ${final.status} ${final.failureKind ?? ""}`);
        await waitRunFreed(environment, searchId);
      }
    } finally {
      reading = false;
      await page;
    }
    console.log(`API-32: ${polls} page reads, ${nodeRefusals} refused by the node itself with "database is locked" (FU-005)`);
    expect(polls).toBeGreaterThan(200);
    expect(errors).toEqual([]);
    expect(outcomes).toEqual([1, 2, 3, 4, 5, 6].map((round) => `${round}: done `));
  }, 600_000);

  // ---- autobyteus-789: the user's sentence, dates, the agent's order and the chat ----------------------------------

  /** A dated first search: the agent copies each result's `publishedDate` into the lead's `postedAt`, as its instructions say. */
  const datedLaunch = (): Step[] => [
    () => callTool("submit_profile", PROFILE),
    () => callTool("search_tavily", { query: queries[0]!, scope: "posts" }),
    (request) => {
      const results = JSON.parse(lastToolText(request)) as Array<{ url: string; publishedDate: string | null }>;
      const dateOf = (url: string): Record<string, string> => {
        const date = results.find((result) => result.url === url)?.publishedDate;
        return date ? { postedAt: date } : {};
      };
      return callTool("submit_leads", { queriesRun: [queries[0]!], leads: [
        { ...leadOf(POSTS.redditAsk!, 9, "asking", "reddit", quoteOf(POSTS.redditAsk!, 5, 12)), ...dateOf(POSTS.redditAsk!.url) },
        { ...leadOf(POSTS.redditPain!, 8, "complaining", "reddit"), ...dateOf(POSTS.redditPain!.url) },
        { ...leadOf(POSTS.hnAsk!, 7, "asking", "hackernews"), ...dateOf(POSTS.hnAsk!.url) },
      ] });
    },
    () => callTool("submit_drafts", { drafts: [POSTS.redditAsk!, POSTS.redditPain!, POSTS.hnAsk!].map((post, index) => draftFor(post.url, `Reply ${index + 1}. ${DISCLOSURE}`)) }),
    () => ({ kind: "text", text: "I found 3 leads and wrote 3 drafts." }),
  ];
  const urlsOf = (detail: Json): string[] => detail.leads.map((lead: Json) => lead.url);
  const draftOf = (detail: Json, url: string): Json => detail.leads.find((lead: Json) => lead.url === url).draft;
  const kindsOf = (page: Json): string[] => page.entries.map((entry: Json) => entry.kind);
  /** A finished dated search whose work has ended, with the chat turns given. */
  const finishedSearch = async (request: string, turns: Record<string, Step[]> = {}): Promise<{ searchId: string; detail: Json }> => {
    await freshSettings();
    environment.model.setScript(byRequest({ [request]: searchThenChat(datedLaunch(), turns) }));
    const { searchId, final } = await runSearch(environment, request);
    expect(final.status, final.failureMessage).toBe("done");
    return { searchId, detail: await waitWorkEnded(environment, searchId) };
  };
  const requestsAfter = (from: number): ModelRequest[] => environment.model.requests.slice(from);

  it("API-789-01: the search box takes a sentence: it goes to the agent as the user's request, is kept with the search, and a web address in it is the product's site", async () => {
    await freshSettings();
    const sentence = "Find people for https://cal.com who run small agencies, not enterprises; pay attention to double booking";
    environment.model.setScript(byRequest({ [sentence]: playSteps([
      // A site search before any profile works: the website came from the sentence.
      () => callTool("search_tavily", { query: "cal.com scheduling", scope: "site" }),
      () => callTool("submit_profile", PROFILE),
      () => callTool("report_search_failure", { message: "Ending the case here." }),
      () => closing,
    ]) }));
    const { searchId, final } = await runSearch(environment, sentence);
    const launch = environment.model.requests.find((request) => request.request === sentence)!.launchMessage;
    expect(launch.split("\n")[0]).toBe(`The user's request: ${sentence}`);
    expect(launch).toContain("Settings for this search:");
    expect(final.request).toBe(sentence);
    expect(((await environment.query("listSearches")) as Json[]).find((entry) => entry.searchId === searchId).request).toBe(sentence);
    const texts = toolTexts(environment);
    expect(texts[0], "the site search ran on the sentence's website").toMatch(/^\[/);
    const site = environment.tavily.calls.filter((call) => call.path === "/search" && call.body.query === "cal.com scheduling");
    expect(site.at(-1)!.body.include_domains).toEqual(["cal.com"]);
    expect(final.failureKind).toBe("agent_reported");
    await waitWorkEnded(environment, searchId);
  }, 300_000);

  it("API-789-02: each posts result reaches the agent with the date its source reports; the lead keeps the date the agent gives, or none", async () => {
    const { searchId, detail } = await finishedSearch("dated posts");
    const results = JSON.parse(toolTexts(environment)[1]!) as Array<{ url: string; publishedDate: string | null }>;
    const dateOf = (url: string): string | null | undefined => results.find((result) => result.url === url)?.publishedDate;
    expect(dateOf(POSTS.redditAsk!.url), "an ISO published_date").toBe(dayOf(POST_AGE_DAYS.redditAsk));
    expect(dateOf(POSTS.redditPain!.url), "an RFC 1123 published_date").toBe(dayOf(POST_AGE_DAYS.redditPain));
    expect(dateOf(POSTS.hnAsk!.url)).toBe(dayOf(POST_AGE_DAYS.hnAsk));
    expect(dateOf(POSTS.hnArticle!.url), "no date from the source").toBeNull();
    expect(detail.leads.map((lead: Json) => lead.postedAt)).toEqual([dayOf(POST_AGE_DAYS.redditAsk), dayOf(POST_AGE_DAYS.redditPain), dayOf(POST_AGE_DAYS.hnAsk)]);
    // The posts requests asked Tavily for the dates.
    const posts = environment.tavily.calls.filter((call) => call.path === "/search" && call.body.query === queries[0]);
    for (const call of posts.slice(-2)) expect(call.body).toMatchObject({ include_published_date: true, time_range: "year" });
    // A lead the agent gives no date has none (the page shows "Date unknown").
    await freshSettings();
    environment.model.setScript(byRequest({ undated: playSteps([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: queries[0]!, scope: "posts" }),
      () => callTool("submit_leads", { queriesRun: [queries[0]!], leads: [leadOf(POSTS.hnArticle!, 4, "article", "hackernews")] }),
      () => callTool("submit_drafts", { drafts: [] }),
      () => closing,
    ]) }));
    const undated = await runSearch(environment, "undated");
    expect(undated.final.leads.map((lead: Json) => lead.postedAt)).toEqual([null]);
    // A postedAt that is not YYYY-MM-DD is refused by the tool's schema.
    await waitWorkEnded(environment, undated.searchId);
    await waitWorkEnded(environment, searchId);
  }, 300_000);

  it("API-789-03: a finished search's run ends idle; its conversation reads back; a question in the chat reopens the same run with its memory, is answered, and changes nothing else", async () => {
    const answer = "The Reddit post about double booking is the best lead: the person asks for exactly this.";
    const { searchId, detail } = await finishedSearch("ask a question", { "Which lead is best": [() => ({ kind: "text", text: answer })] });
    expect(detail).toMatchObject({ status: "done", failureKind: null, working: false });
    const before = bindingOf(environment, searchId);
    expect(before.status).toBe("TERMINATED");
    expect(runEventsOf(environment, searchId).filter((event) => event.family === "RUN_TERMINATED").map((event) => event.reason)).toEqual(["idle_shutdown"]);

    const first = await conversationOf(environment, searchId);
    expect(first).toMatchObject({ ended: true, working: false, earlier: null });
    expect(kindsOf(first)[0]).toBe("USER_MESSAGE");
    expect(first.entries[0].text).toMatch(/^The user's request: ask a question\nSettings for this search:/);
    const calls = first.entries.filter((entry: Json) => entry.kind === "TOOL_CALL");
    expect(calls.map((entry: Json) => entry.toolName), "tool names as the app declared them").toEqual(["submit_profile", "search_tavily", "submit_leads", "submit_drafts"]);
    expect(calls.every((entry: Json) => entry.outcome === "SUCCEEDED" && entry.error === null)).toBe(true);
    expect(calls[1].arguments).toEqual({ query: queries[0], scope: "posts" });
    expect(first.entries.at(-1)).toMatchObject({ kind: "AGENT_TEXT", text: "I found 3 leads and wrote 3 drafts." });

    const from = environment.model.requests.length;
    expect(await sendChat(environment, searchId, "Which lead is best, and why?")).toEqual({ accepted: true });
    const after = await waitWorkEnded(environment, searchId);
    const turn = requestsAfter(from);
    expect(turn.length).toBe(1);
    expect(turn[0]!.lastUserMessage).toBe("Which lead is best, and why?");
    expect(turn[0]!.launchMessage, "the reopened run remembers the search").toMatch(/^The user's request: ask a question/);
    expect(turn[0]!.toolResults.length, "the earlier tool results are in its memory").toBe(4);
    expect(bindingOf(environment, searchId).agent_run_id, "the same run").toBe(before.agent_run_id);
    // Nothing else changed: the leads, drafts and status are as they were; the work ended again by an idle shutdown.
    expect(after.leads).toEqual(detail.leads);
    expect(after).toMatchObject({ status: "done", failureKind: null, working: false });
    expect(runEventsOf(environment, searchId).filter((event) => event.family === "RUN_TERMINATED").map((event) => event.reason)).toEqual(["idle_shutdown", "idle_shutdown"]);
    const second = await conversationOf(environment, searchId);
    expect(second.entries.slice(-2).map((entry: Json) => [entry.kind, entry.text])).toEqual([["USER_MESSAGE", "Which lead is best, and why?"], ["AGENT_TEXT", answer]]);
    // An empty message is refused and opens no work.
    expect((await environment.node.command(environment.applicationId, "sendChatMessage", { searchId, text: "   " })).status).toBeGreaterThanOrEqual(400);
    expect((await environment.detail(searchId)).working).toBe(false);
  }, 300_000);

  it("API-789-04: \"find 2 more\" adds new posts after the others (a duplicate is refused), re-ranks, drafts the new ones, and keeps the user's edits and decisions; a Tavily refusal in the chat changes nothing", async () => {
    const turns: Record<string, Step[]> = {
      "find 2 more": [
        () => callTool("search_tavily", { query: "booking links that see my calendar", scope: "posts", timeRange: "month" }),
        () => callTool("submit_leads", { queriesRun: ["booking links that see my calendar"], leads: [leadOf(POSTS.redditAsk!, 9, "asking", "reddit")] }),
        () => callTool("submit_leads", { queriesRun: ["booking links that see my calendar"], leads: [leadOf(POSTS.xPost!, 6, "complaining", "x"), leadOf(POSTS.hnArticle!, 4, "article", "hackernews")] }),
        () => callTool("rank_leads", { leadUrls: [POSTS.xPost!.url, POSTS.redditAsk!.url, POSTS.redditPain!.url, POSTS.hnAsk!.url, POSTS.hnArticle!.url] }),
        () => callTool("submit_drafts", { drafts: [draftFor(POSTS.redditAsk!.url)] }),
        () => callTool("submit_drafts", { drafts: [draftFor(POSTS.xPost!.url, `New reply. ${DISCLOSURE}`)] }),
        () => ({ kind: "text", text: "I added 2 leads and a draft." }),
      ],
      "more again": [
        () => callTool("search_tavily", { query: "another query", scope: "posts" }),
        (request) => ({ kind: "text", text: `I could not search: ${lastToolText(request)}` }),
      ],
    };
    const { searchId, detail } = await finishedSearch("find more", turns);
    const approved = draftOf(detail, POSTS.redditAsk!.url).draftId as string;
    const edited = draftOf(detail, POSTS.redditPain!.url).draftId as string;
    await environment.command("setDraftDecision", { draftId: approved, decision: "approved" });
    await environment.command("saveDraftEdit", { draftId: edited, text: `My own words. ${DISCLOSURE}` });
    const kept = await environment.detail(searchId);

    const tavilyFrom = environment.tavily.calls.length;
    await sendChat(environment, searchId, "Please find 2 more from the last month");
    const after = await waitWorkEnded(environment, searchId);
    const texts = environment.model.requests.at(-1)!.turnToolResults.map((raw) => {
      try { return ((JSON.parse(raw) as { content: Array<{ text: string }> }).content ?? []).map((part) => part.text).join(""); } catch { return raw; }
    });
    expect(texts[1]).toBe(`Already in this search: ${POSTS.redditAsk!.url}. Send only new posts.`);
    expect(texts[2]).toBe("2 leads added after the others (1 score 5 or more). To change the order, call rank_leads.");
    expect(texts[3]).toBe("5 leads put in your order.");
    expect(texts[4]).toBe(`This lead already has a draft: ${POSTS.redditAsk!.url}. To change it, call rewrite_drafts.`);
    expect(texts[5]).toBe("1 draft added.");
    const searched = environment.tavily.calls.slice(tavilyFrom).filter((call) => call.path === "/search");
    expect(searched.length).toBeGreaterThan(0);
    for (const call of searched) expect(call.body).toMatchObject({ time_range: "month", include_published_date: true });
    expect(urlsOf(after)).toEqual([POSTS.xPost!.url, POSTS.redditAsk!.url, POSTS.redditPain!.url, POSTS.hnAsk!.url, POSTS.hnArticle!.url]);
    expect(draftOf(after, POSTS.xPost!.url)).toMatchObject({ decision: "pending", text: `New reply. ${DISCLOSURE}` });
    expect(draftOf(after, POSTS.redditAsk!.url)).toEqual(draftOf(kept, POSTS.redditAsk!.url));
    expect(draftOf(after, POSTS.redditPain!.url)).toEqual(draftOf(kept, POSTS.redditPain!.url));
    expect(after).toMatchObject({ status: "done", failureKind: null, working: false });
    expect(((await environment.query("listSearches")) as Json[]).find((entry) => entry.searchId === searchId).leadCount).toBe(5);

    // Tavily refuses the key during chat work: the agent is told the search stopped, says so, and nothing changes.
    environment.tavily.setBehavior(() => ({ status: 401, body: {} }));
    await sendChat(environment, searchId, "Find more again please");
    const refused = await waitWorkEnded(environment, searchId);
    environment.tavily.setBehavior(answerFromCorpus);
    expect(lastToolText(environment.model.requests.at(-1)!)).toBe("The search has stopped: Tavily refused your API key. Replace it in Lead Radar's settings.");
    expect(refused.leads).toEqual(after.leads);
    expect(refused).toMatchObject({ status: "done", failureKind: null, working: false });
    const page = await conversationOf(environment, searchId);
    expect(page.entries.at(-1).text).toContain("Tavily refused your API key");
  }, 300_000);

  it("API-789-05: a draft rewritten at the user's request replaces its text and waits for a decision again; others stay; the rewrite keeps the disclosure rule", async () => {
    const shorter = `Short reply. ${DISCLOSURE}`;
    const { searchId, detail } = await finishedSearch("rewrite a draft", {
      "shorter": [
        () => callTool("rewrite_drafts", { drafts: [{ leadUrl: POSTS.hnArticle!.url, text: shorter }] }),
        () => callTool("rewrite_drafts", { drafts: [{ leadUrl: POSTS.redditAsk!.url, text: "Short reply with no line." }] }),
        () => callTool("rewrite_drafts", { drafts: [{ leadUrl: POSTS.redditAsk!.url, text: shorter }] }),
        () => ({ kind: "text", text: "Done: the first draft is shorter." }),
      ],
    });
    const first = draftOf(detail, POSTS.redditAsk!.url).draftId as string;
    const other = draftOf(detail, POSTS.hnAsk!.url).draftId as string;
    await environment.command("saveDraftEdit", { draftId: first, text: `My edit. ${DISCLOSURE}` });
    await environment.command("setDraftDecision", { draftId: first, decision: "approved" });
    await environment.command("setDraftDecision", { draftId: other, decision: "rejected" });
    const kept = await environment.detail(searchId);
    await sendChat(environment, searchId, "Make the first draft shorter");
    const after = await waitWorkEnded(environment, searchId);
    const texts = environment.model.requests.at(-1)!.turnToolResults.map((raw) => {
      try { return ((JSON.parse(raw) as { content: Array<{ text: string }> }).content ?? []).map((part) => part.text).join(""); } catch { return raw; }
    });
    expect(texts[0]).toMatch(/^Unknown leadUrl|^This lead has no draft/);
    expect(texts[1]).toBe("Each draft needs a disclosure line containing the word 'disclosure'.");
    expect(texts[2]).toBe("1 draft rewritten; each waits for the user's decision again.");
    expect(draftOf(after, POSTS.redditAsk!.url)).toMatchObject({ draftId: first, text: shorter, editedText: null, decision: "pending", decidedAt: null });
    expect(draftOf(after, POSTS.hnAsk!.url)).toEqual(draftOf(kept, POSTS.hnAsk!.url));
    expect(draftOf(after, POSTS.redditPain!.url)).toEqual(draftOf(kept, POSTS.redditPain!.url));
    expect(urlsOf(after)).toEqual(urlsOf(kept));
  }, 300_000);

  it("API-789-06: asking for another order re-ranks every lead exactly once (a missing or unknown lead is refused); the list follows the agent's order", async () => {
    const order = [POSTS.hnAsk!.url, POSTS.redditPain!.url, POSTS.redditAsk!.url];
    const { searchId, detail } = await finishedSearch("another order", {
      "oldest first": [
        () => callTool("rank_leads", { leadUrls: order.slice(0, 2) }),
        () => callTool("rank_leads", { leadUrls: [...order, "https://example.org/not-a-lead"] }),
        () => callTool("rank_leads", { leadUrls: [order[0], order[0], order[1]] }),
        () => callTool("rank_leads", { leadUrls: order }),
        () => ({ kind: "text", text: "Now oldest first." }),
      ],
    });
    expect(urlsOf(detail)).toEqual([POSTS.redditAsk!.url, POSTS.redditPain!.url, POSTS.hnAsk!.url]);
    await sendChat(environment, searchId, "Show them oldest first");
    const after = await waitWorkEnded(environment, searchId);
    const texts = environment.model.requests.at(-1)!.turnToolResults.map((raw) => {
      try { return ((JSON.parse(raw) as { content: Array<{ text: string }> }).content ?? []).map((part) => part.text).join(""); } catch { return raw; }
    });
    expect(texts[0]).toBe(`Every lead exactly once; missing: ${POSTS.redditAsk!.url}.`);
    expect(texts[1]).toBe("Not a lead of this search: https://example.org/not-a-lead.");
    expect(texts[2]).toBe(`Every lead exactly once; twice: ${order[0]}.`);
    expect(texts[3]).toBe("3 leads put in your order.");
    expect(urlsOf(after)).toEqual(order);
    expect(after.leads.map((lead: Json) => lead.draft?.draftId)).toEqual(order.map((url) => draftOf(detail, url).draftId));
  }, 300_000);

  it("API-789-07: a message sent while the first search works is taken by the same run, the search still ends done, and the agent answers it", async () => {
    await freshSettings();
    const held = gate();
    const launch = datedLaunch();
    launch[1] = heldBy(held, callTool("search_tavily", { query: queries[0]!, scope: "posts" }));
    // The message reaches the model inside the search's own turn (or as the next turn): the agent goes on with the
    // search and, once its results are in, answers it.
    environment.model.setScript(byRequest({ "message during work": (request) =>
      request.toolResults.length >= 4 && request.lastUserMessage.includes("agencies")
        ? { kind: "text", text: "Noted: agencies first." }
        : playSteps(launch)(request) }));
    const { searchId } = await environment.command("startSearch", { request: "message during work" });
    await waitFor("the profile", async () => (await environment.detail(searchId)).profile);
    const runBefore = bindingOf(environment, searchId).agent_run_id;
    expect(await sendChat(environment, searchId, "Pay attention to agencies, please")).toEqual({ accepted: true });
    expect(await environment.detail(searchId)).toMatchObject({ status: "running", working: true });
    held.release();
    const final = await waitWorkEnded(environment, searchId);
    expect(final).toMatchObject({ status: "done", failureKind: null, working: false });
    expect(final.leads).toHaveLength(3);
    const saw = environment.model.requests.filter((request) => request.request === "message during work" && request.lastUserMessage === "Pay attention to agencies, please");
    expect(saw.length, "the agent was given the message").toBeGreaterThan(0);
    expect(bindingOf(environment, searchId).agent_run_id, "in the same run").toBe(runBefore);
    expect(runEventsOf(environment, searchId).filter((event) => event.family === "RUN_TERMINATED").map((event) => event.reason)).toEqual(["idle_shutdown"]);
    const page = await conversationOf(environment, searchId);
    expect(page.entries.filter((entry: Json) => entry.kind === "USER_MESSAGE").map((entry: Json) => entry.text).at(-1)).toBe("Pay attention to agencies, please");
    expect(page.entries.at(-1)).toMatchObject({ kind: "AGENT_TEXT", text: "Noted: agencies first." });
  }, 300_000);

  it("API-789-08: Stop during chat work ends that work at once and keeps every result; a late tool call changes nothing; the next message reopens and works", async () => {
    const held = gate();
    const { searchId, detail } = await finishedSearch("stop chat work", {
      "find more": [heldBy(held, callTool("search_tavily", { query: "late query", scope: "posts" })), () => ({ kind: "text", text: "late" })],
      "what did you": [() => ({ kind: "text", text: "I had found 3 leads; you stopped the new search." })],
    });
    await sendChat(environment, searchId, "Please find more");
    await waitFor("the chat turn to reach the model", () => environment.model.requests.some((request) => request.lastUserMessage === "Please find more"));
    expect((await environment.detail(searchId)).working).toBe(true);
    await environment.command("stopSearch", { searchId });
    const stopped = await environment.detail(searchId);
    expect(stopped).toMatchObject({ status: "done", failureKind: null, working: false });
    expect(stopped.leads).toEqual(detail.leads);
    const binding = await waitRunFreed(environment, searchId);
    expect(binding.status).toBe("TERMINATED");
    expect(runEventsOf(environment, searchId).filter((event) => event.family === "RUN_TERMINATED").at(-1)!.reason).not.toBe("idle_shutdown");
    const tavilyBefore = environment.tavily.calls.length;
    held.release();
    await sleep(3_000);
    expect(environment.tavily.calls.length, "the late search_tavily call reached Tavily's stand-in").toBe(tavilyBefore);
    expect((await environment.detail(searchId)).leads).toEqual(detail.leads);

    await sendChat(environment, searchId, "So what did you find?");
    const after = await waitWorkEnded(environment, searchId);
    expect((await conversationOf(environment, searchId)).entries.at(-1)).toMatchObject({ kind: "AGENT_TEXT", text: "I had found 3 leads; you stopped the new search." });
    expect(after).toMatchObject({ status: "done", failureKind: null, working: false });
  }, 300_000);

  it("API-789-09: after AutoByteus restarts, the conversation reads back and a new message continues it with its context", async () => {
    const { searchId } = await finishedSearch("come back later", {
      "first question": [() => ({ kind: "text", text: "First answer." })],
      "second question": [() => ({ kind: "text", text: "Second answer, after the restart." })],
    });
    await sendChat(environment, searchId, "My first question");
    await waitWorkEnded(environment, searchId);
    for (const how of ["graceful", "kill"] as const) {
      await environment.restartNode(how);
      const page = await conversationOf(environment, searchId);
      expect(page.ended, how).toBe(true);
      expect(page.entries.filter((entry: Json) => entry.kind === "USER_MESSAGE").map((entry: Json) => entry.text).slice(1, 2)).toEqual(["My first question"]);
      expect(page.entries.some((entry: Json) => entry.kind === "AGENT_TEXT" && entry.text === "First answer.")).toBe(true);
    }
    const from = environment.model.requests.length;
    await sendChat(environment, searchId, "My second question");
    await waitWorkEnded(environment, searchId);
    const turn = requestsAfter(from)[0]!;
    expect(turn.lastUserMessage).toBe("My second question");
    expect(turn.body, "the restored run remembers the earlier chat").toContain("My first question");
    expect(turn.body).toContain("First answer.");
    expect((await conversationOf(environment, searchId)).entries.at(-1)).toMatchObject({ kind: "AGENT_TEXT", text: "Second answer, after the restart." });
  }, 600_000);

  it("API-13: the Tavily key is in no file, response, log, model request or package the run produced, and only Tavily got it", async () => {
    expect(environment.tavily.calls.length).toBeGreaterThan(5);
    for (const call of environment.tavily.calls) {
      expect(TAVILY_ENDPOINTS).toContain(call.originalUrl);
      expect(call.authorization).toBe(`Bearer ${key}`);
    }
    // Not vacuous: the key reached Tavily's side, so a leak elsewhere would be found by the same search.
    expect(environment.tavily.calls.some((call) => call.authorization?.includes(key))).toBe(true);
    expect(filesHolding([environment.packageRoot, ...environment.roots()], key)).toEqual([]);
    for (const text of environment.everythingSaid()) expect(text.includes(key)).toBe(false);
    for (const request of environment.model.requests) {
      expect(request.body.includes(key)).toBe(false);
      expect(request.headers.includes(key)).toBe(false);
    }
    // The worker's log files exist and were searched (they are under the node's data folder).
    expect(findFiles(environment.node.dataDir, (file) => /worker\.(stdout|stderr)\.log$/.test(file)).length).toBeGreaterThan(0);
    // The vault holds the key as one entry for this application only.
    const entries = appRows(findFiles(environment.node.dataDir, (file) => file.endsWith("/db/test.db"))[0]!, "select secret_id from secret_entries where secret_id like 'app-config.%'");
    expect(entries).toHaveLength(1);
  });

  it("API-22: removing the package removes the key from the vault, and a re-import reads it as not set", async () => {
    await setSettings({ draftTone: "short" });
    await setKey();
    const database = findFiles(environment.node.dataDir, (file) => file.endsWith("/db/test.db"))[0]!;
    expect(appRows(database, "select secret_id from secret_entries where secret_id like 'app-config.%'")).toHaveLength(1);
    const packages = (await environment.node.graphql("{ applicationPackages { packageId } }")).data.applicationPackages as Json[];
    const packageId = packages.find((entry) => entry.packageId.includes("release-extracted") || entry.packageId.includes("importable-package"))?.packageId as string;
    expect(packageId).toBeTruthy();
    const removed = await environment.node.graphql(`mutation($id: String!) { removeApplicationPackage(packageId: $id) { packageId } }`, { id: packageId });
    expect(removed.errors).toBeUndefined();
    expect(appRows(database, "select secret_id from secret_entries where secret_id like 'app-config.%'")).toEqual([]);
    expect((await environment.node.graphql("{ listApplications { id } }")).data.listApplications).toEqual([]);
    for (const text of [environment.node.output(), ...environment.node.captured]) expect(text.includes(key)).toBe(false);
    const imported = await environment.node.graphql(`mutation($input: ImportApplicationPackageInput!) { importApplicationPackage(input: $input) { packageId applicationCount } }`, {
      input: { sourceKind: "LOCAL_PATH", source: environment.packageRoot },
    });
    expect(imported.errors).toBeUndefined();
    const reread = await viewConfiguration();
    expect(reread.fields.find((entry: Json) => entry.field.key === "tavilyApiKey").state).toEqual({ kind: "SECRET", secretState: "NOT_SET" });
    expect(reread.fields.find((entry: Json) => entry.field.key === "draftTone").state).toMatchObject({ value: "short" });
  });
});
