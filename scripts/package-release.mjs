// Makes the release file the AutoByteus Applications listing installs: `lead-radar-<version>.tar.gz`, holding exactly
// `applications/lead-radar/` (plain files at its root are allowed), and its SHA-256. Run after `npm run build`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const { id } = JSON.parse(readFileSync(join(root, "application.json"), "utf8"));
const packageRoot = join(root, "dist", "importable-package");
if (!existsSync(join(packageRoot, "applications", id, "application.json"))) {
  throw new Error("There is no built package. Run `npm run build` first.");
}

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

const sha256 = createHash("sha256").update(readFileSync(filePath)).digest("hex");
writeFileSync(`${filePath}.sha256`, `${sha256}  ${fileName}\n`);
console.log(`${fileName}\nsha256 ${sha256}`);
