CREATE TABLE IF NOT EXISTS chart_requests (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  ip_hash TEXT NOT NULL DEFAULT '',
  delete_token_hash TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_chart_requests_created
  ON chart_requests (created_at DESC);

-- Private in-app feedback (functions/api/feedback.js). Never listed by any GET.
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  app TEXT NOT NULL,
  platform TEXT NOT NULL,
  message TEXT NOT NULL,
  reply_to TEXT NOT NULL DEFAULT '',
  info TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  ip_hash TEXT NOT NULL DEFAULT '',
  mailed INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback (created_at DESC);
