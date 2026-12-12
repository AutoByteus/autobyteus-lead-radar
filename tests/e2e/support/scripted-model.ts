// A scripted model for AutoByteus's native runtime: a local LM Studio-shaped server (GET lists one model, POST
// /v1/chat/completions streams one reply). Each request is answered by the case's script, so a run is deterministic and
// costs nothing. The script sees the whole conversation (every tool result so far) and returns the next step.
// Tools of the application are reached through the runtime's `call_tool({name, arguments})`, as a real model does.
import http from "node:http";
import type { AddressInfo } from "node:net";

export const MODEL_KEY = "lr-fixture";

export type ModelRequest = {
  /** Counts every request this server answered, across conversations. */
  index: number;
  /** The user's sentence named in the launch message (`The user's request: <request>`), or null. */
  request: string | null;
  /** The launch message (the first user message). */
  launchMessage: string;
  /** The last user message: a chat message after the launch, or the launch itself. */
  lastUserMessage: string;
  /** How many user messages the conversation holds (1 = the launch only). */
  userMessageCount: number;
  /** The system prompt the runtime sent (the agent's instructions). */
  systemPrompt: string;
  /** Contents of the tool-result messages so far, in order: what the previous steps got back. */
  toolResults: string[];
  /** The tool results after the last user message: the steps of the current turn. */
  turnToolResults: string[];
  /** The names of the tools the provider request carried. */
  toolNames: string[];
  /** The raw request body, kept so a test can search what the model was shown. */
  body: string;
  /** The request headers as JSON, kept for the same search. */
  headers: string;
};

export type ModelReply =
  | { kind: "call"; calls: Array<{ name: string; arguments: Record<string, unknown> }> }
  | { kind: "native"; name: string; arguments: Record<string, unknown> }
  | { kind: "text"; text: string }
  | { kind: "error"; status: number }
  /** A 200 whose stream is not valid (the provider breaks the protocol). */
  | { kind: "garbage" }
  /** The connection is cut after the headers (the provider drops the stream). */
  | { kind: "drop" }
  | { kind: "hold"; until: Promise<void>; then: ModelReply };

export type ModelScript = (request: ModelRequest) => ModelReply | Promise<ModelReply>;

export type ScriptedModel = {
  origin: string;
  requests: ModelRequest[];
  setScript: (script: ModelScript) => void;
  stop: () => Promise<void>;
};

const messageText = (message: { content?: unknown }): string =>
  typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "");

const parseRequest = (body: string, headers: string, index: number): ModelRequest => {
  const parsed = JSON.parse(body) as { messages?: Array<{ role: string; content?: unknown }>; tools?: Array<{ function?: { name?: string } }> };
  const messages = parsed.messages ?? [];
  const launchMessage = messageText(messages.find((message) => message.role === "user") ?? {});
  const request = /The user's request: (.*)/.exec(launchMessage)?.[1] ?? null;
  const lastUserAt = messages.map((message) => message.role).lastIndexOf("user");
  return {
    index,
    request,
    launchMessage,
    lastUserMessage: lastUserAt === -1 ? "" : messageText(messages[lastUserAt]!),
    userMessageCount: messages.filter((message) => message.role === "user").length,
    systemPrompt: messages.filter((message) => message.role === "system").map(messageText).join("\n"),
    toolResults: messages.filter((message) => message.role === "tool").map(messageText),
    turnToolResults: messages.slice(lastUserAt + 1).filter((message) => message.role === "tool").map(messageText),
    toolNames: (parsed.tools ?? []).map((tool) => tool.function?.name ?? ""),
    body,
    headers,
  };
};

const chunk = (delta: Record<string, unknown>, finishReason: string | null) => ({
  id: "scripted",
  object: "chat.completion.chunk",
  created: 1,
  model: MODEL_KEY,
  choices: [{ index: 0, delta, finish_reason: finishReason }],
});

const toolCall = (index: number, id: string, name: string, args: Record<string, unknown>) => ({
  index,
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});

const frames = (reply: Exclude<ModelReply, { kind: "hold" | "error" | "garbage" | "drop" }>, requestIndex: number): string => {
  const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  if (reply.kind === "text") {
    return data(chunk({ role: "assistant", content: reply.text }, null)) + data(chunk({}, "stop")) + "data: [DONE]\n\n";
  }
  const calls =
    reply.kind === "native"
      ? [toolCall(0, `call-${requestIndex}-0`, reply.name, reply.arguments)]
      : reply.calls.map((call, position) =>
          toolCall(position, `call-${requestIndex}-${position}`, "call_tool", { name: call.name, arguments: call.arguments }),
        );
  return data(chunk({ role: "assistant", tool_calls: calls }, null)) + data(chunk({}, "tool_calls")) + "data: [DONE]\n\n";
};

export const startScriptedModel = async (initial: ModelScript): Promise<ScriptedModel> => {
  let script = initial;
  const requests: ModelRequest[] = [];
  const open = new Set<http.ServerResponse>();
  const server = http.createServer(async (request, response) => {
    if (request.method === "GET") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ models: [{ key: MODEL_KEY, max_context_length: 32768, loaded_instances: [{ config: { context_length: 32768 } }] }] }));
      return;
    }
    let body = "";
    for await (const part of request) body += part;
    const parsed = parseRequest(body, JSON.stringify(request.headers), requests.length);
    requests.push(parsed);
    open.add(response);
    response.on("close", () => open.delete(response));
    let reply = await script(parsed);
    while (reply.kind === "hold") {
      await reply.until;
      reply = reply.then;
    }
    if (response.destroyed) return;
    if (reply.kind === "error") {
      response.writeHead(reply.status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "scripted failure" } }));
      return;
    }
    if (reply.kind === "garbage") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end("data: {this is not json\n\ndata: [DONE]\n\n");
      return;
    }
    if (reply.kind === "drop") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify(chunk({ role: "assistant", content: "Let me" }, null))}\n\n`);
      setTimeout(() => response.destroy(), 100);
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(frames(reply, parsed.index));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    requests,
    setScript: (next) => {
      script = next;
    },
    stop: async () => {
      for (const response of open) response.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

/** The model identifier AutoByteus gives the scripted model once the LM Studio catalog is read. */
export const scriptedModelIdentifier = (origin: string): string => `${MODEL_KEY}:lmstudio@${new URL(origin).host}`;
