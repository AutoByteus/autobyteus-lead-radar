import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "../../src/frontend/styles.css"), "utf8");

describe("the search box on a narrow page", () => {
  it("keeps the search box's height when the search form becomes a column (API-41)", () => {
    expect(css).toMatch(/@media \(max-width: 560px\) \{[^@]*\.search \{ flex-direction: column;[^}]*\}[^@]*\.search-box \{ flex: none;/);
  });
});
