// NOT UPDATED FOR DESIGN SR-008 (Tavily required, no runtime mode, lead kind, read_web_page): this file still has the SR-006 shape and is rewritten by API/E2E (design Removal Plan). See implementation-handoff.md, IR-006.
/**
 * Lead Radar through a real AutoByteus node (a built `autobyteus-server-ts`), a scripted model and a Tavily stand-in.
 *
 * Purpose: the application where the platform runs it, not a fake context. The release file is imported; its settings
 * and Tavily key go through the node's configuration routes and vault; the application's own worker runs the backend;
 * the node's native runtime runs the agent, whose scripted model calls the six Lead Radar tools through `call_tool`
 * the way a real model does. Only inference and Tavily are emulated, so each case is deterministic and free.
 *
 * Cases (IDs are the API/E2E case IDs of ticket autobyteus-36):
 *   API-10 install and configuration view      API-11 settings, refusals at start
 *   API-12 Tavily journey with custom settings API-13 no key anywhere (byte search, runs last but one)
 *   API-14 Tavily failures                     API-15 refusals at the real tool boundary and the empty-list guard
 *   API-16 search through the runtime          API-17 runtime without web search, and other failure kinds
 *   API-18 stopSearch                          API-19 settings snapshot is fixed at start
 *   API-20 draft decisions and AutoByteus restarts with a search running     API-21 a slow run (about 3 minutes)
 *   API-22 removing the package removes the key
 *   API-31 writes wait for a reader of the database    API-32 a page that reads at every step of six searches
 *
 * Gate: RUN_LEAD_RADAR_E2E=1. Prerequisites: `npm ci --include=dev && npm run build && npm run package:release`;
 * AUTOBYTEUS_SERVER_DIR = a built `autobyteus-server-ts` (`pnpm -C autobyteus-server-ts build`); a Codex login at
 * ~/.codex/auth.json (or LEAD_RADAR_E2E_CODEX_AUTH): the package's default runtime is Codex, and AutoByteus keeps an
 * application whose default is not runnable out of service, so its slot cannot be changed without it. The login is
 * only read by the node's readiness check; no Codex run is made.
 * Run: RUN_LEAD_RADAR_E2E=1 AUTOBYTEUS_SERVER_DIR=<path> npx vitest run tests/e2e --no-watch
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_POSTS, POSTS, quoteOf } from "./support/corpus.js";
import {
  ALL_PLATFORMS, PROFILE, after, appRows, bindingOf, byTarget, callTool, closing, e2eEnabled, filesHolding, findFiles, gate, heldBy, holdReader, lastToolText,
  makeSyntheticKey, ok, playSteps, runSearch, sleep, startEnvironment, toolTexts, waitFor, waitRunFreed,
  type Environment, type Json,
} from "./support/harness.js";
import { answerFromCorpus } from "./support/tavily-stub.js";

const DISCLOSURE = "disclosure: I'm Ryan and I work on Cal.com";
const key = makeSyntheticKey();
const TAVILY_URL = "https://api.tavily.com/search";
const INTERRUPTED = "The search was interrupted: AutoByteus or the Lead Radar app restarted while it was running.";
let environment: Environment;

const KEYS = ["disclosureName", "draftTone", "platforms", "maxLeads", "tavilyApiKey"];
const resetSettings = (): Promise<Json> => environment.configure(KEYS.map((name) => ({ key: name, action: "CLEAR" })));
const setKey = (): Promise<Json> => environment.configure([{ key: "tavilyApiKey", action: "SET_SECRET", secret: key }]);
const setSettings = (values: Record<string, unknown>): Promise<Json> =>
  environment.configure(Object.entries(values).map(([name, value]) => ({ key: name, action: "SET_VALUE", value })));
const searchCount = async (): Promise<number> => ((await environment.query("listSearches")) as Json[]).length;

const queries = ["scheduling tool double booking", "calendar back and forth sales calls", "Cal.com pricing and features"];
const leadsFrom = (posts: Array<{ url: string; title: string }>, platform = "reddit"): Json[] =>
  posts.map((post, position) => ({ url: post.url, platform, title: post.title, quote: "a short quote", reason: `Reason ${position}`, score: 9 - position }));
const draftFor = (url: string, text = `A helpful reply. ${DISCLOSURE}`): Json => ({ leadUrl: url, text });

/** The six steps of a complete Tavily search with two scored leads and their two drafts. */
const completeTavilyRun = (): ReturnType<typeof playSteps> =>
  playSteps([
    () => callTool("submit_profile", PROFILE),
    () => callTool("search_tavily", { query: queries[0]!, scope: "posts" }),
    () => callTool("submit_leads", { queriesRun: [queries[0]!], leads: [
      { url: POSTS.redditAsk.url, platform: "reddit", title: POSTS.redditAsk.title, quote: quoteOf(POSTS.redditAsk, 5, 12), reason: "Asks for exactly this", score: 9 },
      { url: POSTS.redditPain.url, platform: "reddit", title: POSTS.redditPain.title, quote: quoteOf(POSTS.redditPain, 0, 10), reason: "Describes the pain", score: 8 },
      { url: POSTS.hnAsk.url, platform: "hackernews", title: POSTS.hnAsk.title, quote: quoteOf(POSTS.hnAsk, 0, 10), reason: "Wants self hosting", score: 7 },
    ] }),
    () => callTool("submit_drafts", { drafts: [draftFor(POSTS.redditAsk.url, `One. ${DISCLOSURE}`), draftFor(POSTS.redditPain.url, `Two. ${DISCLOSURE}`), draftFor(POSTS.hnAsk.url, `Three. ${DISCLOSURE}`)] }),
    () => closing,
  ]);

describe.skipIf(!e2eEnabled)("Lead Radar in a real AutoByteus node", () => {
  beforeAll(async () => {
    environment = await startEnvironment();
  }, 600_000);
  afterAll(async () => {
    await environment?.cleanup();
  }, 120_000);

  it("API-10: the release file installs Lead Radar and nothing else, and the node shows its five settings with their defaults", async () => {
    const apps = (await environment.node.graphql("{ listApplications { id localApplicationId name } }")).data.listApplications as Json[];
    expect(apps.map((app) => app.localApplicationId)).toEqual(["lead-radar"]);
    expect(apps[0]!.name).toBe("Lead Radar");

    const view = (await environment.node.rest("GET", `/applications/${encodeURIComponent(environment.applicationId)}/configuration`)).body as Json;
    expect(view.readiness).toEqual({ status: "READY", issues: [] });
    expect(view.fields.map((entry: Json) => entry.field.key)).toEqual(["disclosureName", "draftTone", "platforms", "maxLeads", "tavilyApiKey"]);
    const state = (name: string): Json => view.fields.find((entry: Json) => entry.field.key === name).state;
    expect(state("draftTone")).toMatchObject({ source: "DEFAULT", value: "friendly" });
    expect(state("platforms").value).toEqual(ALL_PLATFORMS);
    expect(state("maxLeads")).toMatchObject({ source: "DEFAULT", value: 20 });
    expect(state("disclosureName").value).toBeNull();
    expect(state("tavilyApiKey")).toEqual({ kind: "SECRET", secretState: "NOT_SET" });

    // The slot is the one the package declares, and the node can run it (the scripted model was chosen on it).
    const slots = (await environment.node.rest("GET", `/applications/${encodeURIComponent(environment.applicationId)}/execution-resource-configurations`)).body as Json;
    expect(slots.slots.map((entry: Json) => entry.slot.slotKey)).toEqual(["leadFinder"]);
    expect(await environment.query("getSettings")).toEqual({
      draftTone: "friendly", disclosureName: null, platforms: ALL_PLATFORMS, maxLeads: 20, tavilyKey: "notSet", searchMode: "runtime",
    });
  });

  it("API-11: invalid settings are refused and change nothing; a search with no site, a bad target or a missing setup writes no row", async () => {
    await resetSettings();
    const refused: Array<[string, unknown]> = [
      ["maxLeads", 0], ["maxLeads", 21], ["maxLeads", 2.5], ["draftTone", "loud"], ["disclosureName", "x".repeat(121)], ["platforms", ["bogus"]],
    ];
    for (const [name, value] of refused) {
      const reply = await setSettings({ [name]: value });
      expect(reply.status, `${name}=${JSON.stringify(value)}`).toBeGreaterThanOrEqual(400);
    }
    expect(await environment.query("getSettings")).toMatchObject({ draftTone: "friendly", maxLeads: 20, platforms: ALL_PLATFORMS });

    const before = await searchCount();
    // The platform accepts an empty list for a required multiChoice (FW-013); Lead Radar refuses it at the search.
    expect((await setSettings({ platforms: [] }) as Json).status).toBe(200);
    expect((await environment.query("getSettings")).platforms).toEqual([]);
    const noSite = await environment.node.command(environment.applicationId, "startSearch", { target: "cal.com" });
    expect(noSite.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(noSite.body)).toContain("Choose at least one site to search in Lead Radar's settings.");
    await setSettings({ platforms: ALL_PLATFORMS });

    for (const target of ["", "   ", "x".repeat(301)]) {
      const reply = await environment.node.command(environment.applicationId, "startSearch", { target });
      expect(reply.status, `target length ${target.length}`).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(reply.body)).toContain("Type a website or product name, up to 300 characters.");
    }
    expect(await searchCount()).toBe(before);
    expect(environment.model.requests.length).toBe(0);
  });

  it("API-12: a Tavily search with custom settings gives checked leads, a company and drafts that follow the settings", async () => {
    await resetSettings();
    await setSettings({ disclosureName: "Ryan", draftTone: "short", platforms: ["reddit", "hackernews", "indiehackers"], maxLeads: 5 });
    await setKey();
    expect(await environment.query("getSettings")).toEqual({
      draftTone: "short", disclosureName: "Ryan", platforms: ["reddit", "hackernews", "indiehackers"], maxLeads: 5, tavilyKey: "set", searchMode: "tavily",
    });
    const view = (await environment.node.rest("GET", `/applications/${encodeURIComponent(environment.applicationId)}/configuration`)).body as Json;
    expect(view.fields.find((entry: Json) => entry.field.key === "tavilyApiKey").state).toEqual({ kind: "SECRET", secretState: "SET" });

    const unreturned = "https://www.reddit.com/r/SaaS/comments/lr9999/not_in_any_result/";
    const drafts = [POSTS.redditAsk.url, POSTS.redditPain.url, POSTS.hnAsk.url, unreturned].map((url, position) => draftFor(url, `Reply ${position + 1}. ${DISCLOSURE}`));
    const profileGate = gate();
    environment.model.setScript(
      playSteps([
        heldBy(profileGate, callTool("submit_profile", PROFILE)),
        after(200, callTool("search_tavily", { query: queries[0]!, scope: "posts" })),
        after(200, callTool("search_tavily", { query: queries[1]!, scope: "posts" })),
        after(200, callTool("search_tavily", { query: queries[2]!, scope: "web" })),
        after(200, callTool("submit_leads", {
          queriesRun: queries,
          leads: [
            { url: POSTS.redditAsk.url, platform: "reddit", title: POSTS.redditAsk.title, quote: quoteOf(POSTS.redditAsk, 5, 12), reason: "Asks for exactly this", score: 9, author: "agency_owner" },
            { url: POSTS.redditPain.url, platform: "reddit", title: POSTS.redditPain.title, quote: "emails back and forth to agree one call is a nightmare", reason: "Describes the pain", score: 8 },
            { url: POSTS.hnAsk.url, platform: "hackernews", title: POSTS.hnAsk.title, quote: quoteOf(POSTS.hnAsk, 4, 12), reason: "Wants self hosting", score: 7 },
            { url: unreturned, platform: "reddit", title: "A post the search never returned", quote: "we double book all the time", reason: "Found another way", score: 6 },
            { url: POSTS.indieAsk.url, platform: "indiehackers", title: POSTS.indieAsk.title, quote: quoteOf(POSTS.indieAsk, 0, 10), reason: "Books by hand", score: 4 },
          ],
        })),
        () => callTool("submit_companies", { companies: [{ name: "Northwind Studio", reason: "Hiring a customer success lead to own onboarding calls", signal: "hiring", sourceUrl: POSTS.companyHiring.url, website: "https://northwind.example" }] }),
        () => callTool("submit_drafts", { drafts }),
        () => closing,
      ]),
    );
    const callsBefore = environment.tavily.calls.length;
    const started = Date.now();
    const { searchId } = await environment.command("startSearch", { target: "cal.com" });
    // Before the profile arrives the search is reading the product; the model is held so the stage can be seen.
    expect((await environment.detail(searchId)).stage).toBe("reading_product");
    profileGate.release();
    const stages: string[] = ["reading_product"];
    const final = await waitFor("the search to finish", async () => {
      const detail = await environment.detail(searchId);
      if (stages.at(-1) !== detail.stage) stages.push(detail.stage);
      return detail.status === "running" ? null : detail;
    }, 180_000, 100);
    expect(stages).toEqual(expect.arrayContaining(["reading_product", "finding_posts"]));
    expect(final.failureKind, `${final.failureKind}: ${final.failureMessage}`).toBeNull();
    expect(final.status).toBe("done");

    // The launch message is built from the stored search: sites, limit, tone, disclosure and the search tool.
    const launch = environment.model.requests.find((request) => request.target === "cal.com")!.launchMessage;
    expect(launch).toContain("Find leads for this target: cal.com");
    expect(launch).toContain("- Sites to search: reddit.com, news.ycombinator.com, indiehackers.com");
    expect(launch).toContain("- Maximum leads: 5");
    expect(launch).toContain("- Draft tone: short");
    expect(launch).toContain('naming yourself as Ryan, who works on the product');
    expect(launch).toContain("use the tool search_tavily");

    // What the search stored: the settings snapshot, the profile, the queries and the label of every quote.
    expect(final.settings).toEqual({ draftTone: "short", disclosureName: "Ryan", platforms: ["reddit", "hackernews", "indiehackers"], maxLeads: 5, searchMode: "tavily" });
    expect(final.profile).toMatchObject({ productName: "Cal.com" });
    expect(final.queriesRun).toEqual(queries);
    expect(final.leads.map((lead: Json) => [lead.score, lead.quoteCheck])).toEqual([[9, "verified"], [8, "unverified"], [7, "verified"], [6, "unchecked"], [4, "verified"]]);
    expect(final.leads.length).toBeLessThanOrEqual(5);
    expect(final.leads.map((lead: Json) => lead.draft !== null)).toEqual([true, true, true, true, false]);
    for (const lead of final.leads) if (lead.draft) expect(lead.draft.text).toContain(DISCLOSURE);
    expect(final.leads.every((lead: Json) => /^https?:\/\//.test(lead.url))).toBe(true);
    expect(final.companies).toEqual([expect.objectContaining({ name: "Northwind Studio", signal: "hiring", sourceUrl: POSTS.companyHiring.url })]);

    // Tavily was called three times, at its real URL, as the settings say, with the key as the bearer token.
    const calls = environment.tavily.calls.slice(callsBefore);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.originalUrl).toBe(TAVILY_URL);
      expect(call.method).toBe("POST");
      expect(call.authorization).toBe(`Bearer ${key}`);
      expect(call.body).toMatchObject({ search_depth: "advanced", max_results: 8 });
    }
    expect(calls[0]!.body).toMatchObject({ query: queries[0], include_domains: ["reddit.com", "news.ycombinator.com", "indiehackers.com"], time_range: "year" });
    expect(calls[2]!.body.include_domains).toBeUndefined();
    expect(calls[2]!.body.time_range).toBeUndefined();
    const stored = appRows(environment.appDatabasePath(), "select scope, query from tavily_queries where search_id = ? order by ran_at", searchId);
    expect(stored.map((row) => row.scope)).toEqual(["posts", "posts", "web"]);

    // The run is freed after the search is done, and the search took seconds, not minutes, with the scripted model.
    const binding = await waitRunFreed(environment, searchId);
    expect(binding.status).not.toBe("ATTACHED");
    expect(Date.now() - started).toBeLessThan(120_000);
  }, 300_000);

  it("API-14: Tavily failures: a refused key, no credits, a vanished key and a service that does not answer", async () => {
    await resetSettings();
    await setKey();
    const refusedKey = "Tavily refused your API key. Replace it in Lead Radar's settings, or remove it to use your runtime's own search.";
    const noCredits = "Your Tavily plan has no credits left. Add credits at Tavily, or remove the key in Lead Radar's settings to use your runtime's own search.";
    const unreadable = "Lead Radar could not read your Tavily key during this search. Check it in Lead Radar's settings, or remove it to use your runtime's own search.";
    const oneSearch = playSteps([() => callTool("submit_profile", PROFILE), () => callTool("search_tavily", { query: queries[0]!, scope: "posts" }), () => closing]);
    const leak = "UPSTREAM-ERROR-TEXT-MUST-NOT-REACH-THE-AGENT";

    for (const [status, message] of [[401, refusedKey], [432, noCredits], [433, noCredits]] as Array<[number, string]>) {
      environment.tavily.setBehavior(() => ({ status, body: { detail: { error: leak } } }));
      environment.model.setScript(oneSearch);
      const { searchId, final } = await runSearch(environment, `tavily ${status}`);
      expect(final.status, `status ${status}`).toBe("failed");
      expect(final.failureKind).toBe("tavily_failed");
      expect(final.failureMessage).toBe(message);
      expect(lastToolText(environment.model.requests.at(-1)!)).toBe(`The search has stopped: ${message}`);
      expect(environment.model.requests.at(-1)!.body).not.toContain(leak);
      expect(JSON.stringify(final)).not.toContain(leak);
      await waitRunFreed(environment, searchId);
    }

    // A key taken away while the search runs: the next Tavily call finds it missing.
    environment.tavily.setBehavior(answerFromCorpus);
    const held = gate();
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), heldBy(held, callTool("search_tavily", { query: queries[0]!, scope: "posts" })), () => closing]));
    const { searchId: removed } = await environment.command("startSearch", { target: "key removed" });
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

    // A service that does not answer (429, 500, an unreadable body) or rejects the query (400) does not end the search.
    const statuses = [{ status: 429, body: {} }, { status: 500, body: {} }, { status: 200, rawBody: "this is not json" }, { status: 400, body: { detail: leak } }];
    let answered = 0;
    environment.tavily.setBehavior(() => statuses[answered++] ?? { status: 200, body: { results: [] } });
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: "one", scope: "posts" }),
      () => callTool("search_tavily", { query: "two", scope: "posts" }),
      () => callTool("search_tavily", { query: "three", scope: "posts" }),
      () => callTool("search_tavily", { query: "four", scope: "posts" }),
      () => callTool("report_search_failure", { reason: "other", message: "Tavily did not answer after three tries." }),
      () => closing,
    ]));
    const unavailable = await runSearch(environment, "tavily down");
    const texts = toolTexts(environment);
    const didNotAnswer = "Tavily did not answer; try again in a moment. After three failed tries, call report_search_failure with reason other.";
    expect(texts.slice(1, 4)).toEqual([didNotAnswer, didNotAnswer, didNotAnswer]);
    expect(texts[4]).toBe("Tavily could not run this query; change the query.");
    expect(unavailable.final).toMatchObject({ status: "failed", failureKind: "agent_reported", failureMessage: "Tavily did not answer after three tries." });
    expect(environment.model.requests.at(-1)!.body).not.toContain(leak);
    // A search that failed this way recorded no query (only answered calls are recorded).
    expect(appRows(environment.appDatabasePath(), "select count(*) as n from tavily_queries where search_id = ?", unavailable.searchId)[0]!.n).toBe(0);
    await waitRunFreed(environment, unavailable.searchId);

    // A service that is slower than the 30 s limit counts as not answering.
    environment.tavily.setBehavior(() => ({ status: 200, body: { results: [] }, delayMs: 31_000 }));
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: "slow", scope: "posts" }),
      () => callTool("report_search_failure", { reason: "other", message: "Tavily is too slow." }),
      () => closing,
    ]));
    const slow = await runSearch(environment, "tavily slow");
    expect(toolTexts(environment)[1]).toBe(didNotAnswer);
    expect(slow.final.failureKind).toBe("agent_reported");
    environment.tavily.setBehavior(answerFromCorpus);
  }, 600_000);

  it("API-15: the tools refuse at the real boundary, in the designed order, and an empty list needs the searches behind it", async () => {
    await resetSettings();
    await setSettings({ disclosureName: "Ryan", maxLeads: 2, platforms: ["reddit", "hackernews"] });
    await setKey();
    environment.tavily.setBehavior(answerFromCorpus);
    const [first, second, third] = [POSTS.redditAsk, POSTS.redditPain, POSTS.hnAsk];
    environment.model.setScript(playSteps([
      () => callTool("submit_leads", { leads: [], queriesRun: ["x"] }),                                  // 0 profile first
      () => callTool("submit_profile", PROFILE),                                                        // 1 ok
      () => callTool("submit_leads", { leads: [], queriesRun: [] }),                                    // 2 queries needed
      () => callTool("submit_leads", { leads: [], queriesRun: ["only a web query"] }),                  // 3 no posts query yet
      () => callTool("search_tavily", { query: "company news", scope: "web" }),                         // 4 web query
      () => callTool("submit_leads", { leads: [], queriesRun: ["company news"] }),                      // 5 still no posts query
      () => callTool("search_tavily", { query: "x".repeat(401), scope: "posts" }),                      // 6 too long
      () => callTool("search_tavily", { query: queries[0]!, scope: "posts" }),                          // 7 ok
      () => callTool("submit_leads", { queriesRun: ["q"], leads: leadsFrom([first, second, third]) }),  // 8 over the limit of 2
      () => callTool("submit_leads", { queriesRun: ["q"], leads: leadsFrom([first, first]) }),          // 9 duplicate URL
      () => callTool("submit_drafts", { drafts: [] }),                                                  // 10 leads first
      () => callTool("submit_leads", { queriesRun: ["q"], leads: [{ ...leadsFrom([first])[0]!, score: 11 }] }), // 11 the platform's schema
      () => callTool("submit_leads", { queriesRun: ["q"], leads: [{ ...leadsFrom([first])[0]!, score: 9 }, { ...leadsFrom([second])[0]!, score: 3 }] }), // 12 ok
      () => callTool("submit_drafts", { drafts: [draftFor(first.url, "A reply with no marker at all.")] }),       // 13 word disclosure
      () => callTool("submit_drafts", { drafts: [draftFor(first.url, "disclosure: I work on the product.")] }),   // 14 name
      () => callTool("submit_drafts", { drafts: [draftFor(second.url)] }),                                         // 15 below 5
      () => callTool("submit_drafts", { drafts: [draftFor("https://example.org/never-submitted")] }),             // 16 unknown
      () => callTool("submit_drafts", { drafts: [] }),                                                            // 17 count: exactly 1
      () => callTool("submit_drafts", { drafts: [draftFor(first.url)] }),                                         // 18 ok
      () => callTool("submit_leads", { queriesRun: ["late"], leads: [] }),                                        // 19 after done
      () => closing,
    ]));
    const { searchId, final } = await runSearch(environment, "refusals");
    expect(final.status, final.failureMessage).toBe("done");
    // The scripted agent makes one more call after the search is done: wait until its conversation has ended.
    await waitRunFreed(environment, searchId);
    const texts = toolTexts(environment);
    const refusal = (index: number): string => texts[index - 0]!;
    expect(refusal(0)).toBe("Submit the profile first.");
    expect(refusal(1)).toContain("Profile saved");
    expect(refusal(2)).toBe("Run your searches first: an empty list needs the queries you ran.");
    expect(refusal(3)).toBe("Search with search_tavily (scope posts) before reporting no leads.");
    expect(refusal(5)).toBe("Search with search_tavily (scope posts) before reporting no leads.");
    expect(refusal(6)).toContain("400");
    expect(refusal(8)).toBe("At most 2 leads; you sent 3.");
    expect(refusal(9)).toContain("Duplicate url");
    expect(refusal(10)).toBe("Submit the leads first.");
    expect(refusal(11)).toContain("submit_leads");
    expect(refusal(13)).toBe("Each draft needs a disclosure line containing the word 'disclosure'.");
    expect(refusal(14)).toBe("Each draft's disclosure line must name Ryan.");
    expect(refusal(15)).toContain("scores below 5");
    expect(refusal(16)).toContain("Unknown leadUrl");
    expect(refusal(17)).toBe("Write exactly 1 drafts, one for each of the best leads scoring 5 or more.");
    expect(refusal(19)).toBe("This search is no longer running.");
    expect(final.leads).toHaveLength(2);
    expect(final.leads.filter((lead: Json) => lead.draft)).toHaveLength(1);
    // Every refusal came back as an error result (a tool error from the app, or the platform's own text for a call
    // that breaks the tool's input schema); the accepted calls did not.
    const refused = environment.model.requests.at(-1)!.toolResults.map((raw) => raw.startsWith("Error:") || (JSON.parse(raw) as { isError?: boolean }).isError === true);
    expect(refused).toEqual([
      true, false, true, true, false, true, true, false, true, true,
      true, true, false, true, true, true, true, true, false, true,
    ]);
    expect(environment.model.requests.at(-1)!.toolResults[11]).toContain("submit_leads");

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

  it("API-16: with no Tavily key the search goes through the runtime's own search: no Tavily call, every quote unchecked", async () => {
    await resetSettings();
    expect((await environment.query("getSettings")).searchMode).toBe("runtime");
    const callsBefore = environment.tavily.calls.length;
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: "x", scope: "posts" }),
      () => callTool("submit_leads", { queriesRun: ["site:reddit.com scheduling"], leads: leadsFrom([POSTS.redditAsk, POSTS.hnAsk]).map((lead) => ({ ...lead, quote: quoteOf(POSTS.redditAsk, 0, 8) })) }),
      () => callTool("submit_companies", { companies: [{ name: "Anywhere Inc", reason: "Launching a product", signal: "launch", sourceUrl: "https://example.org/launch" }] }),
      () => callTool("submit_drafts", { drafts: [draftFor(POSTS.redditAsk.url, "A reply. disclosure: I work on Cal.com"), draftFor(POSTS.hnAsk.url, "Another reply. disclosure: I work on Cal.com")] }),
      () => closing,
    ]));
    const { searchId, final } = await runSearch(environment, "cal.com runtime search");
    expect(final.status, final.failureMessage).toBe("done");
    expect(toolTexts(environment)[1]).toBe("This search does not use Tavily; use your own web search.");
    const launch = environment.model.requests.find((request) => request.target === "cal.com runtime search")!.launchMessage;
    expect(launch).toContain("- Search: use your own web search tool.");
    expect(launch).toContain("saying you work on the product");
    expect(final.settings.searchMode).toBe("runtime");
    expect(final.leads.map((lead: Json) => lead.quoteCheck)).toEqual(["unchecked", "unchecked"]);
    expect(final.companies).toHaveLength(1);
    expect(environment.tavily.calls.length).toBe(callsBefore);
    await waitRunFreed(environment, searchId);
  }, 300_000);

  it("API-17: a runtime with no web search, an agent that gives up, an agent that stops early and a provider that fails each end the search with their own reason", async () => {
    await resetSettings();
    const cases: Array<{ target: string; script: ReturnType<typeof playSteps>; kind: string; message: RegExp | string }> = [
      { target: "no search", kind: "no_web_search", message: "This runtime has no web search tool.", script: playSteps([
        () => callTool("report_search_failure", { reason: "no_web_search", message: "This runtime has no web search tool." }), () => closing]) },
      { target: "gives up", kind: "agent_reported", message: "The product site is down.", script: playSteps([
        () => callTool("submit_profile", PROFILE), () => callTool("report_search_failure", { reason: "other", message: "The product site is down." }), () => closing]) },
      { target: "stops early", kind: "incomplete", message: "The agent finished without delivering results.", script: playSteps([() => ({ kind: "text", text: "I could not do this." })]) },
    ];
    for (const entry of cases) {
      environment.model.setScript(entry.script);
      const { searchId, final } = await runSearch(environment, entry.target, 240_000);
      expect(final.status, entry.target).toBe("failed");
      expect(final.failureKind, `${entry.target}: ${final.failureMessage}`).toBe(entry.kind);
      if (typeof entry.message === "string") expect(final.failureMessage).toBe(entry.message);
      else expect(final.failureMessage).toMatch(entry.message);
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
    await resetSettings();
    await setKey();
    const held = gate();
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      heldBy(held, callTool("search_tavily", { query: queries[0]!, scope: "posts" })),
      () => closing,
    ]));
    const { searchId } = await environment.command("startSearch", { target: "stop me" });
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
    expect(environment.tavily.calls.length).toBe(callsBefore);
    // Stopping again, or stopping a finished search, changes nothing and does not fail.
    await environment.command("stopSearch", { searchId });
    expect(await environment.detail(searchId)).toMatchObject({ status: "failed", failureKind: "stopped" });
    expect((await environment.query("listSearches")).find((entry: Json) => entry.searchId === searchId).status).toBe("failed");
  }, 300_000);

  it("API-19: a search keeps the settings it started with when they are changed while it runs", async () => {
    await resetSettings();
    await setSettings({ disclosureName: "Ryan", draftTone: "professional", platforms: ["reddit"], maxLeads: 3 });
    const held = gate();
    environment.model.setScript(byTarget({
      "first target": playSteps([() => callTool("submit_profile", PROFILE), heldBy(held, { kind: "text", text: "stop" }), () => closing]),
    }, completeTavilyRun()));
    const { searchId } = await environment.command("startSearch", { target: "first target" });
    await waitFor("the profile", async () => (await environment.detail(searchId)).profile);
    await setSettings({ disclosureName: "Someone Else", draftTone: "short", platforms: ["medium"], maxLeads: 9 });
    expect(await environment.query("getSettings")).toMatchObject({ disclosureName: "Someone Else", draftTone: "short", platforms: ["medium"], maxLeads: 9 });
    expect((await environment.detail(searchId)).settings).toEqual({ draftTone: "professional", disclosureName: "Ryan", platforms: ["reddit"], maxLeads: 3, searchMode: "runtime" });
    held.release();
    await waitFor("the first search to end", async () => (await environment.detail(searchId)).status !== "running");
    const second = await environment.command("startSearch", { target: "second target" });
    expect((await environment.detail(second.searchId)).settings).toMatchObject({ draftTone: "short", disclosureName: "Someone Else", platforms: ["medium"], maxLeads: 9 });
    expect(environment.model.requests.at(-1)!.launchMessage).toContain("- Sites to search: medium.com");
    await waitFor("the second search to end", async () => (await environment.detail(second.searchId)).status !== "running");
    await waitRunFreed(environment, searchId);
    await waitRunFreed(environment, second.searchId);
  }, 300_000);

  it("API-20: draft decisions are saved, and a restart of AutoByteus with a search running fails that search and keeps the rest", async () => {
    await resetSettings();
    await setKey();
    environment.tavily.setBehavior(answerFromCorpus);
    environment.model.setScript(byTarget({ "finished before restart": completeTavilyRun() }));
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
      environment.model.setScript(byTarget({
        "finished before restart": completeTavilyRun(),
        [target]: playSteps([() => callTool("submit_profile", PROFILE), heldBy(held, callTool("search_tavily", { query: queries[0]!, scope: "posts" })), () => closing]),
      }));
      const { searchId } = await environment.command("startSearch", { target });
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
      // The finished search, with its leads, drafts and decisions, is exactly as it was.
      const reopened = await environment.detail(done.searchId);
      expect(decisions(reopened)).toEqual(expected);
      expect(reopened.leads.map((lead: Json) => lead.quoteCheck)).toEqual(done.final.leads.map((lead: Json) => lead.quoteCheck));
      expect(reopened.queriesRun).toEqual(done.final.queriesRun);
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
    await resetSettings();
    await setKey();
    environment.tavily.setBehavior(answerFromCorpus);
    const slow = (reply: ReturnType<typeof callTool>) => after(40_000, reply);
    environment.model.setScript(playSteps([
      after(6_000, callTool("submit_profile", PROFILE)),
      slow(callTool("search_tavily", { query: queries[0]!, scope: "posts" })),
      slow(callTool("search_tavily", { query: queries[1]!, scope: "posts" })),
      slow(callTool("submit_leads", { queriesRun: queries.slice(0, 2), leads: leadsFrom([POSTS.redditAsk, POSTS.hnAsk]).map((lead, position) => ({ ...lead, platform: position ? "hackernews" : "reddit", quote: quoteOf(position ? POSTS.hnAsk : POSTS.redditAsk, 0, 8) })) })),
      slow(callTool("submit_drafts", { drafts: [draftFor(POSTS.redditAsk.url), draftFor(POSTS.hnAsk.url)] })),
      () => closing,
    ]));
    const started = Date.now();
    const { searchId } = await environment.command("startSearch", { target: "a slow search" });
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
    await resetSettings();
    // The node reads the application's database on every backend call (its storage check). A read lock held by
    // another process must delay a write, not fail it with "database is locked".
    const toolHeld = gate();
    environment.model.setScript(playSteps([
      heldBy(toolHeld, callTool("submit_profile", PROFILE)),
      () => callTool("report_search_failure", { reason: "other", message: "Ending the search here." }),
      () => closing,
    ]));
    const first = await environment.command("startSearch", { target: "a reader holds the file" });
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
    const second = await environment.command("startSearch", { target: "stop while a reader holds the file" });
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
    await resetSettings();
    await setKey();
    environment.tavily.setBehavior(answerFromCorpus);
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      after(40, callTool("search_tavily", { query: queries[0]!, scope: "posts" })),
      after(40, callTool("submit_leads", { queriesRun: [queries[0]!], leads: [
        { url: POSTS.redditAsk.url, platform: "reddit", title: POSTS.redditAsk.title, quote: quoteOf(POSTS.redditAsk, 5, 12), reason: "Asks for this", score: 9 },
        { url: POSTS.hnAsk.url, platform: "hackernews", title: POSTS.hnAsk.title, quote: quoteOf(POSTS.hnAsk, 0, 10), reason: "Wants self hosting", score: 7 },
      ] })),
      after(40, callTool("submit_companies", { companies: [{ name: "Northwind Studio", reason: "Hiring a customer success lead", signal: "hiring", sourceUrl: POSTS.companyHiring.url }] })),
      after(40, callTool("submit_drafts", { drafts: [draftFor(POSTS.redditAsk.url), draftFor(POSTS.hnAsk.url)] })),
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

  it("API-13: the Tavily key is in no file, response, log, model request or package the run produced, and only Tavily got it", async () => {
    expect(environment.tavily.calls.length).toBeGreaterThan(5);
    for (const call of environment.tavily.calls) {
      expect(call.originalUrl).toBe(TAVILY_URL);
      expect(call.authorization).toBe(`Bearer ${key}`);
    }
    // Not vacuous: the key reached Tavily's side, so a leak elsewhere would be found by the same search.
    expect(environment.tavily.calls.some((call) => call.authorization?.includes(key))).toBe(true);
    expect(filesHolding([environment.packageRoot, ...environment.roots()].filter((root) => root !== undefined), key)).toEqual([]);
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
    const view = async (): Promise<Json> => (await environment.node.rest("GET", `/applications/${encodeURIComponent(environment.applicationId)}/configuration`)).body;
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
    const reread = await view();
    expect(reread.fields.find((entry: Json) => entry.field.key === "tavilyApiKey").state).toEqual({ kind: "SECRET", secretState: "NOT_SET" });
    expect(reread.fields.find((entry: Json) => entry.field.key === "draftTone").state).toMatchObject({ value: "short" });
    void ok; void ALL_POSTS;
  });
});
