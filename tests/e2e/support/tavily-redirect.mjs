// Loaded with NODE_OPTIONS=--import into the AutoByteus node (and so into the application worker it starts). In the
// worker only, the two calls Lead Radar makes to Tavily (`search` and `extract`) go to the local stand-in named by
// LEAD_RADAR_E2E_TAVILY_URL (its path is replaced by the call's own). No product change: the application still calls
// https://api.tavily.com/<search|extract> with its own `fetch`.
const target = process.env.LEAD_RADAR_E2E_TAVILY_URL;
const inWorker = /application-worker-entry/.test(process.argv[1] ?? "");
if (target && inWorker) {
  const original = globalThis.fetch;
  const base = target.replace(/\/[^/]*$/, "");
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const match = /^https:\/\/api\.tavily\.com\/(search|extract)$/.exec(url);
    if (!match) return original(input, init);
    const headers = new Headers(init?.headers);
    headers.set("x-lead-radar-original-url", url);
    return original(`${base}/${match[1]}`, { ...init, headers });
  };
}
