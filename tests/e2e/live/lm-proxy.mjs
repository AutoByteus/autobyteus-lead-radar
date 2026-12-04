// A logging pass-through proxy in front of an LM Studio host, for a live run (see live-full-run.ts): records each chat request (the tools
// the model is sent, the messages, the first request's system prompt) and each reply, so a run can be read afterwards.
//   node tests/e2e/live/lm-proxy.mjs <LM Studio host URL> <local port> <log file (jsonl)>   then use http://127.0.0.1:<port> as the host of live-full-run.ts
// Prompts of a live run are synthetic; nothing here handles a credential.
import http from 'node:http';
import fs from 'node:fs';
const [,, target, port, logFile] = process.argv;
const t = new URL(target);
http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    if (req.method === 'POST' && /chat\/completions/.test(req.url)) {
      try {
        const j = JSON.parse(body.toString('utf8'));
        fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), url: req.url, model: j.model, tools: (j.tools ?? []).map((x) => x.function?.name), toolDefs: j.messages?.length <= 2 ? (j.tools ?? []).filter((x) => ['call_tool','search_tools'].includes(x.function?.name)).map((x) => x.function) : undefined, systemPrompt: j.messages?.length <= 2 ? j.messages?.find((m) => m.role === 'system')?.content : undefined, toolChoice: j.tool_choice, messages: (j.messages ?? []).map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content.slice(0, 1500) : JSON.stringify(m.content).slice(0, 1500), tool_calls: m.tool_calls?.map((c) => `${c.function?.name}(${String(c.function?.arguments).slice(0, 300)})`) })) }) + '\n');
      } catch (e) { fs.appendFileSync(logFile, JSON.stringify({ parseError: String(e) }) + '\n'); }
    }
    const up = http.request({ host: t.hostname, port: t.port, path: req.url, method: req.method, headers: { ...req.headers, host: t.host } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      if (req.method === 'POST' && /chat\/completions/.test(req.url)) {
        let acc = ''; r.on('data', (c) => { acc += c.toString('utf8'); res.write(c); });
        r.on('end', () => { res.end(); fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), reply: acc.split('\n').filter((l) => l.startsWith('data: ') && !l.includes('[DONE]')).map((l) => { try { const d = JSON.parse(l.slice(6)).choices?.[0]?.delta; return (d?.content ?? '') + (d?.tool_calls ? JSON.stringify(d.tool_calls) : '') + (d?.reasoning_content ? '' : ''); } catch { return ''; } }).join('').slice(0, 3000) }) + '\n'); });
      } else r.pipe(res);
    });
    up.on('error', (e) => { res.writeHead(502); res.end(String(e)); });
    up.end(body);
  });
}).listen(Number(port), '127.0.0.1', () => console.log('proxy up'));
