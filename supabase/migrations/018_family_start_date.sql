-- Data startu budżetu: transakcje sprzed tej daty nie są importowane
-- (import CSV/OFX, screen banku, synchronizacja Lidl Plus).

ALTER TABLE public.families
  ADD COLUMN IF NOT EXISTS start_date date;

NOTIFY pgrst, 'reload schema';
