// NOT UPDATED FOR DESIGN SR-008 (Tavily required, no runtime mode, lead kind, read_web_page): this file still has the SR-006 shape and is rewritten by API/E2E (design Removal Plan). See implementation-handoff.md, IR-006.
// A live run of Lead Radar on a built AutoByteus node with a REAL model (not part of `npm test` or the gated suites: it needs a model).
//   node tests/e2e/live/live-run.mjs <extracted release folder> <LM Studio host, or http://127.0.0.1:9> <model id as the host lists it | codex-default> [target] [maxWaitSeconds]
// - A model id: the slot is moved to the node's native runtime with that model on the LM Studio host (as a user does on the setup page).
// - codex-default: the slot stays at the package default (Codex); the Codex login at ~/.codex/auth.json is linked into a throwaway CODEX_HOME.
// No Tavily key is set, so the search goes through the runtime's own web search. Needs AUTOBYTEUS_WORKTREE = the AutoByteus worktree
// (its test-support/live-e2e bootstrap starts the built node on its own port and data folder, never ~/.autobyteus or port 8000).
// Prints the search's stage and outcome until it ends. To see what the model is sent, point the host at tests/e2e/live/lm-proxy.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const WT = process.env.AUTOBYTEUS_WORKTREE;
if (!WT) throw new Error('Set AUTOBYTEUS_WORKTREE to the AutoByteus worktree (the folder holding test-support/live-e2e).');
const boot = await import(pathToFileURL(`${WT}/test-support/live-e2e/test-runtime-bootstrap.mjs`).href);
const { startBuiltTestServer, removeOwnedTestRuntime, testRuntimeRoot, createSanitizedTestEnvironment } = boot;
const [PKG, HOST, MODEL, TARGET = 'cal.com', WAIT = '420'] = process.argv.slice(2);
const runtimeRoot = path.join(testRuntimeRoot, `lead-radar-live-${process.pid}`);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-radar-live-home-'));
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-radar-live-ws-'));
const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-radar-live-codex-'));
fs.symlinkSync(path.join(os.homedir(), '.codex', 'auth.json'), path.join(codexHome, 'auth.json'));
const server = await startBuiltTestServer({ runtimeRoot, timeoutMs: 240000, environment: createSanitizedTestEnvironment({ HOME: home, OLLAMA_HOSTS: 'http://127.0.0.1:9', LMSTUDIO_HOSTS: HOST, CODEX_HOME: codexHome }) });
const base = server.serverUrl;
const gql = async (query, variables = {}) => (await fetch(`${base}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) })).json();
const rest = async (m, r, b) => { const x = await fetch(`${base}/rest${r}`, { method: m, headers: b === undefined ? {} : { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); const t = await x.text(); return { status: x.status, body: t ? JSON.parse(t) : null }; };
const stamp = () => new Date().toISOString();
try {
  console.log(stamp(), 'server up', base);
  const imp = await gql(`mutation($input: ImportApplicationPackageInput!) { importApplicationPackage(input: $input) { packageId applicationCount } }`, { input: { sourceKind: 'LOCAL_PATH', source: PKG } });
  console.log('import', JSON.stringify(imp).slice(0, 300));
  const apps = await gql(`{ listApplications { id localApplicationId } }`);
  const id = apps.data.listApplications.find((a) => a.localApplicationId === 'lead-radar')?.id;
  const useCodexDefault = MODEL === 'codex-default';
  const rel = useCodexDefault ? {} : await gql(`mutation { reloadProviderModelCatalog(providerId: "LMSTUDIO", runtimeKind: "autobyteus") { llmModels { modelIdentifier } } }`);
  const models = rel.data?.reloadProviderModelCatalog?.llmModels?.map((m) => m.modelIdentifier) ?? [];
  console.log('catalog models', JSON.stringify(models));
  const modelId = useCodexDefault ? undefined : (models.find((m) => m.startsWith(`${MODEL}:`)) ?? models.find((m) => m.includes(MODEL)));
  console.log('chosen model', modelId ?? '(the package default: Codex)');
  const put = useCodexDefault ? { status: 'skipped', body: null } : await rest('PUT', `/applications/${encodeURIComponent(id)}/execution-resource-configurations/leadFinder`, { executionResourceRef: { source: 'bundle', kind: 'AGENT', localId: 'lead-radar' }, launchOverride: { kind: 'AGENT', runtimeKind: 'autobyteus', llmModelIdentifier: modelId, workspaceRootPath: ws } });
  console.log('put slot', put.status, JSON.stringify(put.body).slice(0, 200));
  const cfg = await rest('GET', `/applications/${encodeURIComponent(id)}/configuration`);
  console.log('configuration state', JSON.stringify(cfg.body).slice(0, 700));
  const page = await rest('GET', `/applications/${encodeURIComponent(id)}/page`);
  const q = (name, input = {}) => rest('POST', `${page.body.pagePath}/backend/queries/${name}`, { input });
  const c = (name, input = {}) => rest('POST', `${page.body.pagePath}/backend/commands/${name}`, { input });
  const started = await c('startSearch', { target: TARGET });
  console.log(stamp(), 'startSearch', JSON.stringify(started).slice(0, 300));
  const sid = started.body?.result?.searchId;
  const t0 = Date.now(); let last = '';
  while ((Date.now() - t0) / 1000 < Number(WAIT)) {
    await new Promise((r) => setTimeout(r, 4000));
    const d = await q('getSearch', { searchId: sid }); const r = d.body?.result;
    const line = `${r?.status} stage=${r?.stage} kind=${r?.failureKind ?? '-'} leads=${r?.leads?.length ?? 0} companies=${r?.companies?.length ?? 0} drafts=${(r?.leads ?? []).filter((l) => l.draft).length}`;
    if (line !== last) { console.log(stamp(), line); last = line; }
    if (r && r.status !== 'running') { console.log('FINAL', JSON.stringify({ status: r.status, stage: r.stage, failureKind: r.failureKind, failureMessage: r.failureMessage, profile: r.profile ?? null, leads: r.leads?.length, companies: r.companies?.length, drafts: (r.leads ?? []).filter((l) => l.draft).length }, null, 1).slice(0, 2500));
    for (const lead of (r.leads ?? []).slice(0, 8)) console.log('lead', JSON.stringify({ score: lead.score, quoteCheck: lead.quoteCheck, url: lead.url, quote: String(lead.quote ?? '').slice(0, 90), draft: lead.draft ? String(lead.draft.text).slice(0, 140) : null }));
    for (const company of (r.companies ?? []).slice(0, 3)) console.log('company', JSON.stringify(company).slice(0, 200)); break; }
  }
  if (last.startsWith('running')) console.log(stamp(), 'TIMED OUT while still running');
} catch (e) { console.log('ERR', e); }
finally {
  await server.stop().catch((e) => console.log('stop', e.message));
  if (process.env.LIVE_RUN_SERVER_LOG) fs.writeFileSync(process.env.LIVE_RUN_SERVER_LOG, server.output());
  await removeOwnedTestRuntime(runtimeRoot); fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(codexHome, { recursive: true, force: true });
  console.log('cleaned');
}
