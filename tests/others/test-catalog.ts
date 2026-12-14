// The test catalog's reader: the test-file definition, the listing of test files, the format of TEST-CATALOG.md, and
// the resolution of each test file to its folder line with every problem. The rules and messages are those of the
// AutoByteus product's own catalog check; this repository's check (test-catalog.test.ts) owns the root, the folders
// to skip and the assertion. Pure functions apart from listTestFiles and statIn, which read the tree under `root`.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export type Group = { id: string; title: string; line: number; proves?: string; neededWhen?: string; code?: string; folders?: boolean };
export type Line = { path: string; group: string; line: number };
export type Problem = { line: number; file?: string; message: string };
export type PathKind = "dir" | "file" | null;

const SKIPPED_FOLDER = (name: string) => name.startsWith(".") || name === "node_modules" || name === "tickets";

/**
 * A test file: `*.test.*` or `*.spec.*` (`js`, `jsx`, `ts`, `tsx`, `mjs`, `mts`), outside dot-folders and every
 * `node_modules` and `tickets` folder.
 */
export function isTestFile(path: string): boolean {
  const parts = path.split("/");
  if (parts.slice(0, -1).some(SKIPPED_FOLDER)) return false;
  return /\.(test|spec)\.(js|jsx|ts|tsx|mjs|mts)$/.test(path);
}

/**
 * Every test file under `root`, repository-relative with `/`, sorted. The walk does not follow symbolic links, and skips
 * dot-folders, every `node_modules` and `tickets` folder, and the repository-relative folders in `skip`.
 */
export function listTestFiles(root: string, skip: readonly string[] = []): string[] {
  const skipped = new Set(skip.map((s) => s.replace(/\/$/, "")));
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDER(entry.name) && !skipped.has(path)) walk(path);
      } else if (entry.isFile() && isTestFile(path)) {
        files.push(path);
      }
    }
  };
  walk("");
  return files.sort();
}

/** A `statPath` for resolve(): 'dir', 'file' or null for a repository-relative path under `root`. */
export function statIn(root: string): (path: string) => PathKind {
  return (path) => {
    try {
      return statSync(join(root, path)).isDirectory() ? "dir" : "file";
    } catch {
      return null;
    }
  };
}

const GROUP_HEADING = /^### `([^`]*)`: (.+)$/;
const FIELD = /^- (Proves|Needed when|Code|Folders):\s*(.*)$/;
const REQUIRED: [keyof Group, string][] = [["proves", "Proves"], ["neededWhen", "Needed when"], ["code", "Code"], ["folders", "Folders"]];

/**
 * Reads the `## Groups` section: each group is a `` ### `<id>`: <title> `` heading followed by `- Proves:`,
 * `- Needed when:`, `- Code:` and `- Folders:` with one `` - `<folder>/` `` item per folder line.
 * Returns the groups, the lines (path, group, catalog line number) and every problem that needs no file listing.
 */
export function parseCatalog(text: string): { groups: Group[]; lines: Line[]; problems: Problem[] } {
  const groups: Group[] = [];
  const lines: Line[] = [];
  const problems: Problem[] = [];
  const rows = text.split("\n");
  const start = rows.findIndex((r) => r.trim() === "## Groups");
  if (start < 0) return { groups, lines, problems: [{ line: 0, message: 'the catalog has no "## Groups" section' }] };
  let group: Group | null = null;
  let inFolders = false;
  const seen = new Set<string>();
  const finish = () => {
    if (!group) return;
    for (const [key, label] of REQUIRED) {
      if (!group[key]) problems.push({ line: group.line, message: `group \`${group.id}\` has no "- ${label}:"` });
    }
    const id = group.id;
    if (group.folders && !lines.some((l) => l.group === id)) problems.push({ line: group.line, message: `group \`${id}\` has no folder line` });
  };
  for (const [k, row] of rows.slice(start + 1).entries()) {
    const n = start + 2 + k;
    if (/^## /.test(row)) break;
    if (/^### /.test(row)) {
      finish();
      const m = row.match(GROUP_HEADING);
      inFolders = false;
      if (!m) {
        group = null;
        problems.push({ line: n, message: `cannot read the group heading "${row}"; expected ### \`<id>\`: <title>` });
        continue;
      }
      const [, id = "", title = ""] = m;
      if (!/^[a-z0-9-]+$/.test(id)) problems.push({ line: n, message: `group id \`${id}\` may hold only a-z, 0-9 and -` });
      if (seen.has(id)) problems.push({ line: n, message: `group id \`${id}\` is defined twice` });
      seen.add(id);
      group = { id, title, line: n };
      groups.push(group);
      continue;
    }
    if (row.trim() === "") continue;
    const field = row.match(FIELD);
    if (field) {
      const [, name, value = ""] = field;
      inFolders = name === "Folders";
      if (!group) {
        problems.push({ line: n, message: `"${row}" belongs to no defined group` });
        continue;
      }
      if (name === "Folders") group.folders = true;
      else if (name === "Proves") group.proves = value.trim();
      else if (name === "Needed when") group.neededWhen = value.trim();
      else group.code = value.trim();
      continue;
    }
    const item = row.match(/^\s+- `([^`]+)`\s*$/);
    if (item && inFolders) {
      const [, path = ""] = item;
      if (!group) problems.push({ line: n, message: `folder line \`${path}\` belongs to no defined group` });
      else lines.push({ path, group: group.id, line: n });
      continue;
    }
    if (inFolders) problems.push({ line: n, message: `cannot read the folder line "${row}"; expected   - \`<folder>/\`` });
    else if (!group) problems.push({ line: n, message: `cannot read "${row}"` });
    // other prose inside a group (a continuation of its description) is allowed
  }
  finish();
  return { groups, lines, problems };
}

/**
 * Resolves each test file to the one folder line whose folder holds it. `statPath(path)` answers 'dir', 'file' or null.
 * Problems: a line that names a missing folder or a file, does not end in `/`, repeats another, lies inside another
 * line's folder or covers no test file; a test file that no line covers.
 */
export function resolve(lines: Line[], files: string[], statPath: (path: string) => PathKind): { lineOf: Map<string, Line>; problems: Problem[] } {
  const problems: Problem[] = [];
  const byPath = new Map<string, Line>();
  for (const l of lines) {
    const kind = statPath(l.path.replace(/\/$/, ""));
    if (kind === "file") problems.push({ line: l.line, message: `\`${l.path}\` names a file, not a folder` });
    else if (kind !== "dir") problems.push({ line: l.line, message: `\`${l.path}\` is not an existing folder` });
    else if (!l.path.endsWith("/")) problems.push({ line: l.line, message: `\`${l.path}\` must end with /` });
    const earlier = byPath.get(l.path);
    if (earlier) problems.push({ line: l.line, message: `\`${l.path}\` repeats line ${earlier.line}` });
    else byPath.set(l.path, l);
  }
  const folderOf = (p: string) => (p.endsWith("/") ? p : `${p}/`);
  const lineByFolder = new Map([...byPath.values()].map((l) => [folderOf(l.path), l]));
  for (const l of byPath.values()) {
    for (let d = folderOf(l.path).replace(/[^/]*\/$/, ""); d; d = d.replace(/[^/]*\/$/, "")) {
      const outer = lineByFolder.get(d);
      if (outer) {
        problems.push({ line: l.line, message: `\`${l.path}\` lies inside line ${outer.line} (\`${outer.path}\`); lines never nest` });
        break;
      }
    }
  }
  const lineOf = new Map<string, Line>();
  const used = new Set<Line>();
  for (const f of files) {
    let hit: Line | null = null;
    for (let d = f.replace(/[^/]*$/, ""); d && !hit; d = d.replace(/[^/]*\/$/, "")) hit = lineByFolder.get(d) ?? null;
    if (!hit) {
      problems.push({ line: 0, file: f, message: `test file \`${f}\` is in no folder line's folder; put it in its group's folder or add a line` });
      continue;
    }
    lineOf.set(f, hit);
    used.add(hit);
  }
  for (const l of byPath.values()) {
    if (!used.has(l) && statPath(l.path.replace(/\/$/, "")) === "dir") problems.push({ line: l.line, message: `\`${l.path}\` covers no test file` });
  }
  return { lineOf, problems };
}

