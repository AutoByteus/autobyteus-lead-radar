import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withAppDatabase } from "../../src/backend/repositories/app-database.js";
import { createLeadRepository } from "../../src/backend/repositories/lead-repository.js";
import { createSearchRepository } from "../../src/backend/repositories/search-repository.js";
import { postAge } from "../../src/frontend/post-age.js";
import { applyMigrations } from "../support/fake-app-context.js";

const MIGRATION_002 = join(import.meta.dirname, "../../src/backend/migrations/002_chat_and_request.sql");

describe("migration 002 on a 1.1.0 database (autobyteus-789)", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lead-radar-migration-"));
    path = join(dir, "app.sqlite");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps a 1.1.0 search's target as its request, with no chat work, and its free-text post dates as text", () => {
    applyMigrations(path, "001_create_lead_radar_tables.sql");
    const db = new DatabaseSync(path);
    try {
      db.prepare(
        `INSERT INTO searches (search_id, target, target_domain, status, created_at, draft_tone, platforms_json, max_leads)
         VALUES ('old', 'cal.com', 'cal.com', 'done', '2026-12-01T10:00:00.000Z', 'friendly', '["reddit"]', 20)`,
      ).run();
      // 1.1.0 stored the date as the agent wrote it.
      db.prepare(
        `INSERT INTO leads (lead_id, search_id, position, url, platform, title, kind, posted_at, quote, score, reason, quote_check)
         VALUES ('l1', 'old', 0, 'https://www.reddit.com/r/x/1', 'reddit', 'Calendar mess', 'asking', 'last week', 'q', 7, 'r', 'verified')`,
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
    const [lead] = withAppDatabase(path, (opened) => createLeadRepository(opened).listBySearch("old"));
    expect(lead).toMatchObject({ leadId: "l1", postedAt: "last week" });
    // Not a date: the page shows "Date unknown" (no age).
    expect(postAge(lead!.postedAt, Date.parse("2026-12-12T00:00:00Z"))).toBeNull();
  });
});
