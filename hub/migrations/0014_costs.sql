-- Running costs and subscriptions (tools, licences, insurance, rent, phone, Cloudflare, AI...), for net profit.
CREATE TABLE costs (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  category     TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('tools','software','insurance','premises','vehicle','phone','marketing','other')),
  amount_pence INTEGER NOT NULL CHECK (amount_pence >= 0),
  period       TEXT NOT NULL DEFAULT 'monthly' CHECK (period IN ('weekly','monthly','yearly','one_off')),
  next_due     TEXT,                       -- YYYY-MM-DD, for renewal reminders
  active       INTEGER NOT NULL DEFAULT 1,
  notes        TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
