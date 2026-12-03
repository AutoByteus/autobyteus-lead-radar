import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCompanyResultService } from "../src/backend/services/company-result-service.js";
import { createSearchReadService } from "../src/backend/services/search-read-service.js";
import { createSearchResultService } from "../src/backend/services/search-result-service.js";
import { createTavilySearchService } from "../src/backend/services/tavily-search-service.js";
import { createFakeAppContext, type FakeAppContext } from "./support/fake-app-context.js";
import { insertRunningSearch, lead, leadList, profile, queries } from "./support/sample-results.js";
import type { SearchMode, SearchSettings } from "../src/backend/domain/lead-radar-model.js";

const NOT_RUNNING = { accepted: false, text: "This search is no longer running." };

describe("Result rules that depend on the search's settings and its Tavily record", () => {
  let fake: FakeAppContext;
  let tools: ReturnType<typeof createSearchResultService>;
  let companies: ReturnType<typeof createCompanyResultService>;
  let bindingId: string;
  const searchId = "search-1";

  const begin = (mode: SearchMode, settings: Partial<SearchSettings> = {}) => {
    insertRunningSearch(fake.context, { searchId, searchMode: mode, settings });
    bindingId = fake.addBinding(searchId).bindingId;
  };
  /** Gives the search recorded Tavily results, the way `search_tavily` does. */
  const recordTavily = async (scope: "posts" | "web", results: Array<{ url: string; title?: string; content: string }>) => {
    const outcome = await createTavilySearchService(fake.context, {
      search: async () => ({ kind: "answered", results: results.map((result) => ({ title: "t", ...result })) }),
    }).search(bindingId, { query: "q", scope });
    expect(outcome.accepted).toBe(true);
  };
  const leadRows = () => fake.query<{ url: string; quote_check: string }>("SELECT url, quote_check FROM leads ORDER BY position");

  beforeEach(() => {
    fake = createFakeAppContext();
    tools = createSearchResultService(fake.context);
    companies = createCompanyResultService(fake.context);
  });
  afterEach(() => fake.dispose());

  describe("the lead limit is the search's own maximum", () => {
    it("accepts as many leads as the search's limit and refuses one more, naming the limit", async () => {
      begin("runtime", { maxLeads: 3 });
      await tools.submitProfile(bindingId, profile);
      expect(await tools.submitLeads(bindingId, { leads: leadList([9, 8, 7, 6]), queriesRun: queries })).toEqual({
        accepted: false,
        text: "At most 3 leads; you sent 4.",
      });
      expect(leadRows()).toEqual([]);
      expect((await tools.submitLeads(bindingId, { leads: leadList([9, 8, 7]), queriesRun: queries })).accepted).toBe(true);
    });
  });

  describe("an empty lead list needs searches that really ran (AC-014)", () => {
    it("refuses an empty list with no queries, in either mode", async () => {
      for (const mode of ["runtime", "tavily"] as const) {
        fake.dispose();
        fake = createFakeAppContext();
        tools = createSearchResultService(fake.context);
        begin(mode);
        await tools.submitProfile(bindingId, profile);
        expect(await tools.submitLeads(bindingId, { leads: [], queriesRun: [] })).toEqual({
          accepted: false,
          text: "Run your searches first: an empty list needs the queries you ran.",
        });
        expect(fake.query("SELECT leads_submitted_at FROM searches WHERE leads_submitted_at IS NOT NULL")).toEqual([]);
      }
    });

    it("accepts an empty list with queries in runtime mode, and keeps the queries", async () => {
      begin("runtime");
      await tools.submitProfile(bindingId, profile);
      expect((await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).accepted).toBe(true);
      expect(createSearchReadService(fake.context).getSearch(searchId)).toMatchObject({ queriesRun: queries, leads: [], stage: "writing_drafts" });
    });

    it("in tavily mode refuses an empty list until a posts query was answered, then accepts it", async () => {
      begin("tavily");
      await tools.submitProfile(bindingId, profile);
      const refusal = { accepted: false, text: "Search with search_tavily (scope posts) before reporting no leads." };
      expect(await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).toEqual(refusal);
      await recordTavily("web", [{ url: "https://cal.com/", content: "Cal.com is scheduling infrastructure" }]);
      expect(await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).toEqual(refusal);
      await recordTavily("posts", []);
      expect((await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).accepted).toBe(true);
    });

    it("lets the done search show nothing found, with the queries, and complete with no drafts", async () => {
      begin("runtime");
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: [], queriesRun: queries });
      expect((await tools.submitDrafts(bindingId, { drafts: [] })).accepted).toBe(true);
      expect(createSearchReadService(fake.context).getSearch(searchId)).toMatchObject({ status: "done", queriesRun: queries, leads: [] });
    });
  });

  describe("quote check (AC-017)", () => {
    const wording = "we keep double-booking calls because nobody knows whose 9am it is";

    it("labels verified, unverified and unchecked from what Lead Radar's own search returned", async () => {
      begin("tavily");
      await tools.submitProfile(bindingId, profile);
      await recordTavily("posts", [
        { url: "https://www.reddit.com/r/a/comments/1/found/", content: `Hello. ${wording}. Any tool?` },
        { url: "https://www.reddit.com/r/a/comments/2/other/", content: "A post about something else entirely" },
      ]);
      await tools.submitLeads(bindingId, {
        queriesRun: queries,
        leads: [
          lead(1, 9, { url: "https://www.reddit.com/r/a/comments/1/found", quote: wording }),
          lead(2, 8, { url: "https://www.reddit.com/r/a/comments/2/other/", quote: wording }),
          lead(3, 7, { url: "https://x.com/someone/status/3", quote: wording }),
        ],
      });
      expect(leadRows()).toEqual([
        { url: "https://www.reddit.com/r/a/comments/1/found", quote_check: "verified" },
        { url: "https://www.reddit.com/r/a/comments/2/other/", quote_check: "unverified" },
        { url: "https://x.com/someone/status/3", quote_check: "unchecked" },
      ]);
    });

    it("verifies against any of several recorded results for the same URL", async () => {
      begin("tavily");
      await tools.submitProfile(bindingId, profile);
      const url = "https://www.reddit.com/r/a/comments/1/found/";
      await recordTavily("posts", [{ url, content: "unrelated excerpt" }]);
      await recordTavily("posts", [{ url, content: `an excerpt with ${wording} inside` }]);
      await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url, quote: wording })], queriesRun: queries });
      expect(leadRows()[0]!.quote_check).toBe("verified");
    });

    it("labels every lead of a runtime search unchecked", async () => {
      begin("runtime");
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: leadList([9, 8]), queriesRun: queries });
      expect(leadRows().map((row) => row.quote_check)).toEqual(["unchecked", "unchecked"]);
    });

    it("shows the stored check in the search detail", async () => {
      begin("runtime");
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: leadList([9]), queriesRun: queries });
      expect(createSearchReadService(fake.context).getSearch(searchId).leads[0]).toMatchObject({ quoteCheck: "unchecked" });
    });
  });

  describe("disclosure rule (AC-013)", () => {
    const readyForDrafts = async (disclosureName: string | null) => {
      begin("runtime", { disclosureName });
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: leadList([9]), queriesRun: queries });
    };
    const draft = (text: string) => ({ drafts: [{ leadUrl: lead(1, 9).url, text }] });

    it("requires the word 'disclosure' in every draft, in any case", async () => {
      await readyForDrafts(null);
      expect(await tools.submitDrafts(bindingId, draft("Happy to help with scheduling."))).toEqual({
        accepted: false,
        text: "Each draft needs a disclosure line containing the word 'disclosure'.",
      });
      expect(fake.query("SELECT 1 FROM drafts")).toEqual([]);
      expect((await tools.submitDrafts(bindingId, draft("Try a shared calendar. DISCLOSURE: I work on Cal.com"))).accepted).toBe(true);
    });

    it("also requires the configured name, in any case", async () => {
      await readyForDrafts("Ryan");
      expect(await tools.submitDrafts(bindingId, draft("Try it. disclosure: I work on Cal.com"))).toEqual({
        accepted: false,
        text: "Each draft's disclosure line must name Ryan.",
      });
      expect((await tools.submitDrafts(bindingId, draft("Try it. disclosure: I'm RYAN and I work on Cal.com"))).accepted).toBe(true);
    });

    it("checks the word before the name, and both before the count", async () => {
      await readyForDrafts("Ryan");
      expect((await tools.submitDrafts(bindingId, { drafts: [] })).text).toMatch(/Write exactly 1 drafts/);
      expect((await tools.submitDrafts(bindingId, draft("no line, no name"))).text).toMatch(/containing the word 'disclosure'/);
    });
  });

  describe("submit_companies (AC-016)", () => {
    const company = (n: number, sourceUrl = `https://news.example/${n}`) => ({
      name: `Company ${n}`,
      reason: "is hiring",
      signal: "hiring" as const,
      sourceUrl,
      website: `https://company${n}.example`,
    });
    const rows = () => fake.query<{ name: string; source_url: string; position: number }>("SELECT name, source_url, position FROM companies ORDER BY position");

    it("refuses before the profile and when the search is not running", async () => {
      begin("runtime");
      expect(await companies.submitCompanies(bindingId, { companies: [company(1)] })).toEqual({ accepted: false, text: "Submit the profile first." });
      await tools.reportFailure(bindingId, { reason: "other", message: "x" });
      expect(await companies.submitCompanies(bindingId, { companies: [company(1)] })).toEqual(NOT_RUNNING);
    });

    it("accepts up to 5 and refuses 6 with nothing written", async () => {
      begin("runtime");
      await tools.submitProfile(bindingId, profile);
      expect(await companies.submitCompanies(bindingId, { companies: [1, 2, 3, 4, 5, 6].map((n) => company(n)) })).toEqual({
        accepted: false,
        text: "At most 5 companies; you sent 6.",
      });
      expect(rows()).toEqual([]);
      expect((await companies.submitCompanies(bindingId, { companies: [1, 2, 3, 4, 5].map((n) => company(n)) })).accepted).toBe(true);
      expect(rows()).toHaveLength(5);
    });

    it("in runtime mode accepts any source link and replaces the list on a repeated call", async () => {
      begin("runtime");
      await tools.submitProfile(bindingId, profile);
      await companies.submitCompanies(bindingId, { companies: [company(1), company(2)] });
      await companies.submitCompanies(bindingId, { companies: [company(3)] });
      expect(rows().map((row) => row.name)).toEqual(["Company 3"]);
      expect(createSearchReadService(fake.context).getSearch(searchId).companies).toEqual([
        expect.objectContaining({ name: "Company 3", signal: "hiring", website: "https://company3.example", sourceUrl: "https://news.example/3" }),
      ]);
    });

    it("in tavily mode requires every source link to be a recorded result, comparing normalized URLs", async () => {
      begin("tavily");
      await tools.submitProfile(bindingId, profile);
      await recordTavily("web", [{ url: "https://news.example/1/", content: "Company 1 is hiring" }]);
      expect(await companies.submitCompanies(bindingId, { companies: [company(1, "https://NEWS.example/1#top"), company(2)] })).toEqual({
        accepted: false,
        text: "Use a source link from your search results: https://news.example/2",
      });
      expect(rows()).toEqual([]);
      expect((await companies.submitCompanies(bindingId, { companies: [company(1, "https://NEWS.example/1#top")] })).accepted).toBe(true);
    });

    it("lets a search complete without companies, and a refused companies call does not stop it", async () => {
      begin("tavily");
      await tools.submitProfile(bindingId, profile);
      await recordTavily("posts", [{ url: "https://x.test/p", content: "c" }]);
      await tools.submitLeads(bindingId, { leads: leadList([9]), queriesRun: queries });
      expect((await companies.submitCompanies(bindingId, { companies: [company(1)] })).accepted).toBe(false);
      expect((await tools.submitDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 9).url, text: "disclosure: I work on Cal.com" }] })).accepted).toBe(true);
      expect(createSearchReadService(fake.context).getSearch(searchId)).toMatchObject({ status: "done", companies: [] });
    });
  });
});
