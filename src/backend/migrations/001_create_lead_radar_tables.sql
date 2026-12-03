CREATE TABLE searches (
  search_id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  created_at TEXT NOT NULL,
  finished_at TEXT,
  failure_kind TEXT CHECK (failure_kind IN (
    'launch_failed', 'no_web_search', 'agent_reported', 'incomplete', 'run_failed', 'stopped', 'interrupted'
  )),
  failure_message TEXT,
  product_name TEXT,
  summary TEXT,
  ideal_customer TEXT,
  problems_json TEXT,
  pain_phrases_json TEXT,
  leads_submitted_at TEXT,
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
  author TEXT,
  posted_at TEXT,
  quote TEXT NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 10),
  reason TEXT NOT NULL,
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
