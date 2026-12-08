-- Paragony (np. Lidl Plus) bez pokrycia w banku po okresie oczekiwania:
-- prawdopodobnie płatność gotówką — rejestr podświetla je na czerwono.
-- Flagę ustawia synchronizacja banku, a gasi dopasowanie kopii bankowej
-- albo ręczna zmiana konta transakcji.
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS payment_unconfirmed boolean NOT NULL DEFAULT false;

NOTIFY pgrst, 'reload schema';
