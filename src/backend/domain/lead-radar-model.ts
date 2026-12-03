import type { PlatformValue } from "./platforms.js";

export type SearchStatus = "running" | "done" | "failed";

export type FailureKind =
  | "launch_failed"
  | "no_web_search"
  | "agent_reported"
  | "incomplete"
  | "run_failed"
  | "stopped"
  | "interrupted"
  | "tavily_failed";

/** Derived by SearchReadService from what the agent has delivered so far. */
export type SearchStage = "reading_product" | "finding_posts" | "writing_drafts";

export type DraftDecision = "pending" | "approved" | "rejected";

export const DRAFT_DECISIONS: readonly DraftDecision[] = ["pending", "approved", "rejected"];

export type DraftTone = "friendly" | "professional" | "short";

export const DRAFT_TONES: readonly DraftTone[] = ["friendly", "professional", "short"];

/** How a search finds posts: Lead Radar's own Tavily search, or the runtime's own web search. */
export type SearchMode = "tavily" | "runtime";

/** Whether the quote was found in the text Lead Radar's own search returned for that URL. */
export type QuoteCheck = "verified" | "unverified" | "unchecked";

export type CompanySignal = "hiring" | "launch" | "funding" | "other";

export const COMPANY_SIGNALS: readonly CompanySignal[] = ["hiring", "launch", "funding", "other"];

export type TavilyScope = "posts" | "web";

export const MAX_DRAFTS_PER_SEARCH = 5;
export const MIN_DRAFT_SCORE = 5;
export const MAX_COMPANIES_PER_SEARCH = 5;
export const MAX_QUERY_LENGTH = 400;

/** The settings one search runs with, fixed when the search starts. */
export type SearchSettings = {
  draftTone: DraftTone;
  disclosureName: string | null;
  platforms: PlatformValue[];
  maxLeads: number;
};

export type SearchProfile = {
  productName: string;
  summary: string;
  problems: string[];
  idealCustomer: string;
  painPhrases: string[];
};

export type SearchRow = {
  searchId: string;
  target: string;
  status: SearchStatus;
  createdAt: string;
  finishedAt: string | null;
  failureKind: FailureKind | null;
  failureMessage: string | null;
  settings: SearchSettings;
  searchMode: SearchMode;
  profile: SearchProfile | null;
  leadsSubmittedAt: string | null;
  queriesRun: string[] | null;
};

export type LeadInput = {
  url: string;
  platform: string;
  title: string;
  author?: string;
  postedAt?: string;
  quote: string;
  score: number;
  reason: string;
};

export type LeadRow = {
  leadId: string;
  searchId: string;
  position: number;
  url: string;
  platform: string;
  title: string;
  author: string | null;
  postedAt: string | null;
  quote: string;
  score: number;
  reason: string;
  quoteCheck: QuoteCheck;
};

export type CompanyInput = {
  name: string;
  reason: string;
  signal: CompanySignal;
  sourceUrl: string;
  website?: string;
};

export type CompanyRow = {
  companyId: string;
  searchId: string;
  position: number;
  name: string;
  website: string | null;
  signal: CompanySignal;
  reason: string;
  sourceUrl: string;
};

export type DraftRow = {
  draftId: string;
  leadId: string;
  text: string;
  editedText: string | null;
  decision: DraftDecision;
  decidedAt: string | null;
};

export type SearchListItem = {
  searchId: string;
  target: string;
  productName: string | null;
  status: SearchStatus;
  createdAt: string;
  finishedAt: string | null;
  leadCount: number;
};

export type LeadView = Omit<LeadRow, "searchId" | "position"> & {
  draft: Omit<DraftRow, "leadId"> | null;
};

export type CompanyView = Omit<CompanyRow, "searchId" | "position">;

export type SearchDetail = {
  searchId: string;
  target: string;
  status: SearchStatus;
  stage: SearchStage;
  createdAt: string;
  finishedAt: string | null;
  failureKind: FailureKind | null;
  failureMessage: string | null;
  settings: SearchSettings & { searchMode: SearchMode };
  profile: SearchProfile | null;
  queriesRun: string[] | null;
  leads: LeadView[];
  companies: CompanyView[];
};

/** The state of the Tavily key, as the page shows it; the key itself is never exposed. */
export type TavilyKeyState = "set" | "notSet" | "unavailable";

/** What a new search would use (the `getSettings` answer). */
export type SettingsSummary = {
  draftTone: DraftTone | null;
  disclosureName: string | null;
  platforms: PlatformValue[];
  maxLeads: number | null;
  tavilyKey: TavilyKeyState;
  searchMode: SearchMode | null;
};

/** The topic the page listens to; the payload names the changed search. */
export const SEARCH_CHANGED_TOPIC = "search-changed";
export const LEAD_FINDER_SLOT_KEY = "leadFinder";
export const TAVILY_KEY_FIELD = "tavilyApiKey";
