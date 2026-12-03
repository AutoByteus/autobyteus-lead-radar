import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSearchLifecycleService } from "../src/backend/services/search-lifecycle-service.js";
import { createSearchResultService } from "../src/backend/services/search-result-service.js";
import { createFakeAppContext, type FakeAppContext } from "./support/fake-app-context.js";
import { insertRunningSearch, profile } from "./support/sample-results.js";

// The server process opens app.sqlite while the backend writes (CR-004). A reader in another process holds the file
// for a moment; a write must wait for it, not fail with "database is locked". The holder must be another process:
// SQLite waits in the calling thread, so a timer in this process could never release a holder here.
const HOLD_MS = 300;

const holdReadTransaction = (databasePath: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const script = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(process.argv[1]);
      db.exec("BEGIN");
      db.prepare("SELECT COUNT(*) FROM searches").all();
      console.log("held");
      setTimeout(() => { db.exec("COMMIT"); db.close(); }, ${HOLD_MS});`;
    const child = spawn(process.execPath, ["-e", script, databasePath], { stdio: ["ignore", "pipe", "inherit"] });
    child.once("error", reject);
    child.stdout.once("data", () => resolve());
  });

describe("a busy database", () => {
  let fake: FakeAppContext;
  const searchId = "search-1";
  const databasePath = () => fake.context.storage.appDatabasePath;

  beforeEach(() => {
    fake = createFakeAppContext();
    insertRunningSearch(fake.context, { searchId });
  });
  afterEach(() => fake.dispose());

  it("a tool write waits for a reader in another process and succeeds", async () => {
    const bindingId = fake.addBinding(searchId).bindingId;
    await holdReadTransaction(databasePath());
    const started = Date.now();
    expect(await createSearchResultService(fake.context).submitProfile(bindingId, profile)).toMatchObject({ accepted: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(HOLD_MS / 2);
    expect(fake.query<{ product_name: string }>("SELECT product_name FROM searches")[0]!.product_name).toBe("Cal.com");
  });

  it("a failure write waits for a reader in another process and the search ends failed", async () => {
    await holdReadTransaction(databasePath());
    const failed = await createSearchLifecycleService(fake.context).reportAgentFailure(searchId, "other", "The run failed.");
    expect(failed).toBe(true);
    expect(fake.query<{ status: string }>("SELECT status FROM searches")[0]!.status).toBe("failed");
  });
});
