-- Always-on repair for Coolify boot. Idempotent. Do not use ON_ERROR_STOP=1
-- so one missing publication / FK cannot skip later additive repairs.
-- Covers every column/table the live app writes after deploy b28b594:
-- paid_by, kind, transfer_*, scheduled_*, on_budget, moved, priority,
-- expense_splits, settlements.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ---------------------------------------------------------------------------
-- accounts (002 / 004 / 008)
-- ---------------------------------------------------------------------------
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS on_budget boolean NOT NULL DEFAULT true;

-- 022: saldo według banku (Enable Banking) do porównania z rejestrem
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS bank_balance numeric,
  ADD COLUMN IF NOT EXISTS bank_balance_type text,
  ADD COLUMN IF NOT EXISTS bank_balance_at timestamptz;

-- 023: końcówki kart przypisane do konta (zasilenia kartą jako transfer)
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS card_endings text[];

ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_type_check;

DO $$
BEGIN
  ALTER TABLE accounts
    ADD CONSTRAINT accounts_type_check
    CHECK (type IN (
      'checking', 'savings', 'cash', 'credit',
      'investment', 'property', 'vehicle', 'other_asset',
      'loan', 'mortgage', 'other_liability'
    ));
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN check_violation THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- budget_categories.kind (002) — savings goal /api/categories 500
-- ---------------------------------------------------------------------------
ALTER TABLE budget_categories
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'expense';

ALTER TABLE budget_categories DROP CONSTRAINT IF EXISTS budget_categories_kind_check;

DO $$
BEGIN
  ALTER TABLE budget_categories
    ADD CONSTRAINT budget_categories_kind_check
    CHECK (kind IN ('expense', 'income'));
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN check_violation THEN NULL;
END $$;

UPDATE budget_categories
SET kind = 'income'
WHERE group_name = 'Przychody' AND kind IS DISTINCT FROM 'income';

-- Wrong DEFAULT 'income' on add-column left Żywność/Transport/etc hidden after #12.
UPDATE budget_categories
SET kind = 'expense'
WHERE kind = 'income'
  AND group_name IS DISTINCT FROM 'Przychody';

-- ---------------------------------------------------------------------------
-- budget_allocations.moved (002)
-- ---------------------------------------------------------------------------
ALTER TABLE budget_allocations
  ADD COLUMN IF NOT EXISTS moved numeric NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------------------
-- transactions transfer/scheduled/paid_by (002 / 003 / 006)
-- paid_by without auth.users FK — 003 aborts on Coolify when auth is absent.
-- ---------------------------------------------------------------------------
ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS transfer_account_id uuid;

ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS transfer_id uuid;

ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS scheduled_id uuid;

ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS paid_by uuid;

-- Paragon bez pokrycia w banku (021) — prawdopodobnie gotówka, czerwone
-- podświetlenie w rejestrze.
ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS payment_unconfirmed boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_transactions_transfer ON transactions(transfer_id);
CREATE INDEX IF NOT EXISTS idx_transactions_cleared ON transactions(account_id, cleared);
CREATE INDEX IF NOT EXISTS idx_transactions_family_date ON transactions(family_id, date);
CREATE INDEX IF NOT EXISTS idx_transactions_family_category ON transactions(family_id, category_id);
CREATE INDEX IF NOT EXISTS idx_transactions_family_nontransfer_date ON transactions (family_id, date) WHERE transfer_account_id IS NULL AND transfer_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_allocations_family ON budget_allocations(family_id);
CREATE INDEX IF NOT EXISTS idx_budget_categories_family ON budget_categories(family_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'transactions_transfer_account_id_fkey'
  ) THEN
    ALTER TABLE transactions
      ADD CONSTRAINT transactions_transfer_account_id_fkey
      FOREIGN KEY (transfer_account_id) REFERENCES accounts(id) ON DELETE SET NULL;
  END IF;
EXCEPTION
  WHEN undefined_table THEN NULL;
  WHEN undefined_object THEN NULL;
  WHEN duplicate_object THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- goals.priority + emergency_fund (005)
-- ---------------------------------------------------------------------------
ALTER TABLE goals
  ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 3;

ALTER TABLE goals DROP CONSTRAINT IF EXISTS goals_type_check;

DO $$
BEGIN
  ALTER TABLE goals
    ADD CONSTRAINT goals_type_check
    CHECK (type IN ('target_balance', 'monthly_contribution', 'pay_off', 'emergency_fund'));
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN check_violation THEN NULL;
END $$;

ALTER TABLE goals DROP CONSTRAINT IF EXISTS goals_priority_range;

DO $$
BEGIN
  ALTER TABLE goals
    ADD CONSTRAINT goals_priority_range CHECK (priority BETWEEN 1 AND 5);
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN check_violation THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- scheduled_transactions (002 / 007)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scheduled_transactions (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  family_id uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  transfer_account_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
  category_id uuid REFERENCES budget_categories(id) ON DELETE SET NULL,
  amount numeric NOT NULL,
  payee text NOT NULL DEFAULT '',
  memo text DEFAULT '',
  next_date date NOT NULL,
  frequency text NOT NULL DEFAULT 'monthly'
    CHECK (frequency IN ('once', 'weekly', 'biweekly', 'monthly', 'yearly')),
  end_date date,
  auto_enter boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS family_id uuid;
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS account_id uuid;
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS transfer_account_id uuid;
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS category_id uuid;
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS amount numeric;
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS payee text NOT NULL DEFAULT '';
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS memo text DEFAULT '';
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS next_date date;
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS frequency text NOT NULL DEFAULT 'monthly';
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS end_date date;
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS auto_enter boolean NOT NULL DEFAULT false;
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE scheduled_transactions ADD COLUMN IF NOT EXISTS interval_days integer;

CREATE INDEX IF NOT EXISTS idx_scheduled_family_date
  ON scheduled_transactions(family_id, next_date);

-- ---------------------------------------------------------------------------
-- scheduled_occurrences (013) — paid/unpaid per due date; no FK to transactions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scheduled_occurrences (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  family_id uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  scheduled_id uuid NOT NULL REFERENCES scheduled_transactions(id) ON DELETE CASCADE,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'paid',
  amount numeric,
  transaction_id uuid,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scheduled_id, due_date)
);

ALTER TABLE scheduled_occurrences ADD COLUMN IF NOT EXISTS family_id uuid;
ALTER TABLE scheduled_occurrences ADD COLUMN IF NOT EXISTS scheduled_id uuid;
ALTER TABLE scheduled_occurrences ADD COLUMN IF NOT EXISTS due_date date;
ALTER TABLE scheduled_occurrences ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'paid';
ALTER TABLE scheduled_occurrences ADD COLUMN IF NOT EXISTS amount numeric;
ALTER TABLE scheduled_occurrences ADD COLUMN IF NOT EXISTS transaction_id uuid;
ALTER TABLE scheduled_occurrences ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE scheduled_occurrences ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_occurrences_rule_due
  ON scheduled_occurrences(scheduled_id, due_date);
CREATE INDEX IF NOT EXISTS idx_scheduled_occurrences_family_due
  ON scheduled_occurrences(family_id, due_date);

-- ---------------------------------------------------------------------------
-- expense_splits + settlements (003) — no auth.users FK (Coolify-safe)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS expense_splits (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  family_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  user_id uuid NOT NULL,
  amount numeric NOT NULL,
  UNIQUE (transaction_id, user_id)
);

ALTER TABLE expense_splits ADD COLUMN IF NOT EXISTS family_id uuid;
ALTER TABLE expense_splits ADD COLUMN IF NOT EXISTS transaction_id uuid;
ALTER TABLE expense_splits ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE expense_splits ADD COLUMN IF NOT EXISTS amount numeric;

CREATE INDEX IF NOT EXISTS idx_expense_splits_family ON expense_splits(family_id);
CREATE INDEX IF NOT EXISTS idx_expense_splits_tx ON expense_splits(transaction_id);

CREATE TABLE IF NOT EXISTS settlements (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  family_id uuid NOT NULL,
  from_user_id uuid NOT NULL,
  to_user_id uuid NOT NULL,
  amount numeric NOT NULL,
  date date NOT NULL DEFAULT CURRENT_DATE,
  memo text DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE settlements ADD COLUMN IF NOT EXISTS family_id uuid;
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS from_user_id uuid;
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS to_user_id uuid;
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS amount numeric;
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS date date NOT NULL DEFAULT CURRENT_DATE;
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS memo text DEFAULT '';
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_settlements_family ON settlements(family_id);

-- ---------------------------------------------------------------------------
-- RLS + grants for tables added after 001
-- ---------------------------------------------------------------------------
ALTER TABLE scheduled_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduled_occurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_splits ENABLE ROW LEVEL SECURITY;
ALTER TABLE settlements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Family scoped select" ON scheduled_transactions;
DROP POLICY IF EXISTS "Family scoped insert" ON scheduled_transactions;
DROP POLICY IF EXISTS "Family scoped update" ON scheduled_transactions;
DROP POLICY IF EXISTS "Family scoped delete" ON scheduled_transactions;
DROP POLICY IF EXISTS "Family scoped select" ON scheduled_occurrences;
DROP POLICY IF EXISTS "Family scoped insert" ON scheduled_occurrences;
DROP POLICY IF EXISTS "Family scoped update" ON scheduled_occurrences;
DROP POLICY IF EXISTS "Family scoped delete" ON scheduled_occurrences;
DROP POLICY IF EXISTS "Family scoped select" ON expense_splits;
DROP POLICY IF EXISTS "Family scoped insert" ON expense_splits;
DROP POLICY IF EXISTS "Family scoped update" ON expense_splits;
DROP POLICY IF EXISTS "Family scoped delete" ON expense_splits;
DROP POLICY IF EXISTS "Family scoped select" ON settlements;
DROP POLICY IF EXISTS "Family scoped insert" ON settlements;
DROP POLICY IF EXISTS "Family scoped update" ON settlements;
DROP POLICY IF EXISTS "Family scoped delete" ON settlements;

DO $$
BEGIN
  CREATE POLICY "Family scoped select" ON scheduled_transactions
    FOR SELECT USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped insert" ON scheduled_transactions
    FOR INSERT WITH CHECK (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped update" ON scheduled_transactions
    FOR UPDATE USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped delete" ON scheduled_transactions
    FOR DELETE USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped select" ON scheduled_occurrences
    FOR SELECT USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped insert" ON scheduled_occurrences
    FOR INSERT WITH CHECK (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped update" ON scheduled_occurrences
    FOR UPDATE USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped delete" ON scheduled_occurrences
    FOR DELETE USING (family_id IN (SELECT get_user_family_ids()));
EXCEPTION
  WHEN undefined_function THEN NULL;
  WHEN duplicate_object THEN NULL;
  WHEN undefined_table THEN NULL;
  WHEN others THEN NULL;
END $$;

DO $$
BEGIN
  CREATE POLICY "Family scoped select" ON expense_splits
    FOR SELECT USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped insert" ON expense_splits
    FOR INSERT WITH CHECK (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped update" ON expense_splits
    FOR UPDATE USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped delete" ON expense_splits
    FOR DELETE USING (family_id IN (SELECT get_user_family_ids()));
EXCEPTION
  WHEN undefined_function THEN NULL;
  WHEN duplicate_object THEN NULL;
  WHEN undefined_table THEN NULL;
  WHEN others THEN NULL;
END $$;

DO $$
BEGIN
  CREATE POLICY "Family scoped select" ON settlements
    FOR SELECT USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped insert" ON settlements
    FOR INSERT WITH CHECK (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped update" ON settlements
    FOR UPDATE USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped delete" ON settlements
    FOR DELETE USING (family_id IN (SELECT get_user_family_ids()));
EXCEPTION
  WHEN undefined_function THEN NULL;
  WHEN duplicate_object THEN NULL;
  WHEN undefined_table THEN NULL;
  WHEN others THEN NULL;
END $$;

DO $$
BEGIN
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.scheduled_transactions
    TO anon, authenticated, service_role;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.scheduled_occurrences
    TO anon, authenticated, service_role;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.expense_splits
    TO anon, authenticated, service_role;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.settlements
    TO anon, authenticated, service_role;
EXCEPTION
  WHEN undefined_object THEN NULL;
  WHEN undefined_table THEN NULL;
  WHEN insufficient_privilege THEN NULL;
  WHEN others THEN NULL;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND tablename = 'scheduled_transactions'
     )
     AND to_regclass('public.scheduled_transactions') IS NOT NULL
  THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE scheduled_transactions;
  END IF;
EXCEPTION
  WHEN undefined_object THEN NULL;
  WHEN others THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS transaction_category_splits (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  family_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  category_id uuid NOT NULL,
  amount numeric NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_category_splits_tx ON transaction_category_splits(transaction_id);
CREATE INDEX IF NOT EXISTS idx_tx_category_splits_family ON transaction_category_splits(family_id);

ALTER TABLE transaction_category_splits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Family scoped select" ON transaction_category_splits;
DROP POLICY IF EXISTS "Family scoped insert" ON transaction_category_splits;
DROP POLICY IF EXISTS "Family scoped update" ON transaction_category_splits;
DROP POLICY IF EXISTS "Family scoped delete" ON transaction_category_splits;
DO $$
BEGIN
  CREATE POLICY "Family scoped select" ON transaction_category_splits
    FOR SELECT USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped insert" ON transaction_category_splits
    FOR INSERT WITH CHECK (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped update" ON transaction_category_splits
    FOR UPDATE USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped delete" ON transaction_category_splits
    FOR DELETE USING (family_id IN (SELECT get_user_family_ids()));
EXCEPTION
  WHEN undefined_function THEN NULL;
  WHEN duplicate_object THEN NULL;
  WHEN others THEN NULL;
END $$;

DO $$
BEGIN
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.transaction_category_splits
    TO anon, authenticated, service_role;
EXCEPTION
  WHEN undefined_object THEN NULL;
  WHEN undefined_table THEN NULL;
  WHEN insufficient_privilege THEN NULL;
  WHEN others THEN NULL;
END $$;

-- Schema-qualified: SET ROLE supabase_admin can drop `public` from search_path,
-- and an unqualified ALTER then misses the live table.
ALTER TABLE public.budget_categories ADD COLUMN IF NOT EXISTS payment_account_id uuid;

DO $$
BEGIN
  ALTER TABLE public.budget_categories
    ADD CONSTRAINT budget_categories_payment_account_id_fkey
    FOREIGN KEY (payment_account_id) REFERENCES public.accounts(id) ON DELETE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN undefined_column THEN NULL;
  WHEN insufficient_privilege THEN NULL;
END $$;

UPDATE public.budget_categories c
SET payment_account_id = a.id
FROM public.accounts a
WHERE c.payment_account_id IS NULL
  AND c.family_id = a.family_id
  AND a.type = 'credit'
  AND c.group_name = 'Karty kredytowe'
  AND c.name = 'Płatność: ' || a.name;

INSERT INTO public.budget_categories (family_id, group_name, name, icon, color, sort_order, kind, payment_account_id)
SELECT a.family_id, 'Karty kredytowe', 'Płatność: ' || a.name, '💳', '#0f766e', 9000, 'expense', a.id
FROM public.accounts a
WHERE a.type = 'credit'
  AND a.on_budget IS DISTINCT FROM FALSE
  AND NOT EXISTS (
    SELECT 1 FROM public.budget_categories c
    WHERE c.family_id = a.family_id
      AND (
        c.payment_account_id = a.id
        OR (c.group_name = 'Karty kredytowe' AND c.name = 'Płatność: ' || a.name)
      )
  );

CREATE UNIQUE INDEX IF NOT EXISTS budget_categories_payment_account_uidx
  ON public.budget_categories (payment_account_id)
  WHERE payment_account_id IS NOT NULL;

-- Data startu budżetu (migracja 018) — boot mógł ją pominąć, zawsze dociągaj.
ALTER TABLE public.families ADD COLUMN IF NOT EXISTS start_date date;

-- 024: domyślne konto zasileń kartą (top-up na Revolucie = transfer z tego konta)
ALTER TABLE public.families
  ADD COLUMN IF NOT EXISTS card_topup_account_id uuid REFERENCES public.accounts(id) ON DELETE SET NULL;

-- Dziennik aktywności (migracja 019): ślad po każdej zmianie i imporcie.
CREATE TABLE IF NOT EXISTS public.activity_log (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  user_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  summary text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  source text NOT NULL DEFAULT 'app',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_activity_log_family_created
  ON public.activity_log (family_id, created_at DESC);

ALTER TABLE public.activity_log ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Family scoped select" ON public.activity_log
    FOR SELECT USING (family_id IN (SELECT get_user_family_ids()));
  CREATE POLICY "Family scoped insert" ON public.activity_log
    FOR INSERT WITH CHECK (family_id IN (SELECT get_user_family_ids()));
EXCEPTION
  WHEN undefined_function THEN NULL;
  WHEN duplicate_object THEN NULL;
  WHEN others THEN NULL;
END $$;

DO $$ BEGIN
  GRANT SELECT, INSERT ON TABLE public.activity_log
    TO anon, authenticated, service_role;
EXCEPTION
  WHEN undefined_object THEN NULL;
  WHEN undefined_table THEN NULL;
  WHEN insufficient_privilege THEN NULL;
  WHEN others THEN NULL;
END $$;

NOTIFY pgrst, 'reload schema';
