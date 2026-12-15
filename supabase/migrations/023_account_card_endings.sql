-- Końcówki kart (ostatnie 4 cyfry) przypisane do konta, z którego zasilane są
-- inne konta kartą („Apple Pay Top-Up by *7118” na Revolucie → karta *7118
-- należy do eKonta). Mapa pozwala od razu oznaczyć wpływ top-upu jako transfer
-- z tego konta, zanim bank karty zaksięguje obciążenie. Wpisy dodaje użytkownik
-- (Konta → Edytuj → Końcówki kart) albo aplikacja, gdy sparuje top-up
-- z obciążeniem karty. Kolumna opcjonalna: NULL/pusta = brak kart.
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS card_endings text[];

NOTIFY pgrst, 'reload schema';
