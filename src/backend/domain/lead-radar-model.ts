import type { PlatformValue } from "./platforms.js";

export type SearchStatus = "running" | "done" | "failed";

export type FailureKind =
  | "launch_failed"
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

/** Whether the quote was found in the title and text that Lead Radar's Tavily search returned for that URL. */
export type QuoteCheck = "verified" | "unverified";

/** What the post is, as the hack day scored it. */
export type LeadKind = "asking" | "complaining" | "discussing" | "article" | "competitor";

export const LEAD_KINDS: readonly LeadKind[] = ["asking", "complaining", "discussing", "article", "competitor"];

/** The buying signals of a target company (the hack day's). */
export type CompanySignal = "hiring" | "adopting" | "struggling" | "funding";

export const COMPANY_SIGNALS: readonly CompanySignal[] = ["hiring", "adopting", "struggling", "funding"];

/** What a `search_tavily` call searches: the people's posts, the product's own site, news, or the open web. */
export type TavilyScope = "posts" | "site" | "news" | "web";

/** How far back a `search_tavily` call looks (Tavily's `time_range`); `posts` looks back a year unless the agent narrows it. */
export type TavilyTimeRange = "day" | "week" | "month" | "year";

export const TAVILY_TIME_RANGES: readonly TavilyTimeRange[] = ["day", "week", "month", "year"];

export const MAX_DRAFTS_PER_SEARCH = 5;
export const MIN_DRAFT_SCORE = 5;
export const MAX_COMPANIES_PER_SEARCH = 5;
export const MAX_QUERY_LENGTH = 400;
/** The user's sentence that starts a search (DEC-014). */
export const MAX_REQUEST_LENGTH = 1_000;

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
  /** The product's website, when the agent knows it; the source of `targetDomain` when the target was a name. */
  website?: string;
};

export type SearchRow = {
  searchId: string;
  /** The user's sentence (a 1.1.0 search: its target). */
  request: string;
  /** The product's own domain (no `www.`): from a web address in the request, else from the profile's website; null until known. */
  targetDomain: string | null;
  status: SearchStatus;
  createdAt: string;
  finishedAt: string | null;
  failureKind: FailureKind | null;
  failureMessage: string | null;
  settings: SearchSettings;
  profile: SearchProfile | null;
  leadsSubmittedAt: string | null;
  queriesRun: string[] | null;
  /** Set while the agent works from a chat message (chat work); null otherwise. */
  chatWorkSince: string | null;
};

export type LeadInput = {
  url: string;
  platform: string;
  title: string;
  kind: LeadKind;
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
  kind: LeadKind;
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
  request: string;
  productName: string | null;
  status: SearchStatus;
  createdAt: string;
  finishedAt: string | null;
  leadCount: number;
  /** The agent works from a chat message (chat work is open). */
  working: boolean;
  /** The user stopped the first search (its failure kind is `stopped`). */
  stopped: boolean;
};

export type LeadView = Omit<LeadRow, "searchId" | "position"> & {
  draft: Omit<DraftRow, "leadId"> | null;
};

export type CompanyView = Omit<CompanyRow, "searchId" | "position">;

export type SearchDetail = {
  searchId: string;
  request: string;
  status: SearchStatus;
  stage: SearchStage;
  createdAt: string;
  finishedAt: string | null;
  failureKind: FailureKind | null;
  failureMessage: string | null;
  settings: SearchSettings;
  profile: SearchProfile | null;
  queriesRun: string[] | null;
  leads: LeadView[];
  companies: CompanyView[];
  /** The agent works from a chat message (chat work is open). */
  working: boolean;
  /** The search's conversation with its agent: the framework's binding, or null when no run was ever started. */
  conversation: { bindingId: string } | null;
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
};

/** The topic the page listens to; the payload names the changed search. */
export const SEARCH_CHANGED_TOPIC = "search-changed";
export const LEAD_FINDER_SLOT_KEY = "leadFinder";
export const TAVILY_KEY_FIELD = "tavilyApiKey";
