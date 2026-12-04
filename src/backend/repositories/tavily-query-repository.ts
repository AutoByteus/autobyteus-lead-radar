import type { DatabaseSync } from "node:sqlite";
import type { TavilyScope } from "../domain/lead-radar-model.js";

/** One result Tavily returned: what the agent saw. */
export type TavilyResultRow = { url: string; title: string; content: string };

/** A recorded result with the scope of the query that returned it. */
export type RecordedResult = TavilyResultRow & { scope: TavilyScope };

export const createTavilyQueryRepository = (db: DatabaseSync) => ({
  /** Records an answered query with its results. */
  record(input: {
    tavilyQueryId: string;
    searchId: string;
    scope: TavilyScope;
    query: string;
    ranAt: string;
    results: readonly TavilyResultRow[];
  }): void {
    db.prepare(
      `INSERT INTO tavily_queries (tavily_query_id, search_id, scope, query, ran_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(input.tavilyQueryId, input.searchId, input.scope, input.query, input.ranAt);
    const insert = db.prepare(
      `INSERT INTO tavily_results (tavily_query_id, search_id, url, title, content) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const result of input.results) {
      insert.run(input.tavilyQueryId, input.searchId, result.url, result.title, result.content);
    }
  },

  /** Whether the agent has run at least one answered `posts` query. */
  hasPostsQuery(searchId: string): boolean {
    const row = db
      .prepare(`SELECT 1 AS found FROM tavily_queries WHERE search_id = ? AND scope = 'posts' LIMIT 1`)
      .get(searchId);
    return row !== undefined;
  },

  /** Every result recorded for a search, with its query's scope; the caller matches URLs after normalizing them. */
  listResults(searchId: string): RecordedResult[] {
    return db
      .prepare(
        `SELECT r.url, r.title, r.content, q.scope
           FROM tavily_results r JOIN tavily_queries q ON q.tavily_query_id = r.tavily_query_id
          WHERE r.search_id = ?
          ORDER BY q.ran_at, r.rowid`,
      )
      .all(searchId) as RecordedResult[];
  },
});
