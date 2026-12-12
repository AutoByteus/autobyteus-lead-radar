import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// AC-004: the agent decides which posts to deliver. Lead Radar owns the instructions, not a second filter.
it("instructs the agent to exclude posts over a year old and prefer recent posts of similar fit", () => {
  const instructions = readFileSync(new URL("../src/agents/lead-radar/agent.md", import.meta.url), "utf8");
  expect(instructions).toContain("Never deliver a post older than 12 months");
  expect(instructions).toContain("a post older than about 6 months ranks below a recent post of similar fit");
});
