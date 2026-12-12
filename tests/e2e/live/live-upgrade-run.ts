// A live upgrade of Lead Radar on the Codex runtime with the REAL model (autobyteus-789 AC-011 on Codex; not part of
// `npm test` or the gated suites: it needs a Codex login and spends its usage).
//   AUTOBYTEUS_BASE_SERVER_DIR=<built server of the ticket's base> AUTOBYTEUS_SERVER_DIR=<this ticket's built server> \
//   LEAD_RADAR_110_RELEASE_FILE=<the published 1.1.0 release file> LEAD_RADAR_RELEASE_FILE=<the 1.2.0 release file> \
//   npx vite-node tests/e2e/live/live-upgrade-run.ts [maxWaitSeconds]
// The founder's path: the base node installs 1.1.0 from a file and runs a search on the package default (Codex), which
// ends its run. The node stops; this ticket's node starts on the same data folder and 1.2.0 replaces 1.1.0 from a file.
// Then the founder chats with the 1.1.0 search: another order, then a question about the agent's own instructions,
// answered without tools. The restored Codex thread must work under the 1.2.0 instructions (DEC-017: a restored run
// takes the current system prompt; Codex resumes its thread with them as its base instructions). Printed:
//   - the search before and after the upgrade, the tools each chat message made the agent call, its replies;
//   - in the throwaway CODEX_HOME, each session file with how often it holds 1.2.0's "Another order" (the instructions
//     Codex was given), and whether the run kept one thread.
// Tavily is the local stand-in (DEC-015: no Tavily key for testing). The Codex login at ~/.codex/auth.json (or
// LEAD_RADAR_E2E_CODEX_AUTH) is linked read-only into a throwaway CODEX_HOME; the nodes use their own port and data
// folder, never ~/.autobyteus or port 8000.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startStudioNode, type StudioNode } from "../support/studio-node.js";
import { startTavilyStub } from "../support/tavily-stub.js";
import { ALL_POSTS } from "../support/corpus.js";
import { appRows, findFiles } from "../support/harness.js";

type Json = Record<string, any>;
const [WAIT = "900"] = process.argv.slice(2);
const baseServerDir = process.env.AUTOBYTEUS_BASE_SERVER_DIR;
const serverDir = process.env.AUTOBYTEUS_SERVER_DIR;
const release110 = process.env.LEAD_RADAR_110_RELEASE_FILE;
const release120 = process.env.LEAD_RADAR_RELEASE_FILE;
if (!baseServerDir || !serverDir || !release110 || !release120) {
  throw new Error("Set AUTOBYTEUS_BASE_SERVER_DIR, AUTOBYTEUS_SERVER_DIR, LEAD_RADAR_110_RELEASE_FILE and LEAD_RADAR_RELEASE_FILE.");
}
const CHAT_ORDER = process.env.LIVE_UPGRADE_ORDER ?? "Put the oldest posts first, undated ones last.";
const CHAT_ASK = process.env.LIVE_UPGRADE_ASK
  ?? "Without calling any tool: do your instructions have a section called \"Another order\"? Answer yes or no, and if yes quote its first sentence exactly.";
const auth = process.env.LEAD_RADAR_E2E_CODEX_AUTH ?? path.join(os.homedir(), ".codex", "auth.json");
const stamp = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lead-radar-liveupgrade-")));
const codexHome = path.join(workdir, "codex-home");
fs.mkdirSync(codexHome);
fs.symlinkSync(auth, path.join(codexHome, "auth.json"));
const workspace = path.join(workdir, "workspace");
fs.mkdirSync(workspace);
const dataDir = path.join(workdir, "node-data");
const key = `tvly-live-upgrade-${Math.random().toString(36).slice(2)}-synthetic`;
const tavily = await startTavilyStub(ALL_POSTS);
let node: StudioNode | null = null;
let said = "";

const start = (dir: string) => startStudioNode({ serverDir: dir, dataDir, codexHome, modelOrigin: "http://127.0.0.1:9", tavilyUrl: tavily.url });
const installFile = async (file: string, replace: boolean) => {
  const reply = await fetch(`${node!.baseUrl}/rest/application-package-files?fileName=${encodeURIComponent(path.basename(file))}&replace=${replace}`, {
    method: "POST", headers: { authorization: `Bearer ${node!.credential}`, "content-type": "application/octet-stream" }, body: fs.readFileSync(file),
  });
  const text = await reply.text();
  return { status: reply.status, body: text ? JSON.parse(text) : null };
};
const leadRadarId = async (): Promise<string> =>
  ((await node!.graphql(`{ listApplications { id localApplicationId } }`)).data.listApplications as Json[]).find((app) => app.localApplicationId === "lead-radar")!.id as string;
const query = async (id: string, name: string, input: unknown = {}): Promise<Json> => {
  for (let attempt = 0; ; attempt += 1) {
    const reply = await node!.query(id, name, input);
    if (reply.status === 500 && /database is locked/.test(JSON.stringify(reply.body)) && attempt < 80) { await sleep(40); continue; }
    if (reply.status !== 200) throw new Error(`${name} answered ${reply.status}: ${JSON.stringify(reply.body).slice(0, 400)}`);
    return (reply.body as Json).result;
  }
};
const bindingRow = (searchId: string): Json | undefined => {
  for (const database of findFiles(dataDir, (file) => file.endsWith("platform.sqlite"))) {
    const tables = appRows(database, "select name from sqlite_master where type = 'table' and name = '__autobyteus_run_bindings'");
    if (tables.length === 0) continue;
    const row = appRows(database, "select status, agent_run_id from __autobyteus_run_bindings where launch_request_id = ?", searchId)[0];
    if (row) return row;
  }
  return undefined;
};
const leadsOf = (detail: Json) => (detail.leads ?? []).map((lead: Json) => ({ score: lead.score, postedAt: lead.postedAt ?? null, url: lead.url }));
const sessions = () => findFiles(path.join(codexHome, "sessions"), (file) => file.endsWith(".jsonl")).map((file) => {
  const text = fs.readFileSync(file, "utf8");
  const meta = text.split("\n").filter(Boolean).map((line) => { try { return JSON.parse(line) as Json; } catch { return null; } }).find((line) => line?.type === "session_meta");
  return { file: path.relative(codexHome, file), threadId: meta?.payload?.id ?? null, lines: text.split("\n").filter(Boolean).length, anotherOrder: text.split("Another order").length - 1, oneOneZeroOpening: text.split("Find leads for this target: cal.com").length - 1 };
});

try {
  // ---- The base node with Lead Radar 1.1.0, a search on the package default (Codex) ----
  node = await start(baseServerDir);
  console.log(stamp(), "base node up", node.baseUrl);
  const installed = await installFile(release110, false);
  console.log("install 1.1.0", installed.status);
  let id = await leadRadarId();
  console.log("set key", (await node.rest("PUT", `/applications/${encodeURIComponent(id)}/configuration`, { changes: [{ key: "tavilyApiKey", action: "SET_SECRET", secret: key }] })).status);
  const started = await node.command(id, "startSearch", { target: "cal.com" });
  const searchId = (started.body as Json)?.result?.searchId as string;
  console.log(stamp(), "1.1.0 startSearch", started.status, searchId ? "searchId present" : JSON.stringify(started.body).slice(0, 300));
  let old: Json | null = null;
  for (const t0 = Date.now(); (Date.now() - t0) / 1000 < Number(WAIT); await sleep(5000)) {
    const detail = await query(id, "getSearch", { searchId });
    if (detail.status !== "running") { old = detail; break; }
  }
  if (!old) throw new Error("the 1.1.0 search did not end");
  console.log(stamp(), "1.1.0 search", JSON.stringify({ status: old.status, failureKind: old.failureKind ?? null, target: old.target, leads: leadsOf(old) }));
  for (const t0 = Date.now(); bindingRow(searchId)?.status !== "TERMINATED" && Date.now() - t0 < 120_000; await sleep(1000));
  const oldRun = bindingRow(searchId);
  console.log("1.1.0 run", oldRun?.status);
  console.log("Codex sessions after 1.1.0", JSON.stringify(sessions()));

  // ---- The upgrade: this ticket's node on the same data, then 1.2.0 over 1.1.0 ----
  said += node.output();
  await node.stop();
  node = await start(serverDir);
  console.log(stamp(), "this ticket's node up", node.baseUrl);
  const replaced = await installFile(release120, true);
  console.log("install 1.2.0 (replace)", replaced.status, JSON.stringify({ replaced: replaced.body?.replaced }));
  id = await leadRadarId();
  console.log("the key after the upgrade", (await query(id, "getSettings")).tavilyKey);
  const detail = await query(id, "getSearch", { searchId });
  console.log("the 1.1.0 search on 1.2.0", JSON.stringify({ status: detail.status, request: detail.request, working: detail.working, conversation: detail.conversation?.bindingId ? "present" : null, leads: leadsOf(detail) }));
  const pagePath = await node.pagePath(id);
  const route = `${pagePath}/agent-conversations/${encodeURIComponent(detail.conversation.bindingId)}`;
  const seen = new Set<string>();
  const readAll = async (): Promise<Json[]> => {
    const entries: Json[] = [];
    let before: string | null = null;
    for (let pages = 0; pages < 20; pages += 1) {
      const reply = await node!.rest("GET", `${route}${before ? `?before=${encodeURIComponent(before)}` : ""}`);
      if (reply.status !== 200) { console.log("conversation read", reply.status, JSON.stringify(reply.body).slice(0, 200)); break; }
      entries.unshift(...(reply.body.entries as Json[]));
      before = reply.body.earlier;
      if (!before) break;
    }
    return entries;
  };
  const first = await readAll();
  for (const entry of first) seen.add(String(entry.entryId));
  console.log("conversation read back", JSON.stringify({ entries: first.length, firstKind: first[0]?.kind, firstText: String(first[0]?.text ?? "").slice(0, 60), tools: first.filter((entry) => entry.kind === "TOOL_CALL").map((entry) => entry.toolName) }));

  // ---- The chat with the 1.1.0 search ----
  for (const text of [CHAT_ORDER, CHAT_ASK]) {
    const sent = await node.command(id, "sendChatMessage", { searchId, text });
    console.log(stamp(), "CHAT >", text, "->", sent.status, JSON.stringify(sent.body).slice(0, 200));
    let after: Json | null = null;
    await sleep(3000);
    for (const t0 = Date.now(); (Date.now() - t0) / 1000 < Number(WAIT); await sleep(3000)) {
      const current = await query(id, "getSearch", { searchId });
      if (current.working === false) { after = current; break; }
    }
    if (!after) { console.log(stamp(), "CHAT TIMED OUT while working"); break; }
    const fresh = (await readAll()).filter((entry) => !seen.has(String(entry.entryId)));
    for (const entry of fresh) {
      seen.add(String(entry.entryId));
      if (entry.kind === "TOOL_CALL") console.log("  tool", entry.toolName, entry.outcome, JSON.stringify(entry.arguments ?? {}).slice(0, 400), entry.error ? `error=${String(entry.error).slice(0, 200)}` : "");
      if (entry.kind === "AGENT_TEXT") console.log("  reply", String(entry.text).slice(0, 600));
      if (entry.kind === "TURN_FAILURE") console.log("  TURN_FAILURE", entry.message);
    }
    console.log(stamp(), "after", JSON.stringify({ status: after.status, failureKind: after.failureKind ?? null, leads: leadsOf(after) }));
  }
  const newRun = bindingRow(searchId);
  console.log("the same run reopened:", newRun?.agent_run_id === oldRun?.agent_run_id, "status", newRun?.status);
  console.log("Codex sessions after the chat", JSON.stringify(sessions()));
  console.log("tavily calls", tavily.calls.length);
  said += node.output();
  console.log("the key found in node output:", said.includes(key));
} catch (error) {
  console.log("ERR", error);
} finally {
  if (process.env.LIVE_RUN_SERVER_LOG && node) fs.writeFileSync(process.env.LIVE_RUN_SERVER_LOG, (said + node.output()).split(key).join("<key>"));
  await node?.stop().catch((error) => console.log("stop", (error as Error).message));
  await tavily.stop();
  if (process.env.LEAD_RADAR_E2E_KEEP === "1") console.log("kept", workdir);
  else fs.rmSync(workdir, { recursive: true, force: true });
  console.log("cleaned");
}
