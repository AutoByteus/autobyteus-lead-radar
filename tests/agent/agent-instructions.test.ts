import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { FIRST_SEARCH_COMPLETE } from "../../src/backend/services/search-result-service.js";

// AC-004: the agent decides which posts to deliver. Lead Radar owns the instructions, not a second filter.
it("instructs the agent to exclude posts over a year old and prefer recent posts of similar fit", () => {
  const instructions = readFileSync(new URL("../../src/agents/lead-radar/agent.md", import.meta.url), "utf8");
  expect(instructions).toContain("Never deliver a post older than 12 months");
  expect(instructions).toContain("a post older than about 6 months ranks below a recent post of similar fit");
});

// CRR-005 CR-008: the first search's end ends that turn only. A text that forbids tools for the rest of the run stays in
// its context and stops the chat on some models (native gpt-5.4-mini answered a re-rank with nothing).
const FORBIDS_TOOLS_FOR_GOOD = [/do not call any more tools/i, /ends the search; write nothing after it/i, /the search is complete;/i];

it("ends only the first search's turn, and sends later chat messages to the tools", () => {
  const instructions = readFileSync(new URL("../../src/agents/lead-radar/agent.md", import.meta.url), "utf8");
  for (const text of [instructions, FIRST_SEARCH_COMPLETE]) {
    for (const forbidden of FORBIDS_TOOLS_FOR_GOOD) expect(text).not.toMatch(forbidden);
  }
  expect(instructions).toContain("This ends the first search: write nothing more in this turn.");
  expect(instructions).toContain('use the tools as "The chat" below describes');
  expect(FIRST_SEARCH_COMPLETE).toMatch(/^The first search is complete: end this turn now/);
  expect(FIRST_SEARCH_COMPLETE).toContain("use the tools as the chat asks");
});
