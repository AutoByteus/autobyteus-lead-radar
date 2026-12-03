import type { TavilyResultRow } from "../repositories/tavily-query-repository.js";
import type { TavilyScope } from "../domain/lead-radar-model.js";

const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESULTS = 8;

/**
 * What one Tavily call came to. Every error becomes a fixed outcome: Tavily's error text, headers and the key are
 * never kept, so none of them can reach a log, the agent or a notification.
 */
export type TavilyOutcome =
  | { kind: "answered"; results: TavilyResultRow[] }
  | { kind: "key_refused" }
  | { kind: "no_credits" }
  | { kind: "bad_query" }
  | { kind: "unavailable" };

export type TavilyRequest = {
  apiKey: string;
  query: string;
  scope: TavilyScope;
  /** The search's platform domains; used for scope `posts`. */
  domains: readonly string[];
};

export type TavilyClient = { search: (request: TavilyRequest) => Promise<TavilyOutcome> };

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

const parseResults = (body: unknown): TavilyResultRow[] | null => {
  const results = (body as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return null;
  return results
    .map((result) => result as { url?: unknown; title?: unknown; content?: unknown })
    .filter((result) => typeof result.url === "string" && result.url.length > 0)
    .map((result) => ({ url: result.url as string, title: asText(result.title), content: asText(result.content) }));
};

/** The only I/O boundary to Tavily. `fetch` is passed in so tests use a fake. */
export const createTavilyClient = (fetchFn: typeof fetch = fetch): TavilyClient => ({
  async search(request) {
    const body: Record<string, unknown> = {
      query: request.query,
      search_depth: "advanced",
      max_results: MAX_RESULTS,
    };
    if (request.scope === "posts") {
      body.include_domains = request.domains;
      body.time_range = "year";
    }
    try {
      const response = await fetchFn(TAVILY_SEARCH_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${request.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status === 401) return { kind: "key_refused" };
      if (response.status === 432 || response.status === 433) return { kind: "no_credits" };
      if (response.status === 400) return { kind: "bad_query" };
      if (!response.ok) return { kind: "unavailable" };
      const results = parseResults(await response.json());
      return results ? { kind: "answered", results } : { kind: "unavailable" };
    } catch {
      return { kind: "unavailable" };
    }
  },
});
