-- Domyślne konto zasileń kartą: wpływ „…Top-Up by *dddd” (np. Apple Pay na
-- Revolucie) to zawsze przelew z innego własnego konta. Gdy nie da się ustalić
-- konta po sparowanym obciążeniu karty ani po mapie końcówek
-- (accounts.card_endings), transfer przypisywany jest do tego konta.
-- NULL = aplikacja wyznacza je heurystycznie (jedyne inne konto z importu
-- bankowego albo najczęstsze dotychczasowe źródło zasileń).
ALTER TABLE public.families
  ADD COLUMN IF NOT EXISTS card_topup_account_id uuid REFERENCES public.accounts(id) ON DELETE SET NULL;

NOTIFY pgrst, 'reload schema';
