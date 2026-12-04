CREATE TABLE searches (
  search_id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  target_domain TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  created_at TEXT NOT NULL,
  finished_at TEXT,
  failure_kind TEXT CHECK (failure_kind IN (
    'launch_failed', 'agent_reported', 'incomplete', 'run_failed', 'stopped', 'interrupted',
    'tavily_failed'
  )),
  failure_message TEXT,
  draft_tone TEXT NOT NULL CHECK (draft_tone IN ('friendly', 'professional', 'short')),
  disclosure_name TEXT,
  platforms_json TEXT NOT NULL,
  max_leads INTEGER NOT NULL CHECK (max_leads BETWEEN 1 AND 20),
  product_name TEXT,
  website TEXT,
  summary TEXT,
  ideal_customer TEXT,
  problems_json TEXT,
  pain_phrases_json TEXT,
  leads_submitted_at TEXT,
  queries_run_json TEXT,
  CHECK ((status = 'failed') = (failure_kind IS NOT NULL))
);

CREATE INDEX idx_searches_created_at ON searches (created_at DESC);

CREATE TABLE leads (
  lead_id TEXT PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES searches (search_id),
  position INTEGER NOT NULL,
  url TEXT NOT NULL,
  platform TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('asking', 'complaining', 'discussing', 'article', 'competitor')),
  author TEXT,
  posted_at TEXT,
  quote TEXT NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 10),
  reason TEXT NOT NULL,
  quote_check TEXT NOT NULL CHECK (quote_check IN ('verified', 'unverified')),
  UNIQUE (search_id, url)
);

CREATE TABLE drafts (
  draft_id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL UNIQUE REFERENCES leads (lead_id),
  text TEXT NOT NULL,
  edited_text TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('pending', 'approved', 'rejected')),
  decided_at TEXT
);

CREATE TABLE companies (
  company_id TEXT PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES searches (search_id),
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  website TEXT,
  signal TEXT NOT NULL CHECK (signal IN ('hiring', 'adopting', 'struggling', 'funding')),
  reason TEXT NOT NULL,
  source_url TEXT NOT NULL
);

CREATE INDEX idx_companies_search ON companies (search_id, position);

CREATE TABLE tavily_queries (
  tavily_query_id TEXT PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES searches (search_id),
  scope TEXT NOT NULL CHECK (scope IN ('posts', 'site', 'news', 'web')),
  query TEXT NOT NULL,
  ran_at TEXT NOT NULL
);

CREATE INDEX idx_tavily_queries_search ON tavily_queries (search_id, scope);

CREATE TABLE tavily_results (
  tavily_query_id TEXT NOT NULL REFERENCES tavily_queries (tavily_query_id),
  search_id TEXT NOT NULL REFERENCES searches (search_id),
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL
);

CREATE INDEX idx_tavily_results_search ON tavily_results (search_id);
