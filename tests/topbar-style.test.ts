import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "../src/frontend/styles.css"), "utf8");

/** API-40 (beta.10): Studio's floating configure button (48 px, 24 px from the edge) covered the header pill. */
describe("the header keeps clear of the host's floating configure button", () => {
  it("leaves at least 72 px at the right of the header", () => {
    const rule = css.match(/^\.topbar \{[^}]*\}/m)![0];
    const padding = rule.match(/padding:\s*(\d+)px\s+(\d+)px\s+(\d+)px\s+(\d+)px/)!;
    expect(Number(padding[2])).toBeGreaterThanOrEqual(72);
  });

  it("lets the pill wrap its text at narrow widths, so it fits beside the button", () => {
    expect(css).toMatch(/@media \(max-width: 560px\) \{[^@]*\.topbar \.pill \{ white-space: normal;/);
  });

  it("keeps the search box's height when the search form becomes a column (API-41)", () => {
    expect(css).toMatch(/@media \(max-width: 560px\) \{[^@]*\.search \{ flex-direction: column;[^}]*\}[^@]*\.search-box \{ flex: none;/);
  });
});
