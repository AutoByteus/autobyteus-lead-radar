import { describe, expect, it } from "vitest";
import { normalizeText, normalizeUrl, quoteFound } from "../src/backend/services/quote-matcher.js";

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
});
