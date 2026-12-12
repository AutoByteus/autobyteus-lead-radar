// What the end-to-end cases share: the environment gate, the node with the application imported, helpers that drive
// a search to its end, the scripted steps a model takes, and the byte search for a secret.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { startScriptedModel, scriptedModelIdentifier, type ModelReply, type ModelRequest, type ModelScript, type ScriptedModel } from "./scripted-model.js";
import { startStudioNode, type Reply, type StudioNode } from "./studio-node.js";
import { ALL_POSTS } from "./corpus.js";
import { startTavilyStub, type TavilyStub } from "./tavily-stub.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

const here = path.dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = path.resolve(here, "../../..");

/** The suite runs only when asked: it starts a real AutoByteus node and needs a built server and a Codex login. */
export const e2eEnabled = process.env.RUN_LEAD_RADAR_E2E === "1";

export const SLOT_KEY = "leadFinder";
export const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

export const waitFor = async <T>(label: string, probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 60_000, everyMs = 150): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for: ${label}`);
    await sleep(everyMs);
  }
};

/** A synthetic Tavily key in the real `tvly-` format, made when the suite runs, so no key-like value is in a file. */
export const makeSyntheticKey = (): string => `tvly-${["dev", "e2e"].join("-")}-${randomBytes(12).toString("hex")}`;

export const ok = (reply: Reply): Json => {
  if (reply.status !== 200) throw new Error(`Expected 200, got ${reply.status}: ${JSON.stringify(reply.body).slice(0, 400)}`);
  return reply.body.result ?? reply.body;
};

export type Environment = {
  node: StudioNode;
  model: ScriptedModel;
  tavily: TavilyStub;
  applicationId: string;
  workspace: string;
  packageRoot: string;
  /** Everything the run created that a secret could land in. */
  roots: () => string[];
  cleanup: () => Promise<void>;
  restartNode: (how: "graceful" | "kill") => Promise<void>;
  query: (name: string, input?: unknown) => Promise<Json>;
  command: (name: string, input?: unknown) => Promise<Json>;
  configure: (changes: unknown[]) => Promise<Reply>;
  detail: (searchId: string) => Promise<Json>;
  /** How many reads the node itself refused with "database is locked" (its storage check does not wait for a writer). */
  nodeLockedReads: () => number;
  appDatabasePath: () => string;
  /** What the node printed and answered, across restarts. */
  everythingSaid: () => string[];
};

/** The package to import: the extracted release file when it exists (what a user installs), else the built package. */
const resolvePackage = (workdir: string): string => {
  const version = (JSON.parse(fs.readFileSync(path.join(repositoryRoot, "package.json"), "utf8")) as { version: string }).version;
  const release = process.env.LEAD_RADAR_RELEASE_FILE ?? path.join(repositoryRoot, "release", `lead-radar-${version}.tar.gz`);
  if (fs.existsSync(release)) {
    const target = path.join(workdir, "release-extracted");
    fs.mkdirSync(target);
    execFileSync("tar", ["-xzf", release, "-C", target]);
    return target;
  }
  return path.join(repositoryRoot, "dist", "importable-package");
};

export const startEnvironment = async (options: { allowedOrigin?: string } = {}): Promise<Environment> => {
  const serverDir = process.env.AUTOBYTEUS_SERVER_DIR;
  if (!serverDir) throw new Error("Set AUTOBYTEUS_SERVER_DIR to a built autobyteus-server-ts folder.");
  const auth = process.env.LEAD_RADAR_E2E_CODEX_AUTH ?? path.join(os.homedir(), ".codex", "auth.json");
  if (!fs.existsSync(auth)) throw new Error(`The package's default runtime is Codex, so the node needs a Codex login: ${auth} is missing (LEAD_RADAR_E2E_CODEX_AUTH).`);

  const workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lead-radar-e2e-")));
  const codexHome = path.join(workdir, "codex-home");
  fs.mkdirSync(codexHome);
  fs.symlinkSync(auth, path.join(codexHome, "auth.json"));
  const workspace = path.join(workdir, "workspace");
  fs.mkdirSync(workspace);
  const packageRoot = resolvePackage(workdir);

  const model = await startScriptedModel(() => ({ kind: "text", text: "No script is set." }));
  const tavily = await startTavilyStub(ALL_POSTS);
  const dataDir = path.join(workdir, "node-data");
  const nodeOptions = { serverDir, dataDir, codexHome, modelOrigin: model.origin, tavilyUrl: tavily.url, allowedOrigin: options.allowedOrigin };
  let node = await startStudioNode(nodeOptions);

  const imported = await node.graphql(`mutation($input: ImportApplicationPackageInput!) { importApplicationPackage(input: $input) { packageId applicationCount } }`, {
    input: { sourceKind: "LOCAL_PATH", source: packageRoot },
  });
  if (imported.errors?.length) throw new Error(`Import failed: ${JSON.stringify(imported.errors)}`);
  const apps = await node.graphql(`{ listApplications { id localApplicationId } }`);
  const applicationId = (apps.data.listApplications as Json[]).find((app) => app.localApplicationId === "lead-radar")?.id as string;
  if (!applicationId) throw new Error("Lead Radar was not listed after the import.");

  // Choose the scripted model on the slot, as a user does on the setup page.
  const catalog = await node.graphql(`mutation { reloadProviderModelCatalog(providerId: "LMSTUDIO", runtimeKind: "autobyteus") { llmModels { modelIdentifier } } }`);
  const modelIdentifier = scriptedModelIdentifier(model.origin);
  if (!(catalog.data?.reloadProviderModelCatalog?.llmModels as Json[] | undefined)?.some((entry) => entry.modelIdentifier === modelIdentifier)) {
    throw new Error(`The scripted model ${modelIdentifier} is not in the catalog: ${JSON.stringify(catalog)}`);
  }
  const slot = await node.rest("PUT", `/applications/${encodeURIComponent(applicationId)}/execution-resource-configurations/${SLOT_KEY}`, {
    executionResourceRef: { source: "bundle", kind: "AGENT", localId: "lead-radar" },
    launchOverride: { kind: "AGENT", runtimeKind: "autobyteus", llmModelIdentifier: modelIdentifier, workspaceRootPath: workspace },
  });
  if (slot.status !== 200) throw new Error(`The slot could not be set: ${slot.status} ${JSON.stringify(slot.body)}`);

  const said: string[] = [];
  let nodeLockedReads = 0;
  const environment: Environment = {
    get node() {
      return node;
    },
    model,
    tavily,
    applicationId,
    workspace,
    packageRoot,
    roots: () => [workdir],
    cleanup: async () => {
      await node.stop().catch(() => undefined);
      await model.stop();
      await tavily.stop();
      if (process.env.LEAD_RADAR_E2E_KEEP === "1") console.log(`E2E working folder kept: ${workdir}`);
      else fs.rmSync(workdir, { recursive: true, force: true });
    },
    restartNode: async (how) => {
      if (how === "graceful") await node.stop();
      else await node.kill();
      said.push(node.output(), ...node.captured);
      node = await startStudioNode(nodeOptions);
      // A restarted node reads the model catalog again before it can run the slot's model.
      await node.graphql(`mutation { reloadProviderModelCatalog(providerId: "LMSTUDIO", runtimeKind: "autobyteus") { llmModels { modelIdentifier } } }`);
    },
    everythingSaid: () => [...said, node.output(), ...node.captured],
    // The node checks the application's database before it answers any backend call, and that check does not wait for
    // a writer: a read that meets a commit gets HTTP 500 "database is locked" from the node itself (follow-up FU-005).
    // A reader of this suite asks again, counts it, and still fails on any other error.
    query: async (name, input = {}) => {
      for (let attempt = 0; ; attempt += 1) {
        const reply = await node.query(applicationId, name, input);
        if (reply.status === 500 && /database is locked/.test(JSON.stringify(reply.body)) && attempt < 80) {
          nodeLockedReads += 1;
          await sleep(40);
          continue;
        }
        return ok(reply);
      }
    },
    command: async (name, input = {}) => ok(await node.command(applicationId, name, input)),
    configure: (changes) => node.rest("PUT", `/applications/${encodeURIComponent(applicationId)}/configuration`, { changes }),
    nodeLockedReads: () => nodeLockedReads,
    detail: (searchId) => environment.query("getSearch", { searchId }),
    appDatabasePath: () => {
      const found = findFiles(dataDir, (file) => file.endsWith("app.sqlite"));
      if (found.length !== 1) throw new Error(`Expected one app.sqlite, found ${found.length}.`);
      return found[0]!;
    },
  };
  return environment;
};

export const findFiles = (root: string, accept: (file: string) => boolean): string[] => {
  if (!fs.existsSync(root)) return [];
  const stat = fs.lstatSync(root);
  if (stat.isSymbolicLink()) return [];
  if (!stat.isDirectory()) return stat.isFile() && accept(root) ? [root] : []; // sockets and pipes hold no bytes to search
  return fs.readdirSync(root).flatMap((name) => findFiles(path.join(root, name), accept));
};

/** Reads rows of the application's own database, read-only. */
export const appRows = (databasePath: string, sql: string, ...parameters: string[]): Json[] => {
  // The node writes to these files while a search runs: a reader that meets a lock tries again.
  for (let attempt = 0; ; attempt += 1) {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      database.exec("PRAGMA busy_timeout = 2000");
      return database.prepare(sql).all(...parameters) as Json[];
    } catch (error) {
      if (attempt >= 10 || !/locked|busy/i.test(String(error))) throw error;
    } finally {
      database.close();
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
};

/**
 * Another process reading the application's database for a while, as the node does for each backend call. The reader
 * holds a read lock for `milliseconds`; writes meanwhile must wait for it, not fail.
 */
export const holdReader = (databasePath: string, milliseconds: number): { released: Promise<void> } => {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  database.exec("BEGIN");
  database.prepare("select count(*) as n from sqlite_master").get();
  const released = sleep(milliseconds).then(() => {
    database.exec("COMMIT");
    database.close();
  });
  return { released };
};

const countIn = (haystack: Buffer, needle: Buffer): number => {
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count += 1;
  return count;
};

/**
 * The files under `roots` that hold `value` (also JSON-escaped), by name only: the value itself is never reported.
 * Symbolic links are not followed (the Codex login the node borrows is one).
 */
export const filesHolding = (roots: string[], value: string): string[] =>
  roots
    .flatMap((root) => findFiles(root, () => true))
    .filter((file) => {
      const bytes = fs.readFileSync(file);
      return countIn(bytes, Buffer.from(value)) > 0 || countIn(bytes, Buffer.from(JSON.stringify(value).slice(1, -1))) > 0;
    });

// ---- Scripted steps -------------------------------------------------------------------------------------------

export type Step = (request: ModelRequest) => ModelReply | Promise<ModelReply>;

/** Plays one step per tool result seen, then the last step again (the closing text). */
export const playSteps = (steps: Step[]): ModelScript => (request) => steps[Math.min(request.toolResults.length, steps.length - 1)]!(request);

export const callTool = (name: string, args: Record<string, unknown>): ModelReply => ({ kind: "call", calls: [{ name, arguments: args }] });
export const closing: ModelReply = { kind: "text", text: "Done." };
/** The model thinks for a while before its reply (a run that takes time). */
export const after = (milliseconds: number, reply: ModelReply): Step => async () => {
  await sleep(milliseconds);
  return reply;
};

export const PROFILE = {
  productName: "Cal.com",
  summary: "Open source scheduling software that lets people book time without the back and forth.",
  idealCustomer: "Small agencies and founders who book many calls by hand.",
  problems: ["Double booking", "Email ping pong to agree a time"],
  painPhrases: ["a scheduling tool that does not double book", "calendar ping pong", "per seat price stings"],
};
/** The same profile with the product's own site: it sets the search's own domain when the target was a name. */
export const PROFILE_WITH_SITE = { ...PROFILE, website: "https://cal.com" };

export const terminal = (detail: Json): boolean => detail && detail.status !== "running";

/** Starts a search and waits for it to leave `running`, recording each stage it passes through. */
export const runSearch = async (environment: Environment, request: string, timeoutMs = 180_000): Promise<{ searchId: string; stages: string[]; final: Json }> => {
  const { searchId } = await environment.command("startSearch", { request });
  const stages: string[] = [];
  const final = await waitFor(`search ${searchId} to finish`, async () => {
    const detail = await environment.detail(searchId);
    if (stages.at(-1) !== detail.stage) stages.push(detail.stage);
    return terminal(detail) ? detail : null;
  }, timeoutMs, 100);
  return { searchId, stages, final };
};

// ---- What the platform recorded about the run ---------------------------------------------------------------

/** The run binding the node keeps for a search (the search ID is the launch request ID). */
export const bindingOf = (environment: Environment, searchId: string): Json | undefined => {
  const databases = findFiles(environment.node.dataDir, (file) => file.endsWith("platform.sqlite"));
  for (const database of databases) {
    const row = appRows(database, "select status, terminated_at, agent_run_id from __autobyteus_run_bindings where launch_request_id = ?", searchId)[0];
    if (row) return row;
  }
  return undefined;
};

/** Waits until the run of a search is no longer attached: Lead Radar's monitor frees every run it started. */
export const waitRunFreed = (environment: Environment, searchId: string, timeoutMs = 30_000): Promise<Json> =>
  waitFor(`the run of search ${searchId} to be terminated`, () => {
    const binding = bindingOf(environment, searchId);
    return binding && binding.status !== "ATTACHED" ? binding : null;
  }, timeoutMs);

export const gate = (): { promise: Promise<void>; release: () => void } => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

/** The model holds its reply until the gate opens, then gives `then`. */
export const heldBy = (held: { promise: Promise<void> }, then: ModelReply): Step => () => ({ kind: "hold", until: held.promise, then });

/** The text of the last tool result the model was given, without the transport wrapper. */
export const lastToolText = (request: ModelRequest): string => {
  const raw = request.toolResults.at(-1) ?? "";
  try {
    return ((JSON.parse(raw) as { content: Array<{ text: string }> }).content ?? []).map((part) => part.text).join("");
  } catch {
    return raw;
  }
};

export const toolTexts = (environment: Environment): string[] =>
  (environment.model.requests.at(-1)?.toolResults ?? []).map((raw) => {
    try {
      return ((JSON.parse(raw) as { content: Array<{ text: string }> }).content ?? []).map((part) => part.text).join("");
    } catch {
      return raw;
    }
  });

/** Chooses a script by the request (the user's sentence) of the search, so two searches can run at once with different behavior. */
export const byRequest = (scripts: Record<string, ModelScript>, fallback: ModelScript = () => ({ kind: "text", text: "No script for this request." })): ModelScript => (request) =>
  (scripts[request.request ?? ""] ?? fallback)(request);

// ---- The chat (autobyteus-789) ---------------------------------------------------------------------------------

/** Plays one step per tool result of the current turn (after the last user message), then the last step again. */
export const playTurn = (steps: Step[]): ModelScript => (request) => steps[Math.min(request.turnToolResults.length, steps.length - 1)]!(request);

/**
 * The first search follows `launch` (steps per tool result of the launch turn); each later turn (a chat message) follows
 * the turn script whose key the message contains, else `fallback`.
 */
export const searchThenChat = (launch: Step[], turns: Record<string, Step[]>, fallback: Step[] = [() => ({ kind: "text", text: "No script for this message." })]): ModelScript =>
  (request) => {
    if (request.userMessageCount <= 1) return playSteps(launch)(request);
    const key = Object.keys(turns).find((candidate) => request.lastUserMessage.includes(candidate));
    return playTurn(key ? turns[key]! : fallback)(request);
  };

/** Sends a chat message to a search's agent through Lead Radar's own command (as the page does). */
export const sendChat = (environment: Environment, searchId: string, text: string): Promise<Json> =>
  environment.command("sendChatMessage", { searchId, text });

/** Waits until a search's chat work has ended and its run is no longer attached (the idle shutdown, a stop or an end). */
export const waitWorkEnded = async (environment: Environment, searchId: string, timeoutMs = 120_000): Promise<Json> => {
  await waitFor(`the work of search ${searchId} to end`, async () => {
    const detail = await environment.detail(searchId);
    return detail.working === false && detail.status !== "running" ? detail : null;
  }, timeoutMs, 100);
  await waitRunFreed(environment, searchId, timeoutMs);
  return environment.detail(searchId);
};

/** The search's conversation as the page reads it (the framework's page route), newest page or the one before `before`. */
export const conversationOf = async (environment: Environment, searchId: string, before?: string): Promise<Json> => {
  const detail = await environment.detail(searchId);
  const bindingId = detail.conversation?.bindingId as string | undefined;
  if (!bindingId) throw new Error(`Search ${searchId} has no conversation.`);
  const route = `${await environment.node.pagePath(environment.applicationId)}/agent-conversations/${encodeURIComponent(bindingId)}${before ? `?before=${encodeURIComponent(before)}` : ""}`;
  const reply = await environment.node.rest("GET", route);
  if (reply.status !== 200) throw new Error(`Conversation read failed: ${reply.status} ${JSON.stringify(reply.body)}`);
  return reply.body;
};

/** The framework's run events of a search (family and payload reason), oldest first, from the node's event journal (read only). */
export const runEventsOf = (environment: Environment, searchId: string): Array<{ family: string; reason: string | null }> => {
  const databases = findFiles(environment.node.dataDir, (file) => file.endsWith("platform.sqlite"));
  for (const database of databases) {
    const rows = appRows(database, "select family, payload_json from __autobyteus_execution_event_journal where launch_request_id = ? order by journal_sequence", searchId);
    if (rows.length) return rows.map((row) => ({ family: row.family as string, reason: (JSON.parse(row.payload_json as string) as { reason?: string }).reason ?? null }));
  }
  return [];
};

export const ALL_PLATFORMS = ["reddit", "hackernews", "indiehackers", "stackoverflow", "quora", "x", "linkedin", "devto", "medium"];
