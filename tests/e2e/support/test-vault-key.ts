import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const id = "test.tavily.api-key";
type SecretValue = { revealToTrustedConsumer(): string };
type ReadSecret = (directory: string, id: string) => Promise<SecretValue>;

const oldBuild = "The AutoByteus build at AUTOBYTEUS_SERVER_DIR is older than the test-vault Tavily reader. "
  + "Use personal including the autobyteus-844 Tavily reader (f90118258a) and run pnpm -C autobyteus-server-ts prepare:shared "
  + "then pnpm -C autobyteus-server-ts build.";

// Resolve against the very server the live script will start, not a dependency of the application.
const loadReader = async (serverDir: string): Promise<ReadSecret> => {
  const require = createRequire(path.resolve(serverDir, "package.json"));
  let reader: ReadSecret | undefined;
  try {
    const file = require.resolve("autobyteus-ts/secrets/vault/open-test-vault.js");
    reader = (await import(pathToFileURL(file).href)).readTestVaultSecret;
  } catch {
    throw new Error(oldBuild);
  }
  if (typeof reader !== "function") throw new Error(oldBuild);
  return reader;
};

export const readTavilyTestKey = async (serverDir: string): Promise<SecretValue> => {
  const directory = process.env.AUTOBYTEUS_TEST_VAULT?.trim();
  if (!directory) throw new Error("Set AUTOBYTEUS_TEST_VAULT to the test vault.");
  const read = await loadReader(serverDir);
  try {
    return await read(directory, id);
  } catch (error) {
    const failure = error as { code?: string; instructionCode?: string } | null;
    if (failure?.code === "NOT_FOUND") {
      throw new Error(`The test vault has no ${id}: add the line AUTOBYTEUS_TEST_TAVILY_API_KEY=<key> to a private file `
        + "and run pnpm test-vault setup --source <file> in the AutoByteus repository.");
    }
    // Never print the reader's error object or its cause.
    throw new Error(`Cannot read ${id} from the test vault: ${failure?.instructionCode ?? "check AUTOBYTEUS_TEST_VAULT"}`);
  }
};
