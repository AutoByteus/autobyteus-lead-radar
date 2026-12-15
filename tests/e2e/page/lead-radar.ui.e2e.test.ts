/**
 * Lead Radar in AutoByteus Studio's web frontend, in a real browser, against a real node.
 *
 * The node, the scripted model and the Tavily stand-in are the ones of `lead-radar.e2e.test.ts`. On top of them, the
 * Studio web frontend (the AutoByteus worktree's own, `nuxt dev`) is served and a headless Chromium does what a user
 * does: opens the application's setup page, edits its settings and sets the Tavily key, enters the application, starts
 * a search, watches it run, reads the leads and drafts, decides on drafts, reads a search that found nothing and a search
 * that failed. A web run proves the web boundary of these screens; it does not prove Electron shell behavior.
 *
 *   API-33 setup page: entry blocked until the Tavily key is set; settings (AC-002, AC-013)
 *   API-34 a search in the page: kinds, quote labels, drafts and decisions (AC-006, AC-009, AC-013, AC-017)
 *   API-35 nothing found, a failure, Stop (AC-008, AC-014)
 *   API-39 the page without a key or a site: the start button, the problem line, the key-state line (AC-002, AC-013)
 *   UI-80-01 Delete in the search detail: the question, Cancel, "Deleting…", the next search, a running search (autobyteus-80 UC-001)
 *   UI-80-02 a search's run in Studio's run view: live, read-only, its end without reopening and after a reload, the Runs
 *            list dot; Agent activity re-reads when the search is deleted (autobyteus-80 AC-007, AC-009, DS-006)
 *   UI-789-01 the sentence search, post ages and the chat panel: reply, new leads and notes, Show, re-rank, rewrite, Stop, reload (autobyteus-789);
 *             no top row of its own and the round chat button: idle, working, new reply, keyboard (autobyteus-830, needs
 *             SDK 0.4.2)
 *   UI-789-02 a failed chat turn ends before the browser gets the accepted send response (DR-003, AC-005/014)
 *   API-36 what the browser saw never holds the key (AC-003)
 *
 * Gate: RUN_LEAD_RADAR_E2E=1, AUTOBYTEUS_SERVER_DIR (a built `autobyteus-server-ts`) and AUTOBYTEUS_WEB_DIR (the
 * AutoByteus worktree's `autobyteus-web`, with its dependencies installed). A Codex login is needed as for the other
 * suite (see its header). Screenshots go to LEAD_RADAR_E2E_SHOTS when it is set.
 * Run: RUN_LEAD_RADAR_E2E=1 AUTOBYTEUS_SERVER_DIR=<..> AUTOBYTEUS_WEB_DIR=<..> npx vitest run tests/e2e/page/lead-radar.ui.e2e.test.ts --no-watch
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { POST_AGE_DAYS, POSTS, dayOf, quoteOf } from "../support/corpus.js";
import {
  PROFILE, PROFILE_WITH_SITE, after, bindingOf, callTool, closing, conversationOf, e2eEnabled, filesHolding, gate, heldBy, makeSyntheticKey, playSteps, searchThenChat, sleep, startEnvironment, waitFor, waitWorkEnded,
  type Environment, type Json,
} from "../support/harness.js";
import { answerFromCorpus } from "../support/tavily-stub.js";
import { loadBrowser, reserveLoopbackPort, startStudioWeb, warmStudioWeb, type StudioWeb } from "../support/studio-web.js";

const webDir = process.env.AUTOBYTEUS_WEB_DIR;
const shotsDir = process.env.LEAD_RADAR_E2E_SHOTS;
const key = makeSyntheticKey();
const DISCLOSURE = "disclosure: I'm Ryan and I work on Cal.com";
const PLATFORM_LABELS = ["Reddit", "Hacker News", "Indie Hackers", "Stack Overflow", "Quora", "X", "LinkedIn", "dev.to", "Medium"];
const KEY_NOT_SET_LINE = "Add your Tavily API key in Lead Radar's Configure settings before you search.";
const NO_SITE_LINE = "Choose at least one site in Lead Radar's Configure settings before you search.";
const NO_SITE_REFUSAL = "Choose at least one site to search in Lead Radar's settings.";

let environment: Environment;
let web: StudioWeb;
let browser: Json;
let context: Json;
let page: Json;
const consoleLines: string[] = [];
const browserErrors: string[] = [];
const requestsSeen: Array<{ method: string; url: string; body: string }> = [];
const responsesSeen: Array<{ url: string; status: number; body: string }> = [];

const testId = (id: string): string => `[data-testid="${id}"]`;
const shot = async (name: string): Promise<void> => {
  if (!shotsDir) return;
  fs.mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: path.join(shotsDir, name), fullPage: true });
};
const applicationUrl = (): string => `${web.url}/applications/${encodeURIComponent(environment.applicationId)}`;
/** The application's own page: an iframe inside Studio's immersive view. */
const app = (): Json => page.frameLocator("iframe").first();
const enterApplication = async (): Promise<void> => {
  // Studio's button reads "Enter" and an entered application shows in its full mode (since autobyteus-732).
  await page.getByRole("button", { name: "Enter", exact: true }).click();
  await page.waitForSelector(testId("application-full-mode"), { timeout: 120_000 });
  await app().locator("#request").waitFor({ timeout: 120_000 });
};
/** After a reload Studio shows the entered application again, or its page with Enter: either way the app is entered. */
const reenterAfterReload = async (): Promise<void> => {
  await page.waitForSelector(`${testId("application-full-mode")}, ${testId("application-page-enter")}`, { timeout: 120_000 });
  if (!(await page.locator(testId("application-full-mode")).count())) await enterApplication();
  await app().locator("#request").waitFor({ timeout: 120_000 });
};
const openSetup = async (): Promise<void> => {
  await page.goto(applicationUrl(), { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForSelector(testId("application-configuration-section"), { timeout: 120_000 });
};
const startFromPage = async (request: string): Promise<void> => {
  await app().locator("#request").fill(request);
  await app().locator("#start-button").click();
};
/** Waits (through the application's own query, not the page) until `count` searches of this request have ended with this status. */
const waitForEnded = async (request: string, status: string, count: number): Promise<void> => {
  await waitFor(`${count} search(es) for "${request}" ended ${status}`, async () => {
    const searches = (await environment.query("listSearches")) as Json[];
    return searches.filter((search) => search.request === request && search.status === status).length >= count;
  });
};
const text = async (locator: Json): Promise<string> => ((await locator.innerText()) as string).replace(/\s+/g, " ").trim();
/** The chat button as the user meets it: its name and tooltip, its words, look, size and place (autobyteus-830). */
const launcherFacts = (): Promise<Json> =>
  app().locator(testId("agent-chat-launcher")).evaluate((button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    const dot = button.querySelector(".abc-dot")?.getBoundingClientRect();
    return {
      name: button.getAttribute("aria-label"), title: button.title, words: button.innerText.trim(),
      width: box.width, height: box.height, radius: style.borderRadius, background: style.backgroundColor,
      right: document.documentElement.clientWidth - box.right, bottom: document.documentElement.clientHeight - box.bottom,
      icon: Boolean(button.querySelector("svg")), spinner: Boolean(button.querySelector(".abc-spin")),
      dotAt: dot ? { top: dot.top - box.top, right: box.right - dot.right } : null,
    };
  });
/** The Tavily key is set and the application is entered (so a case also runs on its own). */
const ensureEntered = async (): Promise<void> => {
  environment.tavily.setBehavior(answerFromCorpus);
  await environment.configure([{ key: "tavilyApiKey", action: "SET_SECRET", secret: key }]);
  // Entered and in view: the application's own page, not a Studio view opened beside it (a run view keeps the app mounted).
  if (new URL(page.url()).pathname.startsWith(new URL(applicationUrl()).pathname) && await app().locator("#request").isVisible().catch(() => false)) return;
  await openSetup();
  try {
    await waitFor("Enter to open", async () => page.getByRole("button", { name: "Enter", exact: true }).isEnabled().catch(() => false), 60_000);
  } catch (error) {
    await shot("ensure-entered-failed.png");
    console.log("ensureEntered buttons:", JSON.stringify(await page.getByRole("button").allInnerTexts()));
    throw error;
  }
  await enterApplication();
};
/** A search's place in Lead Radar's list (the page lists them in the same order) and its record. */
const searchOf = async (request: string): Promise<{ index: number; search: Json } | undefined> => {
  const searches = (await environment.query("listSearches")) as Json[];
  const index = searches.findIndex((search) => search.request === request);
  return index < 0 ? undefined : { index, search: searches[index] };
};
const listed = async (searchId: string): Promise<boolean> => ((await environment.query("listSearches")) as Json[]).some((search) => search.searchId === searchId);
/** The run of a search, from the binding the node keeps for it. */
const runIdOf = async (searchId: string): Promise<string> => String((await waitFor("the search's run", () => bindingOf(environment, searchId))).agent_run_id);
/** Answers the next confirm() the page asks (the application's page is an iframe; its dialogs reach the page). */
const answerNextQuestion = (accept: boolean): Promise<string> =>
  new Promise((resolve) => {
    page.once("dialog", async (dialog: Json) => {
      const message = dialog.message() as string;
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      resolve(message);
    });
  });
// A previous search can have the same title and selected position. Its "Stopped" history button is not Stop.
const stopSearchButton = (): Json => app().locator("#detail .progress-head").getByRole("button", { name: "Stop", exact: true });
const waitForRunningDetail = async (request: string): Promise<Json> => {
  const { search, index } = await waitFor(`"${request}" running in search history`, async () => {
    const found = await searchOf(request);
    return found?.search.status === "running" ? found : null;
  });
  await app().locator("#detail .detail-request", { hasText: request }).waitFor({ timeout: 60_000 });
  await stopSearchButton().waitFor({ timeout: 60_000 });
  expect(await text(app().locator("#detail .detail-request"))).toBe(`You asked: “${request}”`);
  expect(await text(app().locator("#detail .detail-title"))).toBe("Cal.com");
  expect(await app().locator(".history-item").nth(index).getAttribute("class")).toContain("selected");
  console.log("Running detail:", request, search.searchId, search.status);
  return search;
};
const deleteButton = (): Json => app().locator("#detail .detail-actions .btn-danger");
const finishingScript = () => playSteps([
  () => callTool("submit_profile", PROFILE),
  () => callTool("search_tavily", { query: "posts about scheduling", scope: "posts" }),
  () => callTool("submit_leads", { leads: [], queriesRun: ["posts about scheduling"] }),
  () => callTool("submit_drafts", { drafts: [] }),
  () => closing,
]);

describe.skipIf(!e2eEnabled || !webDir)("Lead Radar in Studio's web frontend", () => {
  beforeAll(async () => {
    const port = await reserveLoopbackPort();
    environment = await startEnvironment({ allowedOrigin: `http://127.0.0.1:${port}` });
    web = await startStudioWeb(webDir!, port, environment.node.baseUrl, environment.node.credential);
    const launched = loadBrowser(webDir!);
    browser = await launched.chromium.launch({ headless: true, executablePath: launched.executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    await warmStudioWeb(browser, web.url);
    context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, locale: "en-US", timezoneId: "UTC" });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: web.url });
    // The desktop's main process sends the node's credential with every request; the test stands in for it.
    await context.setExtraHTTPHeaders({ authorization: `Bearer ${environment.node.credential}` });
    // Studio's own page only: the application's iframe is sandboxed and has no storage.
    await context.addInitScript(() => {
      try {
        localStorage.setItem("autobyteus.localization.preference-mode", "en");
      } catch {
        /* a sandboxed frame */
      }
    });
    context.on("request", (request: Json) => requestsSeen.push({ method: request.method(), url: request.url(), body: request.postData() ?? "" }));
    context.on("response", async (response: Json) => {
      try {
        responsesSeen.push({ url: response.url(), status: response.status(), body: await response.text() });
      } catch {
        /* a redirect or a stream has no body */
      }
    });
    page = await context.newPage();
    page.on("pageerror", (error: Error) => browserErrors.push(`pageerror: ${error.message}`));
    page.on("console", (message: Json) => {
      consoleLines.push(message.text());
      if (message.type() === "error") browserErrors.push(`console: ${message.text()}`);
    });
  }, 900_000);

  afterAll(async () => {
    await browser?.close().catch(() => undefined);
    await web?.stop();
    await environment?.cleanup();
  }, 180_000);

  it("API-33: the setup page lists the slot and the five settings; entry waits for the Tavily key; invalid edits are refused; saved edits, the key and Enter work", async () => {
    await openSetup();
    await shot("API-33-01-first-visit.png");

    // The slot and the settings, in the declared order.
    // Studio's setup page since autobyteus-732: one card per slot, the secret a password field ("Not set" / "Saved").
    expect(await page.locator(testId("application-launch-setup-slot")).count()).toBe(1);
    const keys = await page.$$eval('[data-testid^="application-configuration-field-"]', (nodes: Element[]) =>
      nodes.map((node) => (node.getAttribute("data-testid") ?? "").replace("application-configuration-field-", "")));
    expect(keys).toEqual(["disclosureName", "draftTone", "platforms", "maxLeads", "tavilyApiKey"]);

    // Defaults: friendly, every site, 20 leads, no key. The key is required: Enter stays off until it is set.
    expect(await page.inputValue("#application-configuration-draftTone")).toBe("friendly");
    for (const label of PLATFORM_LABELS) expect(await page.getByLabel(label, { exact: true }).isChecked(), label).toBe(true);
    expect(await page.inputValue("#application-configuration-maxLeads")).toBe("20");
    const secretInput = page.locator(testId("application-configuration-secret-input-tavilyApiKey"));
    expect(await secretInput.getAttribute("placeholder")).toBe("Not set");
    const enter = page.locator(testId("application-page-enter"));
    expect(await enter.isDisabled(), "without the key Enter is off").toBe(true);
    // The page says why Enter is off: the platform's own readiness message names the key.
    await enter.scrollIntoViewIfNeeded();
    await shot("API-33-01b-enter-blocked.png");
    const bodyText = await text(page.locator("body"));
    const messages = bodyText.match(/[^.]{0,80}Tavily API key is not set[^.]{0,40}\./g) ?? [];
    console.log(`API-33 messages about the key on the setup page: ${JSON.stringify(messages)}`);
    expect(messages.length, "the page names the missing key").toBeGreaterThan(0);

    // An out-of-range number is refused where it is typed, and cannot be saved.
    const save = page.locator(testId("application-configuration-save"));
    for (const bad of ["0", "21"]) {
      await page.fill("#application-configuration-maxLeads", bad);
      await page.locator(testId("application-configuration-issue-maxLeads")).waitFor({ state: "visible", timeout: 30_000 });
      expect(await save.isDisabled(), `Save with ${bad}`).toBe(true);
    }
    await shot("API-33-02-invalid-number.png");

    // Edits: the name, the tone, four sites, five leads and the key. Unsaved edits block Enter.
    await page.fill("#application-configuration-maxLeads", "5");
    await page.fill("#application-configuration-disclosureName", "Ryan");
    await page.selectOption("#application-configuration-draftTone", "short");
    for (const label of ["Stack Overflow", "Quora", "X", "LinkedIn", "dev.to"]) await page.getByLabel(label, { exact: true }).uncheck();
    expect(await enter.isDisabled(), "unsaved edits block Enter").toBe(true);
    expect(await secretInput.getAttribute("type"), "the key is typed into a password field").toBe("password");
    await secretInput.fill(key);
    await shot("API-33-03-edited.png");
    await save.click();
    await waitFor("the key to show as saved", async () => (await secretInput.getAttribute("placeholder")) === "Saved. Type to change it.");
    await waitFor("Enter to open", async () => enter.isEnabled());
    expect(await secretInput.inputValue(), "the password field is empty after saving").toBe("");
    expect(await page.content(), "the page does not hold the key after saving").not.toContain(key);
    await shot("API-33-04-saved.png");

    // What the node stored is what the user edited, and the application reads the same.
    const view = (await environment.node.rest("GET", `/applications/${encodeURIComponent(environment.applicationId)}/configuration`)).body as Json;
    const state = (name: string): Json => view.fields.find((entry: Json) => entry.field.key === name).state;
    expect(view.readiness).toEqual({ status: "READY", issues: [] });
    expect(state("disclosureName").value).toBe("Ryan");
    expect(state("draftTone").value).toBe("short");
    expect(state("platforms").value).toEqual(["reddit", "hackernews", "indiehackers", "medium"]);
    expect(state("maxLeads").value).toBe(5);
    expect(state("tavilyApiKey")).toEqual({ kind: "SECRET", secretState: "SET" });
    expect(await environment.query("getSettings")).toEqual({
      draftTone: "short", disclosureName: "Ryan", platforms: ["reddit", "hackernews", "indiehackers", "medium"], maxLeads: 5, tavilyKey: "set",
    });

    // A reload shows what was saved, the key only as Set.
    await page.reload({ waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.waitForSelector(testId("application-configuration-section"), { timeout: 120_000 });
    expect(await page.inputValue("#application-configuration-disclosureName")).toBe("Ryan");
    expect(await page.inputValue("#application-configuration-maxLeads")).toBe("5");
    expect(await page.locator(testId("application-configuration-secret-input-tavilyApiKey")).getAttribute("placeholder")).toBe("Saved. Type to change it.");
  }, 600_000);

  it("API-34: a search in the page shows its progress, then leads with their kind and quote label, a company and drafts that follow the settings; decisions are saved", async () => {
    environment.tavily.setBehavior(answerFromCorpus);
    const pageGate = gate();
    const finishGate = gate();
    const leads = [
      { url: POSTS.redditAsk!.url, platform: "reddit", title: POSTS.redditAsk!.title, quote: quoteOf(POSTS.redditAsk!, 5, 12), reason: "Asks for exactly this", score: 9, kind: "asking" },
      { url: POSTS.redditPain!.url, platform: "reddit", title: POSTS.redditPain!.title, quote: "emails back and forth to agree one call is a nightmare", reason: "Describes the pain", score: 8, kind: "complaining" },
      { url: POSTS.hnAsk!.url, platform: "hackernews", title: POSTS.hnAsk!.title, quote: quoteOf(POSTS.hnAsk!, 4, 12), reason: "Wants self hosting", score: 7, kind: "asking" },
      { url: POSTS.mediumTutorial!.url, platform: "medium", title: POSTS.mediumTutorial!.title, quote: quoteOf(POSTS.mediumTutorial!, 0, 10), reason: "Teaches booking pages", score: 6, kind: "article" },
    ];
    environment.model.setScript(playSteps([
      heldBy(pageGate, callTool("read_web_page", { url: "https://cal.com/" })),
      after(300, callTool("submit_profile", PROFILE_WITH_SITE)),
      after(300, callTool("search_tavily", { query: "scheduling tool double booking", scope: "posts" })),
      heldBy(finishGate, callTool("submit_leads", { queriesRun: ["scheduling tool double booking"], leads })),
      () => callTool("submit_companies", { companies: [{ name: "Northwind Studio", reason: "Hiring a customer success lead to own onboarding calls", signal: "hiring", sourceUrl: POSTS.companyHiring!.url, website: "https://northwind.example" }] }),
      () => callTool("submit_drafts", { drafts: leads.map((lead, index) => ({ leadUrl: lead.url, text: `Reply ${index + 1}. ${DISCLOSURE}` })) }),
      () => closing,
    ]));

    await openSetup();
    await enterApplication();
    await shot("API-34-01-page-before-search.png");
    const settingsLine = await text(app().locator("#settings .settings-line"));
    expect(settingsLine).toBe("New searches use: Short drafts · 4 of 9 sites · up to 5 leads · Tavily key set · disclosure as Ryan Change them in the Configure panel.");
    expect(settingsLine, "the key itself is never shown").not.toContain(key);
    expect(await app().locator("#settings .settings-problem").count(), "no problem line while the key and the sites are set").toBe(0);
    expect(await app().locator("#start-button").isEnabled()).toBe(true);

    await startFromPage("cal.com");
    // Progress: the running state and the stage are visible until the search is done (AC-009).
    await app().locator(".progress-head").waitFor({ timeout: 60_000 });
    expect(await text(app().locator(".stepper .step.active"))).toContain("Reading the product");
    expect(await stopSearchButton().isVisible()).toBe(true);
    await shot("API-34-02-running-reading.png");
    pageGate.release();
    await app().locator(".stepper .step.active", { hasText: "Finding posts" }).waitFor({ timeout: 60_000 });
    await shot("API-34-03-running-finding.png");
    finishGate.release();
    await app().locator(".pill-success", { hasText: "Done" }).first().waitFor({ timeout: 120_000 });
    // The list's pill can turn Done a moment before the detail is read again: wait for the detail, then no progress card.
    await app().locator("#detail .pill-success", { hasText: "Done" }).waitFor({ timeout: 60_000 });
    expect(await app().locator(".progress-head").count(), "no progress card once done").toBe(0);
    await shot("API-34-04-done.png");

    // The results: profile, leads best first with the kind and the quote label, the company, drafts.
    expect(await text(app().locator(".detail-title")), "the product's name, once the agent saved it").toBe("Cal.com");
    expect(await text(app().locator(".search-settings"))).toContain("Short drafts");
    expect(await app().locator("h2", { hasText: "Cal.com" }).count()).toBeGreaterThan(0);
    expect(await app().locator("article.lead").count()).toBe(4);
    expect(await app().locator(".score").allInnerTexts()).toEqual(["9", "8", "7", "6"]);
    expect(await app().locator(".lead-kind").evaluateAll((nodes: Element[]) => nodes.map((node) => [node.getAttribute("data-kind"), (node.textContent ?? "").trim()])))
      .toEqual([["asking", "Asking for help"], ["complaining", "Complaining"], ["asking", "Asking for help"], ["article", "Article"]]);
    expect(await app().locator("[data-quote-check]").evaluateAll((nodes: Element[]) => nodes.map((node) => node.getAttribute("data-quote-check")))).toEqual(["verified", "unverified", "verified", "verified"]);
    expect(await app().locator("article.lead a.lead-title").first().getAttribute("href")).toBe(POSTS.redditAsk!.url);
    expect(await app().locator("article.company").count()).toBe(1);
    expect(await text(app().locator("article.company"))).toContain("Northwind Studio");
    expect(await app().locator("article.draft").count()).toBe(4);
    for (const draft of await app().locator(".draft-text").allInnerTexts()) expect(draft).toContain("disclosure:");
    expect(await text(app().locator(".draft-list").locator("xpath=..").locator(".section-head"))).toContain("0 of 4 approved · nothing is sent or posted by Lead Radar");

    // Decisions: approve one, edit and approve one, reject one, copy one.
    const drafts = app().locator("article.draft");
    await drafts.nth(0).getByRole("button", { name: "Approve" }).click();
    await drafts.nth(0).locator(".pill-success", { hasText: "Approved" }).waitFor();
    await drafts.nth(1).getByRole("button", { name: "Edit" }).click();
    await drafts.nth(1).getByLabel("Edit the draft").fill(`Edited reply. ${DISCLOSURE}`);
    await drafts.nth(1).getByRole("button", { name: "Save" }).click();
    await drafts.nth(1).locator(".pill-muted", { hasText: "Edited" }).waitFor();
    await drafts.nth(1).getByRole("button", { name: "Approve" }).click();
    await drafts.nth(2).getByRole("button", { name: "Reject" }).click();
    await drafts.nth(2).locator(".pill-danger", { hasText: "Rejected" }).waitFor();
    await drafts.nth(1).getByRole("button", { name: "Copy" }).click();
    await app().locator("#toast", { hasText: "Copied to the clipboard" }).waitFor({ timeout: 10_000 });
    expect(await page.evaluate(() => navigator.clipboard.readText()), "the copied text is the edited draft").toBe(`Edited reply. ${DISCLOSURE}`);
    await shot("API-34-05-decisions.png");

    // Saved: after a reload of the whole page the states are the same.
    await page.reload({ waitUntil: "domcontentloaded", timeout: 120_000 });
    await reenterAfterReload();
    await app().locator("article.draft").first().waitFor({ timeout: 60_000 });
    const reloaded = app().locator("article.draft");
    expect(await reloaded.nth(0).locator(".pill-success", { hasText: "Approved" }).count()).toBe(1);
    expect(await reloaded.nth(1).locator(".pill-success", { hasText: "Approved" }).count()).toBe(1);
    expect(await text(reloaded.nth(1).locator(".draft-text"))).toBe(`Edited reply. ${DISCLOSURE}`);
    expect(await reloaded.nth(2).locator(".pill-danger", { hasText: "Rejected" }).count()).toBe(1);
    // Nothing was sent anywhere: the agent used only Lead Radar's tools (no posting tool exists in its tool list).
    expect(environment.model.requests.at(-1)!.toolNames.filter((name) => /post|send|reply|tweet|comment/i.test(name))).toEqual([]);
  }, 900_000);

  it("API-35: a search that found nothing shows the queries tried and Run again; a Tavily failure and Stop show their cause and what to do", async () => {
    environment.tavily.setBehavior((call) => ({ status: 200, body: { query: call.body.query, results: [] } }));
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      () => callTool("search_tavily", { query: "nothing matches this", scope: "posts" }),
      () => callTool("submit_leads", { leads: [], queriesRun: ["nothing matches this", "nor this"] }),
      () => callTool("submit_drafts", { drafts: [] }),
      () => closing,
    ]));
    await startFromPage("a product nobody posts about");
    await waitForEnded("a product nobody posts about", "done", 1);
    await app().locator(".nothing-found").waitFor({ timeout: 60_000 });
    expect(await text(app().locator(".nothing-found"))).toContain("No matching public posts found");
    expect(await app().locator(".queries li").allInnerTexts()).toEqual(["nothing matches this", "nor this"]);
    await shot("API-35-01-nothing-found.png");
    const before = await app().locator(".history-item").count();
    await app().getByRole("button", { name: "Run again" }).click();
    await waitFor("a second search in the list", async () => (await app().locator(".history-item").count()) === before + 1);
    // Wait for this search itself, not for any "Done" pill: the history already holds finished searches.
    await waitForEnded("a product nobody posts about", "done", 2);

    // A refused key: the cause and the fix, no raw upstream text, and the page stays usable.
    environment.tavily.setBehavior(() => ({ status: 401, body: { detail: { error: "UPSTREAM-TEXT-MUST-NOT-SHOW" } } }));
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), () => callTool("search_tavily", { query: "q", scope: "posts" }), () => closing]));
    await startFromPage("tavily refuses the key");
    await waitForEnded("tavily refuses the key", "failed", 1);
    // The alert of an earlier failed search may still be on the page: wait for this search's own.
    await app().locator(".alert", { hasText: "The Tavily search stopped this search" }).waitFor({ timeout: 60_000 });
    const alert = await text(app().locator(".alert"));
    expect(alert).toContain("The Tavily search stopped this search");
    expect(alert).toContain("Check your Tavily key and credits in Lead Radar's Configure settings. Then start the search again.");
    expect(alert).toContain("Tavily refused your API key. Replace it in Lead Radar's settings.");
    expect(alert).not.toContain("UPSTREAM-TEXT-MUST-NOT-SHOW");
    expect(alert).not.toMatch(/\bat \S+\.(ts|js):\d+/);
    expect(await app().locator("#start-button").isEnabled(), "the page stays usable").toBe(true);
    await shot("API-35-02-tavily-failure.png");

    // Stop: the search ends as stopped. Since 1.2.0 its pill says so (not an alert) and the chat can go on with it.
    const held = gate();
    environment.tavily.setBehavior(answerFromCorpus);
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), heldBy(held, callTool("search_tavily", { query: "q", scope: "posts" })), () => closing]));
    await startFromPage("stop this one");
    await stopSearchButton().waitFor({ timeout: 60_000 });
    await stopSearchButton().click();
    await app().locator('#detail [data-testid="status-stopped"]').waitFor({ timeout: 60_000 });
    expect(await text(app().locator(".nothing-found"))).toContain("Stopped before any leads were found. Ask the agent in the chat to go on.");
    expect(await app().locator(".alert").filter({ hasText: "The search was stopped" }).count(), "no alert for a stop").toBe(0);
    held.release();
    await shot("API-35-03-stopped.png");
  }, 900_000);

  it("API-39: the page without the Tavily key or without a site: the start button is off, the problem line and the key-state line say why, and both come back with the setting", async () => {
    const lineOf = async (): Promise<string> => text(app().locator("#settings .settings-line"));
    const problems = async (): Promise<string[]> => (await app().locator("#settings .settings-problem").allInnerTexts()).map((entry: string) => entry.replace(/\s+/g, " ").trim());
    // The page re-reads the settings when its window gets the focus back, as after the Configure panel was used.
    const refocus = async (): Promise<void> => {
      await app().locator("body").evaluate(() => window.dispatchEvent(new Event("focus")));
    };
    expect(await lineOf()).toContain("Tavily key set");
    expect(await problems()).toEqual([]);
    expect(await app().locator("#start-button").isEnabled()).toBe(true);

    // The key is removed (the user clears it in the Configure panel): the button goes off and the page says what to do.
    await environment.configure([{ key: "tavilyApiKey", action: "CLEAR" }]);
    await refocus();
    await waitFor("the start button to go off", async () => app().locator("#start-button").isDisabled());
    expect(await lineOf()).toContain("Tavily key not set");
    expect(await lineOf()).not.toContain("Tavily key set");
    expect(await problems()).toEqual([KEY_NOT_SET_LINE]);
    await shot("API-39-01-no-key.png");
    // A search was not started by the click on a disabled button, and Lead Radar made no call to the model or to Tavily.
    const searchesBefore = ((await environment.query("listSearches")) as Json[]).length;
    const modelBefore = environment.model.requests.length;
    await app().locator("#request").fill("a request while there is no key");
    await app().locator("#start-button").click({ force: true, timeout: 2_000 }).catch(() => undefined);
    await sleep(1_000);
    expect(((await environment.query("listSearches")) as Json[]).length).toBe(searchesBefore);
    expect(environment.model.requests.length).toBe(modelBefore);

    // The key comes back: the button, the line and the problem line follow.
    await environment.configure([{ key: "tavilyApiKey", action: "SET_SECRET", secret: key }]);
    await refocus();
    await waitFor("the start button to come back", async () => app().locator("#start-button").isEnabled());
    expect(await lineOf()).toContain("Tavily key set");
    expect(await problems()).toEqual([]);

    // No site chosen: the button stays on, the problem line says to choose one, and the refusal reaches the form.
    await environment.configure([{ key: "platforms", action: "SET_VALUE", value: [] }]);
    await refocus();
    await waitFor("the problem line about the sites", async () => (await problems()).length === 1);
    expect(await problems()).toEqual([NO_SITE_LINE]);
    expect(await lineOf()).toContain("0 of 9 sites");
    await app().locator("#start-button").click();
    await app().locator("#form-error").filter({ hasText: NO_SITE_REFUSAL }).waitFor({ timeout: 30_000 });
    await shot("API-39-02-no-site.png");
    expect(((await environment.query("listSearches")) as Json[]).length).toBe(searchesBefore);
    await environment.configure([{ key: "platforms", action: "SET_VALUE", value: ["reddit", "hackernews", "indiehackers", "medium"] }]);
    await refocus();
    await waitFor("the problem line to go", async () => (await problems()).length === 0);
    expect(await lineOf()).toContain("4 of 9 sites");
  }, 300_000);

  it("UI-80-01: Delete asks first; Cancel keeps the search; OK deletes it, waits as Deleting… and shows the next search; a running search is stopped first", async () => {
    await ensureEntered();
    environment.model.setScript(finishingScript());
    await startFromPage("ui delete keep this one");
    await waitForEnded("ui delete keep this one", "done", 1);
    await startFromPage("ui delete this one");
    await waitForEnded("ui delete this one", "done", 1);
    const doomed = (await searchOf("ui delete this one"))!;
    const doomedRun = await runIdOf(doomed.search.searchId);
    await app().locator("#detail .detail-request", { hasText: "ui delete this one" }).waitFor({ timeout: 60_000 });
    const countBefore = await app().locator(".history-item").count();
    await app().locator(".history-item").nth(doomed.index).click();
    await waitFor("its detail", async () => (await app().locator(".history-item").nth(doomed.index).getAttribute("class"))?.includes("selected") && (await text(app().locator("#detail .detail-title"))) === "Cal.com");

    // Cancel: nothing changes.
    const cancelled = answerNextQuestion(false);
    await deleteButton().click();
    expect(await cancelled).toBe("Delete the search for Cal.com? Its leads, drafts and the agent's run are deleted. This can't be undone.");
    await sleep(1_000);
    expect(await listed(doomed.search.searchId), "kept after Cancel").toBe(true);
    expect(bindingOf(environment, doomed.search.searchId), "its run kept after Cancel").toBeDefined();
    expect(await app().locator(".history-item").nth(doomed.index).getAttribute("class")).toContain("selected");
    expect(await app().locator(".history-item").count()).toBe(countBefore);
    await shot("UI-80-01-01-after-cancel.png");

    // OK: the button waits as "Deleting…" (it cannot be pressed twice), then the search is gone and the next one is shown.
    await app().locator("body").evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { deleteButtonSeen: string[] }).deleteButtonSeen = seen;
      new MutationObserver(() => {
        const button = document.querySelector("#detail .detail-actions .btn-danger") as HTMLButtonElement | null;
        if (button) seen.push(`${button.textContent}|${button.disabled ? "disabled" : "enabled"}`);
      }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    const accepted = answerNextQuestion(true);
    await deleteButton().click();
    await accepted;
    await waitFor("the search to leave the page's list", async () => (await app().locator(".history-item").count()) === countBefore - 1, 60_000);
    expect(await listed(doomed.search.searchId)).toBe(false);
    expect(bindingOf(environment, doomed.search.searchId), "the search's run binding").toBeUndefined();
    const activity = (await environment.node.graphql(`query($id: String!) { applicationAgentActivity(applicationId: $id) { runId } }`, { id: environment.applicationId })).data.applicationAgentActivity as Json[];
    expect(activity.map((row) => row.runId), "Agent activity").not.toContain(doomedRun);
    const seen = (await app().locator("body").evaluate(() => (window as unknown as { deleteButtonSeen: string[] }).deleteButtonSeen)) as string[];
    console.log("UI-80-01 delete button states:", JSON.stringify([...new Set(seen)]));
    expect(seen).toContain("Deleting…|disabled");
    // The first search in the list is shown and selected in place of the deleted one.
    const first = ((await environment.query("listSearches")) as Json[])[0];
    await waitFor("the next search's detail", async () => (await text(app().locator("#detail .detail-title"))) === (first.productName ?? first.request));
    await app().locator("#detail .detail-request", { hasText: "ui delete keep this one" }).waitFor({ timeout: 60_000 });
    expect(first.request).toBe("ui delete keep this one");
    expect(await app().locator(".history-item").first().getAttribute("class")).toContain("selected");
    expect(await app().locator("#toast").isVisible(), "no error toast").toBe(false);
    await shot("UI-80-01-02-after-delete.png");

    // A running search: the question says it is stopped first; the delete ends it and the late reply changes nothing.
    const held = gate();
    environment.model.setScript(playSteps([() => callTool("submit_profile", PROFILE), heldBy(held, callTool("search_tavily", { query: "q", scope: "posts" })), () => closing]));
    onTestFinished(() => held.release());
    await startFromPage("ui delete while running");
    const running = await waitForRunningDetail("ui delete while running");
    await runIdOf(running.searchId);
    await shot("UI-80-01-03-running.png");
    const question = answerNextQuestion(true);
    await deleteButton().click();
    expect(await question).toBe("Delete the search for Cal.com? The search is stopped first. Its leads, drafts and the agent's run are deleted. This can't be undone.");
    await waitFor("the running search to be gone", async () => !(await listed(running.searchId)), 60_000);
    held.release();
    await sleep(2_000);
    expect(await listed(running.searchId), "not back after the model's late reply").toBe(false);
    expect(bindingOf(environment, running.searchId)).toBeUndefined();
    expect(await listed(first.searchId), "the previous Cal.com search was not deleted").toBe(true);
    expect(await app().locator(".history-item").count(), "the running search left the list").toBe(countBefore - 1);
    expect(await app().locator("#toast").isVisible(), "no error toast").toBe(false);
    await shot("UI-80-01-04-running-deleted.png");
  }, 600_000);

  it("UI-80-02: a working search's run opens from Agent activity, live and read-only; its end shows without reopening and after a reload; the Runs list dot follows; Agent activity loses it when the search is deleted", async () => {
    await ensureEntered();
    await environment.node.graphql(`mutation { updateServerSetting(key: "AUTOBYTEUS_SHOW_APPLICATION_RUNS", value: "true") }`);
    const held = gate();
    environment.model.setScript(playSteps([
      () => callTool("submit_profile", PROFILE),
      heldBy(held, callTool("search_tavily", { query: "posts about scheduling", scope: "posts" })),
      () => callTool("submit_leads", { leads: [], queriesRun: ["posts about scheduling"] }),
      () => callTool("submit_drafts", { drafts: [] }),
      () => closing,
    ]));
    onTestFinished(() => held.release());
    await startFromPage("ui run view");
    const search = await waitForRunningDetail("ui run view");
    const runId = await runIdOf(search.searchId);

    // The entered application's controls open Agent activity, where the search's run is working.
    const openActivity = async (): Promise<Json> => {
      await page.locator('[data-testid^="application-controls-menu-button-"]:visible').first().click();
      await page.locator('[data-testid="application-controls-activity"]:visible').first().click();
      await page.waitForSelector(testId("application-activity-panel"), { timeout: 30_000 });
      return page.locator(`${testId("application-agent-run")}[data-run-id="${runId}"]`);
    };
    const row = await openActivity();
    await row.waitFor({ timeout: 30_000 });
    expect(await row.getAttribute("data-status")).toBe("WORKING");
    await shot("UI-80-02-01-activity-working.png");

    // The run view: the run's real, live status; the notice in place of the message box (read-only).
    await row.click();
    // An agent run opens in the chat view by its run ID (the product's one run route).
    try {
      await page.waitForURL((url: URL) => url.pathname === "/chat" && url.searchParams.get("id") === runId, { timeout: 60_000 });
    } catch (error) {
      console.log("UI-80-02 the row opened:", page.url());
      await shot("UI-80-02-row-opened-elsewhere.png");
      throw error;
    }
    const surface = page.locator(testId("agent-workspace-surface"));
    await surface.waitFor({ timeout: 60_000 });
    const statusText = async (): Promise<string> => (await surface.locator('[title^="Agent Status:"]').first().getAttribute("title")) as string;
    await waitFor("the run view to show the run working", async () => /Agent Status: (Running|Processing)/i.test(await statusText()) || null, 60_000);
    const workingStatus = await statusText();
    await page.locator(testId("application-owned-run-notice")).waitFor({ timeout: 30_000 });
    expect(await surface.locator("textarea").count(), "no message box on an application's run").toBe(0);
    expect(await surface.locator('[data-test="workspace-header-new-run"]').count(), 'no "+" (new run) on an application\'s run').toBe(0);
    // The Runs list loads after the run view; wait for the run's row and its Stop.
    const stopButton = page.locator(`[data-test="terminate-agent-run"][data-run-id="${runId}"]`);
    await waitFor("Stop on the run's row while it works", async () => (await stopButton.count()) === 1 || null, 30_000);
    const runsRow = page.locator(`[data-test="workspace-agent-run-row"][data-run-id="${runId}"]`);
    const dotClass = async (): Promise<string> => ((await runsRow.locator("span[aria-hidden], svg").first().getAttribute("class")) as string) ?? "";
    const listedInRuns = await runsRow.count();
    const workingDot = listedInRuns ? await dotClass() : "(row not shown)";
    await shot("UI-80-02-02-run-view-working.png");

    // The model goes on: the run view follows without reopening, and ends idle.
    held.release();
    await waitForEnded("ui run view", "done", 1);
    await waitFor("the run view to show the run ended", async () => !/Agent Status: (Running|Processing|Initializing)/i.test(await statusText()) || null, 60_000);
    const endedStatus = await statusText();
    const endedDot = listedInRuns ? await dotClass() : "(row not shown)";
    await shot("UI-80-02-03-run-view-ended.png");
    // A reload shows the real status, not "running".
    await page.reload({ waitUntil: "domcontentloaded" });
    await surface.waitFor({ timeout: 60_000 });
    await waitFor("the reloaded run view's status", async () => (await surface.locator('[title^="Agent Status:"]').count()) > 0 || null, 60_000);
    const reloadedStatus = await statusText();
    await page.locator(testId("application-owned-run-notice")).waitFor({ timeout: 30_000 });
    await shot("UI-80-02-04-run-view-reloaded.png");
    // Its settings open read-only (a user's ended run of their own opens as "stopped", editable).
    await surface.locator('[data-test="workspace-header-edit-config"]').first().click();
    const settings = page.locator('[data-test="existing-run-settings"]');
    await settings.waitFor({ timeout: 60_000 });
    const settingsState = await settings.getAttribute("data-state");
    await shot("UI-80-02-04b-run-settings-read-only.png");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(testId("application-owned-run-notice")).waitFor({ timeout: 60_000 });
    console.log("UI-80-02 statuses:", JSON.stringify({ workingStatus, endedStatus, reloadedStatus, listedInRuns, workingDot, endedDot, settingsState }));
    expect(settingsState, "the run's settings are read-only").toBe("read-only");
    expect(endedStatus).not.toMatch(/Running|Processing|Initializing/i);
    expect(reloadedStatus).not.toMatch(/Running|Processing|Initializing/i);
    expect(listedInRuns, "the run in the Runs list with the setting on").toBeGreaterThan(0);
    expect(workingDot).toContain("animate-pulse");
    expect(endedDot).not.toContain("animate-pulse");

    // Back to the application from the notice; Agent activity open while the search is deleted re-reads without reopening.
    await page.locator(testId("application-owned-run-open-app")).click();
    await app().locator("#request").waitFor({ timeout: 120_000 });
    const rowAgain = await openActivity();
    await rowAgain.waitFor({ timeout: 30_000 });
    // The request the application's page sends for its Delete button (the panel covers the page while it is open).
    await environment.command("deleteSearch", { searchId: search.searchId });
    await rowAgain.waitFor({ state: "detached", timeout: 30_000 });
    await shot("UI-80-02-05-activity-after-delete.png");
    // The panel's close button (the first button in its header).
    await page.locator(testId("application-activity-panel")).locator("h2 + button").click();
    await page.locator(testId("application-activity-panel")).waitFor({ state: "detached", timeout: 10_000 });
  }, 600_000);

  it("UI-789-01: the sentence search, post ages, and the chat panel: the conversation, a reply, new leads and notes without a reload, Show, a live re-rank, a rewrite and Stop", async () => {
    await ensureEntered();
    await environment.configure([{ key: "platforms", action: "SET_VALUE", value: ["reddit", "hackernews", "indiehackers", "medium", "x"] }, { key: "maxLeads", action: "SET_VALUE", value: 10 }]);
    const sentence = "cal.com: people who run small agencies and lose calls to double booking";
    const dated = (post: Json, score: number, kind: string, platform: string, days: number | null): Json => ({
      url: post.url, platform, title: post.title, quote: quoteOf(post, 0, 10), reason: `Reason ${score}`, score, kind, ...(days === null ? {} : { postedAt: dayOf(days) }),
    });
    const findHeld = gate();
    const stopHeld = gate();
    environment.model.setScript(searchThenChat([
      () => callTool("submit_profile", PROFILE_WITH_SITE),
      () => callTool("search_tavily", { query: "scheduling tool double booking", scope: "posts" }),
      () => callTool("submit_leads", { queriesRun: ["scheduling tool double booking"], leads: [
        dated(POSTS.redditAsk!, 9, "asking", "reddit", POST_AGE_DAYS.redditAsk),
        dated(POSTS.redditPain!, 8, "complaining", "reddit", POST_AGE_DAYS.redditPain),
        dated(POSTS.hnAsk!, 7, "asking", "hackernews", POST_AGE_DAYS.hnAsk),
        dated(POSTS.hnArticle!, 4, "article", "hackernews", null),
      ] }),
      // The first drafts: one for each lead scoring 5 or more.
      () => callTool("submit_drafts", { drafts: [POSTS.redditAsk!, POSTS.redditPain!, POSTS.hnAsk!].map((post, index) => ({ leadUrl: post.url, text: `Reply ${index + 1}. ${DISCLOSURE}` })) }),
      () => ({ kind: "text", text: "I found 4 leads and wrote 3 drafts." }),
    ], {
      "Find 1 more": [
        // Tavily holds this search's answer (below): the step runs while the panel shows it.
        () => callTool("search_tavily", { query: "booking links agencies", scope: "posts", timeRange: "month" }),
        () => callTool("submit_leads", { queriesRun: ["booking links agencies"], leads: [dated(POSTS.xPost!, 6, "complaining", "x", 3)] }),
        () => callTool("submit_drafts", { drafts: [{ leadUrl: POSTS.xPost!.url, text: `Reply for the newly added lead. ${DISCLOSURE}` }] }),
        () => ({ kind: "text", text: "I added 1 lead from the last month and drafted a reply." }),
      ],
      "newest first": [
        () => callTool("rank_leads", { leadUrls: [POSTS.xPost!.url, POSTS.redditAsk!.url, POSTS.redditPain!.url, POSTS.hnAsk!.url, POSTS.hnArticle!.url] }),
        () => ({ kind: "text", text: "Now newest first; the undated one is last." }),
      ],
      "shorter": [
        () => callTool("rewrite_drafts", { drafts: [{ leadUrl: POSTS.xPost!.url, text: `Short. ${DISCLOSURE}` }] }),
        () => ({ kind: "text", text: "The first draft is shorter now." }),
      ],
      "keep looking": [heldBy(stopHeld, callTool("search_tavily", { query: "late", scope: "posts" })), () => ({ kind: "text", text: "late" })],
      // The model refuses the call: the turn fails (contract 7: its one end is ERROR). Last: the native runtime carries a
      // failed turn's message into the next request, which must still match its own key first.
      "Fail please": [() => ({ kind: "error", status: 400 })],
    }));
    const titles = async (): Promise<string[]> => app().locator("article.lead a.lead-title").allInnerTexts();
    const panel = app().locator('[data-testid="agent-chat-panel"]');
    const log = app().locator('[data-testid="agent-chat-log"]');
    const sendInPanel = async (message: string): Promise<void> => {
      await app().locator('[data-testid="agent-chat-input"]').fill(message);
      await app().locator('[data-testid="agent-chat-send"]').click();
    };

    // A sentence of several words goes in the box; its count shows near the limit only.
    await app().locator("#request").fill(sentence);
    await app().locator("#start-button").click();
    await waitForEnded(sentence, "done", 1);
    const { search } = await waitFor("the search in the list", () => searchOf(sentence));
    await waitWorkEnded(environment, search.searchId);
    await waitFor("the leads", async () => (await app().locator("article.lead").count()) === 4);
    // Ages: in words, an exact date in the tooltip, amber past six months; "Date unknown" for none.
    const dates = app().locator('[data-testid="lead-date"]');
    expect((await dates.allInnerTexts()).map((entry: string) => entry.trim())).toEqual(["12 days ago", "5 weeks ago", "7 months ago", "Date unknown"]);
    expect(await dates.nth(0).getAttribute("title")).toMatch(/^Posted [A-Z][a-z]+ \d{1,2}, \d{4}$/);
    expect(await dates.nth(2).getAttribute("class")).toContain("lead-date-old");
    expect(await dates.nth(1).getAttribute("class")).not.toContain("lead-date-old");
    await shot("UI-789-01-01-dated-leads.png");

    // No top row of its own: the page starts with its hero (autobyteus-830). The chat button's facts are asserted below,
    // after one opening: whether this instant scripted answer carries the unseen dot depends on the page's event
    // connection being up first.
    expect(await app().locator(".hero").evaluate((hero: Element) => hero.getBoundingClientRect().top + window.scrollY), "nothing above the hero").toBe(0);
    expect(await text(app().locator("body"))).not.toContain("nothing is posted");

    // The chat: the launcher opens the panel with the search's conversation; the first message is only the user's sentence.
    await app().locator('[data-testid="agent-chat-launcher"]').click();
    await panel.waitFor({ state: "visible", timeout: 30_000 });
    await log.locator(".abc-user").first().waitFor({ timeout: 30_000 });
    expect(await text(log.locator(".abc-user .abc-bubble").first())).toBe(sentence);
    expect(await text(log.locator(".abc-agent .abc-text").last())).toBe("I found 4 leads and wrote 3 drafts.");
    expect(await text(log)).not.toContain("Settings for this search");
    await shot("UI-789-01-02-chat-open.png");
    expect(await app().locator('[data-testid="agent-chat-input"]').getAttribute("placeholder")).toBe("Ask about these leads");
    // Keyboard: Escape closes the chat, focus returns to the button, Enter opens it again.
    await app().locator('[data-testid="agent-chat-input"]').press("Escape");
    await panel.waitFor({ state: "hidden", timeout: 10_000 });
    expect(await app().locator('[data-testid="agent-chat-launcher"]').evaluate((button: HTMLElement) => document.activeElement === button)).toBe(true);
    // Idle, with the answer read: a round icon with no words and no dot; its label is its name and tooltip.
    await app().locator('[data-testid="agent-chat-launcher"]').evaluate((button: HTMLElement) => button.blur());
    await page.mouse.move(0, 0);
    await sleep(400); // past the button's 160 ms colour transition, so the screenshot shows its resting look
    expect(await app().getByRole("button", { name: "Chat with the agent", exact: true }).getAttribute("data-testid")).toBe("agent-chat-launcher");
    expect(await launcherFacts()).toMatchObject({ name: "Chat with the agent", title: "Chat with the agent", words: "", width: 48, height: 48, radius: "50%", right: 24, bottom: 24, icon: true, spinner: false, dotAt: null });
    await shot("UI-830-01-launcher-idle.png");
    await app().locator('[data-testid="agent-chat-launcher"]').press("Enter");
    await panel.waitFor({ state: "visible", timeout: 10_000 });

    // "Find 1 more": the steps show while it works, in Lead Radar's words; the new lead and its draft appear without a reload, with notes and Show.
    environment.tavily.setBehavior(async (call, corpus) => {
      if (call.body.query === "booking links agencies") await findHeld.promise;
      return answerFromCorpus(call, corpus);
    });
    await sendInPanel("Find 1 more from the last month");
    await app().locator('[data-testid="agent-chat-working"]').waitFor({ state: "visible", timeout: 60_000 });
    await waitFor("the step in Lead Radar's words", async () => (await text(app().locator('[data-testid="agent-chat-working"]'))).includes("Searching posts for “booking links agencies” (last month)") || null, 60_000);
    expect(await app().locator('#detail [data-testid="status-working"]').count(), "the search's pill says Working").toBe(1);
    await shot("UI-789-01-03-working.png");

    // The chat closed while the agent works: the button is white with a spinner, named "Agent working…", and opens the chat.
    await app().locator('[data-testid="agent-chat-close"]').click();
    await page.mouse.move(0, 0);
    await waitFor("the working button", async () => (await launcherFacts()).background === "rgb(255, 255, 255)" || null, 10_000);
    expect(await launcherFacts()).toMatchObject({ name: "Agent working…", title: "Agent working…", words: "", width: 48, height: 48, radius: "50%", icon: false, spinner: true, dotAt: null });
    await shot("UI-830-02-launcher-working.png");
    await app().getByRole("button", { name: "Agent working…", exact: true }).click();
    await app().locator('[data-testid="agent-chat-working"]').waitFor({ state: "visible", timeout: 10_000 });
    await app().locator('[data-testid="agent-chat-close"]').click();
    findHeld.release();
    // The reply arrives while the chat is closed: the icon is back, with the dot on the edge, until the chat is opened.
    await page.mouse.move(0, 0);
    await waitFor("the unseen reply on the button", async () => (await launcherFacts()).dotAt, 60_000);
    await sleep(400); // past the colour transition; the shade is not asserted (Chromium can keep :hover on a re-shown button)
    const replied = await launcherFacts();
    expect(replied).toMatchObject({ name: "Chat with the agent, new reply", title: "Chat with the agent, new reply", words: "", width: 48, height: 48, icon: true, spinner: false, dotAt: { top: 2, right: 2 } });
    expect(replied.background, "no longer the white working button").not.toBe("rgb(255, 255, 255)");
    await shot("UI-830-03-launcher-new-reply.png");
    await app().locator('[data-testid="agent-chat-launcher"]').click();
    await app().locator('[data-testid="agent-chat-close"]').click();
    expect(await launcherFacts()).toMatchObject({ name: "Chat with the agent", spinner: false, dotAt: null });
    await app().locator('[data-testid="agent-chat-launcher"]').click();
    await panel.waitFor({ state: "visible", timeout: 10_000 });

    await waitFor("the new lead without a reload", async () => (await app().locator("article.lead").count()) === 5, 60_000);
    await log.locator(".abc-note", { hasText: "1 new lead added" }).waitFor({ timeout: 60_000 });
    await log.locator(".abc-note", { hasText: "1 reply draft added" }).waitFor({ timeout: 60_000 });
    await log.locator(".abc-agent .abc-text", { hasText: "I added 1 lead from the last month and drafted a reply." }).waitFor({ timeout: 60_000 });
    expect((await titles()).at(-1), "added after the others").toBe(POSTS.xPost!.title);
    await log.locator(".abc-note", { hasText: "1 new lead added" }).getByRole("button", { name: "Show" }).click();
    const added = app().locator("article.lead").last();
    await waitFor("Show highlights the new lead", async () => ((await added.getAttribute("class")) ?? "").includes("flash") || null, 10_000);
    // It scrolls (smoothly) to 16 px below the top edge: no sticky row is left (autobyteus-830).
    await expect.poll(() => added.evaluate((lead: Element) => lead.getBoundingClientRect().top), { timeout: 10_000, message: "Show leaves the new lead 16 px below the top edge" })
      .toSatisfy((top: number) => Math.abs(top - 16) <= 1);
    await shot("UI-789-01-04-new-lead-shown.png");
    await waitWorkEnded(environment, search.searchId);

    // Another order, live.
    await sendInPanel("Show the newest first");
    await waitFor("the agent's order", async () => (await titles())[0] === POSTS.xPost!.title || null, 60_000);
    expect(await titles()).toEqual([POSTS.xPost!, POSTS.redditAsk!, POSTS.redditPain!, POSTS.hnAsk!, POSTS.hnArticle!].map((post) => post.title));
    await log.locator(".abc-note", { hasText: "Leads ranked again" }).waitFor({ timeout: 60_000 });
    await shot("UI-789-01-05-reranked.png");
    await waitWorkEnded(environment, search.searchId);

    // A rewrite after an approval: the draft waits for a decision again, and the note says so.
    const draftRows = app().locator("article.draft[data-draft-id]");
    const firstDraft = draftRows.first();
    expect(await text(firstDraft.locator(".draft-context"))).toContain(POSTS.xPost!.title);
    const firstDraftId = await firstDraft.getAttribute("data-draft-id");
    const beforeRewrite = await draftRows.locator(".draft-text").allInnerTexts();
    expect(beforeRewrite).toHaveLength(4);
    expect(beforeRewrite[0]).toBe(`Reply for the newly added lead. ${DISCLOSURE}`);
    await firstDraft.getByRole("button", { name: "Approve" }).click();
    await firstDraft.locator(".pill-success", { hasText: "Approved" }).waitFor();
    await sendInPanel("Make the first draft shorter");
    await log.locator(".abc-note", { hasText: "1 draft rewritten · waiting for your decision again" }).waitFor({ timeout: 60_000 });
    await firstDraft.locator(".draft-text", { hasText: "Short." }).waitFor({ timeout: 30_000 });
    expect(await firstDraft.getAttribute("data-draft-id")).toBe(firstDraftId);
    expect(await draftRows.locator(".draft-text").allInnerTexts()).toEqual([`Short. ${DISCLOSURE}`, ...beforeRewrite.slice(1)]);
    expect(await firstDraft.locator(".pill-success", { hasText: "Approved" }).count(), "no longer approved").toBe(0);
    await shot("UI-789-01-06-rewritten.png");
    await waitWorkEnded(environment, search.searchId);

    // A chat turn the model fails, five times (Known Risk 6: the panel settles at the live ERROR and reads the newest page
    // at once; the turn's TURN_FAILURE must be there, or the error line would vanish until the next settle). Each time:
    // the error line shows live, and it is still there through the settle and 3 s after; the search stays as it was.
    const errors = log.locator('[data-testid="agent-chat-turn-failure"]');
    const leadsBeforeFailures = await titles();
    const failureSamples: Array<{ round: number; shownMs: number; lowestAfterShown: number; expected: number }> = [];
    for (let round = 1; round <= 5; round += 1) {
      const before = await errors.count();
      const sentAt = Date.now();
      await sendInPanel(`Fail please ${round}`);
      await waitFor(`the failed turn's error line (${round})`, async () => (await errors.count()) > before || null, 60_000, 25);
      const shownMs = Date.now() - sentAt;
      let lowest = Number.MAX_SAFE_INTEGER;
      let quietSince = 0;
      const until = Date.now() + 60_000;
      while (Date.now() < until) {
        lowest = Math.min(lowest, await errors.count());
        const working = await app().locator('[data-testid="agent-chat-working"]').isVisible();
        if (working) quietSince = 0;
        else if (quietSince === 0) quietSince = Date.now();
        else if (Date.now() - quietSince > 3_000) break;
        await sleep(25);
      }
      failureSamples.push({ round, shownMs, lowestAfterShown: lowest, expected: before + 1 });
      await waitWorkEnded(environment, search.searchId);
    }
    console.log("UI-789-01 failed chat turns (Known Risk 6):", JSON.stringify(failureSamples), "line:", JSON.stringify(await text(errors.last())));
    expect(failureSamples.filter((sample) => sample.lowestAfterShown < sample.expected), "an error line that vanished after it showed").toEqual([]);
    expect(await titles(), "a failed chat turn changes no lead").toEqual(leadsBeforeFailures);
    expect((await environment.detail(search.searchId))).toMatchObject({ status: "done", working: false });
    await shot("UI-789-01-06b-failed-turns.png");

    // Stop from the panel during chat work: the work ends, everything found stays, the late call changes nothing.
    const kept = await titles();
    await sendInPanel("Please keep looking");
    await app().locator('[data-testid="agent-chat-working"]').waitFor({ state: "visible", timeout: 60_000 });
    await app().locator('[data-testid="agent-chat-send"][aria-label="Stop"]').click();
    await log.locator(".abc-stopped").waitFor({ timeout: 60_000 });
    expect(await text(log.locator(".abc-stopped").last())).toBe("Stopped. What the agent found so far is kept.");
    await waitFor("the Working pill to go", async () => (await app().locator('[data-testid="status-working"]').count()) === 0 || null, 30_000);
    const tavilyBefore = environment.tavily.calls.length;
    stopHeld.release();
    await sleep(2_000);
    expect(environment.tavily.calls.length, "the late search reached nothing").toBe(tavilyBefore);
    expect(await titles()).toEqual(kept);
    expect((await environment.detail(search.searchId)).status).toBe("done");
    await shot("UI-789-01-07-stopped.png");

    // A reload: the conversation reads back from the node, the order and the ages stay.
    await page.reload({ waitUntil: "domcontentloaded", timeout: 120_000 });
    await reenterAfterReload();
    await app().locator("article.lead").first().waitFor({ timeout: 60_000 });
    const index = (await searchOf(sentence))!.index;
    await app().locator(".history-item").nth(index).click();
    await waitFor("the search's leads", async () => (await titles()).length === 5 || null, 60_000);
    expect(await titles()).toEqual(kept);
    await app().locator('[data-testid="agent-chat-launcher"]').click();
    await log.locator(".abc-agent .abc-text", { hasText: "The first draft is shorter now." }).waitFor({ timeout: 60_000 });
    expect(await log.locator(".abc-user").count()).toBe(10);
    expect(await log.locator('[data-testid="agent-chat-turn-failure"]').count(), "the five failed turns read back from history").toBe(5);
    await shot("UI-789-01-08-after-reload.png");
    await app().locator('[data-testid="agent-chat-close"]').click();
  }, 900_000);

  it("UI-789-02: a failed turn already ended when Send returns shows its error and clears Working without a reload", async () => {
    await ensureEntered();
    const request = "a search whose reply ends before Send returns";
    environment.model.setScript(finishingScript());
    await startFromPage(request);
    await waitForEnded(request, "done", 1);
    const { search } = (await searchOf(request))!;
    await waitWorkEnded(environment, search.searchId);
    await app().locator("#detail .detail-request", { hasText: request }).waitFor();
    const log = app().locator('[data-testid="agent-chat-log"]');
    if (!(await log.isVisible())) await app().locator('[data-testid="agent-chat-launcher"]').click();
    await log.locator(".abc-user .abc-bubble", { hasText: request }).waitFor();
    const errors = log.locator('[data-testid="agent-chat-turn-failure"]');
    expect(await errors.count()).toBe(0);

    // Keep the actual 200 reply in transit until this fast turn is in history and the binding has ended.
    // The panel has no live connection yet. It must still recover the result, without sending again.
    environment.model.setScript(() => ({ kind: "error", status: 400 }));
    const message = "Fail before live attach";
    const release = gate();
    let status = 0;
    await page.route("**/backend/commands/sendChatMessage", async (route: Json) => {
      const response = await route.fetch();
      status = response.status();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await app().locator('[data-testid="agent-chat-input"]').fill(message);
      await app().locator('[data-testid="agent-chat-send"][aria-label="Send"]').click();
      await waitFor("the command to return to the network gate", () => status || null);
      expect(status).toBe(200);
      await waitWorkEnded(environment, search.searchId);
      const history = await conversationOf(environment, search.searchId);
      expect(history).toMatchObject({ ended: true, working: false });
      expect(history.entries.slice(-2)).toMatchObject([{ kind: "USER_MESSAGE", text: message }, { kind: "TURN_FAILURE" }]);
      console.log("UI-789-02 before releasing Send: HTTP 200, ended, not working, user message and failure stored");
    } finally {
      release.release();
    }

    await errors.waitFor({ state: "visible", timeout: 60_000 });
    await app().locator('[data-testid="agent-chat-working"]').waitFor({ state: "hidden", timeout: 60_000 });
    expect(await errors.count()).toBe(1);
    expect(await errors.locator('[data-testid="agent-chat-continue"]').count()).toBe(1);
    expect(await log.locator(".abc-user .abc-bubble", { hasText: message }).count()).toBe(1);
    await app().locator('[data-testid="agent-chat-close"]').click();
  }, 300_000);

  it("API-36: nothing the browser saw or stored holds the key, and the page's browser errors are none", async () => {
    await sleep(500);
    const dom = (await page.content()) as string;
    const frameDom = (await app().locator("body").innerHTML()) as string;
    const storage = (await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))) as string;
    expect(dom.includes(key)).toBe(false);
    expect(frameDom.includes(key)).toBe(false);
    expect(storage.includes(key)).toBe(false);
    expect(consoleLines.filter((line) => line.includes(key))).toEqual([]);
    // The one place the key legitimately appears in a request is where the user sends it: the settings PUT.
    const carrying = requestsSeen.filter((request) => request.body.includes(key));
    expect(carrying.length).toBeGreaterThan(0);
    for (const request of carrying) {
      expect(request.method).toBe("PUT");
      expect(request.url.endsWith("/configuration")).toBe(true);
    }
    expect(responsesSeen.filter((response) => response.body.includes(key)).map((response) => response.url)).toEqual([]);
    expect(filesHolding([environment.packageRoot, ...environment.roots()], key)).toEqual([]);
    for (const request of environment.model.requests) expect(request.body.includes(key) || request.headers.includes(key)).toBe(false);
    expect(environment.tavily.calls.every((call) => call.authorization === `Bearer ${key}`)).toBe(true);
    // Responses with an error status: the node's own refusals "database is locked" (its storage check does not wait for
    // a writer, follow-up FU-005) are counted and reported; any other error status is a failure.
    const refusals = responsesSeen.filter((response) => response.status === 500 && /database is locked/.test(response.body));
    // The one refusal the journey caused on purpose: API-39 starts a search with no site chosen, and a refused command reaches the
    // page as HTTP 500 with Lead Radar's message.
    const intended = responsesSeen.filter((response) => response.status === 500 && /backend\/commands\/startSearch$/.test(response.url) && response.body.includes(NO_SITE_REFUSAL));
    expect(intended, "API-39's refused startSearch").toHaveLength(1);
    const other = responsesSeen.filter((response) => response.status >= 400 && !refusals.includes(response) && !intended.includes(response) && !/favicon/.test(response.url));
    console.log(`API-36: ${responsesSeen.length} responses, ${refusals.length} refused by the node itself with "database is locked" (FU-005), ${intended.length} intended refusal, ${other.length} other errors`);
    expect(other.map((response) => `${response.status} ${response.url}`)).toEqual([]);
    // Browser errors: none from the application's page. Two kinds come from outside it and are listed, not failed:
    // the node's refusals above (the browser logs each as a failed resource) and Studio's own calls (runtime
    // availability, and the application list when a navigation aborts it in flight).
    const outsideTheApplication = (entry: string): boolean =>
      /Failed to load resource: the server responded with a status of 500/.test(entry) || /Failed to fetch runtime availabilities/.test(entry) || /^console: Failed to fetch applications: ApolloError: Failed to fetch/.test(entry) || /favicon/.test(entry);
    console.log("API-36 browser errors listed (outside the application):", JSON.stringify(browserErrors.filter(outsideTheApplication)));
    expect(browserErrors.filter((entry) => !outsideTheApplication(entry))).toEqual([]);
  }, 120_000);
});
