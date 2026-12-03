import type { DatabaseSync } from "node:sqlite";
import type { CompanyRow, CompanySignal } from "../domain/lead-radar-model.js";

type CompanyDbRow = {
  company_id: string;
  search_id: string;
  position: number;
  name: string;
  website: string | null;
  signal: CompanySignal;
  reason: string;
  source_url: string;
};

const COLUMNS = "company_id, search_id, position, name, website, signal, reason, source_url";

export const createCompanyRepository = (db: DatabaseSync) => ({
  /** Replaces the whole company list of a search. */
  replaceForSearch(searchId: string, companies: readonly CompanyRow[]): void {
    db.prepare(`DELETE FROM companies WHERE search_id = ?`).run(searchId);
    const insert = db.prepare(`INSERT INTO companies (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const company of companies) {
      insert.run(
        company.companyId,
        company.searchId,
        company.position,
        company.name,
        company.website,
        company.signal,
        company.reason,
        company.sourceUrl,
      );
    }
  },

  listBySearch(searchId: string): CompanyRow[] {
    const rows = db
      .prepare(`SELECT ${COLUMNS} FROM companies WHERE search_id = ? ORDER BY position`)
      .all(searchId) as CompanyDbRow[];
    return rows.map((row) => ({
      companyId: row.company_id,
      searchId: row.search_id,
      position: row.position,
      name: row.name,
      website: row.website,
      signal: row.signal,
      reason: row.reason,
      sourceUrl: row.source_url,
    }));
  },
});
