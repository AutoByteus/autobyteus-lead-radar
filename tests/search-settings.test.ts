import type { ApplicationConfigurationSnapshot } from "@autobyteus/application-backend-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSearchLaunchService, buildLaunchMessage } from "../src/backend/services/search-launch-service.js";
import { createSearchReadService } from "../src/backend/services/search-read-service.js";
import { createSearchSettingsService } from "../src/backend/services/search-settings-service.js";
import { unwatchSearchRun } from "../src/backend/services/search-run-monitor.js";
import { createFakeAppContext, DEFAULT_SNAPSHOT, type FakeAppContext } from "./support/fake-app-context.js";

const snapshot = (
  values: Record<string, unknown> = {},
  tavilyApiKey: "SET" | "NOT_SET" | "UNAVAILABLE" = "NOT_SET",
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
      "SELECT draft_tone, disclosure_name, platforms_json, max_leads, search_mode FROM searches WHERE search_id = ?",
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
    it("shows the defaults with the key not set, and the runtime search mode", async () => {
      expect(await settings().summary()).toEqual({
        draftTone: "friendly",
        disclosureName: null,
        platforms: ["reddit", "hackernews", "indiehackers", "stackoverflow", "x", "linkedin", "devto", "medium"],
        maxLeads: 20,
        tavilyKey: "notSet",
        searchMode: "runtime",
      });
    });

    it("shows a set key as set with the tavily mode, and never the key", async () => {
      fake.behavior.snapshot = snapshot({ disclosureName: "  Ryan  ", draftTone: "short", maxLeads: 5 }, "SET");
      const summary = await settings().summary();
      expect(summary).toMatchObject({ disclosureName: "Ryan", draftTone: "short", maxLeads: 5, tavilyKey: "set", searchMode: "tavily" });
      expect(JSON.stringify(summary)).not.toContain("tvly");
      expect(fake.calls.resolvedSecrets).toEqual([]);
    });

    it("shows an unreadable key as unavailable, with no search mode", async () => {
      fake.behavior.snapshot = snapshot({}, "UNAVAILABLE");
      expect(await settings().summary()).toMatchObject({ tavilyKey: "unavailable", searchMode: null });
    });

    it("fails loudly when the snapshot carries no state for the key (the server always reports one)", async () => {
      fake.behavior.snapshot = { ...snapshot({}, "SET"), secrets: {} };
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

    it("refuses an unreadable key instead of silently using the runtime search", async () => {
      fake.behavior.snapshot = snapshot({}, "UNAVAILABLE");
      await refused(/cannot read your Tavily key right now.*remove the key/);
    });

    it("refuses incomplete settings", async () => {
      fake.behavior.snapshot = snapshot({ draftTone: null });
      await refused(/settings are incomplete/);
      fake.behavior.snapshot = snapshot({ maxLeads: null });
      await refused(/settings are incomplete/);
    });

    it("checks the target before the settings and the settings before the slot", async () => {
      fake.behavior.snapshot = snapshot({ platforms: [] });
      fake.behavior.requireRunnableError = new Error("Choose a runtime.");
      await expect(createSearchLaunchService(fake.context).start("")).rejects.toThrow(/Type a website or product name/);
      await expect(createSearchLaunchService(fake.context).start("cal.com")).rejects.toThrow(/Choose at least one site/);
      fake.behavior.snapshot = DEFAULT_SNAPSHOT;
      await expect(createSearchLaunchService(fake.context).start("cal.com")).rejects.toThrow("Choose a runtime.");
    });
  });

  describe("a search keeps the settings it started with", () => {
    it("stores the settings and the mode on the row and shows them in the detail", async () => {
      fake.behavior.snapshot = snapshot(
        { disclosureName: "Ryan", draftTone: "short", platforms: ["reddit", "x"], maxLeads: 10 },
        "SET",
      );
      const searchId = await start();
      expect(row(searchId)).toEqual({
        draft_tone: "short",
        disclosure_name: "Ryan",
        platforms_json: '["reddit","x"]',
        max_leads: 10,
        search_mode: "tavily",
      });
      expect(createSearchReadService(fake.context).getSearch(searchId).settings).toEqual({
        draftTone: "short",
        disclosureName: "Ryan",
        platforms: ["reddit", "x"],
        maxLeads: 10,
        searchMode: "tavily",
      });
    });

    it("is not changed by a later change of the settings", async () => {
      fake.behavior.snapshot = snapshot({ maxLeads: 3 });
      const searchId = await start();
      fake.behavior.snapshot = snapshot({ maxLeads: 18, draftTone: "professional" }, "SET");
      expect(row(searchId)).toMatchObject({ max_leads: 3, draft_tone: "friendly", search_mode: "runtime" });
    });

    it("never resolves the Tavily key when a search starts", async () => {
      fake.behavior.snapshot = snapshot({}, "SET");
      await start();
      expect(fake.calls.resolvedSecrets).toEqual([]);
    });
  });

  describe("the launch message", () => {
    const base = {
      target: "cal.com",
      settings: { draftTone: "short" as const, disclosureName: "Ryan", platforms: ["reddit" as const, "hackernews" as const, "x" as const], maxLeads: 10 },
      searchMode: "tavily" as const,
    };

    it("tells the agent the sites, the limit, the tone, the disclosure name and the search tool", () => {
      expect(buildLaunchMessage(base)).toBe(
        [
          "Find leads for this target: cal.com",
          "Settings for this search:",
          "- Sites to search: reddit.com, news.ycombinator.com, x.com, twitter.com",
          "- Maximum leads: 10",
          "- Draft tone: short",
          '- Disclosure line: put a line starting "disclosure:" in every draft, naming yourself as Ryan, who works on the product.',
          '- Search: use the tool search_tavily (scope "posts" for posts, "web" for the product and companies). Do not use any other web search.',
        ].join("\n"),
      );
    });

    it("words the disclosure without a name, and the runtime search without Tavily", () => {
      const message = buildLaunchMessage({ ...base, settings: { ...base.settings, disclosureName: null }, searchMode: "runtime" });
      expect(message).toContain('- Disclosure line: put a line starting "disclosure:" in every draft, saying you work on the product.');
      expect(message).toContain("- Search: use your own web search tool.");
      expect(message).not.toContain("search_tavily");
    });

    it("is what the agent is started with, built from the stored row", async () => {
      fake.behavior.snapshot = snapshot({ disclosureName: "Ryan", maxLeads: 7 }, "SET");
      await start("Cal.com scheduling");
      const text = fake.calls.startAgent[0]!.text!;
      expect(text).toContain("Find leads for this target: Cal.com scheduling");
      expect(text).toContain("- Maximum leads: 7");
      expect(text).toContain("naming yourself as Ryan");
      expect(text).toContain("search_tavily");
    });
  });
});
