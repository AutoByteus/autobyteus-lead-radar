// The Studio web frontend (the desktop app's renderer, served by `nuxt dev`) and a headless Chromium, for the browser
// journey. The frontend is the AutoByteus worktree's own (`AUTOBYTEUS_WEB_DIR`); it talks to the test node only.
// A web run proves the web boundary of the page and the setup screens, not Electron shell behavior.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { createRequire } from "node:module";
import path from "node:path";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const reserveLoopbackPort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });

export type StudioWeb = { url: string; output: () => string; stop: () => Promise<void> };

/**
 * Serves Studio's frontend as `pnpm dev` does for a node with a launch owner credential (AutoByteus TESTING.md, browser
 * probes): the dev server's proxy adds the credential to every request it forwards, WebSocket upgrades included (a
 * browser context's extra headers do not reach WebSocket upgrades), and the frontend uses its own address as the node's.
 */
export const startStudioWeb = async (webDir: string, port: number, backendUrl: string, ownerCredential: string): Promise<StudioWeb> => {
  const url = `http://127.0.0.1:${port}`;
  let output = "";
  const child: ChildProcess = spawn("corepack", ["pnpm", "dev", "--host", "127.0.0.1", "--port", String(port)], {
    cwd: webDir,
    env: {
      ...process.env,
      NODE_ENV: "development",
      BACKEND_NODE_BASE_URL: backendUrl,
      AUTOBYTEUS_DEVELOPMENT_OWNER_CREDENTIAL: ownerCredential,
      AUTOBYTEUS_DEVELOPMENT_FRONTEND_URL: url,
    },
    detached: true,
    stdio: "pipe",
  });
  child.stdout?.on("data", (part) => (output += part.toString("utf8")));
  child.stderr?.on("data", (part) => (output += part.toString("utf8")));
  const deadline = Date.now() + 300_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`The web frontend exited with ${child.exitCode}:\n${output.slice(-2000)}`);
    if (Date.now() > deadline) throw new Error("The web frontend did not answer in 300 s.");
    if (await fetch(`${url}/applications`).then((response) => response.ok).catch(() => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const signal = (name: NodeJS.Signals): void => {
    try {
      process.kill(-child.pid!, name);
    } catch {
      child.kill(name);
    }
  };
  return {
    url,
    output: () => output,
    stop: async () => {
      if (child.exitCode === null) {
        signal("SIGTERM");
        await Promise.race([new Promise((resolve) => child.once("close", resolve)), new Promise((resolve) => setTimeout(resolve, 8_000))]);
      }
      if (child.exitCode === null) {
        signal("SIGKILL");
        await Promise.race([new Promise((resolve) => child.once("close", resolve)), new Promise((resolve) => setTimeout(resolve, 5_000))]);
      }
    },
  };
};

/**
 * A cold `nuxt dev` optimizes a view's dependencies when the view is first asked for: the first requests get 504
 * (Outdated Optimize Dep) and the navigation that asked is dropped. AutoByteus TESTING.md (browser probes) asks for a
 * warm-up before asserting. This loads the run view (`/chat`, which a case opens from Agent activity) until it comes
 * without such an answer, so a fresh AutoByteus checkout behaves like a warm one. Its own context records nothing.
 */
export const warmStudioWeb = async (browser: Json, url: string): Promise<void> => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let outdated = false;
  page.on("response", (response: Json) => {
    if (response.status() === 504) outdated = true;
  });
  for (let attempt = 1; attempt <= 5; attempt++) {
    outdated = false;
    await page.goto(`${url}/chat`, { waitUntil: "load", timeout: 120_000 });
    await page.waitForLoadState("networkidle", { timeout: 60_000 }).catch(() => undefined);
    if (!outdated) break;
    console.log(`Studio's dev server was still optimizing dependencies (load ${attempt} of /chat).`);
  }
  await context.close();
};

/** `playwright-core` and a Chromium, taken from the AutoByteus worktree (the project's own browser probes use them). */
export const loadBrowser = (webDir: string): { chromium: Json; executablePath: string | undefined } => {
  const requireFromWeb = createRequire(path.join(webDir, "package.json"));
  const { chromium } = requireFromWeb("playwright-core") as Json;
  const executablePath = process.env.PLAYWRIGHT_CHROME_EXECUTABLE_PATH ?? ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((file) => fs.existsSync(file));
  return { chromium, executablePath };
};
