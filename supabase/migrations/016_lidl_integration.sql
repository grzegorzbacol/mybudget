-- Lidl Plus (e-paragony) integration: per-family credentials + import dedupe.

CREATE TABLE IF NOT EXISTS family_integrations (
  family_id uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  provider text NOT NULL,
  credentials jsonb NOT NULL DEFAULT '{}'::jsonb,
  account_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
  last_sync_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (family_id, provider)
);

CREATE TABLE IF NOT EXISTS imported_receipts (
  family_id uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  provider text NOT NULL,
  external_id text NOT NULL,
  transaction_id uuid REFERENCES transactions(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (family_id, provider, external_id)
);

ALTER TABLE family_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE imported_receipts ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Family scoped select" ON family_integrations
    FOR SELECT USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped insert" ON family_integrations
    FOR INSERT WITH CHECK (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped update" ON family_integrations
    FOR UPDATE USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped delete" ON family_integrations
    FOR DELETE USING (family_id IN (SELECT get_user_family_ids()));
EXCEPTION
  WHEN undefined_function THEN NULL;
  WHEN duplicate_object THEN NULL;
  WHEN others THEN NULL;
END $$;

DO $$ BEGIN
  CREATE POLICY "Family scoped select" ON imported_receipts
    FOR SELECT USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped insert" ON imported_receipts
    FOR INSERT WITH CHECK (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped delete" ON imported_receipts
    FOR DELETE USING (family_id IN (SELECT get_user_family_ids()));
EXCEPTION
  WHEN undefined_function THEN NULL;
  WHEN duplicate_object THEN NULL;
  WHEN others THEN NULL;
END $$;
