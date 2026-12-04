// NOT UPDATED FOR DESIGN SR-008 (Tavily required, no runtime mode, lead kind, read_web_page): this file still has the SR-006 shape and is rewritten by API/E2E (design Removal Plan). See implementation-handoff.md, IR-006.
// A live FULL run of Lead Radar on a built AutoByteus node with a REAL model on the native runtime (not part of `npm test` or the
// gated suites: it needs a model). It differs from live-run.mjs in that a synthetic Tavily key is stored in the vault and the one
// call to Tavily goes to the local stand-in (the fictional corpus), so a search can run to leads and drafts without a real key.
//   AUTOBYTEUS_SERVER_DIR=<built autobyteus-server-ts> LEAD_RADAR_RELEASE_FILE=<release tarball> \
//   npx vite-node tests/e2e/live/live-full-run.ts <LM Studio host URL> <model id as the host lists it> [target] [maxWaitSeconds] [key|nokey]
// - key (default): synthetic key in the vault, so the application takes the Tavily path (searchMode "tavily").
// - nokey: no key, the application asks the agent's own web search (AC-008 a); the native runtime has none unless a provider is set.
// The node starts on its own port and data folder under a throwaway directory, never ~/.autobyteus or port 8000. A Codex login at
// ~/.codex/auth.json (or LEAD_RADAR_E2E_CODEX_AUTH) is linked read-only, because the package's default runtime is Codex and the
// platform only keeps an application whose default runtime is runnable. Prompts of a live run are synthetic.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { startStudioNode } from "../support/studio-node.js";
import { startTavilyStub } from "../support/tavily-stub.js";
import { ALL_POSTS } from "../support/corpus.js";

const [HOST, MODEL, TARGET = "cal.com", WAIT = "600", KEY_MODE = "key"] = process.argv.slice(2);
if (!HOST || !MODEL) throw new Error("usage: live-full-run.ts <LM Studio host URL> <model id> [target] [maxWaitSeconds] [key|nokey]");
const serverDir = process.env.AUTOBYTEUS_SERVER_DIR;
if (!serverDir) throw new Error("Set AUTOBYTEUS_SERVER_DIR to a built autobyteus-server-ts folder.");
const release = process.env.LEAD_RADAR_RELEASE_FILE;
if (!release) throw new Error("Set LEAD_RADAR_RELEASE_FILE to the release tarball.");
const auth = process.env.LEAD_RADAR_E2E_CODEX_AUTH ?? path.join(os.homedir(), ".codex", "auth.json");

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

const tavily = await startTavilyStub(ALL_POSTS);
const node = await startStudioNode({ serverDir, dataDir: path.join(workdir, "node-data"), codexHome, modelOrigin: HOST, tavilyUrl: tavily.url });
const syntheticKey = `tvly-live-full-${Math.random().toString(36).slice(2)}-synthetic`;
try {
  console.log(stamp(), "node up", node.baseUrl);
  const imported = await node.graphql(`mutation($input: ImportApplicationPackageInput!) { importApplicationPackage(input: $input) { packageId applicationCount } }`, { input: { sourceKind: "LOCAL_PATH", source: packageRoot } });
  console.log("import", JSON.stringify(imported).slice(0, 200));
  const apps = await node.graphql(`{ listApplications { id localApplicationId } }`);
  const id = (apps.data.listApplications as Array<{ id: string; localApplicationId: string }>).find((app) => app.localApplicationId === "lead-radar")!.id;
  const catalog = await node.graphql(`mutation { reloadProviderModelCatalog(providerId: "LMSTUDIO", runtimeKind: "autobyteus") { llmModels { modelIdentifier } } }`);
  const models = (catalog.data.reloadProviderModelCatalog.llmModels as Array<{ modelIdentifier: string }>).map((entry) => entry.modelIdentifier);
  console.log("catalog models", JSON.stringify(models));
  const modelId = models.find((entry) => entry.startsWith(`${MODEL}:`)) ?? models.find((entry) => entry.includes(MODEL));
  if (!modelId) throw new Error(`Model ${MODEL} is not in the catalog.`);
  console.log("chosen model", modelId);
  const slot = await node.rest("PUT", `/applications/${encodeURIComponent(id)}/execution-resource-configurations/leadFinder`, {
    executionResourceRef: { source: "bundle", kind: "AGENT", localId: "lead-radar" },
    launchOverride: { kind: "AGENT", runtimeKind: "autobyteus", llmModelIdentifier: modelId, workspaceRootPath: workspace },
  });
  console.log("put slot", slot.status);
  if (KEY_MODE === "key") {
    const set = await node.rest("PUT", `/applications/${encodeURIComponent(id)}/configuration`, { changes: [{ key: "tavilyApiKey", action: "SET_SECRET", secret: syntheticKey }] });
    console.log("set key", set.status);
  }
  const started = await node.command(id, "startSearch", { target: TARGET });
  console.log(stamp(), "startSearch", JSON.stringify(started.body).slice(0, 300));
  const searchId = (started.body as { result?: { searchId?: string } })?.result?.searchId;
  const t0 = Date.now();
  let last = "";
  let final: Record<string, unknown> | null = null;
  while ((Date.now() - t0) / 1000 < Number(WAIT)) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const reply = await node.query(id, "getSearch", { searchId });
    if (reply.status !== 200) {
      console.log(stamp(), "getSearch", reply.status, JSON.stringify(reply.body).slice(0, 200));
      continue;
    }
    const r = (reply.body as { result: Record<string, any> }).result;
    const line = `${r.status} stage=${r.stage} kind=${r.failureKind ?? "-"} leads=${r.leads?.length ?? 0} companies=${r.companies?.length ?? 0} drafts=${(r.leads ?? []).filter((lead: any) => lead.draft).length} tavilyCalls=${tavily.calls.length}`;
    if (line !== last) {
      console.log(stamp(), line);
      last = line;
    }
    if (r.status !== "running") {
      final = r;
      break;
    }
  }
  if (!final) console.log(stamp(), "TIMED OUT while still running");
  else {
    const r = final as Record<string, any>;
    console.log("FINAL", JSON.stringify({ status: r.status, stage: r.stage, failureKind: r.failureKind, failureMessage: r.failureMessage, profile: r.profile ?? null, leads: r.leads?.length, companies: r.companies?.length, drafts: (r.leads ?? []).filter((lead: any) => lead.draft).length }, null, 1).slice(0, 2500));
    for (const lead of (r.leads ?? []).slice(0, 8)) console.log("lead", JSON.stringify({ score: lead.score, quoteCheck: lead.quoteCheck, url: lead.url, quote: String(lead.quote ?? "").slice(0, 90), draft: lead.draft ? String(lead.draft.text).slice(0, 140) : null }));
    for (const company of (r.companies ?? []).slice(0, 3)) console.log("company", JSON.stringify(company).slice(0, 200));
  }
  console.log("tavily calls", tavily.calls.length, JSON.stringify(tavily.calls.map((c) => ({ authorizationIsKey: c.authorization === `Bearer ${syntheticKey}`, original: c.originalUrl, query: c.body.query, domains: c.body.include_domains }))).slice(0, 1200));
  const said = node.output() + node.captured.join("\n");
  console.log("synthetic key found in node output or responses:", said.includes(syntheticKey));
} catch (error) {
  console.log("ERR", error);
} finally {
  if (process.env.LIVE_RUN_SERVER_LOG) fs.writeFileSync(process.env.LIVE_RUN_SERVER_LOG, node.output().split(syntheticKey).join("<key>"));
  await node.stop().catch((error) => console.log("stop", (error as Error).message));
  await tavily.stop();
  fs.rmSync(workdir, { recursive: true, force: true });
  console.log("cleaned");
}
