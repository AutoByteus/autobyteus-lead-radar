// Loaded with NODE_OPTIONS=--import into the AutoByteus node (and so into the application worker it starts). In the
// worker only, the one call Lead Radar makes to Tavily goes to the local stand-in named by LEAD_RADAR_E2E_TAVILY_URL.
// No product change: the application still calls https://api.tavily.com/search with its own `fetch`.
const target = process.env.LEAD_RADAR_E2E_TAVILY_URL;
const inWorker = /application-worker-entry/.test(process.argv[1] ?? "");
if (target && inWorker) {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url !== "https://api.tavily.com/search") return original(input, init);
    const headers = new Headers(init?.headers);
    headers.set("x-lead-radar-original-url", url);
    return original(target, { ...init, headers });
  };
}
