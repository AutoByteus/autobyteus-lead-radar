import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The gate (scripts/check_secrets.sh) must fail on every key format the owner uses. The samples are built here at
// run time so that this file itself holds no key-like value.
const GATE = resolve(__dirname, "..", "..", "scripts", "check_secrets.sh");
const filler = (length: number) => "a1B2c3D4e5".repeat(Math.ceil(length / 10)).slice(0, length);

const runGate = (files: string[]) => spawnSync("bash", [GATE, ...files], { encoding: "utf8" });

describe("secret gate", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "secret-gate-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const samples: Array<[string, string]> = [
    ["a legacy Tavily key", `TAVILY_API_KEY=${"tvly" + "-" + filler(32)}`],
    ["a Tavily key with a dev prefix", `key = "${"tvly" + "-dev-" + filler(24)}"`],
    ["a Nebius Token Factory token", `NEBIUS_API_KEY=${"v1" + "." + filler(40) + "." + filler(40)}`],
    ["a lower-case nebius assignment", `nebius_key: ${filler(40)}`],
    ["a bare v1.x.y token", `token ${"v1" + "." + filler(30) + "." + filler(30)}`],
    ["an OpenAI-style key", `OPENAI=${"sk" + "-" + filler(40)}`],
  ];

  it.each(samples)("fails on %s", (_name, line) => {
    const file = join(dir, "sample.txt");
    writeFileSync(file, `${line}\n`);
    const result = runGate([file]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("sample.txt");
    expect(result.stdout).not.toContain(filler(20));
  });

  it("passes on a file with the synthetic test key and ordinary text", () => {
    const file = join(dir, "clean.txt");
    writeFileSync(file, "const KEY = 'tvly-synthetic-key-000';\nversion v1.2.3 of the api\n");
    const result = runGate([file]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("No secret-like value");
  });
});
