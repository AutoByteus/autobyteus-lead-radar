import { describe, expect, it } from "vitest";
import { domainOf, isOnDomain, isUrlTarget, namesProduct, normalizeText, normalizeUrl, quoteFound } from "../src/backend/services/quote-matcher.js";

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

describe("the target's website (AR-013)", () => {
  it("takes a scheme or a bare name.tld as a website, and anything with a space as a product name", () => {
    expect(isUrlTarget("https://cal.com")).toBe(true);
    expect(isUrlTarget("http://www.cal.com/pricing")).toBe(true);
    expect(isUrlTarget("cal.com")).toBe(true);
    expect(isUrlTarget("  cal.com/pricing?x=1 ")).toBe(true);
    expect(isUrlTarget("Cal.com scheduling")).toBe(false);
    expect(isUrlTarget("Cal")).toBe(false);
    expect(isUrlTarget("Linear app")).toBe(false);
    expect(isUrlTarget("")).toBe(false);
  });

  it("reads Node.js as a website (a bare name.tld): a known edge of the rule", () => {
    expect(isUrlTarget("Node.js")).toBe(true);
    expect(domainOf("Node.js")).toBe("node.js");
    expect(isUrlTarget("nodejs.org")).toBe(true);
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
