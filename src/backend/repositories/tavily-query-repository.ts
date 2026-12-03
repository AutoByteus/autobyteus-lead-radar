import type { DatabaseSync } from "node:sqlite";
import type { TavilyScope } from "../domain/lead-radar-model.js";

/** One result Tavily returned: what the agent saw. */
export type TavilyResultRow = { url: string; title: string; content: string };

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

  /** Whether the agent has run at least one answered query restricted to the search's platforms. */
  hasPostsQuery(searchId: string): boolean {
    const row = db
      .prepare(`SELECT 1 AS found FROM tavily_queries WHERE search_id = ? AND scope = 'posts' LIMIT 1`)
      .get(searchId);
    return row !== undefined;
  },

  /** Every result recorded for a search; the caller matches URLs after normalizing them. */
  listResults(searchId: string): TavilyResultRow[] {
    return db
      .prepare(`SELECT url, title, content FROM tavily_results WHERE search_id = ?`)
      .all(searchId) as TavilyResultRow[];
  },
});
