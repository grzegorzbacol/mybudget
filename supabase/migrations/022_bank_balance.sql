-- Saldo konta według banku (Enable Banking GET /accounts/{uid}/balances),
-- zapisywane przy każdej synchronizacji. Strona Konta pokazuje różnicę
-- między saldem w rejestrze (accounts.balance) a saldem w banku i pozwala
-- uzgodnić jednym kliknięciem. Kolumny opcjonalne: konta bez mapowania
-- bankowego mają NULL.
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS bank_balance numeric,
  ADD COLUMN IF NOT EXISTS bank_balance_type text,
  ADD COLUMN IF NOT EXISTS bank_balance_at timestamptz;

NOTIFY pgrst, 'reload schema';
