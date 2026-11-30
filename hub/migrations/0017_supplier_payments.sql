-- Payments made to parts suppliers (e.g. "paid Network Auto £700"). Supplier invoices minus these = what we owe them.
CREATE TABLE supplier_payments (
  id           TEXT PRIMARY KEY,
  supplier     TEXT NOT NULL,
  day          TEXT NOT NULL,                   -- YYYY-MM-DD
  amount_pence INTEGER NOT NULL CHECK (amount_pence > 0),
  method       TEXT NOT NULL DEFAULT 'bank' CHECK (method IN ('bank','card','cash')),   -- cash comes out of the cash vault
  notes        TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX supplier_payments_day ON supplier_payments(supplier, day);
