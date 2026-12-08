-- Run ONCE as supabase_admin (owner of public.transactions), not as the app
-- DATABASE_URL role (`postgres`, rolsuper=f on Coolify).
-- Coolify DB: supabase-db-c4w4kw0k4cogk8cgsckokg8c
--   psql -U supabase_admin -d postgres -f scripts/owner-add-payment-unconfirmed.sql
-- or: SET ROLE supabase_admin; then the ALTER statement below.

SET ROLE supabase_admin;

-- Paragon bez pokrycia w banku po okresie oczekiwania (migracja 021):
-- prawdopodobnie gotówka — rejestr podświetla transakcję na czerwono.
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS payment_unconfirmed boolean NOT NULL DEFAULT false;

NOTIFY pgrst, 'reload schema';
