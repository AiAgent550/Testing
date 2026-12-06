-- Supplier invoices for things not for a car (brake cleaner, WD40...) can become an expense in one tap.
ALTER TABLE expenses ADD COLUMN supplier_invoice_id TEXT REFERENCES supplier_invoices(id) ON DELETE SET NULL;
CREATE INDEX expenses_supplier_invoice ON expenses(supplier_invoice_id);
