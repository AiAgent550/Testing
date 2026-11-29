-- Private links to an invoice/quote PDF, for sending on WhatsApp. Only the token's hash is stored.
ALTER TABLE documents ADD COLUMN share_hash TEXT;
ALTER TABLE documents ADD COLUMN share_expires TEXT;
CREATE UNIQUE INDEX idx_documents_share ON documents(share_hash) WHERE share_hash IS NOT NULL;
