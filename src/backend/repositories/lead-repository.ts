import type { DatabaseSync } from "node:sqlite";
import type { LeadKind, LeadRow, QuoteCheck } from "../domain/lead-radar-model.js";

type LeadDbRow = {
  lead_id: string;
  search_id: string;
  position: number;
  url: string;
  platform: string;
  title: string;
  kind: LeadKind;
  author: string | null;
  posted_at: string | null;
  quote: string;
  score: number;
  reason: string;
  quote_check: QuoteCheck;
};

const COLUMNS =
  "lead_id, search_id, position, url, platform, title, kind, author, posted_at, quote, score, reason, quote_check";

const mapRow = (row: LeadDbRow): LeadRow => ({
  leadId: row.lead_id,
  searchId: row.search_id,
  position: row.position,
  url: row.url,
  platform: row.platform,
  title: row.title,
  kind: row.kind,
  author: row.author,
  postedAt: row.posted_at,
  quote: row.quote,
  score: row.score,
  reason: row.reason,
  quoteCheck: row.quote_check,
});

export const createLeadRepository = (db: DatabaseSync) => ({
  /** Adds leads after the search's last position (the first list starts at 0); `position` is assigned here. */
  appendForSearch(searchId: string, leads: ReadonlyArray<Omit<LeadRow, "position">>): void {
    const { next } = db
      .prepare(`SELECT COALESCE(MAX(position) + 1, 0) AS next FROM leads WHERE search_id = ?`)
      .get(searchId) as { next: number };
    const insert = db.prepare(
      `INSERT INTO leads (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    leads.forEach((lead, index) => {
      insert.run(
        lead.leadId,
        searchId,
        next + index,
        lead.url,
        lead.platform,
        lead.title,
        lead.kind,
        lead.author,
        lead.postedAt,
        lead.quote,
        lead.score,
        lead.reason,
        lead.quoteCheck,
      );
    });
  },

  /** The agent's new order: every lead of the search, by ID, gets its index as its position (0..n-1). */
  setOrder(searchId: string, leadIds: readonly string[]): void {
    const update = db.prepare(`UPDATE leads SET position = ? WHERE lead_id = ? AND search_id = ?`);
    leadIds.forEach((leadId, position) => update.run(position, leadId, searchId));
  },

  /** In the agent's order. */
  listBySearch(searchId: string): LeadRow[] {
    const rows = db
      .prepare(`SELECT ${COLUMNS} FROM leads WHERE search_id = ? ORDER BY position`)
      .all(searchId) as LeadDbRow[];
    return rows.map(mapRow);
  },
});
