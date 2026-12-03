export type SearchStatus = "running" | "done" | "failed";

export type FailureKind =
  | "launch_failed"
  | "no_web_search"
  | "agent_reported"
  | "incomplete"
  | "run_failed"
  | "stopped"
  | "interrupted";

/** Derived by SearchReadService from what the agent has delivered so far. */
export type SearchStage = "reading_product" | "finding_posts" | "writing_drafts";

export type DraftDecision = "pending" | "approved" | "rejected";

export const DRAFT_DECISIONS: readonly DraftDecision[] = ["pending", "approved", "rejected"];

export const MAX_LEADS_PER_SEARCH = 20;
export const MAX_DRAFTS_PER_SEARCH = 5;
export const MIN_DRAFT_SCORE = 5;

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
  profile: SearchProfile | null;
  leadsSubmittedAt: string | null;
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

export type SearchDetail = {
  searchId: string;
  target: string;
  status: SearchStatus;
  stage: SearchStage;
  createdAt: string;
  finishedAt: string | null;
  failureKind: FailureKind | null;
  failureMessage: string | null;
  profile: SearchProfile | null;
  leads: LeadView[];
};

/** The topic the page listens to; the payload names the changed search. */
export const SEARCH_CHANGED_TOPIC = "search-changed";
export const LEAD_FINDER_SLOT_KEY = "leadFinder";
