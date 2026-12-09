import type { DatabaseSync } from "node:sqlite";
import type {
  DraftTone,
  FailureKind,
  SearchListItem,
  SearchProfile,
  SearchRow,
  SearchSettings,
  SearchStatus,
} from "../domain/lead-radar-model.js";
import type { PlatformValue } from "../domain/platforms.js";
import { parseJson, stringifyJson } from "./app-database.js";

type SearchDbRow = {
  search_id: string;
  target: string;
  target_domain: string | null;
  status: SearchStatus;
  created_at: string;
  finished_at: string | null;
  failure_kind: FailureKind | null;
  failure_message: string | null;
  draft_tone: DraftTone;
  disclosure_name: string | null;
  platforms_json: string;
  max_leads: number;
  product_name: string | null;
  website: string | null;
  summary: string | null;
  ideal_customer: string | null;
  problems_json: string | null;
  pain_phrases_json: string | null;
  leads_submitted_at: string | null;
  queries_run_json: string | null;
};

const COLUMNS = `search_id, target, target_domain, status, created_at, finished_at, failure_kind, failure_message,
  draft_tone, disclosure_name, platforms_json, max_leads,
  product_name, website, summary, ideal_customer, problems_json, pain_phrases_json, leads_submitted_at, queries_run_json`;

const mapRow = (row: SearchDbRow): SearchRow => ({
  searchId: row.search_id,
  target: row.target,
  targetDomain: row.target_domain,
  status: row.status,
  createdAt: row.created_at,
  finishedAt: row.finished_at,
  failureKind: row.failure_kind,
  failureMessage: row.failure_message,
  settings: {
    draftTone: row.draft_tone,
    disclosureName: row.disclosure_name,
    platforms: parseJson<PlatformValue[]>(row.platforms_json) ?? [],
    maxLeads: row.max_leads,
  },
  profile: row.product_name === null
    ? null
    : {
        productName: row.product_name,
        summary: row.summary ?? "",
        problems: parseJson<string[]>(row.problems_json) ?? [],
        idealCustomer: row.ideal_customer ?? "",
        painPhrases: parseJson<string[]>(row.pain_phrases_json) ?? [],
        ...(row.website ? { website: row.website } : {}),
      },
  leadsSubmittedAt: row.leads_submitted_at,
  queriesRun: parseJson<string[]>(row.queries_run_json),
});

/**
 * Every writer is one conditional UPDATE guarded by `status = 'running'`, so a repeated or late signal changes
 * nothing. Only `fail` reports whether a row changed: its caller notifies the page only on a change.
 */
export const createSearchRepository = (db: DatabaseSync) => ({
  insertRunning(input: {
    searchId: string;
    target: string;
    targetDomain: string | null;
    createdAt: string;
    settings: SearchSettings;
  }): void {
    db.prepare(
      `INSERT INTO searches (search_id, target, target_domain, status, created_at, draft_tone, disclosure_name,
                             platforms_json, max_leads)
       VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?)`,
    ).run(
      input.searchId,
      input.target,
      input.targetDomain,
      input.createdAt,
      input.settings.draftTone,
      input.settings.disclosureName,
      stringifyJson(input.settings.platforms),
      input.settings.maxLeads,
    );
  },

  getById(searchId: string): SearchRow | null {
    const row = db
      .prepare(`SELECT ${COLUMNS} FROM searches WHERE search_id = ?`)
      .get(searchId) as SearchDbRow | undefined;
    return row ? mapRow(row) : null;
  },

  listRunning(): SearchRow[] {
    const rows = db
      .prepare(`SELECT ${COLUMNS} FROM searches WHERE status = 'running' ORDER BY created_at`)
      .all() as SearchDbRow[];
    return rows.map(mapRow);
  },

  listWithLeadCounts(): SearchListItem[] {
    const rows = db
      .prepare(
        `SELECT s.search_id, s.target, s.product_name, s.status, s.created_at, s.finished_at,
                (SELECT COUNT(*) FROM leads l WHERE l.search_id = s.search_id) AS lead_count
           FROM searches s
          ORDER BY s.created_at DESC, s.search_id`,
      )
      .all() as Array<{
        search_id: string;
        target: string;
        product_name: string | null;
        status: SearchStatus;
        created_at: string;
        finished_at: string | null;
        lead_count: number;
      }>;
    return rows.map((row) => ({
      searchId: row.search_id,
      target: row.target,
      productName: row.product_name,
      status: row.status,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
      leadCount: row.lead_count,
    }));
  },

  /**
   * Sets (or replaces) the profile while the search runs and no lead list has arrived. `targetDomain` is the
   * domain of the profile's website; it fills `target_domain` only while that is still null.
   */
  setProfile(searchId: string, profile: SearchProfile, targetDomain: string | null): void {
    db.prepare(
      `UPDATE searches
          SET product_name = ?, website = ?, summary = ?, ideal_customer = ?, problems_json = ?, pain_phrases_json = ?,
              target_domain = COALESCE(target_domain, ?)
        WHERE search_id = ? AND status = 'running' AND leads_submitted_at IS NULL`,
    ).run(
      profile.productName,
      profile.website ?? null,
      profile.summary,
      profile.idealCustomer,
      stringifyJson(profile.problems),
      stringifyJson(profile.painPhrases),
      targetDomain,
      searchId,
    );
  },

  /** Records that the lead list arrived, with the queries the agent ran; needs the profile. */
  markLeadsSubmitted(searchId: string, at: string, queriesRun: readonly string[]): void {
    db.prepare(
        `UPDATE searches SET leads_submitted_at = ?, queries_run_json = ?
          WHERE search_id = ? AND status = 'running' AND product_name IS NOT NULL`,
      )
      .run(at, stringifyJson(queriesRun), searchId);
  },

  /** The only writer of `done`; needs the lead list. */
  complete(searchId: string, finishedAt: string): void {
    db.prepare(
        `UPDATE searches SET status = 'done', finished_at = ?
          WHERE search_id = ? AND status = 'running' AND leads_submitted_at IS NOT NULL`,
      )
      .run(finishedAt, searchId);
  },

  /**
   * Deletes one search with everything it stored: its drafts (through its leads), leads, companies, Tavily results and
   * queries, then the search row. Run it in a write transaction; a search with no rows deletes nothing.
   */
  deleteSearch(searchId: string): void {
    db.prepare(`DELETE FROM drafts WHERE lead_id IN (SELECT lead_id FROM leads WHERE search_id = ?)`).run(searchId);
    db.prepare(`DELETE FROM leads WHERE search_id = ?`).run(searchId);
    db.prepare(`DELETE FROM companies WHERE search_id = ?`).run(searchId);
    db.prepare(`DELETE FROM tavily_results WHERE search_id = ?`).run(searchId);
    db.prepare(`DELETE FROM tavily_queries WHERE search_id = ?`).run(searchId);
    db.prepare(`DELETE FROM searches WHERE search_id = ?`).run(searchId);
  },

  /** The only writer of `failed`, for every failure kind. */
  fail(input: { searchId: string; kind: FailureKind; message: string; finishedAt: string }): boolean {
    const result = db
      .prepare(
        `UPDATE searches SET status = 'failed', failure_kind = ?, failure_message = ?, finished_at = ?
          WHERE search_id = ? AND status = 'running'`,
      )
      .run(input.kind, input.message, input.finishedAt, input.searchId);
    return result.changes > 0;
  },
});
