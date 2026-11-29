-- Job types (for the profit split), diagnostic tools used on a job (with a fee added to labour), and job timers.

ALTER TABLE jobs ADD COLUMN category TEXT CHECK (category IN ('service','mechanical','remap','electrical','keys_coding','diagnostics','other'));

CREATE TABLE equipment (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  fee_pence   INTEGER NOT NULL DEFAULT 0,   -- added to labour when used on a job
  active      INTEGER NOT NULL DEFAULT 1,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO equipment (id, name, fee_pence, position, created_at, updated_at) VALUES
  ('eqp_launch', 'Launch', 3000, 1, datetime('now'), datetime('now')),
  ('eqp_avdi', 'Abrites AVDI', 0, 2, datetime('now'), datetime('now')),
  ('eqp_flex', 'Magic Motorsport Flex', 0, 3, datetime('now'), datetime('now')),
  ('eqp_transdata', 'Transdata', 0, 4, datetime('now'), datetime('now')),
  ('eqp_ioterminal', 'IO Terminal', 0, 5, datetime('now'), datetime('now')),
  ('eqp_vvdi', 'VVDI Prog', 0, 6, datetime('now'), datetime('now'));

CREATE TABLE job_equipment (
  job_id        TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  equipment_id  TEXT NOT NULL REFERENCES equipment(id),
  fee_pence     INTEGER NOT NULL,            -- the fee when it was added (later price changes don't rewrite old jobs)
  added_by      TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL,
  PRIMARY KEY (job_id, equipment_id)
);

CREATE TABLE time_entries (
  id           TEXT PRIMARY KEY,
  job_id       TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id),
  started_at   TEXT NOT NULL,
  ended_at     TEXT,                          -- NULL while the timer runs
  manual       INTEGER NOT NULL DEFAULT 0,    -- added or edited by hand
  reminded_at  TEXT,                          -- "still working?" sent
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_time_job ON time_entries(job_id);
CREATE INDEX idx_time_user_running ON time_entries(user_id, ended_at);
