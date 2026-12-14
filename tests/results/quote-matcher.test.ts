import { describe, expect, it } from "vitest";
import { domainOf, isOnDomain, namesProduct, normalizeText, normalizeUrl, quoteFound, websiteIn } from "../../src/backend/services/quote-matcher.js";

describe("quote matcher (the hack-day rule)", () => {
  const content = "We keep double-booking calls because nobody knows whose 9am it is. Anyone have a tool? **Help**";

  it("finds a verbatim quote, ignoring case, quote marks, markdown and spacing", () => {
    expect(quoteFound("double-booking calls because nobody knows whose 9am it is", content)).toBe(true);
    expect(quoteFound("“Double-booking calls”   because\nnobody knows WHOSE 9am it is", content)).toBe(true);
    expect(quoteFound("anyone have a tool? help", content)).toBe(true);
  });

  it("does not find a quote that is not in the content", () => {
    expect(quoteFound("we double-booked every customer call this month", content)).toBe(false);
  });

  it("never finds a quote shorter than 8 characters", () => {
    expect(quoteFound("a tool", content)).toBe(false);
  });

  it("finds a quote joined with an ellipsis when every part of at least 8 characters is verbatim", () => {
    expect(quoteFound("double-booking calls … anyone have a tool?", content)).toBe(true);
    expect(quoteFound("double-booking calls ... anyone have a tool?", content)).toBe(true);
    expect(quoteFound("double-booking calls … a totally invented ending", content)).toBe(false);
  });

  it("normalizes text without throwing on empty input", () => {
    expect(normalizeText("")).toBe("");
    expect(normalizeText("  A…B ")).toBe("a b");
  });

  it("treats the same page under different spellings as one URL", () => {
    const wanted = normalizeUrl("https://www.reddit.com/r/a/comments/1/b");
    expect(normalizeUrl("HTTPS://WWW.Reddit.com/r/a/comments/1/b/")).toBe(wanted);
    expect(normalizeUrl("https://www.reddit.com/r/a/comments/1/b#comment-2")).toBe(wanted);
    expect(normalizeUrl("https://www.reddit.com/r/a/comments/2/b")).not.toBe(wanted);
    expect(normalizeUrl("not a url ")).toBe("not a url");
  });

  it("keeps the query string, so two Hacker News items are two pages, and drops www.", () => {
    expect(normalizeUrl("https://news.ycombinator.com/item?id=1")).not.toBe(normalizeUrl("https://news.ycombinator.com/item?id=2"));
    expect(normalizeUrl("https://www.reddit.com/r/a")).toBe(normalizeUrl("https://reddit.com/r/a/"));
  });
});

describe("the product's website in the user's sentence (AR-013, REQ-001)", () => {
  it("finds a web address or a bare name.tld in the sentence, without the punctuation around it", () => {
    expect(websiteIn("https://cal.com")).toBe("https://cal.com");
    expect(websiteIn("http://www.cal.com/pricing")).toBe("http://www.cal.com/pricing");
    expect(websiteIn("cal.com")).toBe("cal.com");
    expect(websiteIn("  cal.com/pricing?x=1 ")).toBe("cal.com/pricing?x=1");
    expect(websiteIn("cal.com, focus on small agencies")).toBe("cal.com");
    expect(websiteIn("We sell scheduling (see cal.com).")).toBe("cal.com");
    expect(websiteIn("“tallyhook.example” for freelancers")).toBe("tallyhook.example");
  });

  it("finds none in a product name or a sentence without an address", () => {
    expect(websiteIn("Cal")).toBeNull();
    expect(websiteIn("Linear app")).toBeNull();
    expect(websiteIn("An invoice reminder tool for freelancers. Focus on agencies.")).toBeNull();
    expect(websiteIn("")).toBeNull();
  });

  it("reads Node.js as a website (a bare name.tld): a known edge of the rule", () => {
    expect(websiteIn("Node.js")).toBe("Node.js");
    expect(domainOf("Node.js")).toBe("node.js");
    expect(websiteIn("nodejs.org")).toBe("nodejs.org");
  });

  it("gives the domain without www, lower-case, for a URL or a bare domain", () => {
    expect(domainOf("https://www.Cal.com/pricing?x=1")).toBe("cal.com");
    expect(domainOf("cal.com/pricing")).toBe("cal.com");
    expect(domainOf("app.cal.com")).toBe("app.cal.com");
    expect(domainOf("localhost")).toBeNull();
    expect(domainOf("")).toBeNull();
    expect(domainOf("not a url")).toBeNull();
  });

  it("says a URL is on a domain or on its subdomain, and not on a look-alike", () => {
    expect(isOnDomain("https://cal.com/blog", "cal.com")).toBe(true);
    expect(isOnDomain("https://www.cal.com/blog", "cal.com")).toBe(true);
    expect(isOnDomain("https://app.cal.com/x", "cal.com")).toBe(true);
    expect(isOnDomain("https://notcal.com/x", "cal.com")).toBe(false);
    expect(isOnDomain("https://cal.com.evil.test/x", "cal.com")).toBe(false);
    expect(isOnDomain("not a url", "cal.com")).toBe(false);
  });
});

describe("a post that names the product (AR-013)", () => {
  it("matches the whole word in any case, and punctuation around it", () => {
    expect(namesProduct("We moved to Cal.com last year", "Cal.com")).toBe(true);
    expect(namesProduct("we use CALENDLY, it is fine", "Calendly")).toBe(true);
    expect(namesProduct("Calendly's pricing", "Calendly")).toBe(true);
  });

  it("does not match inside another word", () => {
    expect(namesProduct("Recalendly is not a thing", "Calendly")).toBe(false);
    expect(namesProduct("Calendlyfoo", "Calendly")).toBe(false);
  });

  it("never matches a name under 4 characters", () => {
    expect(namesProduct("Cal is great", "Cal")).toBe(false);
    expect(namesProduct("anything", "")).toBe(false);
  });

  it("treats regex characters in the name as text", () => {
    expect(namesProduct("we use C++ daily", "C++ lang")).toBe(false);
    expect(namesProduct("we use Cal.com daily", "Cal.com")).toBe(true);
    expect(namesProduct("we use CalXcom daily", "Cal.com")).toBe(false);
  });
});
