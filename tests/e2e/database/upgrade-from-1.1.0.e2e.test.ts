/**
 * A search made by Lead Radar 1.1.0 on the AutoByteus of its time, then AutoByteus and Lead Radar upgraded, then the
 * user chats with that search (autobyteus-789 AC-011, UC-011, migration 002; API/E2E case API-09).
 *
 * Purpose: the upgrade as the founder makes it, on real data. A node built from the AutoByteus base of this ticket
 * (frontend contract 6) installs the 1.1.0 release file from "Install from a file" and runs a search to its end (its run
 * ends, as 1.1.0 ends every run). The node stops; this ticket's node starts on the same data folder, and the 1.2.0
 * release file replaces 1.1.0 ("Install from a file", replace). Then:
 *   - the 1.1.0 search reads as before, with its target as the request (migration 002), its leads in their order;
 *   - its conversation reads back, the 1.1.0 first message included;
 *   - a chat message reopens the 1.1.0 run: the model is sent the earlier conversation (the agent knows the target,
 *     profile and leads), the 1.2.0 instructions, and its `call_tool rank_leads` resolves and re-ranks the leads.
 * Only inference and Tavily are emulated (the scripted model and the Tavily stand-in of the other suites).
 *
 * Gate: RUN_LEAD_RADAR_E2E=1, AUTOBYTEUS_SERVER_DIR (this ticket's built server), AUTOBYTEUS_BASE_SERVER_DIR (the
 * built server of the ticket's base commit), LEAD_RADAR_110_RELEASE_FILE (the 1.1.0 release file, built from bbf2ced),
 * and the 1.2.0 release file (`npm run package:release`). A Codex login as for the other suites.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_POSTS, POSTS, quoteOf } from "../support/corpus.js";
import { PROFILE, SLOT_KEY, callTool, closing, e2eEnabled, findFiles, appRows, playSteps, repositoryRoot, sleep, waitFor, type Json } from "../support/harness.js";
import { startScriptedModel, scriptedModelIdentifier, type ModelRequest, type ScriptedModel } from "../support/scripted-model.js";
import { startStudioNode, type StudioNode } from "../support/studio-node.js";
import { answerFromCorpus, startTavilyStub, type TavilyStub } from "../support/tavily-stub.js";

const baseServerDir = process.env.AUTOBYTEUS_BASE_SERVER_DIR;
const serverDir = process.env.AUTOBYTEUS_SERVER_DIR;
const release110 = process.env.LEAD_RADAR_110_RELEASE_FILE;
const version = (JSON.parse(fs.readFileSync(path.join(repositoryRoot, "package.json"), "utf8")) as { version: string }).version;
const release120 = process.env.LEAD_RADAR_RELEASE_FILE ?? path.join(repositoryRoot, "release", `lead-radar-${version}.tar.gz`);
const enabled = e2eEnabled && Boolean(baseServerDir && serverDir && release110);
const DISCLOSURE = "disclosure: I'm Ryan and I work on Cal.com";
const KEY = `tvly-upgrade-${Date.now().toString(36)}`;
const QUERY = "scheduling tool double booking";

const textOfToolResult = (raw: string): string => {
  try {
    return ((JSON.parse(raw) as { content: Array<{ text: string }> }).content ?? []).map((part) => part.text).join("");
  } catch {
    return raw;
  }
};

describe.runIf(enabled)("A 1.1.0 search after the upgrade to 1.2.0 (autobyteus-789 AC-011)", () => {
  let workdir = "";
  let codexHome = "";
  let workspace = "";
  let dataDir = "";
  let model: ScriptedModel;
  let tavily: TavilyStub;
  let node: StudioNode;
  let applicationId = "";
  let searchId = "";
  const said: string[] = [];

  const start = async (dir: string): Promise<StudioNode> =>
    startStudioNode({ serverDir: dir, dataDir, codexHome, modelOrigin: model.origin, tavilyUrl: tavily.url });
  /** "Install from a file", as the Applications page sends it. */
  const installFile = async (file: string, replace: boolean): Promise<{ status: number; body: Json }> => {
    const reply = await fetch(`${node.baseUrl}/rest/application-package-files?fileName=${encodeURIComponent(path.basename(file))}&replace=${replace}`, {
      method: "POST",
      headers: { authorization: `Bearer ${node.credential}`, "content-type": "application/octet-stream" },
      body: fs.readFileSync(file),
    });
    const text = await reply.text();
    return { status: reply.status, body: text ? JSON.parse(text) : null };
  };
  const leadRadarId = async (): Promise<string> =>
    ((await node.graphql(`{ listApplications { id localApplicationId } }`)).data.listApplications as Json[]).find((app) => app.localApplicationId === "lead-radar")?.id as string;
  /** The slot on the scripted model (as the user chose a model on the setup page), and the Tavily key. */
  const configure = async (): Promise<void> => {
    await node.graphql(`mutation { reloadProviderModelCatalog(providerId: "LMSTUDIO", runtimeKind: "autobyteus") { llmModels { modelIdentifier } } }`);
    const slot = await node.rest("PUT", `/applications/${encodeURIComponent(applicationId)}/execution-resource-configurations/${SLOT_KEY}`, {
      executionResourceRef: { source: "bundle", kind: "AGENT", localId: "lead-radar" },
      launchOverride: { kind: "AGENT", runtimeKind: "autobyteus", llmModelIdentifier: scriptedModelIdentifier(model.origin), workspaceRootPath: workspace },
    });
    expect(slot.status, JSON.stringify(slot.body)).toBe(200);
  };
  const query = async (name: string, input: unknown = {}): Promise<Json> => {
    for (let attempt = 0; ; attempt += 1) {
      const reply = await node.query(applicationId, name, input);
      if (reply.status === 500 && /database is locked/.test(JSON.stringify(reply.body)) && attempt < 80) {
        await sleep(40);
        continue;
      }
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      return reply.body.result ?? reply.body;
    }
  };
  const command = async (name: string, input: unknown = {}): Promise<Json> => {
    const reply = await node.command(applicationId, name, input);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return reply.body.result ?? reply.body;
  };
  const binding = (): Json | undefined => {
    for (const database of findFiles(dataDir, (file) => file.endsWith("platform.sqlite"))) {
      const row = appRows(database, "select status, agent_run_id from __autobyteus_run_bindings where launch_request_id = ?", searchId)[0];
      if (row) return row;
    }
    return undefined;
  };

  beforeAll(async () => {
    workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lead-radar-upgrade-")));
    codexHome = path.join(workdir, "codex-home");
    fs.mkdirSync(codexHome);
    const auth = process.env.LEAD_RADAR_E2E_CODEX_AUTH ?? path.join(os.homedir(), ".codex", "auth.json");
    fs.symlinkSync(auth, path.join(codexHome, "auth.json"));
    workspace = path.join(workdir, "workspace");
    fs.mkdirSync(workspace);
    dataDir = path.join(workdir, "node-data");
    model = await startScriptedModel(() => ({ kind: "text", text: "No script is set." }));
    tavily = await startTavilyStub(ALL_POSTS);
    tavily.setBehavior(answerFromCorpus);
  }, 120_000);

  afterAll(async () => {
    if (node) {
      said.push(node.output());
      await node.stop().catch(() => undefined);
    }
    await model?.stop();
    await tavily?.stop();
    if (process.env.LEAD_RADAR_E2E_KEEP === "1") console.log(`Upgrade working folder kept: ${workdir}`);
    else if (workdir) fs.rmSync(workdir, { recursive: true, force: true });
  }, 120_000);

  it("API-09: install 1.1.0 and search on the base node; upgrade AutoByteus and Lead Radar; the old search reads as before and its chat reopens the run with its memory, the 1.2.0 instructions and rank_leads", async () => {
    // ---- The base node with Lead Radar 1.1.0 ----
    node = await start(baseServerDir!);
    const installed = await installFile(release110!, false);
    expect(installed.status, JSON.stringify(installed.body)).toBe(200);
    applicationId = await leadRadarId();
    expect(applicationId).toBeTruthy();
    await configure();
    expect((await node.rest("PUT", `/applications/${encodeURIComponent(applicationId)}/configuration`, { changes: [{ key: "tavilyApiKey", action: "SET_SECRET", secret: KEY }] })).status).toBe(200);
    const leads = [POSTS.redditAsk!, POSTS.redditPain!, POSTS.hnAsk!].map((post, index) => ({
      url: post.url, platform: post.url.includes("reddit") ? "reddit" : "hackernews", title: post.title, quote: quoteOf(post, 0, 10), reason: `Reason ${9 - index}`, score: 9 - index, kind: "asking",
    }));
    model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: QUERY, scope: "posts" }),
      () => callTool("submit_leads", { queriesRun: [QUERY], leads }),
      () => callTool("submit_drafts", { drafts: leads.map((lead, index) => ({ leadUrl: lead.url, text: `Reply ${index + 1}. ${DISCLOSURE}` })) }),
      () => closing,
    ]));
    ({ searchId } = await command("startSearch", { target: "cal.com" }));
    const old = await waitFor("the 1.1.0 search to end", async () => {
      const detail = await query("getSearch", { searchId });
      return detail.status !== "running" ? detail : null;
    }, 180_000);
    expect(old.status, JSON.stringify(old)).toBe("done");
    expect(old.target).toBe("cal.com");
    await waitFor("the 1.1.0 run to end", () => (binding()?.status === "TERMINATED" ? binding() : null), 60_000);
    const oldRunId = String(binding()!.agent_run_id);
    const firstRequest110 = model.requests.find((request) => request.launchMessage.startsWith("Find leads for this target: cal.com"));
    expect(firstRequest110, "the 1.1.0 launch message").toBeDefined();
    expect(firstRequest110!.systemPrompt, "1.1.0 has no chat instructions").not.toContain("**Another order**");
    const oldOrder = (old.leads as Json[]).map((lead) => lead.url);

    // ---- The upgrade: this ticket's node on the same data, then Lead Radar 1.2.0 over 1.1.0 ----
    said.push(node.output());
    await node.stop();
    node = await start(serverDir!);
    const listedBefore = ((await node.graphql(`{ listApplications { id localApplicationId } }`)).data?.listApplications ?? []) as Json[];
    console.log("API-09 applications listed by the new node before the 1.2.0 install:", JSON.stringify(listedBefore));
    const replaced = await installFile(release120, true);
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    expect(replaced.body.replaced).toBe(true);
    applicationId = await leadRadarId();
    await configure();
    expect((await query("getSettings")).tavilyKey, "the key survives the upgrade").toBe("set");

    // The old search as 1.2.0 reads it.
    const detail = await query("getSearch", { searchId });
    expect(detail).toMatchObject({ status: "done", request: "cal.com", working: false, failureKind: null });
    expect((detail.leads as Json[]).map((lead) => lead.url)).toEqual(oldOrder);
    expect(detail.leads[0].draft).toMatchObject({ decision: "pending" });
    expect(detail.conversation?.bindingId, "the old search has a conversation").toEqual(expect.any(String));
    const list = (await query("listSearches")) as Json[];
    expect(list.find((entry) => entry.searchId === searchId)).toMatchObject({ request: "cal.com", leadCount: 3, working: false });

    // Its conversation reads back, the 1.1.0 first message included.
    const route = `${await node.pagePath(applicationId)}/agent-conversations/${encodeURIComponent(detail.conversation.bindingId)}`;
    const page = await node.rest("GET", route);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body).toMatchObject({ ended: true, working: false });
    expect(page.body.entries[0]).toMatchObject({ kind: "USER_MESSAGE" });
    expect(page.body.entries[0].text).toMatch(/^Find leads for this target: cal\.com/);
    expect((page.body.entries as Json[]).filter((entry) => entry.kind === "TOOL_CALL").map((entry) => entry.toolName)).toEqual(["submit_profile", "search_tavily", "submit_leads", "submit_drafts"]);

    // The chat: "best fit first" reopens the 1.1.0 run; the agent re-ranks through call_tool rank_leads.
    const newOrder = [...oldOrder].reverse();
    let chatTurn: ModelRequest | undefined;
    model.setScript((request) => {
      if (request.lastUserMessage !== "Show the oldest first, please") return { kind: "text", text: "No script for this message." };
      chatTurn ??= request;
      const step = request.turnToolResults.length;
      if (step === 0) return callTool("rank_leads", { leadUrls: newOrder });
      return { kind: "text", text: `Done: ${textOfToolResult(request.turnToolResults.at(-1)!)}` };
    });
    expect(await command("sendChatMessage", { searchId, text: "Show the oldest first, please" })).toEqual({ accepted: true });
    const after = await waitFor("the chat work to end", async () => {
      const current = await query("getSearch", { searchId });
      return current.working === false && model.requests.some((request) => request.lastUserMessage === "Show the oldest first, please" && request.turnToolResults.length > 0) ? current : null;
    }, 180_000);
    expect(binding()!.agent_run_id, "the same run, reopened").toBe(oldRunId);
    expect(chatTurn, "the model was asked").toBeDefined();
    // The agent knows the search: the earlier conversation (target, profile, leads) is in its request.
    expect(chatTurn!.launchMessage).toMatch(/^Find leads for this target: cal\.com/);
    expect(chatTurn!.toolResults.length, "the 1.1.0 tool results are in its memory").toBeGreaterThanOrEqual(4);
    expect(chatTurn!.body).toContain(POSTS.redditAsk!.url);
    // It follows the 1.2.0 instructions.
    console.log("API-09 system prompt of the reopened run (first 300):", chatTurn!.systemPrompt.slice(0, 300));
    console.log("API-09 tools sent:", JSON.stringify(chatTurn!.toolNames));
    console.log("API-09 the reopened run's system prompt is the one 1.1.0 sent:", chatTurn!.systemPrompt === firstRequest110!.systemPrompt,
      "| holds 1.2.0's \"**Another order**\":", chatTurn!.systemPrompt.includes("**Another order**"));
    // DEC-017 / SR-008: a restored run takes the current system prompt.
    expect(chatTurn!.systemPrompt, "the 1.2.0 instructions").toContain("**Another order**");
    expect(chatTurn!.systemPrompt, "not the prompt 1.1.0 sent").not.toBe(firstRequest110!.systemPrompt);
    // rank_leads resolved through call_tool and re-ranked the leads.
    const last = model.requests.filter((request) => request.lastUserMessage === "Show the oldest first, please").at(-1)!;
    expect(textOfToolResult(last.turnToolResults[0]!)).toContain("3 leads put in your order.");
    expect((after.leads as Json[]).map((lead) => lead.url)).toEqual(newOrder);
    expect(after).toMatchObject({ status: "done", failureKind: null });
  }, 900_000);
});
