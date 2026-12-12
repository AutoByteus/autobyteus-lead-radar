import type { TavilyTimeRange } from "../domain/lead-radar-model.js";
import type { TavilyResultRow } from "../repositories/tavily-query-repository.js";

const TAVILY_URL = "https://api.tavily.com";
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Why one Tavily call gave no answer. Every error becomes one of these fixed outcomes: Tavily's error text, headers
 * and the key are never kept, so none of them can reach a log, the agent or a notification.
 */
export type TavilyFailure = { kind: "key_refused" } | { kind: "no_credits" } | { kind: "bad_query" } | { kind: "unavailable" };

/** One answered result: what is recorded, and the date the source reports (`YYYY-MM-DD`), which only the agent receives. */
export type TavilyAnsweredResult = TavilyResultRow & { publishedDate: string | null };

export type TavilySearchOutcome = { kind: "answered"; results: TavilyAnsweredResult[] } | TavilyFailure;

export type TavilyExtractOutcome = { kind: "answered"; text: string } | TavilyFailure;

/** The parameters of one `search` call; TavilySearchService decides them per scope (the hack day's table). */
export type TavilySearchRequest = {
  apiKey: string;
  query: string;
  searchDepth: "basic" | "advanced";
  maxResults: number;
  includeDomains?: readonly string[];
  timeRange?: TavilyTimeRange;
  topic?: "news";
};

export type TavilyClient = {
  search: (request: TavilySearchRequest) => Promise<TavilySearchOutcome>;
  /** The text of one page (`extract`, basic depth). */
  extract: (request: { apiKey: string; url: string }) => Promise<TavilyExtractOutcome>;
};

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

/** Tavily's `published_date` as `YYYY-MM-DD`, or null when it gives none or one that is not a date. */
export const toPublishedDate = (value: unknown): string | null => {
  if (typeof value !== "string" || !value.trim()) return null;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  if (iso) return iso[1]!;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString().slice(0, 10);
};

const parseResults = (body: unknown): TavilyAnsweredResult[] | null => {
  const results = (body as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return null;
  return results
    .map((result) => result as { url?: unknown; title?: unknown; content?: unknown; published_date?: unknown })
    .filter((result) => typeof result.url === "string" && result.url.length > 0)
    .map((result) => ({
      url: result.url as string,
      title: asText(result.title),
      content: asText(result.content),
      publishedDate: toPublishedDate(result.published_date),
    }));
};

const failureOf = (status: number): TavilyFailure => {
  if (status === 401) return { kind: "key_refused" };
  if (status === 432 || status === 433) return { kind: "no_credits" };
  if (status === 400) return { kind: "bad_query" };
  return { kind: "unavailable" };
};

/** The only I/O boundary to Tavily. `fetch` is passed in so tests use a fake. */
export const createTavilyClient = (fetchFn: typeof fetch = fetch): TavilyClient => {
  const post = async (path: string, apiKey: string, body: Record<string, unknown>): Promise<{ failure: TavilyFailure } | { json: unknown }> => {
    try {
      const response = await fetchFn(`${TAVILY_URL}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) return { failure: failureOf(response.status) };
      return { json: await response.json() };
    } catch {
      return { failure: { kind: "unavailable" } };
    }
  };

  return {
    async search(request) {
      const body: Record<string, unknown> = {
        query: request.query,
        search_depth: request.searchDepth,
        max_results: request.maxResults,
        include_published_date: true,
      };
      if (request.includeDomains) body.include_domains = request.includeDomains;
      if (request.timeRange) body.time_range = request.timeRange;
      if (request.topic) body.topic = request.topic;
      const reply = await post("search", request.apiKey, body);
      if ("failure" in reply) return reply.failure;
      const results = parseResults(reply.json);
      return results ? { kind: "answered", results } : { kind: "unavailable" };
    },

    async extract(request) {
      const reply = await post("extract", request.apiKey, { urls: [request.url], extract_depth: "basic" });
      if ("failure" in reply) return reply.failure;
      const first = (reply.json as { results?: unknown } | null)?.results;
      if (!Array.isArray(first)) return { kind: "unavailable" };
      return { kind: "answered", text: asText((first[0] as { raw_content?: unknown } | undefined)?.raw_content) };
    },
  };
};
