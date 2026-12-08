-- Mechanizm "w drodze" (cleared/uncleared) wyłączony: każda transakcja jest
-- od razu uzgodniona. Nowe wpisy dostają cleared = true, stare są dociągane.
ALTER TABLE public.transactions ALTER COLUMN cleared SET DEFAULT true;

UPDATE public.transactions SET cleared = true WHERE cleared = false;
