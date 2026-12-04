// Makes the release file the AutoByteus Applications listing installs: `lead-radar-<version>.tar.gz`, holding exactly
// `applications/lead-radar/` (plain files at its root are allowed), and its SHA-256. Run after `npm run build`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const { id } = JSON.parse(readFileSync(join(root, "application.json"), "utf8"));
const packageRoot = join(root, "dist", "importable-package");
if (!existsSync(join(packageRoot, "applications", id, "application.json"))) {
  throw new Error("There is no built package. Run `npm run build` first.");
}

// Apache-2.0 section 4(a): every redistributed copy carries the licence. The devkit's pack does not copy it (framework
// finding FW-018), so it goes to the root of the package, next to the devkit's README.md.
if (!existsSync(join(root, "LICENSE"))) throw new Error("LICENSE is missing from the repository root.");
copyFileSync(join(root, "LICENSE"), join(packageRoot, "LICENSE"));

const releaseDir = join(root, "release");
rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(releaseDir);
const fileName = `${id}-${version}.tar.gz`;
const filePath = join(releaseDir, fileName);
execFileSync("tar", ["-C", packageRoot, "-czf", filePath, "."]);

const entries = execFileSync("tar", ["-tzf", filePath], { encoding: "utf8" })
  .split("\n")
  .filter(Boolean)
  .map((entry) => entry.replace(/^\.\//, ""))
  .filter((entry) => entry !== "" && entry !== ".");
// Allowed: the applications folder, this application's folder, and plain files at the root (a folder entry ends with "/").
const allowed = (entry) => entry === "applications/" || entry.startsWith(`applications/${id}/`) || /^[^/]+$/.test(entry);
const outside = entries.filter((entry) => !allowed(entry));
if (outside.length > 0) throw new Error(`The release file holds entries outside applications/${id}/: ${outside.join(", ")}`);

if (!entries.includes("LICENSE")) throw new Error("The release file does not carry LICENSE.");

const sha256 = createHash("sha256").update(readFileSync(filePath)).digest("hex");
writeFileSync(`${filePath}.sha256`, `${sha256}  ${fileName}\n`);
console.log(`${fileName}\nsha256 ${sha256}`);
