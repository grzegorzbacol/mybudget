# Automatyczny import transakcji z banków (Enable Banking)

Obsługiwany jest każdy bank z katalogu Enable Banking — w praktyce u nas: **mBank** (PL)
i **Revolut** (na liście dla Polski; autoryzacja w aplikacji mobilnej Revolut). Banków można
podłączyć kilka naraz; każdy ma własną zgodę PSD2 i własne przypisanie kont.

MyBudget pobiera transakcje przez [Enable Banking](https://enablebanking.com) — fińskiego,
licencjonowanego dostawcę AIS (rejestr FIN-FSA). Regulamin (Terms of Service, stan: 2026-01-09)
mówi wprost: *„Use of the Control Panel and the API under these Terms is free of charge"*, a tryb
produkcyjny jest ograniczony do **własnych podłączonych kont** (*„personal use of private
individuals"*). Dokładnie tak działa ta integracja. Limitem może być liczba podłączonych kont
na aplikację.

## 1. Rejestracja aplikacji (raz, ~10 minut)

1. Wejdź na <https://enablebanking.com/sign-in> i podaj e-mail — logowanie linkiem, bez hasła.
2. W Control Panelu (<https://enablebanking.com/cp/applications>) zarejestruj aplikację:
   - **Environment: PRODUCTION** (nie sandbox — aplikacji nie da się potem przenieść),
   - klucz: wybierz „Generate in the browser" i **zapisz pobrany klucz prywatny** (plik `.pem`),
     albo wygeneruj lokalnie:

     ```bash
     openssl genrsa -out enablebanking.key 4096
     openssl req -new -x509 -days 3650 -key enablebanking.key -out enablebanking.crt -subj "/CN=mybudget"
     ```

     i wgraj **tylko** certyfikat (`.crt`),
   - **redirect URL**: `https://<twoja-domena>/api/integrations/enablebanking/callback`
     (dokładnie ten adres; dla testów lokalnych dodaj też `http://localhost:3000/api/integrations/enablebanking/callback`),
   - pola produkcyjne (description, GDPR e-mail, privacy/terms URL) wypełnij swoimi danymi.
3. Nowa aplikacja ma status **Inactive**. Kliknij **„Activate by linking accounts"** i przejdź
   autoryzację w mBanku (SCA w aplikacji mobilnej). Po powrocie aplikacja jest **Active (restricted)** —
   czyta wyłącznie konta, które podłączysz.
4. Skopiuj **Application ID** z Control Panelu.

## 2. Zmienne środowiskowe (Coolify → aplikacja MyBudget)

| Zmienna | Wartość |
| --- | --- |
| `ENABLE_BANKING_APP_ID` | Application ID z Control Panelu |
| `ENABLE_BANKING_PRIVATE_KEY` | Zawartość klucza prywatnego PEM. Wklej z `\n` zamiast nowych linii **albo** jako base64 całego pliku (`base64 -i enablebanking.key`) — oba formaty są obsługiwane |
| `BANK_SYNC_HOURS` | (opcjonalnie) godziny crona, domyślnie `0 6 12 18` — bank dopuszcza 4 pobrania w tle na dobę |
| `BANK_SYNC_TZ` | (opcjonalnie) strefa czasowa godzin crona, domyślnie `Europe/Warsaw` |
| `BANK_SYNC_DISABLED` | (opcjonalnie) `1` wyłącza pętlę |

Pętla cron używa istniejącego `SETUP_SECRET` (jak synchronizacja Lidl Plus) i startuje
automatycznie przy deployu, jeśli oba sekrety są ustawione. Log kontenera: linie `[bank-sync]`.

## 3. Połączenie banku w aplikacji

1. **Ustawienia → Bank — automatyczny import transakcji** → wybierz kraj i bank z listy
   (np. Polska → mBank albo Revolut) → „Połącz". Kolejne banki dodajesz tym samym wyborem.
2. Po autoryzacji w banku wracasz do Ustawień — **przypisz konta bankowe do kont MyBudget**
   i zapisz. Konta bez przypisania nie są importowane. Budżet prowadzony jest w PLN, więc
   w wielowalutowym Revolucie przypisać można tylko subkonta PLN — pozostałe są oznaczone
   jako nieobsługiwane, a transakcje w obcych walutach są pomijane także przy imporcie.
3. „Pobierz transakcje teraz" robi pierwszy import (maks. ~90 dni wstecz, nie wcześniej niż
   data startu budżetu). Potem cron dociąga nowe raz na dobę.

## 4. Jak to działa

- Import bierze tylko transakcje **zaksięgowane** (status BOOK); kwota ujemna = wydatek.
- Deduplikacja po `entry_reference` banku (tabela `imported_receipts`, provider
  `enable_banking`) — ponowny import niczego nie podwoi. Duplikaty względem wpisów ręcznych
  i CSV wyłapuje „Sprawdź duplikaty" w Ustawieniach.
- Wydatki dostają kopertę z historii payee (ta sama heurystyka co przy imporcie CSV);
  nieznane payee zostają do ręcznej kategoryzacji w Przeglądzie.
- **Zgoda PSD2 wygasa po ~180 dniach** (albo wcześniej, jeśli bank deklaruje krótszy limit —
  bierzemy minimum). Ustawienia pokazują datę ważności
  i ostrzeżenie od 14 dni przed końcem; „Odnów zgodę" przechodzi flow od nowa, zachowując
  przypisanie kont. Synchronizacja po wygaśnięciu zwraca błąd `SESSION_EXPIRED`.
- Rozłączenie banku usuwa sesję z bazy; zaimportowane transakcje zostają.
- **Saldo według banku.** Każda synchronizacja pobiera też `GET /accounts/{uid}/balances` i
  zapisuje saldo przy koncie (`accounts.bank_balance`, migracja `022`). Porównywane są
  „dostępne środki" (ITAV/XPCD/CLAV), bo rejestr MyBudget zawiera blokady; saldo księgowe (CLBD)
  tylko gdy bank innego nie daje. Strona Konta pokazuje różnicę i przycisk „Uzgodnij do banku",
  który wpisuje korektę salda na różnicę. Odpowiedź syncu niesie `balances[]` i
  `balanceMismatches`; błąd pobrania salda nie przerywa importu transakcji.

- **Ręczne wpisy czekające na bank.** Transakcja wpisana ręcznie bez odhaczenia
  „rozliczone" (np. przelew dodany z pamięci) jest zapowiedzią tego, co bank dopiero
  pokaże. Zaksięgowana transakcja o tej samej kwocie na tym koncie w oknie ±3 dni
  potwierdza ten wpis (staje się rozliczony, a bankowy identyfikator wskazuje na niego),
  zamiast wejść drugi raz obok. Blokada z banku o tej samej kwocie przejmuje taki wpis
  i śledzi go jak własną blokadę. Rozliczone wpisy ręczne nie są dopasowywane.

## Rozwiązywanie problemów

- **„Brak konfiguracji Enable Banking"** — zmienne z punktu 2 nie są widoczne w runtime
  (po zmianie env w Coolify trzeba redeploy).
- **HTTP 401/403 z api.enablebanking.com** — zły `ENABLE_BANKING_APP_ID`, klucz nie pasuje do
  certyfikatu aplikacji albo aplikacja nie jest aktywna (sprawdź status w Control Panelu).
- **Bank zwraca błąd przy autoryzacji** — upewnij się, że redirect URL w Control Panelu jest
  identyczny z `NEXT_PUBLIC_APP_URL` + `/api/integrations/enablebanking/callback`.
- **Puste transakcje przy działającej sesji** — mBank oddaje historię do ~90 dni bez
  rozszerzonej zgody; starsze transakcje wgraj raz przez CSV.
- **„Bank nie zwrócił żadnych kont" po udanej autoryzacji** (typowe przy dodawaniu
  drugiego banku, np. Revoluta) — aplikacja w trybie **Active (restricted)** widzi
  wyłącznie konta podlinkowane do niej w Control Panelu
  (<https://enablebanking.com/docs/api/linked-accounts/>). Wejdź w Control Panel →
  swoja aplikacja → linkowanie kont (ten sam flow co „Activate by linking accounts"),
  wybierz nowy bank i przejdź jego autoryzację. Potem w MyBudget „Pobierz konta
  ponownie", a gdyby to nie pomogło — „Odnów zgodę" (nowa sesja). Samo linkowanie
  nie zastępuje zgody PSD2 w MyBudget: to dwie osobne autoryzacje.
