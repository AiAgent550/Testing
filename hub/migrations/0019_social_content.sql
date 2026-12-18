-- Social content studio: a post made from a job's photos and videos, with a ready-to-paste version for each
-- platform (TikTok, Instagram, YouTube Shorts, Facebook) and when each one was posted.
CREATE TABLE social_content (
  id                   TEXT PRIMARY KEY,
  job_id               TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  title                TEXT NOT NULL,                 -- short label for the Hub, never posted
  angle                TEXT,                          -- what staff asked to highlight
  file_ids             TEXT NOT NULL DEFAULT '[]',    -- JSON array of job_files ids, in order
  tiktok               TEXT NOT NULL DEFAULT '',
  instagram            TEXT NOT NULL DEFAULT '',
  youtube_title        TEXT NOT NULL DEFAULT '',
  youtube              TEXT NOT NULL DEFAULT '',
  facebook             TEXT NOT NULL DEFAULT '',
  tips                 TEXT NOT NULL DEFAULT '[]',    -- JSON array: shots worth adding, privacy checks
  tiktok_posted_at     TEXT,
  instagram_posted_at  TEXT,
  youtube_posted_at    TEXT,
  facebook_posted_at   TEXT,
  model                TEXT,                          -- model id, or 'template' without AI
  created_by           TEXT REFERENCES users(id),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX idx_social_content_created ON social_content(created_at);
