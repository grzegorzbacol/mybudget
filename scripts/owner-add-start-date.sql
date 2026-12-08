-- Run ONCE as supabase_admin (owner of public.families), not as the app
-- DATABASE_URL role (`postgres`, rolsuper=f on Coolify).
-- Coolify DB: supabase-db-c4w4kw0k4cogk8cgsckokg8c
--   psql -U supabase_admin -d postgres -f scripts/owner-add-start-date.sql
-- or in the Supabase SQL editor: the statements below.

SET ROLE supabase_admin;

ALTER TABLE public.families
  ADD COLUMN IF NOT EXISTS start_date date;

NOTIFY pgrst, 'reload schema';
