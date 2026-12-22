import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const id = "test.tavily.api-key";
type SecretValue = { revealToTrustedConsumer(): string };
type OpenSharedVault = (address: string) => { resolve(id: string): Promise<{ value: SecretValue }> };

const oldBuild = "The AutoByteus build at AUTOBYTEUS_SERVER_DIR is older than the shared test vault (autobyteus-779, "
  + "in v1.5.20-beta.5 and later). Use a newer AutoByteus and run pnpm -C autobyteus-server-ts prepare:shared "
  + "then pnpm -C autobyteus-server-ts build.";

// Resolve against the very server the live script will start, not a dependency of the application.
const loadReader = async (serverDir: string): Promise<OpenSharedVault> => {
  const require = createRequire(path.resolve(serverDir, "package.json"));
  let open: OpenSharedVault | undefined;
  try {
    const file = require.resolve("autobyteus-ts/secrets/test-shared-vault.js");
    open = (await import(pathToFileURL(file).href)).testSharedVault;
  } catch {
    throw new Error(oldBuild);
  }
  if (typeof open !== "function") throw new Error(oldBuild);
  return open;
};

// The node owner has not chosen this key, or has taken it away. Other NOT_FOUND causes are access problems.
const notChosen = ["NO_KEY_IN_USE", "KEY_REMOVED"];

export const readTavilyTestKey = async (serverDir: string): Promise<SecretValue> => {
  const address = process.env.AUTOBYTEUS_TEST_VAULT?.trim();
  if (!address) throw new Error("Set AUTOBYTEUS_TEST_VAULT to the test sharing node's HTTPS address.");
  const open = await loadReader(serverDir);
  try {
    // The reader takes the access key from the owner-only file ~/.autobyteus-test/vault-access-key.
    return (await open(address).resolve(id)).value;
  } catch (error) {
    const failure = error as { code?: string; instructionCode?: string } | null;
    if (failure?.code === "NOT_FOUND" && notChosen.includes(failure.instructionCode ?? "")) {
      throw new Error(`The test sharing node gives no ${id}: its owner chooses the key in Settings → Key Vault.`);
    }
    // Never print the reader's error object or its cause.
    throw new Error(`Cannot read ${id} from the test vault: ${failure?.instructionCode ?? "check AUTOBYTEUS_TEST_VAULT"}`);
  }
};
