-- Supplier parts invoices emailed to parts@ (module: parts) and the parts attached to each job.

CREATE TABLE supplier_invoices (
  id              TEXT PRIMARY KEY,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','unmatched','approved','rejected','failed')),
  from_email      TEXT,
  subject         TEXT,
  message_id      TEXT UNIQUE,                  -- the email's Message-ID, so a resend is ignored
  supplier        TEXT,                         -- "Network Auto"
  supplier_ref    TEXT,                         -- their invoice number, e.g. DAS1270550
  doc_date        TEXT,                         -- YYYY-MM-DD on the invoice
  reg_raw         TEXT,                         -- as printed ("Y B62NNR - INTA")
  reg             TEXT,                         -- normalised, e.g. YB62NNR
  vehicle_desc    TEXT,
  job_id          TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  total_pence     INTEGER,                      -- including VAT
  vat_pence       INTEGER,
  is_credit       INTEGER NOT NULL DEFAULT 0,
  lines_json      TEXT NOT NULL DEFAULT '[]',   -- extracted lines (see parts/extract.ts)
  r2_key          TEXT,                         -- the PDF
  filename        TEXT,
  error           TEXT,
  decided_by      TEXT REFERENCES users(id),
  decided_at      TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_supplier_invoices_status ON supplier_invoices(status, created_at);
CREATE UNIQUE INDEX idx_supplier_invoices_ref ON supplier_invoices(supplier, supplier_ref) WHERE supplier_ref IS NOT NULL;

-- Parts used on a job: from an approved supplier invoice or added by hand. Feed the job's customer invoice.
CREATE TABLE job_parts (
  id                   TEXT PRIMARY KEY,
  job_id               TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  supplier_invoice_id  TEXT REFERENCES supplier_invoices(id) ON DELETE SET NULL,
  description          TEXT NOT NULL,           -- customer-facing, brand removed
  qty                  REAL NOT NULL DEFAULT 1,
  cost_pence           INTEGER NOT NULL,        -- per unit, including VAT (what we paid)
  markup_pct           REAL NOT NULL DEFAULT 12,
  price_pence          INTEGER NOT NULL,        -- per unit charged to the customer
  invoiced_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  created_by           TEXT REFERENCES users(id),
  created_at           TEXT NOT NULL
);
CREATE INDEX idx_job_parts_job ON job_parts(job_id);
