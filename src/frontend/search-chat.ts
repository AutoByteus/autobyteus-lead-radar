// Lead Radar's side of the chat with a search's agent (DC-L05..L10): the framework's panel shows the conversation; this
// file says how Lead Radar sends and stops (through its own backend, so the search's work rules hold), the words for
// its tools' steps, and that the first message shows only the user's sentence.
import type { AgentChatContinueResult, AgentChatConversation, AgentChatStep } from "@autobyteus/application-frontend-sdk/agent-chat";
import { requestOfLaunchMessage } from "../backend/domain/launch-message.js";
import type { SearchDetail } from "./view-model.js";

/** What the panel offers in an empty chat (a tap sends one). */
export const CHAT_SUGGESTIONS = [
  "Find 5 more from the last month",
  "Why is the first lead ranked first?",
  "Make the drafts shorter",
  "Show the newest first",
];

type Command = (name: string, input: unknown) => Promise<unknown>;

const TIME_WINDOWS: Record<string, string> = {
  day: "last day",
  week: "last week",
  month: "last month",
  year: "last 12 months",
};

const quoted = (value: unknown): string => (typeof value === "string" && value.trim() ? ` for “${value.trim()}”` : "");
const countOf = (value: unknown): number | null => (Array.isArray(value) ? value.length : null);
const plural = (count: number | null, one: string, many: string): string =>
  count === null ? many : `${count} ${count === 1 ? one : many}`;

const hostOf = (url: unknown): string | null => {
  if (typeof url !== "string") return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};

/**
 * A step's words for Lead Radar's own tools; any other tool keeps its name. A posts search covers all chosen sites in
 * one call, so its words name the query and the time window (posts look back 12 months unless the agent narrows it).
 */
export const describeLeadRadarStep = ({ toolName, arguments: args }: AgentChatStep): string => {
  const input = args ?? {};
  switch (toolName) {
    case "search_tavily": {
      const window = typeof input.timeRange === "string" ? TIME_WINDOWS[input.timeRange] : undefined;
      if (input.scope === "posts") return `Searching posts${quoted(input.query)} (${window ?? TIME_WINDOWS.year})`;
      if (input.scope === "site") return `Searching the product's site${quoted(input.query)}`;
      if (input.scope === "news") return `Searching news${quoted(input.query)}${window ? ` (${window})` : ""}`;
      return `Searching the web${quoted(input.query)}`;
    }
    case "read_web_page": {
      const host = hostOf(input.url);
      return host ? `Reading ${host}` : "Reading a web page";
    }
    case "submit_profile":
      return "Saving what the product does";
    case "submit_leads":
      return `Adding ${plural(countOf(input.leads), "lead", "leads")}`;
    case "rank_leads":
      return "Ranking the leads";
    case "submit_companies":
      return `Adding ${plural(countOf(input.companies), "target company", "target companies")}`;
    case "submit_drafts":
      return `Writing ${plural(countOf(input.drafts), "reply draft", "reply drafts")}`;
    case "rewrite_drafts":
      return `Rewriting ${plural(countOf(input.drafts), "draft", "drafts")}`;
    case "report_search_failure":
      return "Reporting why the search cannot go on";
    default:
      return toolName;
  }
};

/**
 * The panel's conversation for a search, or null when the search has none (its agent never started). Messages go
 * through `sendChatMessage` (the backend opens the search's chat work and reopens an ended run) and Stop through
 * `stopSearch` (the same as the page's Stop).
 */
export const searchConversation = (command: Command, search: SearchDetail): AgentChatConversation | null => {
  if (!search.conversation) return null;
  const { searchId } = search;
  return {
    address: { bindingId: search.conversation.bindingId, memberAddress: null },
    continueTurn: async ({ turnId, from, switchTo }) =>
      await command("continueChat", { searchId, turnId, from, switchTo }) as AgentChatContinueResult,
    send: async (text) => { await command("sendChatMessage", { searchId, text }); },
    stop: async () => { await command("stopSearch", { searchId }); },
    describeStep: describeLeadRadarStep,
    presentUserMessage: ({ text, isFirst }) => (isFirst ? requestOfLaunchMessage(text) : text),
  };
};
