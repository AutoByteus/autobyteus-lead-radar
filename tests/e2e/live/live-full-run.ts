// A live FULL run of Lead Radar on a built AutoByteus node with a REAL model (not part of `npm test` or the gated suites: it
// needs a model, and for `real` a Tavily key assigned for testing). One script for both runtimes:
//   AUTOBYTEUS_SERVER_DIR=<built autobyteus-server-ts> LEAD_RADAR_RELEASE_FILE=<release tarball> \
//   npx vite-node tests/e2e/live/live-full-run.ts <LM Studio host URL | -> <model id as the host lists it | codex-default> [target] [maxWaitSeconds] [stub|vault-stub|real]
// - A model id: the slot moves to the node's native runtime with that model on the LM Studio host, as a user does on the setup page.
// - codex-default: the slot stays at the package default (Codex); the host is not used (pass `-`). The Codex login at
//   ~/.codex/auth.json (or LEAD_RADAR_E2E_CODEX_AUTH) is linked read-only into a throwaway CODEX_HOME.
// - stub (default): a synthetic Tavily key is stored in the vault and every Tavily call (`search` and `extract`) goes to a local
//   stand-in that answers from a fictional corpus. It proves the application, the runtime and the model; it does not prove Tavily.
// - vault-stub: same stand-in, but set AUTOBYTEUS_TEST_VAULT to a throwaway test sharing node holding a placeholder.
// - real: only with the founder's approval. Set AUTOBYTEUS_TEST_VAULT to the AutoByteus test sharing node that gives the
//   assigned test key. Calls reach api.tavily.com and cost about 20–30 credits per search.
// For both vault modes AUTOBYTEUS_TEST_VAULT is the sharing node's HTTPS address, never a key. The built server's
// autobyteus-ts takes the node's access key from the owner-only file ~/.autobyteus-test/vault-access-key and reads
// test.tavily.api-key, which goes only to the throwaway node's own vault. No key is read from the environment.
// Lead Radar needs the key for every search (design SR-008): without one the search is refused, which `API-16` covers.
// The node starts on its own port and data folder under a throwaway directory, never ~/.autobyteus or port 8000. Prompts of a
// live run are synthetic. To see what the model is sent, point the host at tests/e2e/live/lm-proxy.mjs.
// LIVE_RUN_CODEX_MODEL=<model>: with codex-default, the slot keeps Codex with that model instead of the package's.
// LIVE_RUN_INSPECT=1: after the search, print its conversation read, binding status and journal.
// LIVE_RUN_CHAT="<message>|<message>|…": after the search ends, each message is sent in the search's chat and waited for;
// the tools the agent called and its reply are read back from the conversation (autobyteus-789).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { format } from "node:util";
import { readTavilyTestKey } from "../support/test-vault-key.js";
import { startStudioNode } from "../support/studio-node.js";
import { startTavilyStub } from "../support/tavily-stub.js";
import { ALL_POSTS } from "../support/corpus.js";
import { appRows, findFiles } from "../support/harness.js";

const [HOST = "-", MODEL, TARGET = "cal.com", WAIT = "600", KEY_MODE = "stub"] = process.argv.slice(2);
if (!MODEL || (HOST === "-" && MODEL !== "codex-default") || !["stub", "vault-stub", "real"].includes(KEY_MODE)) {
  throw new Error("usage: live-full-run.ts <LM Studio host URL | -> <model id | codex-default> [target] [maxWaitSeconds] [stub|vault-stub|real]");
}
const serverDir = process.env.AUTOBYTEUS_SERVER_DIR;
if (!serverDir) throw new Error("Set AUTOBYTEUS_SERVER_DIR to a built autobyteus-server-ts folder.");
const release = process.env.LEAD_RADAR_RELEASE_FILE;
if (!release) throw new Error("Set LEAD_RADAR_RELEASE_FILE to the release tarball.");
const auth = process.env.LEAD_RADAR_E2E_CODEX_AUTH ?? path.join(os.homedir(), ".codex", "auth.json");
const key = KEY_MODE === "stub"
  ? `tvly-live-full-${Math.random().toString(36).slice(2)}-synthetic`
  : await readTavilyTestKey(serverDir);

const stamp = () => new Date().toISOString();
const workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lead-radar-livefull-")));
const codexHome = path.join(workdir, "codex-home");
fs.mkdirSync(codexHome);
fs.symlinkSync(auth, path.join(codexHome, "auth.json"));
const workspace = path.join(workdir, "workspace");
fs.mkdirSync(workspace);
const packageRoot = path.join(workdir, "release-extracted");
fs.mkdirSync(packageRoot);
execFileSync("tar", ["-xzf", release, "-C", packageRoot]);

const tavily = KEY_MODE === "real" ? null : await startTavilyStub(ALL_POSTS);
const node = await startStudioNode({
  serverDir, dataDir: path.join(workdir, "node-data"), codexHome,
  modelOrigin: HOST === "-" ? "http://127.0.0.1:9" : HOST,
  tavilyUrl: tavily ? tavily.url : null,
});
let redact = (text: string) => text;
const log = (...args: unknown[]) => console.log(redact(format(...args)));
try {
  log(stamp(), "node up", node.baseUrl, `runtime=${MODEL === "codex-default" ? "codex (package default)" : "native"} tavily=${KEY_MODE}`);
  const imported = await node.graphql(`mutation($input: ImportApplicationPackageInput!) { importApplicationPackage(input: $input) { packageId applicationCount } }`, { input: { sourceKind: "LOCAL_PATH", source: packageRoot } });
  log("import", JSON.stringify(imported).slice(0, 200));
  const apps = await node.graphql(`{ listApplications { id localApplicationId } }`);
  const id = (apps.data.listApplications as Array<{ id: string; localApplicationId: string }>).find((app) => app.localApplicationId === "lead-radar")!.id;
  if (MODEL !== "codex-default") {
    const catalog = await node.graphql(`mutation { reloadProviderModelCatalog(providerId: "LMSTUDIO", runtimeKind: "autobyteus") { llmModels { modelIdentifier } } }`);
    const models = (catalog.data.reloadProviderModelCatalog.llmModels as Array<{ modelIdentifier: string }>).map((entry) => entry.modelIdentifier);
    log("catalog models", JSON.stringify(models));
    const modelId = models.find((entry) => entry.startsWith(`${MODEL}:`)) ?? models.find((entry) => entry.includes(MODEL));
    if (!modelId) throw new Error(`Model ${MODEL} is not in the catalog.`);
    log("chosen model", modelId);
    const slot = await node.rest("PUT", `/applications/${encodeURIComponent(id)}/execution-resource-configurations/leadFinder`, {
      executionResourceRef: { source: "bundle", kind: "AGENT", localId: "lead-radar" },
      launchOverride: { kind: "AGENT", runtimeKind: "autobyteus", llmModelIdentifier: modelId, workspaceRootPath: workspace },
    });
    log("put slot", slot.status);
  } else if (process.env.LIVE_RUN_CODEX_MODEL) {
    // Codex with another model, as a user picks one on the setup page (a model Codex does not offer is refused before
    // any turn: startSearch answers 500).
    const slot = await node.rest("PUT", `/applications/${encodeURIComponent(id)}/execution-resource-configurations/leadFinder`, {
      executionResourceRef: { source: "bundle", kind: "AGENT", localId: "lead-radar" },
      launchOverride: { kind: "AGENT", runtimeKind: "codex_app_server", llmModelIdentifier: process.env.LIVE_RUN_CODEX_MODEL, workspaceRootPath: workspace },
    });
    log("chosen model (Codex)", process.env.LIVE_RUN_CODEX_MODEL, "put slot", slot.status, JSON.stringify(slot.body).slice(0, 300));
  } else {
    log("chosen model (the package default: Codex)");
  }
  const change = {
    key: "tavilyApiKey",
    action: "SET_SECRET",
    secret: typeof key === "string" ? key : key.revealToTrustedConsumer(),
  };
  redact = (text) => text.replaceAll(change.secret, "<key>");
  const set = await node.rest("PUT", `/applications/${encodeURIComponent(id)}/configuration`, { changes: [change] });
  log("set key", set.status);
  const started = await node.command(id, "startSearch", { request: TARGET });
  log(stamp(), "startSearch", started.status, JSON.stringify(started.body).slice(0, 300));
  const searchId = (started.body as { result?: { searchId?: string } })?.result?.searchId;
  const t0 = Date.now();
  let last = "";
  let final: Record<string, unknown> | null = null;
  while (searchId && (Date.now() - t0) / 1000 < Number(WAIT)) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const reply = await node.query(id, "getSearch", { searchId });
    if (reply.status !== 200) {
      log(stamp(), "getSearch", reply.status, JSON.stringify(reply.body).slice(0, 200));
      continue;
    }
    const r = (reply.body as { result: Record<string, any> }).result;
    const line = `${r.status} stage=${r.stage} kind=${r.failureKind ?? "-"} leads=${r.leads?.length ?? 0} companies=${r.companies?.length ?? 0} drafts=${(r.leads ?? []).filter((lead: any) => lead.draft).length}${tavily ? ` tavilyCalls=${tavily.calls.length}` : ""}`;
    if (line !== last) {
      log(stamp(), line);
      last = line;
    }
    if (r.status !== "running") {
      final = r;
      break;
    }
  }
  if (!final) log(stamp(), searchId ? "TIMED OUT while still running" : "NO SEARCH STARTED");
  else {
    const r = final as Record<string, any>;
    log("FINAL", JSON.stringify({ status: r.status, stage: r.stage, failureKind: r.failureKind, failureMessage: r.failureMessage, profile: r.profile ?? null, queriesRun: r.queriesRun, leads: r.leads?.length, companies: r.companies?.length, drafts: (r.leads ?? []).filter((lead: any) => lead.draft).length }, null, 1).slice(0, 3000));
    for (const lead of (r.leads ?? []).slice(0, 12)) log("lead", JSON.stringify({ score: lead.score, kind: lead.kind, quoteCheck: lead.quoteCheck, platform: lead.platform, url: lead.url, quote: String(lead.quote ?? "").slice(0, 90), draft: lead.draft ? String(lead.draft.text).slice(0, 140) : null }));
    for (const company of (r.companies ?? []).slice(0, 5)) log("company", JSON.stringify(company).slice(0, 220));
  }
  // LIVE_RUN_INSPECT=1: the search's conversation as the page reads it, its binding and the binding's journal (what the
  // application was told), e.g. for a failed turn on the real runtime.
  if (process.env.LIVE_RUN_INSPECT === "1" && searchId) {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const detail = ((await node.query(id, "getSearch", { searchId })).body as { result: Record<string, any> }).result;
    const bindingId = detail?.conversation?.bindingId;
    log("INSPECT search", JSON.stringify({ status: detail?.status, failureKind: detail?.failureKind, failureMessage: detail?.failureMessage, working: detail?.working, bindingId: bindingId ? "present" : null }));
    if (bindingId) {
      const read = await node.rest("GET", `${await node.pagePath(id)}/agent-conversations/${encodeURIComponent(bindingId)}`);
      log("INSPECT conversation", read.status, JSON.stringify({ ended: read.body?.ended, working: read.body?.working, entries: (read.body?.entries ?? []).map((entry: any) => JSON.stringify(entry).slice(0, 300)) }));
      for (const database of findFiles(path.join(workdir, "node-data"), (file) => file.endsWith("platform.sqlite"))) {
        if (appRows(database, "select name from sqlite_master where type = 'table' and name = '__autobyteus_execution_event_journal'").length === 0) continue;
        const events = appRows(database, "select family, payload_json from __autobyteus_execution_event_journal where binding_json like ? order by journal_sequence", `%${bindingId}%`);
        log("INSPECT journal", JSON.stringify(events.map((event) => { const payload = JSON.parse(String(event.payload_json)); return [event.family, payload.reason ?? payload.errorMessage ?? payload.message ?? null]; })).slice(0, 2000));
      }
    }
  }
  // The chat (autobyteus-789): messages the founder sends a finished search, each to the end of its work. What the agent
  // did is read back from the search's conversation (the tool calls of the turn and its last reply).
  const chat = (process.env.LIVE_RUN_CHAT ?? "").split("|").map((text) => text.trim()).filter(Boolean);
  if (final && searchId && chat.length > 0) {
    const r0 = final as Record<string, any>;
    const pagePath = await node.pagePath(id);
    // Entries already printed, by ID (an earlier page may not read: the newest page alone still gives each turn's own).
    const seen = new Set<string>();
    const readConversation = async (): Promise<Array<Record<string, any>>> => {
      const detail = (await node.query(id, "getSearch", { searchId })).body as { result: Record<string, any> };
      const bindingId = detail.result.conversation?.bindingId;
      if (!bindingId) return [];
      const entries: Array<Record<string, any>> = [];
      let before: string | null = null;
      for (let pages = 0; pages < 20; pages += 1) {
        const reply = await node.rest("GET", `${pagePath}/agent-conversations/${encodeURIComponent(bindingId)}${before ? `?before=${encodeURIComponent(before)}` : ""}`);
        if (reply.status !== 200) { log("conversation read", reply.status, JSON.stringify(reply.body).slice(0, 200)); break; }
        entries.unshift(...(reply.body.entries as Array<Record<string, any>>));
        before = reply.body.earlier;
        if (!before) break;
      }
      return entries;
    };
    for (const entry of await readConversation()) seen.add(String(entry.entryId));
    log("leads before the chat", JSON.stringify((r0.leads ?? []).map((lead: any) => ({ score: lead.score, postedAt: lead.postedAt ?? null, url: lead.url }))));
    for (const text of chat) {
      const sent = await node.command(id, "sendChatMessage", { searchId, text });
      log(stamp(), "CHAT >", text, "->", sent.status, JSON.stringify(sent.body).slice(0, 200));
      const t1 = Date.now();
      let after: Record<string, any> | null = null;
      await new Promise((resolve) => setTimeout(resolve, 3000));
      while ((Date.now() - t1) / 1000 < Number(WAIT)) {
        const reply = await node.query(id, "getSearch", { searchId });
        const r = (reply.body as { result: Record<string, any> }).result;
        if (r && r.working === false) { after = r; break; }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      if (!after) { log(stamp(), "CHAT TIMED OUT while working"); break; }
      const entries = await readConversation();
      const fresh = entries.filter((entry) => !seen.has(String(entry.entryId)));
      for (const entry of fresh) seen.add(String(entry.entryId));
      for (const entry of fresh) {
        if (entry.kind === "TOOL_CALL") log("  tool", entry.toolName, entry.outcome, JSON.stringify(entry.arguments ?? {}).slice(0, 300), entry.error ? `error=${String(entry.error).slice(0, 200)}` : "");
        if (entry.kind === "AGENT_TEXT") log("  reply", String(entry.text).slice(0, 400));
        if (entry.kind === "TURN_FAILURE") log("  TURN_FAILURE", entry.message);
      }
      log(stamp(), "after", JSON.stringify({ status: after.status, failureKind: after.failureKind, leads: (after.leads ?? []).map((lead: any) => ({ score: lead.score, postedAt: lead.postedAt ?? null, url: lead.url, draft: lead.draft ? { decision: lead.draft.decision, text: String(lead.draft.text).slice(0, 160) } : null })) }).slice(0, 4000));
    }
  }
  if (tavily) {
    log("tavily calls", tavily.calls.length, JSON.stringify(tavily.calls.map((c) => ({ path: c.path, authorizationIsKey: c.authorization === `Bearer ${change.secret}`, original: c.originalUrl, query: c.body.query ?? c.body.urls, depth: c.body.search_depth ?? c.body.extract_depth, max: c.body.max_results, domains: c.body.include_domains }))).slice(0, 3000));
  }
  const said = node.output() + node.captured.join("\n");
  log("the key found in node output or responses:", said.includes(change.secret));
} catch (error) {
  log("ERR", error);
} finally {
  if (process.env.LIVE_RUN_SERVER_LOG) fs.writeFileSync(process.env.LIVE_RUN_SERVER_LOG, redact(node.output()));
  await node.stop().catch((error) => log("stop", (error as Error).message));
  await tavily?.stop();
  fs.rmSync(workdir, { recursive: true, force: true });
  log("cleaned");
}
