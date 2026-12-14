import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCompanyResultService } from "../../src/backend/services/company-result-service.js";
import { createSearchReadService } from "../../src/backend/services/search-read-service.js";
import { createSearchResultService } from "../../src/backend/services/search-result-service.js";
import { createFakeAppContext, type FakeAppContext } from "../support/fake-app-context.js";
import { insertRunningSearch, lead, leadList, profile, queries, recordLeadPosts, recordResults } from "../support/sample-results.js";
import type { SearchSettings } from "../../src/backend/domain/lead-radar-model.js";

const WORK_STOPPED = { accepted: false, text: "The work on this search has stopped." };

describe("Result rules that depend on the search's settings and its Tavily record", () => {
  let fake: FakeAppContext;
  let tools: ReturnType<typeof createSearchResultService>;
  let companies: ReturnType<typeof createCompanyResultService>;
  let bindingId: string;
  const searchId = "search-1";

  const begin = (settings: Partial<SearchSettings> = {}, targetDomain?: string | null) => {
    insertRunningSearch(fake.context, { searchId, settings, targetDomain });
    bindingId = fake.addBinding(searchId).bindingId;
  };
  const posts = (results: Array<{ url: string; title?: string; content: string }>) => recordResults(fake.context, searchId, "posts", results);
  const leadRows = () => fake.query<{ url: string; quote_check: string; kind: string }>("SELECT url, quote_check, kind FROM leads ORDER BY position");

  beforeEach(() => {
    fake = createFakeAppContext();
    tools = createSearchResultService(fake.context);
    companies = createCompanyResultService(fake.context);
  });
  afterEach(() => fake.dispose());

  describe("the lead limit is the search's own maximum", () => {
    it("accepts as many leads as the search's limit and refuses one more, naming the limit", async () => {
      begin({ maxLeads: 3 });
      recordLeadPosts(fake.context, searchId, leadList([9, 8, 7, 6]));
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
    it("refuses an empty list with no queries", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      expect(await tools.submitLeads(bindingId, { leads: [], queriesRun: [] })).toEqual({
        accepted: false,
        text: "Run your searches first: an empty list needs the queries you ran.",
      });
      expect(fake.query("SELECT leads_submitted_at FROM searches WHERE leads_submitted_at IS NOT NULL")).toEqual([]);
    });

    it("refuses an empty list until a posts query was answered, then accepts it and keeps the queries", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      const refusal = { accepted: false, text: "Search with search_tavily scope posts before reporting no leads." };
      expect(await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).toEqual(refusal);
      for (const scope of ["web", "site", "news"] as const) {
        recordResults(fake.context, searchId, scope, [{ url: "https://cal.com/", content: "Cal.com is scheduling infrastructure" }]);
      }
      expect(await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).toEqual(refusal);
      posts([]);
      expect((await tools.submitLeads(bindingId, { leads: [], queriesRun: queries })).accepted).toBe(true);
      expect(await createSearchReadService(fake.context).getSearch(searchId)).toMatchObject({ queriesRun: queries, leads: [], stage: "writing_drafts" });
    });

    it("lets the done search show nothing found, with the queries, and complete with no drafts", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      posts([]);
      await tools.submitLeads(bindingId, { leads: [], queriesRun: queries });
      expect((await tools.submitDrafts(bindingId, { drafts: [] })).accepted).toBe(true);
      expect(await createSearchReadService(fake.context).getSearch(searchId)).toMatchObject({ status: "done", queriesRun: queries, leads: [] });
    });
  });

  describe("a lead must come from a posts result of this search (AC-017)", () => {
    const reddit = "https://www.reddit.com/r/a/comments/1/found/";

    it("refuses a URL that no search returned, naming it", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      posts([{ url: reddit, content: "a post" }]);
      expect(await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url: "https://www.reddit.com/r/foo/comments/abc/" })], queriesRun: queries })).toEqual({
        accepted: false,
        text: "Not from your posts searches: https://www.reddit.com/r/foo/comments/abc/. Use a url from search_tavily scope posts.",
      });
      expect(leadRows()).toEqual([]);
    });

    it("refuses a URL that only a news, web or site search returned", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      for (const scope of ["news", "web", "site"] as const) recordResults(fake.context, searchId, scope, [{ url: reddit, content: "a post" }]);
      expect((await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url: reddit })], queriesRun: queries })).text).toMatch(/^Not from your posts searches/);
    });

    it("matches the URL after normalizing: www, a fragment and a trailing slash do not matter", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      posts([{ url: reddit, content: "a post" }]);
      expect((await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url: "https://REDDIT.com/r/a/comments/1/found#top" })], queriesRun: queries })).accepted).toBe(true);
    });

    it("keeps the query string: two Hacker News items are two pages (AR-013 a)", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      posts([
        { url: "https://news.ycombinator.com/item?id=1", content: "first" },
        { url: "https://news.ycombinator.com/item?id=2", content: "second" },
      ]);
      const both = [lead(1, 9, { url: "https://news.ycombinator.com/item?id=1" }), lead(2, 8, { url: "https://news.ycombinator.com/item?id=2" })];
      expect((await tools.submitLeads(bindingId, { leads: both, queriesRun: queries })).accepted).toBe(true);
      expect(leadRows()).toHaveLength(2);
      expect(
        (await tools.submitLeads(bindingId, { leads: [lead(3, 9, { url: "https://news.ycombinator.com/item?id=3" })], queriesRun: queries })).text,
      ).toMatch(/^Not from your posts searches/);
    });

    it("refuses a duplicate URL, also under another spelling", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      posts([{ url: reddit, content: "a post" }]);
      expect(
        await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url: reddit }), lead(2, 8, { url: "https://reddit.com/r/a/comments/1/found" })], queriesRun: queries }),
      ).toMatchObject({ accepted: false, text: expect.stringMatching(/^Duplicate url/) });
    });

    it("stores each lead's kind and shows it in the search detail", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      recordLeadPosts(fake.context, searchId, leadList([9, 8]));
      await tools.submitLeads(bindingId, { leads: [lead(1, 9, { kind: "complaining" }), lead(2, 8, { kind: "article" })], queriesRun: queries });
      expect(leadRows().map((row) => row.kind)).toEqual(["complaining", "article"]);
      expect((await createSearchReadService(fake.context).getSearch(searchId)).leads.map((row) => row.kind)).toEqual(["complaining", "article"]);
    });
  });

  describe("a lead may not be on the product's own site (AR-013 c)", () => {
    it("refuses the target domain and its subdomains, naming the URL", async () => {
      begin({}, "cal.com");
      await tools.submitProfile(bindingId, profile);
      posts([
        { url: "https://cal.com/blog/scheduling", content: "x" },
        { url: "https://app.cal.com/team", content: "y" },
        { url: "https://notcal.com/blog", content: "z" },
      ]);
      expect(await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url: "https://cal.com/blog/scheduling" })], queriesRun: queries })).toEqual({
        accepted: false,
        text: "This post is on the product's own site: https://cal.com/blog/scheduling",
      });
      expect((await tools.submitLeads(bindingId, { leads: [lead(2, 9, { url: "https://app.cal.com/team" })], queriesRun: queries })).text).toMatch(/own site/);
      expect((await tools.submitLeads(bindingId, { leads: [lead(3, 9, { url: "https://notcal.com/blog" })], queriesRun: queries })).accepted).toBe(true);
    });

    it("skips the own-site check while the target domain is not known", async () => {
      begin({}, null);
      await tools.submitProfile(bindingId, { ...profile, productName: "Zzyzx Scheduler" });
      posts([{ url: "https://cal.com/blog/scheduling", content: "x" }]);
      expect((await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url: "https://cal.com/blog/scheduling" })], queriesRun: queries })).accepted).toBe(true);
    });

    it("learns the target domain from the profile's website, only while it is still null", async () => {
      begin({}, null);
      await tools.submitProfile(bindingId, { ...profile, website: "https://www.cal.com/en" });
      const domain = () => fake.query<{ target_domain: string | null }>("SELECT target_domain FROM searches")[0]!.target_domain;
      expect(domain()).toBe("cal.com");
      await tools.submitProfile(bindingId, { ...profile, website: "https://other.example" });
      expect(domain()).toBe("cal.com");
      expect((await createSearchReadService(fake.context).getSearch(searchId)).profile).toMatchObject({ website: "https://other.example" });
    });
  });

  describe("a lead may not be a post that already names the product (AR-013 b)", () => {
    const url = "https://www.reddit.com/r/a/comments/1/found/";

    it("refuses a URL whose every recorded result names the product, whole word, any case", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      posts([{ url, title: "Anyone tried CAL.COM?", content: "we like it" }]);
      posts([{ url, title: "Thread", content: "I use cal.com daily" }]);
      expect(await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url })], queriesRun: queries })).toEqual({
        accepted: false,
        text: `This post already names the product: ${url}`,
      });
    });

    it("accepts a URL when at least one recorded result for it does not name the product, as the hack day did", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      posts([{ url, title: "Anyone tried cal.com?", content: "we like it" }]);
      posts([{ url, title: "Scheduling help", content: "we keep double-booking and need a way out" }]);
      expect((await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url, quote: "we keep double-booking and need a way out" })], queriesRun: queries })).accepted).toBe(true);
      expect(leadRows()[0]!.quote_check).toBe("verified");
    });

    it("does not count a quote found only in a result that names the product", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      posts([{ url, title: "Anyone tried cal.com?", content: "the quote only here appears in this one" }]);
      posts([{ url, title: "Scheduling help", content: "nothing of the sort" }]);
      await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url, quote: "the quote only here appears in this one" })], queriesRun: queries });
      expect(leadRows()[0]!.quote_check).toBe("unverified");
    });

    it("never matches a product name under 4 characters", async () => {
      begin();
      await tools.submitProfile(bindingId, { ...profile, productName: "Cal" });
      posts([{ url, title: "cal cal cal", content: "calendar" }]);
      expect((await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url })], queriesRun: queries })).accepted).toBe(true);
    });

    it("matches whole words only: 'Calcutta' does not name 'Calc'", async () => {
      begin();
      await tools.submitProfile(bindingId, { ...profile, productName: "Calc" });
      posts([{ url, title: "Calcutta trip", content: "calculation is hard" }]);
      expect((await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url })], queriesRun: queries })).accepted).toBe(true);
    });
  });

  describe("quote check (AC-017)", () => {
    const wording = "we keep double-booking calls because nobody knows whose 9am it is";

    it("labels verified or unverified from the title and text that Lead Radar's own search returned", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      posts([
        { url: "https://www.reddit.com/r/a/comments/1/found/", title: "Time zones", content: `Hello. ${wording}. Any tool?` },
        { url: "https://www.reddit.com/r/a/comments/2/other/", title: "Other", content: "A post about something else entirely" },
        { url: "https://www.reddit.com/r/a/comments/3/title/", title: wording, content: "short excerpt" },
      ]);
      await tools.submitLeads(bindingId, {
        queriesRun: queries,
        leads: [
          lead(1, 9, { url: "https://www.reddit.com/r/a/comments/1/found", quote: wording }),
          lead(2, 8, { url: "https://www.reddit.com/r/a/comments/2/other/", quote: wording }),
          lead(3, 7, { url: "https://www.reddit.com/r/a/comments/3/title/", quote: wording }),
        ],
      });
      expect(leadRows().map((row) => row.quote_check)).toEqual(["verified", "unverified", "verified"]);
    });

    it("verifies against any of several recorded results for the same URL", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      const url = "https://www.reddit.com/r/a/comments/1/found/";
      posts([{ url, content: "unrelated excerpt" }]);
      posts([{ url, content: `an excerpt with ${wording} inside` }]);
      await tools.submitLeads(bindingId, { leads: [lead(1, 9, { url, quote: wording })], queriesRun: queries });
      expect(leadRows()[0]!.quote_check).toBe("verified");
    });

    it("accepts a quote joined with an ellipsis when every part is in the text, and marks a paraphrase unverified", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      const url = "https://www.reddit.com/r/a/comments/1/found/";
      const other = "https://www.reddit.com/r/a/comments/2/other/";
      posts([
        { url, content: "We keep double-booking calls. Nobody knows whose 9am it is." },
        { url: other, content: "We keep double-booking calls. Nobody knows whose 9am it is." },
      ]);
      await tools.submitLeads(bindingId, {
        leads: [
          lead(1, 9, { url, quote: "we keep double-booking calls … nobody knows whose 9am it is" }),
          lead(2, 9, { url: other, quote: "they are always scheduling wrong" }),
        ],
        queriesRun: queries,
      });
      expect(leadRows().map((row) => row.quote_check)).toEqual(["verified", "unverified"]);
    });

    it("shows the stored check in the search detail", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      recordLeadPosts(fake.context, searchId, leadList([9]));
      await tools.submitLeads(bindingId, { leads: leadList([9]), queriesRun: queries });
      expect((await createSearchReadService(fake.context).getSearch(searchId)).leads[0]).toMatchObject({ quoteCheck: "verified" });
    });
  });

  describe("disclosure rule (AC-013)", () => {
    const readyForDrafts = async (disclosureName: string | null) => {
      begin({ disclosureName });
      recordLeadPosts(fake.context, searchId, leadList([9]));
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
    const company = (n: number, sourceUrl = `https://news.example/${n}`, signal: "hiring" | "adopting" | "struggling" | "funding" = "hiring") => ({
      name: `Company ${n}`,
      reason: "is hiring",
      signal,
      sourceUrl,
      website: `https://company${n}.example`,
    });
    const rows = () => fake.query<{ name: string; source_url: string; position: number; signal: string }>("SELECT name, source_url, position, signal FROM companies ORDER BY position");
    const recordNews = (n: number) => recordResults(fake.context, searchId, "news", [{ url: `https://news.example/${n}`, content: `Company ${n} is hiring` }]);

    it("refuses before the profile and when the work on the search has stopped", async () => {
      begin();
      expect(await companies.submitCompanies(bindingId, { companies: [company(1)] })).toEqual({ accepted: false, text: "Submit the profile first." });
      await tools.reportFailure(bindingId, { message: "x" });
      expect(await companies.submitCompanies(bindingId, { companies: [company(1)] })).toEqual(WORK_STOPPED);
    });

    it("accepts up to 5 and refuses 6 with nothing written", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      [1, 2, 3, 4, 5, 6].forEach(recordNews);
      expect(await companies.submitCompanies(bindingId, { companies: [1, 2, 3, 4, 5, 6].map((n) => company(n)) })).toEqual({
        accepted: false,
        text: "At most 5 companies; you sent 6.",
      });
      expect(rows()).toEqual([]);
      expect((await companies.submitCompanies(bindingId, { companies: [1, 2, 3, 4, 5].map((n) => company(n)) })).accepted).toBe(true);
      expect(rows()).toHaveLength(5);
    });

    it("takes a source from a result of any scope, keeps the four signals, and replaces the list on a repeated call", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      recordNews(1);
      recordResults(fake.context, searchId, "web", [{ url: "https://web.example/2", content: "x" }]);
      recordResults(fake.context, searchId, "posts", [{ url: "https://forum.example/3", content: "x" }]);
      await companies.submitCompanies(bindingId, { companies: [company(1, undefined, "adopting"), company(2, "https://web.example/2", "struggling")] });
      await companies.submitCompanies(bindingId, { companies: [company(3, "https://forum.example/3", "funding")] });
      expect(rows().map((row) => [row.name, row.signal])).toEqual([["Company 3", "funding"]]);
      expect((await createSearchReadService(fake.context).getSearch(searchId)).companies).toEqual([
        expect.objectContaining({ name: "Company 3", signal: "funding", website: "https://company3.example", sourceUrl: "https://forum.example/3" }),
      ]);
    });

    it("requires every source link to be a recorded result, comparing normalized URLs", async () => {
      begin();
      await tools.submitProfile(bindingId, profile);
      recordResults(fake.context, searchId, "web", [{ url: "https://news.example/1/", content: "Company 1 is hiring" }]);
      expect(await companies.submitCompanies(bindingId, { companies: [company(1, "https://NEWS.example/1#top"), company(2)] })).toEqual({
        accepted: false,
        text: "Use a source link from your search results: https://news.example/2",
      });
      expect(rows()).toEqual([]);
      expect((await companies.submitCompanies(bindingId, { companies: [company(1, "https://NEWS.example/1#top")] })).accepted).toBe(true);
    });

    it("refuses a source on the product's own site, as the hack day excluded those results (AR-015)", async () => {
      begin({}, "cal.com");
      await tools.submitProfile(bindingId, profile);
      recordResults(fake.context, searchId, "site", [{ url: "https://cal.com/customers/acme", content: "Acme uses Cal.com" }]);
      expect(await companies.submitCompanies(bindingId, { companies: [company(1, "https://cal.com/customers/acme")] })).toEqual({
        accepted: false,
        text: "This source is on the product's own site: https://cal.com/customers/acme. Use a result about the company.",
      });
      expect(rows()).toEqual([]);
    });

    it("lets a search complete without companies, and a refused companies call does not stop it", async () => {
      begin();
      recordLeadPosts(fake.context, searchId, leadList([9]));
      await tools.submitProfile(bindingId, profile);
      await tools.submitLeads(bindingId, { leads: leadList([9]), queriesRun: queries });
      expect((await companies.submitCompanies(bindingId, { companies: [company(1)] })).accepted).toBe(false);
      expect((await tools.submitDrafts(bindingId, { drafts: [{ leadUrl: lead(1, 9).url, text: "disclosure: I work on Cal.com" }] })).accepted).toBe(true);
      expect(await createSearchReadService(fake.context).getSearch(searchId)).toMatchObject({ status: "done", companies: [] });
    });
  });
});
