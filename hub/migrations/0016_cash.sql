-- Cash: jobs paid in cash with no invoice, invoices paid in cash, and the cash vault (cash in hand).
-- Vault balance = cash jobs + invoices paid in cash + cash put in − cash taken out − cash banked − expenses paid from the vault.
CREATE TABLE cash_entries (
  id               TEXT PRIMARY KEY,
  day              TEXT NOT NULL,                  -- YYYY-MM-DD
  kind             TEXT NOT NULL CHECK (kind IN ('job','invoice','in','out','banked')),
  amount_pence     INTEGER NOT NULL CHECK (amount_pence >= 0),
  description      TEXT NOT NULL,
  category         TEXT,                           -- job type for a cash job not linked to a job
  parts_cost_pence INTEGER NOT NULL DEFAULT 0,     -- what parts cost us on a cash job (for profit)
  job_id           TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  document_id      TEXT REFERENCES documents(id) ON DELETE SET NULL,
  created_by       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX cash_entries_day ON cash_entries(day);
CREATE INDEX cash_entries_job ON cash_entries(job_id);
ALTER TABLE expenses ADD COLUMN paid_cash INTEGER NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN paid_method TEXT;   -- 'cash' when paid in cash; NULL otherwise
