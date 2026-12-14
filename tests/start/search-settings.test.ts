import type { ApplicationConfigurationSnapshot } from "@autobyteus/application-backend-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSearchLaunchService, buildLaunchMessage } from "../../src/backend/services/search-launch-service.js";
import { createSearchReadService } from "../../src/backend/services/search-read-service.js";
import { createSearchSettingsService } from "../../src/backend/services/search-settings-service.js";
import { unwatchSearchRun } from "../../src/backend/services/search-run-monitor.js";
import { createFakeAppContext, DEFAULT_SNAPSHOT, type FakeAppContext } from "../support/fake-app-context.js";

const snapshot = (
  values: Record<string, unknown> = {},
  tavilyApiKey: "SET" | "NOT_SET" | "UNAVAILABLE" = "SET",
): ApplicationConfigurationSnapshot =>
  ({ values: { ...DEFAULT_SNAPSHOT.values, ...values }, secrets: { tavilyApiKey } }) as ApplicationConfigurationSnapshot;

describe("Settings: what a new search uses", () => {
  let fake: FakeAppContext;
  const started: string[] = [];
  const settings = () => createSearchSettingsService(fake.context);
  const start = async (target = "cal.com") => {
    const { searchId } = await createSearchLaunchService(fake.context).start(target);
    started.push(searchId);
    return searchId;
  };
  const row = (searchId: string) =>
    fake.query<Record<string, unknown>>(
      "SELECT draft_tone, disclosure_name, platforms_json, max_leads, target_domain FROM searches WHERE search_id = ?",
      searchId,
    )[0]!;

  beforeEach(() => {
    fake = createFakeAppContext();
  });
  afterEach(async () => {
    for (const searchId of started.splice(0)) await unwatchSearchRun(searchId);
    fake.dispose();
  });

  describe("getSettings", () => {
    it("shows the defaults, with the key's state", async () => {
      expect(await settings().summary()).toEqual({
        draftTone: "friendly",
        disclosureName: null,
        platforms: ["reddit", "hackernews", "indiehackers", "stackoverflow", "quora", "x", "linkedin", "devto", "medium"],
        maxLeads: 20,
        tavilyKey: "set",
      });
    });

    it("shows a custom setting and never the key", async () => {
      fake.behavior.snapshot = snapshot({ disclosureName: "  Ryan  ", draftTone: "short", maxLeads: 5 });
      const summary = await settings().summary();
      expect(summary).toMatchObject({ disclosureName: "Ryan", draftTone: "short", maxLeads: 5, tavilyKey: "set" });
      expect(JSON.stringify(summary)).not.toContain("tvly");
      expect(fake.calls.resolvedSecrets).toEqual([]);
    });

    it("shows a key that is not set, and a key that cannot be read", async () => {
      fake.behavior.snapshot = snapshot({}, "NOT_SET");
      expect(await settings().summary()).toMatchObject({ tavilyKey: "notSet" });
      fake.behavior.snapshot = snapshot({}, "UNAVAILABLE");
      expect(await settings().summary()).toMatchObject({ tavilyKey: "unavailable" });
    });

    it("fails loudly when the snapshot carries no state for the key (the server always reports one)", async () => {
      fake.behavior.snapshot = { ...snapshot({}), secrets: {} };
      await expect(settings().summary()).rejects.toThrow(/no state for tavilyApiKey/);
    });

    it("treats a blank disclosure name as none and drops unknown platforms", async () => {
      fake.behavior.snapshot = snapshot({ disclosureName: "   ", platforms: ["reddit", "myspace"] });
      expect(await settings().summary()).toMatchObject({ disclosureName: null, platforms: ["reddit"] });
    });
  });

  describe("startSearch refusals write no row", () => {
    const refused = async (message: RegExp) => {
      await expect(createSearchLaunchService(fake.context).start("cal.com")).rejects.toThrow(message);
      expect(fake.query("SELECT 1 FROM searches")).toEqual([]);
      expect(fake.calls.startAgent).toEqual([]);
    };

    it("refuses an empty platform list", async () => {
      fake.behavior.snapshot = snapshot({ platforms: [] });
      await refused(/Choose at least one site to search in Lead Radar's settings\./);
    });

    it("refuses a key that is not set: there is no other way to search", async () => {
      fake.behavior.snapshot = snapshot({}, "NOT_SET");
      await refused(/^Add your Tavily API key in Lead Radar's settings\.$/);
    });

    it("refuses a key that cannot be read, with a different message", async () => {
      fake.behavior.snapshot = snapshot({}, "UNAVAILABLE");
      await refused(/^Lead Radar cannot read your Tavily key right now\. Try again in a moment\.$/);
    });

    it("refuses incomplete settings", async () => {
      fake.behavior.snapshot = snapshot({ draftTone: null });
      await refused(/settings are incomplete/);
      fake.behavior.snapshot = snapshot({ maxLeads: null });
      await refused(/settings are incomplete/);
    });

    it("checks the sites before the key, and the key before the slot", async () => {
      fake.behavior.snapshot = snapshot({ platforms: [] }, "NOT_SET");
      await expect(createSearchLaunchService(fake.context).start("cal.com")).rejects.toThrow(/Choose at least one site/);
      fake.behavior.snapshot = snapshot({}, "NOT_SET");
      fake.behavior.requireRunnableError = new Error("Choose a runtime.");
      await expect(createSearchLaunchService(fake.context).start("cal.com")).rejects.toThrow(/Add your Tavily API key/);
      fake.behavior.requireRunnableError = null;
    });

    it("checks the request before the settings and the settings before the slot", async () => {
      fake.behavior.snapshot = snapshot({ platforms: [] });
      fake.behavior.requireRunnableError = new Error("Choose a runtime.");
      await expect(createSearchLaunchService(fake.context).start("")).rejects.toThrow("Write a website, a product name or a sentence about it.");
      await expect(createSearchLaunchService(fake.context).start("cal.com")).rejects.toThrow(/Choose at least one site/);
      fake.behavior.snapshot = DEFAULT_SNAPSHOT;
      await expect(createSearchLaunchService(fake.context).start("cal.com")).rejects.toThrow("Choose a runtime.");
    });
  });

  describe("a search keeps the settings it started with", () => {
    it("stores the settings on the row and shows them in the detail", async () => {
      fake.behavior.snapshot = snapshot({ disclosureName: "Ryan", draftTone: "short", platforms: ["reddit", "x"], maxLeads: 10 });
      const searchId = await start();
      expect(row(searchId)).toEqual({
        draft_tone: "short",
        disclosure_name: "Ryan",
        platforms_json: '["reddit","x"]',
        max_leads: 10,
        target_domain: "cal.com",
      });
      expect((await createSearchReadService(fake.context).getSearch(searchId)).settings).toEqual({
        draftTone: "short",
        disclosureName: "Ryan",
        platforms: ["reddit", "x"],
        maxLeads: 10,
      });
    });

    it("is not changed by a later change of the settings", async () => {
      fake.behavior.snapshot = snapshot({ maxLeads: 3 });
      const searchId = await start();
      fake.behavior.snapshot = snapshot({ maxLeads: 18, draftTone: "professional" });
      expect(row(searchId)).toMatchObject({ max_leads: 3, draft_tone: "friendly" });
    });

    it("never resolves the Tavily key when a search starts", async () => {
      await start();
      expect(fake.calls.resolvedSecrets).toEqual([]);
    });
  });

  describe("the target domain (AR-013 c): from a website in the user's sentence", () => {
    const domainOfStart = async (request: string) => row(await start(request)).target_domain;

    it("is the domain of a web address or a bare name.tld in the sentence, without www.", async () => {
      expect(await domainOfStart("https://www.Cal.com/pricing")).toBe("cal.com");
      expect(await domainOfStart("http://app.cal.com")).toBe("app.cal.com");
      expect(await domainOfStart("cal.com")).toBe("cal.com");
      expect(await domainOfStart("www.cal.com/pricing")).toBe("cal.com");
      expect(await domainOfStart("Cal.com scheduling")).toBe("cal.com");
      expect(await domainOfStart("We make tallyhook.example: invoice reminders. Focus on agencies.")).toBe("tallyhook.example");
    });

    it("is null for a sentence without a website (the agent's profile gives it later)", async () => {
      expect(await domainOfStart("Calendly")).toBeNull();
      expect(await domainOfStart("my product. it is good")).toBeNull();
    });
  });

  describe("the launch message", () => {
    const base = {
      request: "cal.com",
      settings: { draftTone: "short" as const, disclosureName: "Ryan", platforms: ["reddit" as const, "hackernews" as const, "quora" as const, "x" as const], maxLeads: 10 },
    };

    it("tells the agent the sites, the limit, the tone, the disclosure name and that only Lead Radar's tools reach the web", () => {
      expect(buildLaunchMessage(base)).toBe(
        [
          "The user's request: cal.com",
          "Settings for this search:",
          "- Sites to search: reddit.com, news.ycombinator.com, quora.com, x.com, twitter.com",
          "- Maximum leads: 10",
          "- Draft tone: short",
          '- Disclosure line: put a line starting "disclosure:" in every draft, naming yourself as Ryan, who works on the product.',
          "- Web access: only Lead Radar's tools read_web_page and search_tavily. Do not use any other web search or page reader.",
        ].join("\n"),
      );
    });

    it("words the disclosure without a name", () => {
      const message = buildLaunchMessage({ ...base, settings: { ...base.settings, disclosureName: null } });
      expect(message).toContain('- Disclosure line: put a line starting "disclosure:" in every draft, saying you work on the product.');
    });

    it("is the run's first message, built from the stored row", async () => {
      fake.behavior.snapshot = snapshot({ disclosureName: "Ryan", maxLeads: 7 });
      await start("Cal.com scheduling");
      const text = fake.calls.sendInput[0]!.text!;
      expect(text).toContain("The user's request: Cal.com scheduling\nSettings for this search:");
      expect(text).toContain("- Maximum leads: 7");
      expect(text).toContain("naming yourself as Ryan");
      expect(text).toContain("only Lead Radar's tools read_web_page and search_tavily");
    });
  });
});
