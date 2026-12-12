// A local stand-in for Tavily's `POST https://api.tavily.com/search`. The application worker is started with
// `tavily-redirect.mjs`, which sends that one call here and names the original URL in `x-lead-radar-original-url`,
// so a case can show that the app called the real endpoint with the key as a bearer token and nothing else.
import http from "node:http";
import type { AddressInfo } from "node:net";

export type TavilyCall = {
  index: number;
  /** `/search` or `/extract`: the endpoint the application called (the stand-in serves both). */
  path: string;
  authorization: string | undefined;
  originalUrl: string | undefined;
  method: string | undefined;
  /** The parsed JSON body (`query`, `search_depth`, `max_results`, `include_domains`, `time_range`). */
  body: Record<string, unknown>;
  rawBody: string;
};

export type TavilyReply = { status: number; body?: unknown; rawBody?: string; delayMs?: number };
export type TavilyBehavior = (call: TavilyCall, corpus: CorpusPost[]) => TavilyReply | Promise<TavilyReply>;

/** `publishedDate` is what Tavily's `published_date` holds for the post (its own text format), absent when the source gives none. */
export type CorpusPost = { url: string; title: string; content: string; publishedDate?: string };

export type TavilyStub = {
  url: string;
  calls: TavilyCall[];
  setBehavior: (behavior: TavilyBehavior) => void;
  stop: () => Promise<void>;
};

const hostOf = (url: string): string => new URL(url).hostname.replace(/^www\./, "");
/** A page is the same page with or without a closing slash ("https://cal.com" and "https://cal.com/"), as for the real service. */
const samePage = (a: string, b: string): boolean => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/** The answer a real Tavily gives: the corpus posts on the requested domains, in Tavily's response shape. */
export const answerFromCorpus: TavilyBehavior = (call, corpus) => {
  if (call.path === "/extract") {
    const urls = Array.isArray(call.body.urls) ? (call.body.urls as string[]) : [];
    const page = corpus.find((post) => typeof urls[0] === "string" && samePage(post.url, urls[0]));
    return {
      status: 200,
      body: { results: urls.length ? [{ url: urls[0], raw_content: page ? `${page.title}\n\n${page.content}` : "" }] : [], failed_results: [], response_time: 0.5, request_id: `stub-${call.index}` },
    };
  }
  const domains = Array.isArray(call.body.include_domains) ? (call.body.include_domains as string[]) : null;
  const matching = corpus.filter((post) => !domains || domains.some((domain) => hostOf(post.url) === domain || hostOf(post.url).endsWith(`.${domain}`)));
  return {
    status: 200,
    body: {
      query: call.body.query,
      follow_up_questions: null,
      answer: null,
      images: [],
      results: matching.slice(0, Number(call.body.max_results ?? 8)).map((post, position) => ({
        url: post.url,
        title: post.title,
        content: post.content,
        score: Number((0.9 - position * 0.05).toFixed(2)),
        raw_content: null,
        ...(call.body.include_published_date === true && post.publishedDate ? { published_date: post.publishedDate } : {}),
      })),
      response_time: 0.9,
      request_id: `stub-${call.index}`,
    },
  };
};

export const startTavilyStub = async (corpus: CorpusPost[], initial: TavilyBehavior = answerFromCorpus): Promise<TavilyStub> => {
  let behavior = initial;
  const calls: TavilyCall[] = [];
  const server = http.createServer(async (request, response) => {
    let rawBody = "";
    for await (const part of request) rawBody += part;
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const call: TavilyCall = {
      index: calls.length,
      path: new URL(request.url ?? "/", "http://stand-in").pathname,
      authorization: request.headers.authorization,
      originalUrl: request.headers["x-lead-radar-original-url"] as string | undefined,
      method: request.method,
      body,
      rawBody,
    };
    calls.push(call);
    const reply = await behavior(call, corpus);
    if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
    if (response.destroyed) return;
    response.writeHead(reply.status, { "content-type": "application/json" });
    response.end(reply.rawBody ?? JSON.stringify(reply.body ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/search`,
    calls,
    setBehavior: (next) => {
      behavior = next;
    },
    stop: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};
