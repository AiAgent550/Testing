-- One-off expenses typed in by hand (a tool bought, fuel, consumables, a part not on a supplier invoice...).
-- Linked to a job or an invoice, it comes off that job's profit; otherwise it comes off the period's profit.
CREATE TABLE expenses (
  id           TEXT PRIMARY KEY,
  day          TEXT NOT NULL,                 -- YYYY-MM-DD
  description  TEXT NOT NULL,
  category     TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('parts','consumables','tools','fuel','vehicle','software','marketing','premises','other')),
  amount_pence INTEGER NOT NULL CHECK (amount_pence >= 0),
  job_id       TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  document_id  TEXT REFERENCES documents(id) ON DELETE SET NULL,
  notes        TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX expenses_day ON expenses(day);
CREATE INDEX expenses_job ON expenses(job_id);
CREATE INDEX expenses_doc ON expenses(document_id);
