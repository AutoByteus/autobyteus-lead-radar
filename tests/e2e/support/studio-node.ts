// Starts a BUILT AutoByteus node (`<serverDir>/dist/app.js`) on a test-owned data folder, the way AutoByteus's own
// end-to-end tests do: a clean environment, a launch owner credential, `APP_ENV=test` in the data folder's `.env`.
// Nothing here touches ~/.autobyteus or any running AutoByteus. The node is the real Studio host: it imports the
// package, stores settings and the Tavily key in its vault, starts the application's worker and runs the agent.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const TAVILY_REDIRECT = path.join(here, "tavily-redirect.mjs");

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export type StudioNodeOptions = {
  /** The built `autobyteus-server-ts` folder (it holds `dist/app.js`). */
  serverDir: string;
  /** The node's data folder: created and owned by the test; never under ~/.autobyteus. */
  dataDir: string;
  /** A signed-in Codex home (the package's default runtime needs a login to be runnable). */
  codexHome: string;
  /** The scripted model's origin (an LM Studio host for the node). */
  modelOrigin: string;
  /** The Tavily stand-in's URL, or null for a node that never calls Tavily. */
  tavilyUrl: string | null;
  /** Extra environment for the node. */
  environment?: Record<string, string>;
  /** The origin of a web frontend the node must accept (a browser journey). */
  allowedOrigin?: string;
};

export type Reply = { status: number; body: Json };

export type StudioNode = {
  baseUrl: string;
  dataDir: string;
  /** The node's launch owner credential: a browser context sends it as the desktop's main process does. */
  credential: string;
  child: ChildProcess;
  output: () => string;
  /** Every response body this node gave the test (REST and GraphQL), for the byte search. */
  captured: string[];
  graphql: (query: string, variables?: Record<string, unknown>) => Promise<Json>;
  rest: (method: string, route: string, body?: unknown) => Promise<Reply>;
  /** The application's page path: the token the page holds, which changes when the node restarts. */
  pagePath: (applicationId: string) => Promise<string>;
  query: (applicationId: string, name: string, input?: unknown) => Promise<Reply>;
  command: (applicationId: string, name: string, input?: unknown) => Promise<Reply>;
  stop: () => Promise<void>;
  kill: () => Promise<void>;
};

const reservePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const exited = (child: ChildProcess): Promise<number | null> =>
  child.exitCode !== null ? Promise.resolve(child.exitCode) : new Promise((resolve) => child.once("close", (code) => resolve(code)));

export const startStudioNode = async (options: StudioNodeOptions): Promise<StudioNode> => {
  const accountData = path.join(os.homedir(), ".autobyteus");
  if (path.resolve(options.dataDir).startsWith(accountData + path.sep)) throw new Error("The data folder must not be inside ~/.autobyteus.");
  const entry = path.join(options.serverDir, "dist", "app.js");
  if (!fs.existsSync(entry)) throw new Error(`Build the server first: ${entry} is missing.`);
  const port = await reservePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  fs.mkdirSync(path.join(options.dataDir, "db"), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(options.dataDir, ".env"), `APP_ENV=test\nAUTOBYTEUS_SERVER_HOST=${baseUrl}\n`, { mode: 0o600 });
  const credential = `own_${randomBytes(32).toString("base64url")}`;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "lead-radar-e2e-home-"));
  const environment: Record<string, string> = {
    NODE_ENV: "test",
    PATH: process.env.PATH ?? "",
    HOME: home,
    TMPDIR: os.tmpdir(),
    LANG: process.env.LANG ?? "C.UTF-8",
    CODEX_HOME: options.codexHome,
    LMSTUDIO_HOSTS: options.modelOrigin,
    OLLAMA_HOSTS: "http://127.0.0.1:9",
    AUTOBYTEUS_LAUNCH_OWNER_CREDENTIAL: credential,
    ...(options.tavilyUrl
      ? { NODE_OPTIONS: [`--import ${TAVILY_REDIRECT}`, process.env.LEAD_RADAR_E2E_PRELOAD ? `--import ${process.env.LEAD_RADAR_E2E_PRELOAD}` : ""].join(" ").trim(), LEAD_RADAR_E2E_TAVILY_URL: options.tavilyUrl }
      : {}),
    ...(process.env.SQLITE_TRACE_FILE ? { SQLITE_TRACE_FILE: process.env.SQLITE_TRACE_FILE } : {}),
    ...(options.allowedOrigin ? { AUTOBYTEUS_ALLOWED_ORIGINS: options.allowedOrigin } : {}),
    ...options.environment,
  };
  let output = "";
  const captured: string[] = [];
  const child = spawn(process.execPath, [entry, "--host", "127.0.0.1", "--port", String(port), "--data-dir", options.dataDir], {
    cwd: options.serverDir,
    env: environment,
    stdio: "pipe",
  });
  child.stdout?.on("data", (part) => (output += part.toString("utf8")));
  child.stderr?.on("data", (part) => (output += part.toString("utf8")));

  const deadline = Date.now() + 240_000;
  const marker = `Server listening on 127.0.0.1:${port}`;
  while (!output.includes(marker)) {
    if (child.exitCode !== null) throw new Error(`The node exited with ${child.exitCode} before it listened:\n${output.slice(-2000)}`);
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error("The node did not start in 240 s.");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const call = async (method: string, route: string, body?: unknown): Promise<Reply> => {
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers: { authorization: `Bearer ${credential}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    captured.push(text);
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : null };
  };
  const rest = (method: string, route: string, body?: unknown) => call(method, `/rest${route}`, body);
  const pagePath = async (applicationId: string): Promise<string> => {
    const page = await rest("GET", `/applications/${encodeURIComponent(applicationId)}/page`);
    if (page.status !== 200) throw new Error(`No page for ${applicationId}: ${page.status} ${JSON.stringify(page.body)}`);
    return page.body.pagePath as string;
  };
  const stopSignal = async (signal: NodeJS.Signals): Promise<void> => {
    if (child.exitCode === null) child.kill(signal);
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    await exited(child);
    clearTimeout(timer);
    fs.rmSync(home, { recursive: true, force: true });
  };
  return {
    baseUrl,
    dataDir: options.dataDir,
    credential,
    child,
    output: () => output,
    captured,
    graphql: async (query, variables = {}) => (await call("POST", "/graphql", { query, variables })).body,
    rest,
    pagePath,
    query: async (applicationId, name, input = {}) => rest("POST", `${await pagePath(applicationId)}/backend/queries/${name}`, { input }),
    command: async (applicationId, name, input = {}) => rest("POST", `${await pagePath(applicationId)}/backend/commands/${name}`, { input }),
    stop: () => stopSignal("SIGTERM"),
    kill: () => stopSignal("SIGKILL"),
  };
};
