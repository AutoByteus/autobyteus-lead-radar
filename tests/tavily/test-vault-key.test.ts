import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readTavilyTestKey } from "../e2e/support/test-vault-key.js";

describe("Tavily key for the live check", () => {
  let server: string;
  const address = "https://vault-node.example";

  beforeEach(() => {
    server = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lead-radar-build-")));
    vi.stubEnv("AUTOBYTEUS_TEST_VAULT", address);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(server, { recursive: true, force: true });
  });

  // Exercise the real package resolution from a temporary server without importing AutoByteus in CI.
  const installReader = (source: string) => {
    const folder = path.join(server, "node_modules/autobyteus-ts/secrets");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "package.json"), '{"type":"module"}');
    fs.writeFileSync(path.join(folder, "test-shared-vault.js"), source);
  };

  // A reader that fails the way the shared vault does: a code, an instruction code and a message not to print.
  const refusingReader = (code: string, instructionCode: string) => `
    export const testSharedVault = () => ({
      async resolve() {
        throw Object.assign(new Error("not for output"), { code: "${code}", instructionCode: "${instructionCode}" });
      },
    });
  `;

  it("selects the exact entry and returns the wrapper without revealing it", async () => {
    installReader(`
      export const testSharedVault = (address) => ({
        resolve: async (id) => ({ value: { revealToTrustedConsumer: () => [address, id].join(" ") }, revision: 1 }),
      });
    `);
    const value = await readTavilyTestKey(server);
    expect(value.revealToTrustedConsumer()).toBe(`${address} test.tavily.api-key`);
  });

  it("refuses an unset selector before loading the build", async () => {
    vi.stubEnv("AUTOBYTEUS_TEST_VAULT", undefined);
    await expect(readTavilyTestKey(server)).rejects.toThrow("Set AUTOBYTEUS_TEST_VAULT to the test sharing node's HTTPS address");
  });

  it.each(["missing module", "missing export"])("explains how to rebuild: %s", async (reason) => {
    if (reason === "missing export") installReader("export const testSharedVaultTarget = () => {};");
    await expect(readTavilyTestKey(server)).rejects.toThrow(/AUTOBYTEUS_SERVER_DIR.*prepare:shared.*build/);
  });

  it.each(["NO_KEY_IN_USE", "KEY_REMOVED"])("sends a key the owner has not chosen to the node's settings: %s", async (problem) => {
    installReader(refusingReader("NOT_FOUND", problem));
    await expect(readTavilyTestKey(server)).rejects.toThrow(/test\.tavily\.api-key.*Settings → Key Vault/);
  });

  it.each([
    ["NOT_FOUND", "VAULT_NOT_REACHABLE"],
    ["NOT_FOUND", "ACCESS_KEY_REFUSED"],
    ["NOT_FOUND", "SHARING_OFF"],
    ["PERMISSION", "TEST_VAULT_ACCESS_KEY_INVALID"],
  ])("reports only the instruction for an unusable vault: %s %s", async (code, instructionCode) => {
    installReader(refusingReader(code, instructionCode));
    await expect(readTavilyTestKey(server)).rejects.toThrow(
      new RegExp(`^Cannot read test\\.tavily\\.api-key from the test vault: ${instructionCode}$`),
    );
  });

  it("reports only the instruction for a refused address, which the reader throws when opening", async () => {
    installReader(`
      export const testSharedVault = () => {
        throw Object.assign(new Error("not for output"), { instructionCode: "TEST_VAULT_ADDRESS_INVALID" });
      };
    `);
    await expect(readTavilyTestKey(server)).rejects.toThrow(
      /^Cannot read test\.tavily\.api-key from the test vault: TEST_VAULT_ADDRESS_INVALID$/,
    );
  });
});
