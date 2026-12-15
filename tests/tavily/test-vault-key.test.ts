import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readTavilyTestKey } from "../e2e/support/test-vault-key.js";

describe("Tavily key for the live check", () => {
  let server: string;
  let vault: string;

  beforeEach(() => {
    server = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lead-radar-build-")));
    vault = path.join(server, "test-vault");
    vi.stubEnv("AUTOBYTEUS_TEST_VAULT", vault);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(server, { recursive: true, force: true });
  });

  // Exercise the real package resolution from a temporary server without importing AutoByteus in CI.
  const installReader = (source: string) => {
    const folder = path.join(server, "node_modules/autobyteus-ts/secrets/vault");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "package.json"), '{"type":"module"}');
    fs.writeFileSync(path.join(folder, "open-test-vault.js"), source);
  };

  it("selects the exact entry and returns the wrapper without revealing it", async () => {
    installReader(`
      export const readTestVaultSecret = async (directory, id) => ({
        revealToTrustedConsumer() { return [directory, id].join(":"); },
      });
    `);
    const value = await readTavilyTestKey(server);
    expect(value.revealToTrustedConsumer()).toBe(`${vault}:test.tavily.api-key`);
  });

  it("refuses an unset selector before loading the build", async () => {
    vi.stubEnv("AUTOBYTEUS_TEST_VAULT", undefined);
    await expect(readTavilyTestKey(server)).rejects.toThrow("Set AUTOBYTEUS_TEST_VAULT to the test vault");
  });

  it.each(["missing module", "missing export"])("explains how to rebuild: %s", async (reason) => {
    if (reason === "missing export") installReader("export const openVerifiedTestVault = () => {};");
    await expect(readTavilyTestKey(server)).rejects.toThrow(/AUTOBYTEUS_SERVER_DIR.*prepare:shared.*build/);
  });

  it("gives setup instructions for an absent entry", async () => {
    installReader('export async function readTestVaultSecret() { throw { code: "NOT_FOUND" }; }');
    await expect(readTavilyTestKey(server)).rejects.toThrow(
      /test\.tavily\.api-key.*AUTOBYTEUS_TEST_TAVILY_API_KEY=<key>.*pnpm test-vault setup --source <file>/,
    );
  });

  it("reports only the instruction for an unusable vault", async () => {
    installReader(`
      export async function readTestVaultSecret() {
        throw Object.assign(new Error("not for output"), { instructionCode: "TEST_VAULT_UNAVAILABLE" });
      }
    `);
    await expect(readTavilyTestKey(server)).rejects.toThrow(
      /^Cannot read test\.tavily\.api-key from the test vault: TEST_VAULT_UNAVAILABLE$/,
    );
  });
});
