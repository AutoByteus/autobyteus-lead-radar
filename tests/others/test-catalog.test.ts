// The catalog's check: every test file of this repository sits under exactly one folder line of TEST-CATALOG.md, and
// every line and group is well formed (the rules are the reader's, test-catalog.ts). `npm test` runs it, so CI does.
// The other cases prove each refusal on a fixture tree, and the listing on a temporary tree.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { isTestFile, listTestFiles, parseCatalog, resolve, statIn, type PathKind, type Problem } from "./test-catalog.js";

const ROOT = join(import.meta.dirname, "..", "..");
// Ignored build output: a test file there is a copy, not a test of this tree.
const SKIP = ["dist", "release"];

const describeProblems = (problems: Problem[]) => {
  const where = (p: Problem) => (p.line ? `TEST-CATALOG.md:${p.line}` : p.file ?? "TEST-CATALOG.md");
  return [`TEST-CATALOG.md: ${problems.length} problem${problems.length === 1 ? "" : "s"}`, ...problems.map((p) => `  ${where(p)}: ${p.message}`)].join("\n");
};

describe("the test catalog", () => {
  it("covers every test file of this repository with exactly one folder line; every line and group is well formed", () => {
    const catalog = parseCatalog(readFileSync(join(ROOT, "TEST-CATALOG.md"), "utf8"));
    const resolved = resolve(catalog.lines, listTestFiles(ROOT, SKIP), statIn(ROOT));
    const problems = [...catalog.problems, ...resolved.problems];
    if (problems.length) throw new Error(describeProblems(problems));
    expect(catalog.groups.some((g) => g.id === "others")).toBe(true);
  });
});

const group = (id: string, folders: string[], extra = "") => [
  `### \`${id}\`: The ${id} feature`,
  `- Proves: what ${id} does`,
  `- Needed when: ${id} changes`,
  `- Code: \`src/${id}/\``,
  extra,
  "- Folders:",
  ...folders.map((f) => `  - \`${f}\``),
  "",
].join("\n");
const catalog = (...groups: string[]) => `# Test Catalog\n\n## How to use\n\nText.\n\n## Groups\n\n${groups.join("\n")}`;
// A fixture tree: folders and files as a stat function.
const tree = (paths: string[]) => {
  const dirs = new Set<string>();
  const files = new Set(paths.filter((p) => !p.endsWith("/")));
  for (const p of paths) for (let d = p.replace(/\/?[^/]*\/?$/, ""); d; d = d.replace(/\/?[^/]*$/, "")) dirs.add(d);
  for (const p of paths.filter((x) => x.endsWith("/"))) dirs.add(p.replace(/\/$/, ""));
  return (p: string): PathKind => (files.has(p) ? "file" : dirs.has(p) ? "dir" : null);
};
const check = (text: string, files: string[], extraPaths: string[] = []) => {
  const parsed = parseCatalog(text);
  const resolved = resolve(parsed.lines, files, tree([...files, ...extraPaths]));
  return { parsed, resolved, messages: [...parsed.problems, ...resolved.problems].map((p) => p.message) };
};

describe("the catalog's rules", () => {
  it("isTestFile: the definition", () => {
    for (const yes of ["tests/a/x.test.ts", "tests/a/x.spec.ts", "a/x.test.tsx", "a/x.spec.mjs", "a/x.test.mts", "a/x.test.js", "a/x.spec.jsx"]) {
      expect(isTestFile(yes), yes).toBe(true);
    }
    for (const no of ["a/x.ts", "a/x.test.json", "a/x.test.cjs", "tickets/done/x/a.test.ts", "a/tickets/x/a.test.ts", "node_modules/p/a.test.ts", "a/.cache/a.test.ts"]) {
      expect(isTestFile(no), no).toBe(false);
    }
  });

  it("a correct catalog: each file resolves to its one line, no problem", () => {
    const files = ["tests/alpha/a.test.ts", "tests/alpha/deep/b.test.ts", "tests/beta/c.test.ts"];
    const { parsed, resolved, messages } = check(catalog(group("alpha", ["tests/alpha/"]), group("beta", ["tests/beta/"])), files);
    expect(messages).toEqual([]);
    expect(parsed.groups.map((g) => [g.id, g.title, g.proves, g.neededWhen, g.code])).toEqual([
      ["alpha", "The alpha feature", "what alpha does", "alpha changes", "`src/alpha/`"],
      ["beta", "The beta feature", "what beta does", "beta changes", "`src/beta/`"],
    ]);
    expect(files.map((f) => resolved.lineOf.get(f)?.group)).toEqual(["alpha", "alpha", "beta"]);
  });

  it("refusal: a test file in no line's folder, named in the report", () => {
    const { parsed, resolved, messages } = check(catalog(group("alpha", ["tests/alpha/"])), ["tests/alpha/a.test.ts", "tests/b.test.ts"]);
    expect(messages).toEqual(["test file `tests/b.test.ts` is in no folder line's folder; put it in its group's folder or add a line"]);
    expect(describeProblems([...parsed.problems, ...resolved.problems])).toBe(
      "TEST-CATALOG.md: 1 problem\n  tests/b.test.ts: test file `tests/b.test.ts` is in no folder line's folder; put it in its group's folder or add a line",
    );
  });

  it("refusal: a line under no defined group (unknown group)", () => {
    const text = catalog(group("alpha", ["tests/a/"])) + "\n### alpha2 without backticks\n- Folders:\n  - `tests/b/`\n";
    const { messages } = check(text, ["tests/a/a.test.ts", "tests/b/b.test.ts"]);
    expect(messages.some((m) => /cannot read the group heading/.test(m)), messages.join("\n")).toBe(true);
    expect(messages).toContain('"- Folders:" belongs to no defined group');
    expect(messages).toContain("folder line `tests/b/` belongs to no defined group");
  });

  it("refusal: a line that names a file", () => {
    const { messages } = check(catalog(group("alpha", ["tests/a/", "tests/b/x.test.ts"])), ["tests/a/a.test.ts", "tests/b/x.test.ts"]);
    expect(messages).toContain("`tests/b/x.test.ts` names a file, not a folder");
  });

  it("refusal: a line that names a missing folder, named by its catalog line", () => {
    const { parsed, resolved, messages } = check(catalog(group("alpha", ["tests/a/", "tests/gone/"])), ["tests/a/a.test.ts"]);
    expect(messages).toEqual(["`tests/gone/` is not an existing folder"]);
    expect(describeProblems([...parsed.problems, ...resolved.problems])).toBe("TEST-CATALOG.md: 1 problem\n  TEST-CATALOG.md:16: `tests/gone/` is not an existing folder");
  });

  it("refusal: a line that covers no test file (empty line)", () => {
    const { messages } = check(catalog(group("alpha", ["tests/a/", "tests/docs/"])), ["tests/a/a.test.ts"], ["tests/docs/readme.md"]);
    expect(messages).toEqual(["`tests/docs/` covers no test file"]);
  });

  it("refusal: a line without the trailing slash", () => {
    const { messages } = check(catalog(group("alpha", ["tests/a"])), ["tests/a/a.test.ts"]);
    expect(messages).toEqual(["`tests/a` must end with /"]);
  });

  it("refusal: a repeated line", () => {
    const { messages } = check(catalog(group("alpha", ["tests/a/"]), group("beta", ["tests/a/", "tests/b/"])), ["tests/a/a.test.ts", "tests/b/b.test.ts"]);
    expect(messages.some((m) => /^`tests\/a\/` repeats line \d+$/.test(m)), messages.join("\n")).toBe(true);
  });

  it("refusal: a nested line", () => {
    const { messages } = check(catalog(group("alpha", ["tests/e2e/"]), group("beta", ["tests/e2e/page/"])), ["tests/e2e/a.test.ts", "tests/e2e/page/b.test.ts"]);
    expect(messages.some((m) => /^`tests\/e2e\/page\/` lies inside line \d+ \(`tests\/e2e\/`\); lines never nest$/.test(m)), messages.join("\n")).toBe(true);
  });

  it("refusal: a group without a line", () => {
    const { messages } = check(catalog(group("alpha", ["tests/a/"]), group("beta", [])), ["tests/a/a.test.ts"]);
    expect(messages).toEqual(["group `beta` has no folder line"]);
  });

  it("refusal: an unparsable catalog (no Groups section, a missing field, a bad item, a bad or repeated id, stray text)", () => {
    expect(parseCatalog("# Test Catalog\n").problems.map((p) => p.message)).toEqual(['the catalog has no "## Groups" section']);
    const missing = catalog(group("alpha", ["tests/a/"]).replace("- Proves: what alpha does\n", ""));
    expect(parseCatalog(missing).problems.map((p) => p.message)).toEqual(['group `alpha` has no "- Proves:"']);
    const badItem = catalog(group("alpha", ["tests/a/"]).replace("  - `tests/a/`", "  - `tests/a/`\n  - tests/b/"));
    expect(parseCatalog(badItem).problems.map((p) => p.message)).toEqual(['cannot read the folder line "  - tests/b/"; expected   - `<folder>/`']);
    const badIds = catalog(group("Alpha_1", ["tests/a/"]), group("beta", ["tests/b/"]), group("beta", ["tests/c/"]));
    expect(parseCatalog(badIds).problems.map((p) => p.message)).toEqual(["group id `Alpha_1` may hold only a-z, 0-9 and -", "group id `beta` is defined twice"]);
    const stray = "# T\n\n## Groups\n\nloose text\n" + group("alpha", ["tests/a/"]);
    expect(parseCatalog(stray).problems.map((p) => p.message)).toEqual(['cannot read "loose text"']);
  });

  it("a group's other prose and the sections after Groups are not read as lines", () => {
    const text = catalog(group("alpha", ["tests/a/"], "A continuation of the description.")) + "\n## Appendix\n\n  - `not/a/line/`\n";
    const { parsed, messages } = check(text, ["tests/a/a.test.ts"]);
    expect(messages).toEqual([]);
    expect(parsed.lines.map((l) => l.path)).toEqual(["tests/a/"]);
  });

  it("listTestFiles walks the tree: sorted, without dot-folders, node_modules, tickets, the skipped folders or links", () => {
    const root = mkdtempSync(join(tmpdir(), "test-catalog-tree-"));
    try {
      const write = (path: string) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), "");
      };
      for (const path of ["tests/b/two.test.ts", "tests/a/one.test.ts", "tests/a/helper.ts", "tests/a/deep/three.spec.mjs", ".cache/x.test.ts",
        "node_modules/p/x.test.ts", "tests/node_modules/p/x.test.ts", "tickets/done/t/x.test.ts", "dist/x.test.ts", "release/r/x.test.ts"]) {
        write(path);
      }
      symlinkSync(join(root, "tests", "a"), join(root, "tests", "linked"));
      expect(listTestFiles(root, ["dist", "release/"])).toEqual(["tests/a/deep/three.spec.mjs", "tests/a/one.test.ts", "tests/b/two.test.ts"]);
      expect(listTestFiles(root)).toContain("dist/x.test.ts");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
