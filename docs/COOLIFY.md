# Wdrożenie na Coolify

## Wymagania

- Repozytorium Git (GitHub / GitLab / Gitea)
- Projekt Supabase z uruchomionymi migracjami `supabase/migrations/*.sql` (w tym `002`–`009`; `009_live_schema_gaps.sql` dociąga `paid_by`, `kind` i pozostałe kolumny)
- Klucze API: Supabase, OpenAI (opcjonalnie Google Vision)

## Kroki w Coolify

### 1. Nowa aplikacja

1. **+ New Resource** → **Application**
2. Połącz repozytorium Git z projektem MyBudget
3. Branch: `main` (lub Twój domyślny)
4. Build Pack: **Dockerfile** (plik `Dockerfile` w root)

### 2. Build arguments (ważne dla Next.js)

W Coolify → **Environment Variables** ustaw jako **Build Variable** (dostępne przy buildzie):

| Zmienna | Przykład |
|---------|----------|
| `NEXT_PUBLIC_SUPABASE_URL` | `https://xxx.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `eyJ...` |
| `NEXT_PUBLIC_APP_URL` | `https://budget.twoja-domena.pl` |

### 3. Runtime environment variables

| Zmienna | Opis |
|---------|------|
| `SUPABASE_SERVICE_ROLE_KEY` | Service role (tylko serwer) |
| `OPENAI_API_KEY` | Parsowanie paragonów |
| `GOOGLE_VISION_API_KEY` | Opcjonalnie, lepszy OCR |
| `NEXT_PUBLIC_SUPABASE_URL` | Powtórz (runtime) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Powtórz (runtime) |
| `NEXT_PUBLIC_APP_URL` | URL produkcyjny |
| `DATABASE_URL` | Połączenie aplikacji / PostgREST. Live: rola **`postgres` z `rolsuper=f`** — **nie** jest właścicielem `transactions` (INSERT/UPDATE działają). |
| `DATABASE_OWNER_URL` albo `SUPABASE_DB_URL` | **Właściciel** tabel: **`supabase_admin`** na tej samej bazie. Wymagane do `ALTER TABLE`. App spróbuje też `SET ROLE supabase_admin`. |
| `GIT_COMMIT` | SHA commita w `GET /api/health` (`revision` / `gitSha`). Coolify może też wstrzyknąć `SOURCE_COMMIT` przy buildzie. |
| `SETUP_SECRET` | Sekret Bearer dla `POST /api/setup/migrate` **i** trybów cron `POST /api/integrations/lidl/sync` oraz `POST /api/integrations/enablebanking/sync`. Bez niego pętle auto-sync nie startują. |
| `LIDL_SYNC_INTERVAL_HOURS` | Opcjonalnie: co ile godzin pętla w kontenerze synchronizuje paragony Lidl Plus (domyślnie `6`). |
| `LIDL_SYNC_DISABLED` | Opcjonalnie: `1` wyłącza pętlę auto-sync (ręczny przycisk w Ustawieniach dalej działa). |
| `ENABLE_BANKING_APP_ID` | Application ID z Control Panelu Enable Banking — automatyczny import transakcji z banku (zob. `docs/ENABLE_BANKING.md`). |
| `ENABLE_BANKING_PRIVATE_KEY` | Klucz prywatny PEM aplikacji Enable Banking (z `\n` albo base64). |
| `BANK_SYNC_HOURS` | Opcjonalnie: godziny zegarowe, o których pętla synchronizuje transakcje bankowe (domyślnie `0 6 12 18`; bank dopuszcza 4 pobrania w tle na dobę). |
| `BANK_SYNC_TZ` | Opcjonalnie: strefa czasowa tych godzin (domyślnie `Europe/Warsaw`). |
| `BANK_SYNC_DISABLED` | Opcjonalnie: `1` wyłącza pętlę bankową (ręczny przycisk w Ustawieniach dalej działa). |

### Automatyczna synchronizacja Lidl Plus

`scripts/docker-entrypoint.sh` uruchamia w tle pętlę, która 2 minuty po starcie, a potem co
`LIDL_SYNC_INTERVAL_HOURS` godzin woła `http://127.0.0.1:3000/api/integrations/lidl/sync`
z nagłówkiem `Authorization: Bearer $SETUP_SECRET`. Tryb cron używa service role
(`SUPABASE_SERVICE_ROLE_KEY`) i iteruje po wszystkich rodzinach z wierszem
`family_integrations` (provider `lidl_plus`); transakcje podpisuje kontem ownera rodziny.
W logu kontenera każde wywołanie zostawia linię `[lidl-sync] HTTP 200 {...}`.
Rotowany refresh token Lidla jest zapisywany przy każdym przebiegu, więc pętla
podtrzymuje też ważność tokenu.

### Self-hosted Supabase w Coolify

Jeśli Supabase działa jako usługa w tym samym środowisku Coolify:

| Zmienna | Wartość |
|---------|---------|
| `NEXT_PUBLIC_SUPABASE_URL` | `http://supabasekong-<ID>.51.38.132.184.sslip.io` (bez `:8000`) |
| `DATABASE_URL` | `postgresql://postgres:<HASLO>@supabase-db-c4w4kw0k4cogk8cgsckokg8c:5432/postgres` (rola app, nie owner) |
| `DATABASE_OWNER_URL` | `postgresql://supabase_admin:<HASLO>@supabase-db-c4w4kw0k4cogk8cgsckokg8c:5432/postgres` (DDL) |

Przy starcie kontenera (`scripts/docker-entrypoint.sh`) migracje z `supabase/migrations/` uruchamiają się automatycznie **oraz** `scripts/ensure-schema.sql` (zawsze, idempotentnie). Wymaga `DATABASE_URL` (albo `POSTGRES_URL` / `SUPABASE_DB_URL`) wskazującego **tę samą** bazę, z której korzysta PostgREST.

**Potwierdzony incydent (2026-09-09):** po merge PR #2/#3 live zwracał
`GET /api/budget/2026/9 → 500 {"error":"column transactions.transfer_account_id does not exist"}`.
`002_ynab_model.sql` dodaje tę kolumnę, ale boot kończył plik na `ALTER PUBLICATION supabase_realtime` (często brak publikacji) i **przerywał** kolejkę — albo `DATABASE_URL` nie był ustawiony, więc 002 w ogóle nie trafiło do bazy PostgREST. Naprawa: `006_transfer_columns.sql` + ensure-schema przy każdym starcie + fallback API bez kolumn transferu.

**Potwierdzony incydent (2026-09-09, deploy 5944f87):** `/budget` wrócił do 200, ale
`GET /api/cashflow?days=60&bucket=week → 500` z błędem schema cache / `relation "public.scheduled_transactions" does not exist`.
Tabela jest w `002`, ale 002 może być oznaczone jako applied albo urwać się przed `CREATE TABLE`. Naprawa: `007_scheduled_transactions.sql` + `CREATE TABLE IF NOT EXISTS` w `scripts/ensure-schema.sql` na każdym starcie + cashflow zwraca 200 z pustym harmonogramem zamiast 500.

**Potwierdzony incydent (2026-09-09, deploy b28b594):** konto i `/api/cashflow` 200, ale
`POST /api/transactions → 500` (`transactions.paid_by`) oraz tworzenie celu oszczędnościowego
`POST /api/categories → 500` (`budget_categories.kind`). 003 dodaje `paid_by` z FK do `auth.users`
i urywa się na Coolify; 002 może być oznaczone applied bez `kind`. Naprawa: `009_live_schema_gaps.sql`
+ ensure-schema IF NOT EXISTS dla wszystkich kolumn zapisu + retry w API (strip `paid_by`/`kind`).

Po merge kodu: **Coolify → Redeploy**. Sprawdź log startu: `Ensuring schema repairs` i brak warningów
`paid_by` / `kind` / `transfer_account_id is still missing` oraz `scheduled_transactions is still missing`.
Jeśli warning zostaje, `DATABASE_URL` wskazuje inną bazę niż Supabase.

W usłudze Supabase ustaw też:
- `GOTRUE_SITE_URL` → URL aplikacji MyBudget
- `API_EXTERNAL_URL` → URL Kong (bez `:8000`)
- `ADDITIONAL_REDIRECT_URLS` → `https://twoja-domena/auth/callback`

- **Port aplikacji:** `3000`
- Coolify zwykle ustawia to automatycznie przy Dockerfile

### 5. Domena i HTTPS

1. Dodaj domenę w Coolify (np. `budget.example.com`)
2. Włącz Let's Encrypt
3. Zaktualizuj `NEXT_PUBLIC_APP_URL` na finalny URL i **przebuduj** aplikację

### 6. Supabase – redirect URLs

W Supabase Dashboard → **Authentication** → **URL Configuration**:

- **Site URL:** `https://budget.twoja-domena.pl`
- **Redirect URLs:** `https://budget.twoja-domena.pl/auth/callback`

## Deploy

Po zapisaniu zmiennych: **Deploy** w Coolify.

Pierwszy build może trwać 5–10 min (Tesseract, PWA, Next.js).

## Auto-deploy po pushu na GitHub

Coolify działa po **HTTP** (`http://51.38.132.184:8000`), więc natywne webhooki GitHuba (wymagają HTTPS) mogą nie działać. Zamiast tego repo ma workflow **`.github/workflows/coolify-deploy.yml`**, który po każdym pushu na `main` wywołuje API Coolify.

**Stan po merge PR #2 (2026-09-09):** push na `main` uruchomił workflow, ale sekret GitHub **`COOLIFY_TOKEN` jest pusty**. Job kończy się sukcesem i **pomija deploy** (`COOLIFY_TOKEN secret is not configured — skipping Coolify deploy.`). Live (`zso000wkg0gokc8040cc8cw8.51.38.132.184.sslip.io`) **nie** zaktualizuje się sam.

**Manualny deploy (potrzebny teraz):** Coolify → aplikacja MyBudget (`uuid zso000wkg0gokc8040cc8cw8`) → branch **`main`** → **Redeploy**. Krótka instrukcja: `docs/coolify-deploy.md`.

### Jednorazowa konfiguracja auto-deploy

1. W Coolify: **Keys & Tokens** → utwórz token API z uprawnieniem **deploy**
2. Włącz API: **Settings → Advanced → API** (jeśli wyłączone)
3. Uruchom lokalnie:

```bash
COOLIFY_TOKEN=twoj-token ./scripts/setup-coolify-autodeploy.sh
```

Skrypt:
- włącza `is_auto_deploy_enabled` w aplikacji MyBudget,
- zapisuje `COOLIFY_TOKEN` w sekretach GitHub,
- od razu uruchamia deploy.

Od tego momentu **każdy `git push` na `main`** automatycznie buduje i wdraża aplikację.

### Alternatywa (HTTPS)

Po dodaniu HTTPS do panelu Coolify możesz włączyć **Auto Deploy** w ustawieniach aplikacji (GitHub App) — wtedy webhooki GitHuba też zadziałają bez Actions.

## Troubleshooting

- **`/api/health` `getaddrinfo EAI_AGAIN supabase-db-...`:** Docker DNS cannot resolve the Postgres hostname (container down or not on the same network). The app retries DNS 2–3 times with short backoff. If the host stays unreachable, **`GET /api/health` returns 200** `{ok:true, db:false, degraded:true}` so Coolify does **not** restart MyBudget while Kong/PostgREST may still work. Cashflow then loads via REST instead of hanging on SQL. Fix infra: start/reconnect the `supabase-db-*` container. Keep Coolify’s HTTP healthcheck on `/api/health` (liveness = 200). Treat `db:true` as SQL readiness, not a kill signal — do not require 503 for a DNS blip.
- **Budżet pusty / 500 `transfer_account_id does not exist`:** Redeploy; w logach startu musi przejść `006_transfer_columns.sql` albo `ensure-schema.sql`. `DATABASE_URL` = baza PostgREST. Ręcznie: `psql "$DATABASE_URL" -f supabase/migrations/006_transfer_columns.sql`
- **Transfer 500 `Could not find the 'transfer_id' column … in the schema cache`:** kolumny są w Postgresie, ale PostgREST ma stary cache (albo 006/009 oznaczone applied). Redeploy (010 + `NOTIFY pgrst`); API transferu wymusza `ADD COLUMN IF NOT EXISTS`, `NOTIFY pgrst, 'reload schema'` i ponawia zapis. Ręcznie: `psql "$DATABASE_URL" -f supabase/migrations/010_transfer_schema_cache.sql`
- **DDL na `transactions` musi iść jako `supabase_admin`:** live Coolify DB `supabase-db-c4w4kw0k4cogk8cgsckokg8c` — właściciel tabeli to **`supabase_admin`**, rola aplikacji to **`postgres` (`rolsuper=f`)**. `INSERT`/`UPDATE` (convert → transfer) działa po dodaniu kolumn; kolejny `ALTER TABLE` z boot/`repair-transfer` jako `postgres` znów padnie `must be owner of table transactions`. Boot próbuje: (1) `DATABASE_OWNER_URL` / `POSTGRES_ADMIN_URL` / `SUPABASE_DB_URL`, (2) `SET ROLE supabase_admin` w tej samej sesji, (3) jasny komunikat PL + `ownerSql` (`SET ROLE supabase_admin` + `ALTER`). **Ręcznie:**
  ```sql
  SET ROLE supabase_admin;
  ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS transfer_account_id uuid;
  ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS transfer_id uuid;
  CREATE INDEX IF NOT EXISTS idx_transactions_transfer ON public.transactions(transfer_id);
  NOTIFY pgrst, 'reload schema';
  ```
  `psql -U supabase_admin -d postgres -f scripts/owner-add-transfer-columns.sql`. Kolumny transferu są już na live (2026-09-13, dodane jako `supabase_admin`) — convert nie ruszać. Opcjonalnie ustaw `DATABASE_OWNER_URL` jako `supabase_admin` tej samej bazy. `POST /api/setup/repair-transfer` zwraca `ownerSql` gdy ALTER jest zablokowane.
- **`/payments` `column transactions.scheduled_id does not exist`:** ta sama własność tabeli — app `postgres` nie zrobi `ALTER`. Boot zawsze odpala `scripts/ensure-scheduled-id.sql` przez `DATABASE_OWNER_URL` / `SUPABASE_DB_URL` + `SET ROLE supabase_admin` + `NOTIFY pgrst`. UI nie pokazuje surowego angielskiego PostgREST — polski komunikat i `POST /api/setup/repair-scheduled`. Ręcznie: `psql -U supabase_admin -d postgres -f scripts/owner-add-scheduled-id.sql`.
- **Cashflow 500 `scheduled_transactions` / schema cache:** Redeploy; w logach startu `007_scheduled_transactions.sql` albo `ensure-schema.sql` musi utworzyć tabelę. Ręcznie: `psql "$DATABASE_URL" -f supabase/migrations/007_scheduled_transactions.sql`
- **Nie da się utworzyć konta / „nie znaleziono konta” przy wydatku:** brak `accounts.on_budget` albo stary `accounts_type_check`. Redeploy; `008_account_columns.sql` + ensure-schema. UI idzie przez `POST /api/accounts` (retry bez kolumny / po naprawie constraintu).
- **Wydatek 500 `paid_by` / cel 500 `kind`:** Redeploy; `009_live_schema_gaps.sql` + ensure-schema. API transakcji i kategorii retry po naprawie, a w ostateczności zapisuje bez tych kolumn.
- **Biały ekran / brak auth:** sprawdź `NEXT_PUBLIC_*` przy buildzie
- **OCR nie działa:** `OPENAI_API_KEY` w runtime
- **Magic link nie działa:** redirect URL w Supabase
- **Build fail:** logi w Coolify → Deployment logs
