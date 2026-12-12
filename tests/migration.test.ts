import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withAppDatabase } from "../src/backend/repositories/app-database.js";
import { createSearchRepository } from "../src/backend/repositories/search-repository.js";
import { applyMigrations } from "./support/fake-app-context.js";

const MIGRATION_002 = join(import.meta.dirname, "../src/backend/migrations/002_chat_and_request.sql");

describe("migration 002 on a 1.1.0 database (autobyteus-789)", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lead-radar-migration-"));
    path = join(dir, "app.sqlite");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps a 1.1.0 search's target as its request, with no chat work", () => {
    applyMigrations(path, "001_create_lead_radar_tables.sql");
    const db = new DatabaseSync(path);
    try {
      db.prepare(
        `INSERT INTO searches (search_id, target, target_domain, status, created_at, draft_tone, platforms_json, max_leads)
         VALUES ('old', 'cal.com', 'cal.com', 'done', '2026-12-01T10:00:00.000Z', 'friendly', '["reddit"]', 20)`,
      ).run();
      db.exec(readFileSync(MIGRATION_002, "utf8"));
    } finally {
      db.close();
    }

    const search = withAppDatabase(path, (opened) => createSearchRepository(opened).getById("old"));
    expect(search).toMatchObject({ request: "cal.com", targetDomain: "cal.com", status: "done", chatWorkSince: null });
    expect(withAppDatabase(path, (opened) => createSearchRepository(opened).listWithLeadCounts())).toEqual([
      expect.objectContaining({ searchId: "old", request: "cal.com", working: false, stopped: false }),
    ]);
  });
});
