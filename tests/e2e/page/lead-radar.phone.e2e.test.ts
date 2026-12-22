/**
 * Lead Radar on a paired phone: AutoByteus's phone bundle, Lead Radar opened from its Applications screen, the search and
 * its chat in the phone's chat sheet (autobyteus-789 AC-005 on the phone, DEC-010; the panel's phone sheet).
 *
 * The node, the scripted model and the Tavily stand-in are the ones of `lead-radar.e2e.test.ts`. The node serves the
 * phone bundle at `/mobile` (from the AutoByteus worktree's `autobyteus-web/dist/public`, `pnpm -C autobyteus-web
 * build:mobile-web`). A headless Chromium at 390×844 (touch) is the phone: it reaches the node at a private-network
 * address (192.168.77.31, mapped to 127.0.0.1) and pairs through Phone Access as a person does, then:
 *
 *   PHONE-789-01 Applications → Lead Radar opens full screen; a sentence search from the phone ends with its dated leads;
 *                the launcher opens the chat as a half sheet over the bottom of the page, full width, the results in view
 *                above it; a tap in the chat box makes it tall, Send brings it back to half; the reply streams in and
 *                nothing else changes; "Find 1 more": the new lead appears behind the sheet, its note's Show shrinks the
 *                sheet to its bar (peek) with the lead in view, a tap on the bar brings back half; another order re-ranks
 *                the leads live; the handle toggles tall and half; × closes it; no sideways scroll at 390 px. Also
 *                (autobyteus-830, needs SDK 0.4.2): no top row of its own, Show leaves the lead 16 px below the top,
 *                the chat button is a 52 px round icon, with the unseen-reply dot after the search's answer and without it
 *                once read, and the chat box's hint is whole on one line.
 *
 * The dot is set only for a reply the page sees end live, so the search's last reply is held until the chat panel is
 * connected to the search's run (the node's READY frame).
 *
 * Gate: RUN_LEAD_RADAR_E2E=1, AUTOBYTEUS_SERVER_DIR (a built `autobyteus-server-ts`), AUTOBYTEUS_WEB_DIR (its
 * `autobyteus-web`, for Playwright, with the phone bundle built). A Codex login as for the other suites. Screenshots go
 * to LEAD_RADAR_E2E_SHOTS when it is set.
 * Run: RUN_LEAD_RADAR_E2E=1 AUTOBYTEUS_SERVER_DIR=<..> AUTOBYTEUS_WEB_DIR=<..> npx vitest run tests/e2e/page/lead-radar.phone.e2e.test.ts --no-watch
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST_AGE_DAYS, POSTS, dayOf, quoteOf } from "../support/corpus.js";
import { PROFILE_WITH_SITE, callTool, e2eEnabled, gate, heldBy, makeSyntheticKey, searchThenChat, startEnvironment, waitFor, waitWorkEnded, type Environment, type Json } from "../support/harness.js";
import { answerFromCorpus } from "../support/tavily-stub.js";
import { loadBrowser } from "../support/studio-web.js";

const webDir = process.env.AUTOBYTEUS_WEB_DIR;
const shotsDir = process.env.LEAD_RADAR_E2E_SHOTS;
const phoneBundle = webDir ? path.join(webDir, "dist", "public", "index.html") : "";
const PHONE_HOST = "192.168.77.31";
const WIDTH = 390;
const HEIGHT = 844;
const key = makeSyntheticKey();
const DISCLOSURE = "disclosure: I'm Ryan and I work on Cal.com";
const SENTENCE = "cal.com: small agencies that lose calls to double booking";

let environment: Environment;
let browser: Json;
let page: Json;
const browserErrors: string[] = [];
/** The types of the frames the node sent the chat panel on its connection to a run (READY once it is live). */
const chatFrames: string[] = [];

const sel = (id: string): string => `[data-testid="${id}"]`;
const shot = async (name: string): Promise<void> => {
  if (!shotsDir) return;
  fs.mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: path.join(shotsDir, name) });
};
/** Lead Radar's page: the sandboxed frame of the phone's application screen. */
const app = (): Json => page.frameLocator('iframe[src*="/application-pages/"]').first();
const appFrame = (): Json => page.frames().find((frame: Json) => frame.url().includes("/application-pages/") && frame.url().includes("/assets/"));
const text = async (locator: Json): Promise<string> => ((await locator.innerText()) as string).replace(/\s+/g, " ").trim();
const dated = (post: Json, score: number, kind: string, platform: string, days: number | null): Json => ({
  url: post.url, platform, title: post.title, quote: quoteOf(post, 0, 10), reason: `Reason ${score}`, score, kind, ...(days === null ? {} : { postedAt: dayOf(days) }),
});

describe.skipIf(!e2eEnabled || !webDir || !fs.existsSync(phoneBundle))("Lead Radar on a paired phone (autobyteus-789)", () => {
  beforeAll(async () => {
    environment = await startEnvironment();
    environment.tavily.setBehavior(answerFromCorpus);
    expect((await environment.configure([{ key: "tavilyApiKey", action: "SET_SECRET", secret: key }])).status).toBe(200);
    // Phone Access, a pairing on the local network, as the computer offers it.
    const node = environment.node;
    const port = new URL(node.baseUrl).port;
    const phoneOrigin = `http://${PHONE_HOST}:${port}`;
    expect((await node.rest("PUT", "/remote-access/settings", { phoneAccessEnabled: true })).status).toBe(200);
    const pairing = await node.rest("POST", "/remote-access/pairing-sessions", { connectionWay: "local_network", serverBaseUrl: phoneOrigin, serverName: "Lead Radar Phone Test", trustedPrivateHttpAcknowledged: true });
    expect(pairing.status, JSON.stringify(pairing.body).slice(0, 200)).toBe(201);
    const { chromium, executablePath } = loadBrowser(webDir!);
    browser = await chromium.launch({ headless: true, executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage", `--host-resolver-rules=MAP ${PHONE_HOST} 127.0.0.1`] });
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC" });
    page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("console", (message: Json) => { if (message.type() === "error") browserErrors.push(message.text()); });
    page.on("pageerror", (error: Json) => browserErrors.push(`pageerror ${error.message}`));
    page.on("websocket", (socket: Json) => socket.on("framereceived", ({ payload }: Json) => {
      const frame = String(payload);
      if (frame.includes('"autobyteus.application-agent-communication.v1"')) chatFrames.push((JSON.parse(frame) as { type: string }).type);
    }));
    await page.goto(pairing.body.mobileUrl, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.locator(sel("mobile-pair-button")).click({ timeout: 60_000 });
    await page.locator(sel("mobile-run-list")).waitFor({ timeout: 60_000 });
  }, 600_000);

  afterAll(async () => {
    if (browserErrors.length) console.log("PHONE-789 browser errors:", JSON.stringify(browserErrors.map((line) => line.replace(/pp\.device_[0-9a-f]+\.[A-Za-z0-9_-]+/g, "pp.…")).slice(0, 20)));
    await browser?.close().catch(() => undefined);
    await environment?.cleanup();
  }, 120_000);

  it("PHONE-789-01: Lead Radar on the phone: a search, then its chat as the phone's sheet: half, tall while typing, a reply, Show shrinks it to its bar, a live re-rank, close", async () => {
    const answer = gate();
    environment.model.setScript(searchThenChat([
      () => callTool("submit_profile", PROFILE_WITH_SITE),
      () => callTool("search_tavily", { query: "scheduling tool double booking", scope: "posts" }),
      () => callTool("submit_leads", { queriesRun: ["scheduling tool double booking"], leads: [
        dated(POSTS.redditAsk!, 9, "asking", "reddit", POST_AGE_DAYS.redditAsk),
        dated(POSTS.redditPain!, 8, "complaining", "reddit", POST_AGE_DAYS.redditPain),
        dated(POSTS.hnAsk!, 7, "asking", "hackernews", POST_AGE_DAYS.hnAsk),
      ] }),
      // A draft for each lead scoring 5 or more (Lead Radar's rule).
      () => callTool("submit_drafts", { drafts: [POSTS.redditAsk!, POSTS.redditPain!, POSTS.hnAsk!].map((post, index) => ({ leadUrl: post.url, text: `Reply ${index + 1}. ${DISCLOSURE}` })) }),
      heldBy(answer, { kind: "text", text: "I found 3 leads and wrote 3 drafts." }),
    ], {
      "Which lead": [() => ({ kind: "text", text: "The Reddit question about double booking: they are asking for a tool right now." })],
      "Find 1 more": [
        () => callTool("search_tavily", { query: "booking links agencies", scope: "posts", timeRange: "month" }),
        () => callTool("submit_leads", { queriesRun: ["booking links agencies"], leads: [dated(POSTS.xPost!, 6, "complaining", "x", 3)] }),
        () => callTool("submit_drafts", { drafts: [{ leadUrl: POSTS.xPost!.url, text: `Reply 4. ${DISCLOSURE}` }] }),
        () => ({ kind: "text", text: "I added 1 lead from the last month and drafted a reply." }),
      ],
      "newest first": [
        () => callTool("rank_leads", { leadUrls: [POSTS.xPost!.url, POSTS.redditAsk!.url, POSTS.redditPain!.url, POSTS.hnAsk!.url] }),
        () => ({ kind: "text", text: "Now newest first." }),
      ],
    }));
    const titles = async (): Promise<string[]> => app().locator("article.lead a.lead-title").allInnerTexts();
    const panel = app().locator(sel("agent-chat-panel"));
    const log = app().locator(sel("agent-chat-log"));
    const panelFacts = async (): Promise<Json> => {
      const frame = appFrame();
      return frame.evaluate(() => {
        const element = document.querySelector('[data-testid="agent-chat-panel"]') as HTMLElement | null;
        const box = element?.getBoundingClientRect();
        return {
          shown: Boolean(element && !element.hidden), size: element?.classList.contains("abc-peek") ? "peek" : element?.classList.contains("abc-tall") ? "tall" : "half",
          top: box ? Math.round(box.top) : null, height: box ? Math.round(box.height) : null, width: box ? Math.round(box.width) : null,
          viewport: { width: window.innerWidth, height: window.innerHeight },
          launcher: !(document.querySelector('[data-testid="agent-chat-launcher"]') as HTMLElement | null)?.hidden,
          scroll: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
        };
      });
    };
    /** Waits for the sheet's size to settle at `size` (its height animates). */
    const settled = async (size: string): Promise<Json> => {
      let last: Json = {};
      await waitFor(`the sheet ${size}`, async () => {
        const first = await panelFacts();
        await new Promise((resolve) => setTimeout(resolve, 400));
        last = await panelFacts();
        return last.size === size && first.height === last.height ? last : null;
      }, 15_000);
      return last;
    };

    /** The chat button as the user meets it: its name and tooltip, words, unseen-reply dot, size and place (autobyteus-830). */
    const launcherFacts = (): Promise<Json> => appFrame().evaluate(() => {
      const button = document.querySelector('[data-testid="agent-chat-launcher"]') as HTMLElement;
      const box = button.getBoundingClientRect();
      return {
        name: button.getAttribute("aria-label"), title: button.title, words: button.innerText.trim(), dot: Boolean(button.querySelector(".abc-dot")),
        width: box.width, height: box.height, radius: getComputedStyle(button).borderRadius,
        right: document.documentElement.clientWidth - box.right, bottom: document.documentElement.clientHeight - box.bottom,
      };
    });
    /** A 52 px round icon with no words at the bottom right. */
    const roundButton = { words: "", width: 52, height: 52, radius: "50%", right: 16, bottom: 16 };

    // Applications → Lead Radar, full screen. Studio up to 1.5.19 has an Applications button on the run
    // list; later phones keep Applications in the run list's menu. Only one of the two exists.
    const button = page.locator(sel("mobile-applications-button"));
    const menu = page.locator(sel("mobile-menu-button"));
    await button.or(menu).first().waitFor();
    if (await button.count()) {
      await button.click();
    } else {
      await menu.click();
      await page.locator(sel("mobile-menu-applications")).click();
    }
    await page.locator(sel(`mobile-application-row-${environment.applicationId}`)).click();
    await waitFor("Lead Radar open on the phone", async () => (await page.locator(sel("mobile-application-screen")).getAttribute("data-state")) === "open" || null, 120_000);
    await app().locator("#request").waitFor({ timeout: 120_000 });
    await shot("PHONE-789-01-01-lead-radar.png");

    // A sentence search from the phone.
    await app().locator("#request").tap();
    await app().locator("#request").fill(SENTENCE);
    await app().locator("#start-button").tap();
    await waitFor("the chat live on the search's run", () => chatFrames.includes("READY"), 60_000);
    answer.release();
    const search =await waitFor("the search to end", async () => ((await environment.query("listSearches")) as Json[]).find((entry) => entry.request === SENTENCE && entry.status !== "running") ?? null, 120_000)
      .catch(async (error) => {
        await shot("PHONE-789-01-00-search-not-ended.png");
        console.log("PHONE-789-01 searches:", JSON.stringify(await environment.query("listSearches")).slice(0, 1500));
        throw error;
      });
    expect(search.status, JSON.stringify(await environment.detail(search.searchId)).slice(0, 800)).toBe("done");
    await waitWorkEnded(environment, search.searchId);
    await waitFor("the leads", async () => (await app().locator("article.lead").count()) === 3 || null, 60_000);
    const leadsBefore = await titles();
    await shot("PHONE-789-01-02-results.png");

    // No top row of its own: the page starts with its hero. The search's answer arrived with the chat closed: the chat
    // button, a round icon, carries the unseen-reply dot (autobyteus-830).
    expect(await app().locator(".hero").evaluate((hero: Element) => hero.getBoundingClientRect().top + window.scrollY), "nothing above the hero").toBe(0);
    await waitFor("the unseen reply on the button", async () => (await launcherFacts()).dot, 30_000);
    expect(await launcherFacts()).toEqual({ ...roundButton, name: "Chat with the agent, new reply", title: "Chat with the agent, new reply", dot: true });

    // The launcher opens the chat as a half sheet: full width at the bottom, the results above it in view.
    await app().locator(sel("agent-chat-launcher")).tap();
    await panel.waitFor({ state: "visible", timeout: 30_000 });
    const half = await settled("half");
    await log.locator(".abc-agent .abc-text", { hasText: "I found 3 leads and wrote 3 drafts." }).waitFor({ timeout: 30_000 });
    expect(await text(log.locator(".abc-user .abc-bubble").first())).toBe(SENTENCE);
    expect(half.width, "full width").toBe(half.viewport.width);
    expect(half.top + half.height, "at the bottom").toBeGreaterThanOrEqual(half.viewport.height - 1);
    expect(half.height, "half: min(58dvh, 520px)").toBeLessThanOrEqual(Math.min(Math.round(half.viewport.height * 0.58), 520) + 1);
    expect(half.top, "the results stay in view above").toBeGreaterThan(half.viewport.height * 0.3);
    expect(half.launcher, "the launcher hides while the chat is open").toBe(false);
    await shot("PHONE-789-01-03-sheet-half.png");
    // The empty box shows the whole hint on one line.
    const hint = await appFrame().evaluate(() => {
      const input = document.querySelector('[data-testid="agent-chat-input"]') as HTMLTextAreaElement;
      const style = getComputedStyle(input);
      const context = document.createElement("canvas").getContext("2d")!;
      context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return {
        placeholder: input.placeholder, value: input.value, textWidth: Math.ceil(context.measureText(input.placeholder).width),
        room: input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), scrollHeight: input.scrollHeight, clientHeight: input.clientHeight,
        lineHeight: parseFloat(style.lineHeight), padding: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
      };
    });
    console.log("PHONE-789-01 hint:", JSON.stringify(hint));
    expect(hint).toMatchObject({ placeholder: "Ask about these leads", value: "" });
    expect(hint.textWidth, "the whole hint fits the box").toBeLessThanOrEqual(hint.room);
    // One line: the box's content is one line of text and its padding (1 px for rounding).
    expect(hint.scrollHeight, "one line").toBeLessThanOrEqual(hint.lineHeight + hint.padding + 1);
    // Application SDK 0.6.0 sizes the box when the chat opens, to scrollHeight, which on a border-box page leaves out the two
    // 1 px borders: that much is out of view (autobyteus-39 follow-ups FU-009, and FU-007 on the same element; not fixed in
    // 0.6.0). Allow no more, and go back to 0 when the SDK counts the borders.
    expect(hint.scrollHeight - hint.clientHeight, "only the borders out of view (FU-007/009)").toBeLessThanOrEqual(2);

    // A tap in the chat box makes it tall (typing); Send brings it back to half; the reply streams in, nothing else changes.
    await app().locator(sel("agent-chat-input")).tap();
    const tall = await settled("tall");
    expect(tall.height, "tall: the screen less 8 px").toBeGreaterThanOrEqual(tall.viewport.height - 9);
    await shot("PHONE-789-01-04-sheet-tall-typing.png");
    await app().locator(sel("agent-chat-input")).fill("Which lead should I answer first?");
    await app().locator(sel("agent-chat-send")).tap();
    await settled("half");
    await log.locator(".abc-agent .abc-text", { hasText: "The Reddit question about double booking" }).waitFor({ timeout: 60_000 });
    await waitWorkEnded(environment, search.searchId);
    expect(await titles(), "a question changes nothing").toEqual(leadsBefore);
    await shot("PHONE-789-01-05-reply.png");

    // "Find 1 more": the new lead appears behind the sheet; Show shrinks the sheet to its bar with the lead in view.
    await app().locator(sel("agent-chat-input")).fill("Find 1 more from the last month");
    await app().locator(sel("agent-chat-send")).tap();
    await waitFor("the new lead without a reload", async () => (await app().locator("article.lead").count()) === 4 || null, 60_000);
    const note = log.locator(".abc-note", { hasText: "1 new lead added" });
    await note.waitFor({ timeout: 60_000 });
    await waitWorkEnded(environment, search.searchId);
    await note.getByRole("button", { name: "Show" }).tap();
    const peek = await settled("peek");
    const added = app().locator("article.lead").last();
    // Show scrolls smoothly, and the scroll may start late: wait for where it ends, not for a still page. No sticky row is
    // left (autobyteus-830), so the lead comes to rest its scroll margin, 16 px, below the page's top edge.
    await expect.poll(() => added.evaluate((lead: Element) => lead.getBoundingClientRect().top), { timeout: 10_000, message: "Show leaves the new lead 16 px below the top edge" })
      .toSatisfy((top: number) => Math.abs(top - 16) <= 1);
    const addedBox: Json = await added.boundingBox();
    console.log("PHONE-789-01 show:", JSON.stringify({ leadTop: await added.evaluate((lead: Element) => lead.getBoundingClientRect().top), addedBox }));
    expect(peek.height, "peek: the bar only").toBeLessThan(120);
    expect(addedBox && addedBox.y >= 0 && addedBox.y + Math.min(addedBox.height, 80) <= peek.top, `the new lead in view above the bar ${JSON.stringify(addedBox)} ${JSON.stringify(peek)}`).toBe(true);
    await shot("PHONE-789-01-06-show-peek.png");
    await app().locator(`${sel("agent-chat-panel")} .abc-head .abc-titles`).tap();
    await settled("half");

    // Another order, live, behind the sheet.
    await app().locator(sel("agent-chat-input")).fill("Show the newest first");
    await app().locator(sel("agent-chat-send")).tap();
    await waitFor("the agent's order", async () => (await titles())[0] === POSTS.xPost!.title || null, 60_000);
    expect(await titles()).toEqual([POSTS.xPost!, POSTS.redditAsk!, POSTS.redditPain!, POSTS.hnAsk!].map((post) => post.title));
    await log.locator(".abc-agent .abc-text", { hasText: "Now newest first." }).waitFor({ timeout: 60_000 });
    await waitWorkEnded(environment, search.searchId);
    await shot("PHONE-789-01-07-reranked.png");

    // The handle toggles tall and half; × closes; the page does not scroll sideways.
    await app().locator(`${sel("agent-chat-panel")} .abc-handle`).tap();
    await settled("tall");
    await app().locator(`${sel("agent-chat-panel")} .abc-handle`).tap();
    const back = await settled("half");
    await app().locator(sel("agent-chat-close")).tap();
    await waitFor("the chat closed", async () => { const facts = await panelFacts(); return !facts.shown && facts.launcher ? facts : null; }, 10_000);
    const closed = await panelFacts();
    // Every reply was read in the open chat: the button is idle again, without the dot.
    expect(await launcherFacts()).toEqual({ ...roundButton, name: "Chat with the agent", title: "Chat with the agent", dot: false });
    console.log("PHONE-789-01 sheet:", JSON.stringify({ half, tall, peek, back, closed, addedBox }));
    expect(closed.scroll.scrollWidth, "no sideways scroll at 390 px").toBeLessThanOrEqual(closed.scroll.clientWidth);
    const outer = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
    expect(outer.scrollWidth, "the phone screen does not scroll sideways").toBeLessThanOrEqual(outer.clientWidth);
    await shot("PHONE-789-01-08-closed.png");
    const said = environment.everythingSaid().join("\n");
    expect(said.includes(key), "the key never reaches the node's output or answers").toBe(false);
  }, 600_000);
});
