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
  /** Replaces the whole lead list of a search. */
  replaceForSearch(searchId: string, leads: readonly LeadRow[]): void {
    db.prepare(`DELETE FROM leads WHERE search_id = ?`).run(searchId);
    const insert = db.prepare(
      `INSERT INTO leads (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const lead of leads) {
      insert.run(
        lead.leadId,
        lead.searchId,
        lead.position,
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
    }
  },

  /** Ordered by score (best first), then by the order the agent submitted them. */
  listBySearch(searchId: string): LeadRow[] {
    const rows = db
      .prepare(`SELECT ${COLUMNS} FROM leads WHERE search_id = ? ORDER BY score DESC, position`)
      .all(searchId) as LeadDbRow[];
    return rows.map(mapRow);
  },
});
