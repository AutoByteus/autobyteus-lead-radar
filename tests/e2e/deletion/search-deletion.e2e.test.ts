/**
 * Deleting a search, and watching a search's run, on a real AutoByteus node (AutoByteus ticket autobyteus-80).
 *
 * Purpose: Lead Radar's Delete asks the node to delete the search's run (`agentExecution.delete`, SDK 0.1.3) and then
 * deletes the search's own rows. What the node removes (the run's folder, its Runs-list row, its memory-search entry,
 * its binding and lookup rows, its Agent activity row) is only real on a node, so this file checks it there, for every
 * state a search can be in. It also checks what the user sees of a working search's run in AutoByteus: its real status,
 * live, and read-only.
 *
 *   API-80-01 a done search with leads, drafts, companies and Tavily rows: everything goes; another search stays;
 *             a second delete resolves and changes nothing (AC-001, AC-005, QR-002)
 *   API-80-02 a failed search (AC-001)
 *   API-80-03 a stopped search (AC-001)
 *   (AC-003, a search whose run never started, is proven by tests/deletion/search-deletion-service.test.ts: on a real node the
 *   run is created before anything after Lead Radar's own checks can fail, so no search without a binding can be made
 *   from outside; the no-binding branch of the delete runs here in API-80-01's second delete.)
 *   API-80-05 a running search with its run view open: the run is stopped, then everything goes; the open view does not
 *             show it running; the model's late reply brings nothing back (AC-002, AC-005)
 *   API-789-10 a search the user chatted with, deleted while the agent works from a message (autobyteus-789 AC-012)
 *   API-80-06 the node cannot remove the run's folder: the delete is refused with the node's message, the search stays
 *             as it was; deleting again after the node recovers completes (AC-004). Needs a process that cannot write
 *             into a read-only folder: as root, run the file under
 *             `setpriv --bounding-set=-dac_override,-dac_read_search --inh-caps=-dac_override,-dac_read_search`;
 *             otherwise the case is skipped and says why.
 *   API-80-07 a working search's run as AutoByteus shows it: the run view's first status is the real one (not offline)
 *             and follows the run until it ends, the run accepts no command from the run view
 *             (`RUN_OWNED_BY_APPLICATION`), the Runs list status follows it, and a view opened after the end shows the
 *             ended status (AC-007, AC-009, UC-004, UC-020)
 *
 * Boundary: the node, scripted model and Tavily stand-in of `lead-radar.e2e.test.ts` (`support/harness.ts`); the node's
 * GraphQL, its `/ws/agent/<runId>`, `/ws/run-status` and `/ws/applications/running` sockets (Node's own WebSocket, the
 * credential as the `access_token` query), and its files and SQLite databases, read only.
 *
 * Gate: RUN_LEAD_RADAR_E2E=1. Prerequisites as `lead-radar.e2e.test.ts` (a built `autobyteus-server-ts` that has
 * `agentExecution.delete`, a Codex login for the node's readiness check, `npm run build`).
 * Run: RUN_LEAD_RADAR_E2E=1 AUTOBYTEUS_SERVER_DIR=<path> npx vitest run tests/e2e/deletion/search-deletion.e2e.test.ts --no-watch
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POSTS, quoteOf } from "../support/corpus.js";
import {
  PROFILE, appRows, bindingOf, callTool, closing, e2eEnabled, findFiles, gate, heldBy, makeSyntheticKey, playSteps, runSearch,
  searchThenChat, sleep, startEnvironment, waitFor, waitRunFreed, waitWorkEnded, type Environment, type Json,
} from "../support/harness.js";
import { answerFromCorpus } from "../support/tavily-stub.js";

const key = makeSyntheticKey();
const DISCLOSURE = "disclosure: I'm Ryan and I work on Cal.com";
const QUERY = "scheduling tool double booking";
const APP_TABLES = ["searches", "leads", "companies", "tavily_queries", "tavily_results"] as const;
let environment: Environment;
/** `deleteSearch` answers `null`; the harness hands back the whole body when `result` is null. */
const DELETED = { result: null };

/** A complete search: profile, one posts search, three leads, a company, three drafts. */
const completeRun = () => {
  const leads = [
    { url: POSTS.redditAsk!.url, platform: "reddit", title: POSTS.redditAsk!.title, quote: quoteOf(POSTS.redditAsk!, 5, 12), reason: "asks", score: 9, kind: "asking" },
    { url: POSTS.redditPain!.url, platform: "reddit", title: POSTS.redditPain!.title, quote: quoteOf(POSTS.redditPain!, 0, 10), reason: "pain", score: 8, kind: "complaining" },
    { url: POSTS.hnAsk!.url, platform: "hackernews", title: POSTS.hnAsk!.title, quote: quoteOf(POSTS.hnAsk!, 0, 10), reason: "asks", score: 7, kind: "asking" },
  ];
  return playSteps([
    () => callTool("submit_profile", PROFILE),
    () => callTool("search_tavily", { query: QUERY, scope: "posts" }),
    () => callTool("submit_leads", { queriesRun: [QUERY], leads }),
    () => callTool("submit_companies", { companies: [{ name: "Northwind Studio", reason: "Hiring for onboarding calls", signal: "hiring", sourceUrl: POSTS.companyHiring!.url, website: "https://northwind.example" }] }),
    () => callTool("submit_drafts", { drafts: leads.map((lead, index) => ({ leadUrl: lead.url, text: `Reply ${index + 1}. ${DISCLOSURE}` })) }),
    () => closing,
  ]);
};

// ---- What the node and the application hold for a search ---------------------------------------------------------

const socketUrl = (route: string): string => {
  const url = new URL(route, environment.node.baseUrl.replace(/^http/, "ws"));
  url.searchParams.set("access_token", environment.node.credential);
  return url.toString();
};

/** A socket the way a studio window holds one; every message it receives is kept with its arrival time. */
const openSocket = async (route: string): Promise<{ messages: Array<Json & { at: number }>; send: (value: unknown) => void; closed: () => boolean; close: () => void }> => {
  const socket = new WebSocket(socketUrl(route));
  const messages: Array<Json & { at: number }> = [];
  let closed = false;
  socket.addEventListener("message", (event) => messages.push({ ...(JSON.parse(String(event.data)) as Json), at: Date.now() }));
  socket.addEventListener("close", () => { closed = true; });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error(`socket ${route} failed`)), { once: true });
  });
  return { messages, send: (value) => socket.send(JSON.stringify(value)), closed: () => closed, close: () => socket.close() };
};

/** The running-applications feed, as the studio's sidebar holds it. */
let feed: Awaited<ReturnType<typeof openSocket>>;
const activityRevision = (): number | undefined => {
  const latest = [...feed.messages].reverse().find((message) => Array.isArray(message.payload?.applications));
  return latest?.payload.applications.find((app: Json) => app.applicationId === environment.applicationId)?.agentActivityRevision;
};

const runFolders = (runId: string): string[] =>
  [...new Set(findFiles(environment.node.dataDir, () => true).map((file) => path.dirname(file))
    .filter((dir) => dir.split(path.sep).includes(runId))
    .map((dir) => path.relative(environment.node.dataDir, dir.slice(0, dir.indexOf(runId) + runId.length))))];

const runsListed = async (): Promise<string> =>
  JSON.stringify((await environment.node.graphql(`{ listWorkspaceRunHistory(limitPerAgent: null) { agentDefinitions { runs { runId } } } }`)).data);

const activityRunIds = async (): Promise<string[]> =>
  ((await environment.node.graphql(`query($id: String!) { applicationAgentActivity(applicationId: $id) { runId } }`, { id: environment.applicationId }))
    .data.applicationAgentActivity as Json[]).map((row) => row.runId as string);

/** Indexes the node's memory again (as the Memory page's "Index now" does) and searches it for one word. */
const memoryRunIds = async (word: string): Promise<string[]> => {
  const status = async (): Promise<Json> => (await environment.node.graphql(`{ memoryIndexStatus { state updatedAt steps { state } } }`)).data.memoryIndexStatus;
  const before = (await status()).updatedAt;
  await waitFor("a memory indexing pass to start", async () => (await environment.node.graphql(`mutation { startMemoryIndexing }`)).data.startMemoryIndexing === true, 60_000, 500);
  await waitFor("the memory indexing pass to end", async () => {
    const now = await status();
    return now.updatedAt !== before && !now.steps.some((step: Json) => step.state === "RUNNING" || step.state === "WAITING");
  }, 60_000, 250);
  const found = await environment.node.graphql(`query($q: String!) { memorySearch(query: $q) { results { runId } } }`, { q: word });
  return (found.data.memorySearch.results as Json[]).map((row) => row.runId as string);
};

/**
 * Rows of the node's own databases that name a binding or its run: the binding, its members, its event journal (by the
 * launch request ID, which is the search ID) and the global run lookup.
 */
const platformRows = (held: Pick<Held, "bindingId" | "runId" | "searchId">): Record<string, number> => {
  const counts: Record<string, number> = {};
  const queries: Array<[string, string, string]> = [
    ["__autobyteus_run_bindings", "binding_id", held.bindingId],
    ["__autobyteus_run_binding_members", "binding_id", held.bindingId],
    ["__autobyteus_execution_event_journal", "launch_request_id", held.searchId],
    ["__autobyteus_application_run_lookup", "run_id", held.runId],
  ];
  for (const database of findFiles(environment.node.dataDir, (file) => file.endsWith(".sqlite"))) {
    for (const [table, column, value] of queries) {
      try {
        const n = Number(appRows(database, `select count(*) as n from ${table} where ${column} = ?`, value)[0].n);
        counts[table] = (counts[table] ?? 0) + n;
      } catch (error) {
        if (!/no such table/.test(String(error))) throw error;
      }
    }
  }
  return counts;
};

const appRowCounts = (searchId: string, leadIds: string[]): Record<string, number> => {
  const database = environment.appDatabasePath();
  const counts = Object.fromEntries(APP_TABLES.map((table) => [table, Number(appRows(database, `select count(*) as n from ${table} where search_id = ?`, searchId)[0].n)]));
  counts.drafts = leadIds.length === 0 ? 0 : Number(appRows(database, `select count(*) as n from drafts where lead_id in (${leadIds.map(() => "?").join(",")})`, ...leadIds)[0].n);
  return counts;
};
const leadIdsOf = (searchId: string): string[] =>
  appRows(environment.appDatabasePath(), "select lead_id from leads where search_id = ?", searchId).map((row) => String(row.lead_id));

type Held = { searchId: string; runId: string; bindingId: string; leadIds: string[]; word: string };

/** Everything the search and its run left behind, before the delete: proves the after-check is not vacuous. */
const expectPresent = async (held: Held): Promise<void> => {
  expect(runFolders(held.runId).length, "the run's folder").toBeGreaterThan(0);
  expect(await runsListed(), "the Runs list (Show application runs on)").toContain(held.runId);
  expect(await activityRunIds(), "Agent activity").toContain(held.runId);
  expect(await memoryRunIds(held.word), "memory search").toContain(held.runId);
  const platform = platformRows(held);
  expect(platform.__autobyteus_run_bindings, "binding row").toBe(1);
  expect(platform.__autobyteus_execution_event_journal, "the binding's journal events").toBeGreaterThan(0);
  expect(platform.__autobyteus_application_run_lookup, "lookup row").toBe(1);
  expect(appRowCounts(held.searchId, held.leadIds).searches).toBe(1);
};

/** After the delete: nothing of the search or its run is left anywhere a user or an agent could find it. */
const expectGone = async (held: Held): Promise<void> => {
  expect(((await environment.query("listSearches")) as Json[]).map((search) => search.searchId)).not.toContain(held.searchId);
  expect(appRowCounts(held.searchId, held.leadIds), "Lead Radar's rows").toEqual({ searches: 0, leads: 0, companies: 0, tavily_queries: 0, tavily_results: 0, drafts: 0 });
  expect(bindingOf(environment, held.searchId), "binding").toBeUndefined();
  expect(platformRows(held), "binding, member, journal and lookup rows").toEqual({
    __autobyteus_run_bindings: 0, __autobyteus_run_binding_members: 0, __autobyteus_execution_event_journal: 0, __autobyteus_application_run_lookup: 0,
  });
  expect(runFolders(held.runId), "the run's folder").toEqual([]);
  expect(await runsListed(), "the Runs list").not.toContain(held.runId);
  expect(await activityRunIds(), "Agent activity").not.toContain(held.runId);
  expect(await memoryRunIds(held.word), "memory search").not.toContain(held.runId);
};

const holdOf = async (searchId: string, word: string): Promise<Held> => {
  const binding = await waitFor("the search's binding", () => bindingOf(environment, searchId));
  const bindingId = String(appRows(findFiles(environment.node.dataDir, (file) => file.endsWith("platform.sqlite"))[0]!,
    "select binding_id from __autobyteus_run_bindings where launch_request_id = ?", searchId)[0].binding_id);
  return { searchId, runId: String(binding.agent_run_id), bindingId, leadIds: leadIdsOf(searchId), word };
};

/** Deletes through the application's command and waits for the feed to tell the studio that Agent activity changed. */
const deleteAndWaitForFeed = async (searchId: string): Promise<{ result: Json; revisions: [number, number] }> => {
  await waitFor("the feed's revision", () => activityRevision() !== undefined, 10_000);
  const before = activityRevision()!;
  const result = await environment.command("deleteSearch", { searchId });
  const after = await waitFor("the feed's revision to change", () => { const now = activityRevision(); return now !== undefined && now !== before ? now : null; }, 30_000);
  return { result, revisions: [before, after] };
};

describe.runIf(e2eEnabled)("Deleting a search on a real AutoByteus node (autobyteus-80)", () => {
  beforeAll(async () => {
    environment = await startEnvironment();
    await environment.configure([{ key: "tavilyApiKey", action: "SET_SECRET", secret: key }]);
    environment.tavily.setBehavior(answerFromCorpus);
    // The Runs list shows an installed application's runs only with this setting on.
    await environment.node.graphql(`mutation { updateServerSetting(key: "AUTOBYTEUS_SHOW_APPLICATION_RUNS", value: "true") }`);
    // The worker starts with the first backend call; the feed lists the application from then on.
    await environment.query("listSearches");
    feed = await openSocket("/ws/applications/running");
    await waitFor("the feed to list Lead Radar", () => activityRevision() !== undefined, 30_000);
  }, 300_000);
  afterAll(async () => {
    feed?.close();
    await environment?.cleanup();
  }, 120_000);

  it("API-80-01: a done search goes with its leads, drafts, companies, Tavily rows and its run everywhere; another search stays; deleting again changes nothing", async () => {
    environment.model.setScript(completeRun());
    const kept = await runSearch(environment, "https://keeper-kestrel.example");
    expect(kept.final.status).toBe("done");
    environment.model.setScript(completeRun());
    const { searchId, final } = await runSearch(environment, "https://done-osprey.example");
    expect(final.status, `${final.failureKind}: ${final.failureMessage}`).toBe("done");
    await waitRunFreed(environment, searchId);
    const held = await holdOf(searchId, "osprey");
    expect(appRowCounts(searchId, held.leadIds)).toEqual({ searches: 1, leads: 3, companies: 1, tavily_queries: 1, tavily_results: expect.any(Number), drafts: 3 });
    expect(appRowCounts(searchId, held.leadIds).tavily_results).toBeGreaterThan(0);
    await expectPresent(held);
    const keptHeld = await holdOf(kept.searchId, "kestrel");
    const keptCounts = appRowCounts(kept.searchId, keptHeld.leadIds);

    const { result, revisions } = await deleteAndWaitForFeed(searchId);
    expect(result).toEqual(DELETED);
    expect(revisions[1]).toBeGreaterThan(revisions[0]);
    await expectGone(held);

    // The other search and its run are untouched.
    expect(appRowCounts(kept.searchId, keptHeld.leadIds)).toEqual(keptCounts);
    expect((await environment.detail(kept.searchId)).status).toBe("done");
    expect(runFolders(keptHeld.runId).length).toBeGreaterThan(0);
    expect(await runsListed()).toContain(keptHeld.runId);
    expect(await activityRunIds()).toContain(keptHeld.runId);

    // A second delete of the same search (a second click) resolves and changes nothing.
    expect(await environment.command("deleteSearch", { searchId })).toEqual(DELETED);
    expect(appRowCounts(kept.searchId, keptHeld.leadIds)).toEqual(keptCounts);
    expect(await activityRunIds()).toContain(keptHeld.runId);
  }, 420_000);

  it("API-80-02: a failed search goes with its run", async () => {
    // The agent ends without leads: the search fails.
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), () => closing]));
    const { searchId, final } = await runSearch(environment, "https://failed-plover.example");
    expect(final.status).toBe("failed");
    await waitRunFreed(environment, searchId);
    const held = await holdOf(searchId, "plover");
    await expectPresent(held);
    const { result } = await deleteAndWaitForFeed(searchId);
    expect(result).toEqual(DELETED);
    await expectGone(held);
  }, 300_000);

  it("API-80-03: a stopped search goes with its run", async () => {
    const held1 = gate();
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), heldBy(held1, callTool("search_tavily", { query: QUERY, scope: "posts" })), () => closing]));
    const { searchId } = await environment.command("startSearch", { request: "https://stopped-avocet.example" });
    await waitFor("the profile", async () => (await environment.detail(searchId)).profile);
    await environment.command("stopSearch", { searchId });
    expect(await environment.detail(searchId)).toMatchObject({ status: "failed", failureKind: "stopped" });
    await waitRunFreed(environment, searchId);
    held1.release();
    const held = await holdOf(searchId, "avocet");
    await expectPresent(held);
    const { result } = await deleteAndWaitForFeed(searchId);
    expect(result).toEqual(DELETED);
    await expectGone(held);
  }, 300_000);

  it("API-80-05: a running search with its run view open is stopped, then goes with its run; the view does not show it running; the model's late reply brings nothing back", async () => {
    const held1 = gate();
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), heldBy(held1, callTool("search_tavily", { query: QUERY, scope: "posts" })), () => closing]));
    const { searchId } = await environment.command("startSearch", { request: "https://running-curlew.example" });
    await waitFor("the profile", async () => (await environment.detail(searchId)).profile);
    expect((await environment.detail(searchId)).status).toBe("running");
    const held = await holdOf(searchId, "curlew");
    expect(bindingOf(environment, searchId).status).toBe("ATTACHED");
    const view = await openSocket(`/ws/agent/${encodeURIComponent(held.runId)}`);
    const statusesOf = () => view.messages.filter((message) => message.type === "AGENT_STATUS").map((message) => message.payload.status as string);
    await waitFor("the run view's first status", () => statusesOf().length > 0, 15_000);
    expect(statusesOf()[0], JSON.stringify(view.messages.map((m) => m.type))).toBe("running");
    await expectPresent(held);

    const startedAt = Date.now();
    const { result } = await deleteAndWaitForFeed(searchId);
    expect(result).toEqual(DELETED);
    await expectGone(held);
    // The open view was told the run ended (or its socket was closed): it never shows it running afterwards.
    await waitFor("the open run view to leave running", () => view.closed() || (statusesOf().at(-1) !== "running" && view.messages.some((m) => m.at >= startedAt)), 15_000);
    if (!view.closed()) expect(statusesOf().at(-1)).not.toBe("running");

    // The model's held reply arrives after everything was deleted: it reaches no run and recreates nothing.
    const requestsBefore = environment.model.requests.filter((request) => request.request === "https://running-curlew.example").length;
    held1.release();
    // A sentinel search runs to its end afterwards: the worker handled everything that came before it.
    environment.model.setScript(completeRun());
    const sentinel = await runSearch(environment, "https://sentinel-tern.example");
    expect(sentinel.final.status).toBe("done");
    expect(environment.model.requests.filter((request) => request.request === "https://running-curlew.example").length,
      "the deleted run asked the model nothing more").toBe(requestsBefore);
    await expectGone(held);
    view.close();
  }, 420_000);

  it("API-789-10: a search the user chatted with goes with its whole conversation, also while the agent works from a message; the late reply brings nothing back", async () => {
    const held1 = gate();
    const leads = [{ url: POSTS.redditAsk!.url, platform: "reddit", title: POSTS.redditAsk!.title, quote: quoteOf(POSTS.redditAsk!, 5, 12), reason: "asks", score: 9, kind: "asking" }];
    environment.model.setScript(searchThenChat([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: QUERY, scope: "posts" }),
      () => callTool("submit_leads", { queriesRun: [QUERY], leads }),
      () => callTool("submit_drafts", { drafts: [{ leadUrl: POSTS.redditAsk!.url, text: `Reply. ${DISCLOSURE}` }] }),
      () => closing,
    ], {
      "which lead": [() => ({ kind: "text", text: "The Reddit one." })],
      "find more": [heldBy(held1, callTool("search_tavily", { query: "more", scope: "posts" })), () => closing],
    }));
    const { searchId, final } = await runSearch(environment, "https://chatty-dunlin.example");
    expect(final.status).toBe("done");
    await waitWorkEnded(environment, searchId);
    await environment.command("sendChatMessage", { searchId, text: "Remind me which lead is best?" });
    await waitWorkEnded(environment, searchId);
    // The conversation (launch, the question and its answer) is the run's; the delete is asked while the agent works.
    await environment.command("sendChatMessage", { searchId, text: "Please find more" });
    await waitFor("the chat turn to reach the model", () => environment.model.requests.some((request) => request.lastUserMessage === "Please find more"));
    expect(await environment.detail(searchId)).toMatchObject({ status: "done", working: true });
    expect(bindingOf(environment, searchId).status).toBe("ATTACHED");
    const held = await holdOf(searchId, "dunlin");
    await expectPresent(held);
    const { result } = await deleteAndWaitForFeed(searchId);
    expect(result).toEqual(DELETED);
    await expectGone(held);

    const tavilyBefore = environment.tavily.calls.length;
    held1.release();
    environment.model.setScript(completeRun());
    const sentinel = await runSearch(environment, "https://sentinel-knot.example");
    expect(sentinel.final.status).toBe("done");
    expect(environment.tavily.calls.filter((call) => call.body.query === "more"), "the deleted run's late search reached nothing").toEqual([]);
    expect(environment.tavily.calls.length).toBeGreaterThan(tavilyBefore);
    await expectGone(held);
  }, 420_000);

  it("API-80-06: when the node cannot remove the run's folder the delete is refused with its message and the search stays; deleting again after it recovers completes", async (context) => {
    // The precondition: this process (and so the node it starts) cannot write into a read-only folder.
    const probe = fs.mkdtempSync(path.join(environment.node.dataDir, "mode-probe-"));
    fs.chmodSync(probe, 0o555);
    let bypasses = false;
    try { fs.writeFileSync(path.join(probe, "x"), "x"); bypasses = true; } catch { /* expected */ }
    fs.chmodSync(probe, 0o755);
    fs.rmSync(probe, { recursive: true, force: true });
    if (bypasses) context.skip("this process ignores folder modes (root with CAP_DAC_OVERRIDE): run the file under setpriv without it");

    environment.model.setScript(completeRun());
    const { searchId, final } = await runSearch(environment, "https://refused-godwit.example");
    expect(final.status).toBe("done");
    await waitRunFreed(environment, searchId);
    const held = await holdOf(searchId, "godwit");
    await expectPresent(held);
    const countsBefore = appRowCounts(searchId, held.leadIds);
    const folders = runFolders(held.runId).map((folder) => path.join(environment.node.dataDir, folder));
    for (const folder of folders) fs.chmodSync(folder, 0o555);
    let refusal: { status: number; body: Json };
    try {
      refusal = await environment.node.command(environment.applicationId, "deleteSearch", { searchId });
    } finally {
      for (const folder of folders) if (fs.existsSync(folder)) fs.chmodSync(folder, 0o755);
    }
    console.log("API-80-06 refusal", JSON.stringify({ status: refusal.status, body: refusal.body }));
    // The refusal is the node's own: it names the run it could not remove (not just any error).
    expect(refusal.status).toBeGreaterThanOrEqual(400);
    expect(String(refusal.body?.detail ?? ""), "the refusal names the held run").toContain(held.runId);
    // The search stays as it was, with all its rows.
    expect(((await environment.query("listSearches")) as Json[]).map((search) => search.searchId)).toContain(searchId);
    expect(appRowCounts(searchId, held.leadIds)).toEqual(countsBefore);
    expect((await environment.detail(searchId)).status).toBe("done");
    // What the node holds of the run between the refusal and the retry (evidence; the requirement is about the search).
    console.log("API-80-06 between", JSON.stringify({ binding: bindingOf(environment, searchId), folders: runFolders(held.runId),
      listed: (await runsListed()).includes(held.runId), inActivity: (await activityRunIds()).includes(held.runId),
      platform: platformRows(held) }));

    // The node recovered (the folder is writable again): deleting again completes.
    expect(await environment.command("deleteSearch", { searchId })).toEqual(DELETED);
    await expectGone(held);
  }, 420_000);

  it("API-80-07: a working search's run shows its real status live, refuses commands, and shows the ended status afterwards", async () => {
    const held1 = gate();
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), heldBy(held1, callTool("search_tavily", { query: QUERY, scope: "posts" })), ...completeRunTail()]));
    const { searchId } = await environment.command("startSearch", { request: "https://live-sanderling.example" });
    await waitFor("the profile", async () => (await environment.detail(searchId)).profile);
    const { runId } = await holdOf(searchId, "sanderling");

    const resume = await environment.node.graphql(`query($runId: String!) { getAgentRunResumeConfig(runId: $runId) { isActive } }`, { runId });
    expect(resume.data?.getAgentRunResumeConfig?.isActive, JSON.stringify(resume)).toBe(true);
    const view = await openSocket(`/ws/agent/${encodeURIComponent(runId)}`);
    const status = await openSocket("/ws/run-status");
    status.send({ type: "SUBSCRIBE", payload: { runs: [{ kind: "agent", runId }] } });
    const viewStatuses = () => view.messages.filter((m) => m.type === "AGENT_STATUS").map((m) => m.payload.status as string);
    await waitFor("the run view's first status", () => viewStatuses().length > 0, 15_000);
    expect(viewStatuses()[0]).toBe("running");
    const snapshot = await waitFor("the Runs list status snapshot", () => status.messages.find((m) => m.type === "RUN_STATUS_SNAPSHOT"), 15_000);
    expect(snapshot.payload.runs[0]).toMatchObject({ runId, answer: "ok", status: "running" });

    // The run view is read-only: a message from it is refused and reaches no one.
    const modelRequests = environment.model.requests.length;
    view.send({ type: "SEND_MESSAGE", payload: { content: "Hello from the run view" } });
    const refusal = await waitFor("the refusal", () => view.messages.find((m) => m.type === "ERROR"), 15_000);
    expect(JSON.stringify(refusal.payload)).toContain("RUN_OWNED_BY_APPLICATION");
    await sleep(1_000);
    expect(environment.model.requests.length, "the model received nothing from the run view").toBe(modelRequests);

    // Live: the run's work after the release reaches the open view without reopening it.
    const releasedAt = Date.now();
    held1.release();
    await waitFor("the search to end", async () => (await environment.detail(searchId)).status !== "running", 120_000);
    await waitRunFreed(environment, searchId);
    await waitFor("the run view to show the end", () => viewStatuses().at(-1) !== "running" && view.messages.some((m) => m.at >= releasedAt && m.type === "AGENT_STATUS"), 30_000);
    const liveTypes = [...new Set(view.messages.filter((m) => m.at >= releasedAt).map((m) => m.type as string))];
    console.log("API-80-07 live frames", JSON.stringify({ liveTypes, statuses: viewStatuses(), runStatus: status.messages.map((m) => `${m.type}:${m.payload?.status ?? m.payload?.runs?.[0]?.status ?? ""}`) }));
    expect(liveTypes.length, "frames after the release").toBeGreaterThan(1);
    await waitFor("the Runs list status to leave running", () => {
      const last = [...status.messages].reverse().find((m) => m.type === "RUN_STATUS_CHANGED" || m.type === "RUN_STATE_CHANGED");
      return last && last.payload.status !== "running" ? last : null;
    }, 30_000);
    view.close();
    status.close();

    // A view opened after the end shows the ended status, as for any other run.
    const later = await openSocket(`/ws/agent/${encodeURIComponent(runId)}`);
    const first = await waitFor("the reopened view's status", () => later.messages.find((m) => m.type === "AGENT_STATUS"), 15_000);
    expect(["offline", "idle"]).toContain(first.payload.status);
    later.close();
  }, 420_000);
});

/** The steps of `completeRun` after the first posts search. */
function completeRunTail() {
  const leads = [{ url: POSTS.redditAsk!.url, platform: "reddit", title: POSTS.redditAsk!.title, quote: quoteOf(POSTS.redditAsk!, 5, 12), reason: "asks", score: 9, kind: "asking" }];
  return [
    () => callTool("submit_leads", { queriesRun: [QUERY], leads }),
    () => callTool("submit_drafts", { drafts: leads.map((lead) => ({ leadUrl: lead.url, text: `Reply. ${DISCLOSURE}` })) }),
    () => closing,
  ];
}
