import { describe, expect, it } from "vitest";
import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  consentValidUntil,
  EnableBankingError,
  fallbackExternalId,
  fetchAccountTransactions,
  fetchSessionAccounts,
  psuHeadersFromRequest,
  parseAccountBalances,
  parseEbTransaction,
  pickLedgerComparableBalance,
  signEnableBankingJwt,
  MAX_CONSENT_SECONDS,
  getEnableBankingConfig,
  type EnableBankingConfig,
} from "./enable-banking";
import {
  computeDateFrom,
  daysUntilExpiry,
  dedupeExternalId,
  describeFetchError,
  hasConnectedBank,
  isMappableAccount,
  isSessionExpired,
  LEGACY_CONNECTION_ID,
  parseBankCredentials,
} from "./enable-banking-sync";

describe("getEnableBankingConfig", () => {
  it("wymaga obu zmiennych i odwraca escapowane nowe linie", () => {
    expect(getEnableBankingConfig({} as NodeJS.ProcessEnv)).toBeNull();
    const config = getEnableBankingConfig({
      ENABLE_BANKING_APP_ID: "app-1",
      ENABLE_BANKING_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----",
    } as unknown as NodeJS.ProcessEnv);
    expect(config?.appId).toBe("app-1");
    expect(config?.privateKey).toContain("-----BEGIN PRIVATE KEY-----\nabc");
  });

  it("dekoduje klucz podany jako base64", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nxyz\n-----END PRIVATE KEY-----";
    const config = getEnableBankingConfig({
      ENABLE_BANKING_APP_ID: "app-1",
      ENABLE_BANKING_PRIVATE_KEY: Buffer.from(pem).toString("base64"),
    } as unknown as NodeJS.ProcessEnv);
    expect(config?.privateKey).toBe(pem);
  });
});

describe("signEnableBankingJwt", () => {
  it("buduje RS256 JWT z kid=app id i poprawnym podpisem", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const now = new Date("2026-12-08T10:00:00Z");
    const jwt = signEnableBankingJwt({ appId: "my-app", privateKey: pem }, now);

    const [headerB64, payloadB64, signatureB64] = jwt.split(".");
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString());
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString());
    expect(header).toEqual({ typ: "JWT", alg: "RS256", kid: "my-app" });
    expect(payload.iss).toBe("enablebanking.com");
    expect(payload.aud).toBe("api.enablebanking.com");
    expect(payload.exp - payload.iat).toBe(3600);
    expect(payload.iat).toBe(Math.floor(now.getTime() / 1000));

    const verified = createVerify("RSA-SHA256")
      .update(`${headerB64}.${payloadB64}`)
      .verify(publicKey, Buffer.from(signatureB64, "base64url"));
    expect(verified).toBe(true);
  });
});

describe("consentValidUntil", () => {
  const now = new Date("2026-12-08T00:00:00Z");

  it("nie prosi o więcej niż pozwala bank", () => {
    const ninetyDays = 90 * 24 * 3600;
    expect(consentValidUntil(ninetyDays, now)).toBe(new Date(now.getTime() + ninetyDays * 1000).toISOString());
  });

  it("domyślnie 180 dni, gdy bank nie deklaruje limitu", () => {
    expect(consentValidUntil(null, now)).toBe(new Date(now.getTime() + MAX_CONSENT_SECONDS * 1000).toISOString());
    // Limit banku wyższy niż nasz sufit → zostaje 180 dni.
    expect(consentValidUntil(365 * 24 * 3600, now)).toBe(
      new Date(now.getTime() + MAX_CONSENT_SECONDS * 1000).toISOString()
    );
  });
});

describe("parseEbTransaction", () => {
  const base = {
    entry_reference: "REF-123",
    transaction_amount: { amount: "123.45", currency: "PLN" },
    credit_debit_indicator: "DBIT",
    status: "BOOK",
    booking_date: "2026-12-05",
    creditor: { name: "Żabka Z1234" },
    remittance_information: ["ZAKUP PRZY UŻYCIU KARTY", "Nr 1234"],
  };

  it("DBIT = ujemna kwota, payee z creditora, memo z remittance", () => {
    const tx = parseEbTransaction(base);
    expect(tx).not.toBeNull();
    expect(tx?.amount).toBe(-123.45);
    expect(tx?.payee).toBe("Żabka Z1234");
    expect(tx?.memo).toBe("ZAKUP PRZY UŻYCIU KARTY · Nr 1234");
    expect(tx?.date).toBe("2026-12-05");
    expect(tx?.externalId).toBe("REF-123");
    expect(tx?.booked).toBe(true);
  });

  it("CRDT = dodatnia kwota, payee z debtora", () => {
    const tx = parseEbTransaction({
      ...base,
      credit_debit_indicator: "CRDT",
      debtor: { name: "Pracodawca Sp. z o.o." },
      creditor: undefined,
    });
    expect(tx?.amount).toBe(123.45);
    expect(tx?.payee).toBe("Pracodawca Sp. z o.o.");
  });

  it("zapamiętuje IBAN drugiej strony (creditor przy obciążeniu, debtor przy uznaniu)", () => {
    const debit = parseEbTransaction({ ...base, creditor_account: { iban: "pl61 1090 1014 0000 0712 1981 2874" } });
    expect(debit?.counterpartyIban).toBe("PL61109010140000071219812874");
    const credit = parseEbTransaction({
      ...base,
      credit_debit_indicator: "CRDT",
      debtor: { name: "BONEA" },
      debtor_account: { iban: "PL61109010140000071219812874" },
      creditor_account: { iban: "PL00000000000000000000000000" },
    });
    expect(credit?.counterpartyIban).toBe("PL61109010140000071219812874");
    expect(parseEbTransaction(base)?.counterpartyIban).toBeNull();
  });

  it("bez entry_reference liczy stabilny hash", () => {
    const a = parseEbTransaction({ ...base, entry_reference: undefined });
    const b = parseEbTransaction({ ...base, entry_reference: "  " });
    expect(a?.externalId).toMatch(/^h:[0-9a-f]{32}$/);
    expect(a?.externalId).toBe(b?.externalId);
    // Inna kwota → inny identyfikator.
    const c = parseEbTransaction({
      ...base,
      entry_reference: undefined,
      transaction_amount: { amount: "9.99", currency: "PLN" },
    });
    expect(c?.externalId).not.toBe(a?.externalId);
  });

  it("transakcje oczekujące nie są zaksięgowane", () => {
    expect(parseEbTransaction({ ...base, status: "PDNG" })?.booked).toBe(false);
    expect(parseEbTransaction({ ...base, status: "PDNG" })?.pending).toBe(true);
    expect(parseEbTransaction({ ...base, status: "HOLD" })?.pending).toBe(true);
    expect(parseEbTransaction({ ...base, status: "RJCT" })?.pending).toBe(false);
  });

  it("odrzuca śmieci: brak kwoty, zero, brak daty", () => {
    expect(parseEbTransaction(null)).toBeNull();
    expect(parseEbTransaction({ ...base, transaction_amount: { amount: "0" } })).toBeNull();
    expect(parseEbTransaction({ ...base, transaction_amount: undefined })).toBeNull();
    expect(
      parseEbTransaction({ ...base, booking_date: undefined, value_date: undefined, transaction_date: undefined })
    ).toBeNull();
  });

  it("fallback payee: remittance, potem nazwa banku", () => {
    const tx = parseEbTransaction({ ...base, creditor: undefined });
    expect(tx?.payee).toBe("ZAKUP PRZY UŻYCIU KARTY · Nr 1234");
    const bare = parseEbTransaction({ ...base, creditor: undefined, remittance_information: undefined });
    expect(bare?.payee).toBe("Bank");
    const mbank = parseEbTransaction(
      { ...base, creditor: undefined, remittance_information: undefined },
      "mBank"
    );
    expect(mbank?.payee).toBe("mBank");
    const revolut = parseEbTransaction(
      { ...base, creditor: undefined, remittance_information: undefined },
      "Revolut"
    );
    expect(revolut?.payee).toBe("Revolut");
  });
});

describe("fetchSessionAccounts", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config: EnableBankingConfig = {
    appId: "app-1",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("dociąga uid-y z GET /sessions i szczegóły per konto (Revolut nie oddaje kont w POST /sessions)", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/sessions/sess-1")) {
        return json({ accounts: ["uid-pln", "uid-eur"], status: "AUTHORIZED" });
      }
      if (url.endsWith("/accounts/uid-pln/details")) {
        return json({ account_id: { iban: "LT601010012345678901" }, name: "Personal", currency: "PLN" });
      }
      if (url.endsWith("/accounts/uid-eur/details")) {
        return json({ error: "temporarily unavailable" }, 502);
      }
      throw new Error(`nieoczekiwany URL: ${url}`);
    };
    const accounts = await fetchSessionAccounts(config, "sess-1", fetchImpl);
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toEqual({
      uid: "uid-pln",
      iban: "LT601010012345678901",
      name: "Personal",
      currency: "PLN",
    });
    // Błąd szczegółów jednego konta nie ucina pozostałych — zostaje sam uid.
    expect(accounts[1]).toEqual({ uid: "uid-eur", iban: null, name: null, currency: null });
  });

  it("pusta sesja → pusta lista", async () => {
    const fetchImpl: typeof fetch = async () => json({ accounts: [] });
    expect(await fetchSessionAccounts(config, "sess-2", fetchImpl)).toEqual([]);
  });
});

describe("fallbackExternalId", () => {
  it("jest deterministyczny", () => {
    const parts = { date: "2026-12-05", amount: -12.3, payee: "X", memo: null };
    expect(fallbackExternalId(parts)).toBe(fallbackExternalId({ ...parts }));
  });
});

describe("sesja i zakres dat", () => {
  const now = new Date("2026-12-08T12:00:00Z");

  it("isSessionExpired / daysUntilExpiry", () => {
    expect(isSessionExpired(undefined, now)).toBe(false);
    expect(isSessionExpired("2026-12-07T00:00:00Z", now)).toBe(true);
    expect(isSessionExpired("2027-01-01T00:00:00Z", now)).toBe(false);
    expect(daysUntilExpiry("2026-12-22T12:00:00Z", now)).toBe(14);
    expect(daysUntilExpiry(undefined, now)).toBeNull();
  });

  it("pierwszy import: ~90 dni wstecz, nie wcześniej niż start budżetu", () => {
    expect(computeDateFrom({ lastSyncAt: null, startDate: null, now })).toBe("2026-09-10");
    expect(computeDateFrom({ lastSyncAt: null, startDate: "2026-11-01", now })).toBe("2026-11-01");
  });

  it("kolejne importy: od ostatniej synchronizacji minus zakładka 5 dni", () => {
    expect(computeDateFrom({ lastSyncAt: "2026-12-07T06:00:00Z", startDate: null, now })).toBe("2026-12-02");
    // Start budżetu późniejszy niż zakładka → wygrywa start.
    expect(computeDateFrom({ lastSyncAt: "2026-12-07T06:00:00Z", startDate: "2026-12-05", now })).toBe("2026-12-05");
  });
});

describe("parseBankCredentials", () => {
  it("migruje stary płaski kształt (mBank) na połączenie legacy", () => {
    const parsed = parseBankCredentials({
      session_id: "s-1",
      valid_until: "2027-06-01T00:00:00Z",
      aspsp_name: "mBank",
      aspsp_country: "PL",
      accounts: [
        { uid: "u1", iban: "PL61109010140000071219812874", name: "eKonto", currency: "PLN" },
        { iban: "bez-uid" },
      ],
      account_map: { u1: "acc-1", u2: 42 },
      pending_state: 7,
    });
    expect(parsed.connections).toHaveLength(1);
    const legacy = parsed.connections[0];
    expect(legacy.id).toBe(LEGACY_CONNECTION_ID);
    expect(legacy.session_id).toBe("s-1");
    expect(legacy.aspsp_name).toBe("mBank");
    expect(legacy.accounts).toHaveLength(1);
    expect(legacy.accounts?.[0].uid).toBe("u1");
    expect(legacy.account_map).toEqual({ u1: "acc-1" });
    expect(parsed.pending).toBeUndefined();
  });

  it("migruje oczekującą autoryzację ze starego kształtu", () => {
    const parsed = parseBankCredentials({
      aspsp_name: "mBank",
      aspsp_country: "PL",
      pending_state: "state-1",
      pending_started_at: "2026-12-01T00:00:00Z",
    });
    expect(parsed.pending?.state).toBe("state-1");
    expect(parsed.pending?.aspsp_name).toBe("mBank");
    expect(parsed.pending?.connection_id).toBe(LEGACY_CONNECTION_ID);
  });

  it("czyta nowy kształt z wieloma połączeniami", () => {
    const parsed = parseBankCredentials({
      connections: [
        {
          id: "legacy",
          aspsp_name: "mBank",
          aspsp_country: "PL",
          session_id: "s-1",
          accounts: [{ uid: "u1", iban: "PL61…", name: "eKonto", currency: "PLN" }],
          account_map: { u1: "acc-1" },
        },
        {
          id: "c-2",
          aspsp_name: "Revolut",
          aspsp_country: "PL",
          session_id: "s-2",
          accounts: [
            { uid: "r1", iban: "LT12…", name: "Personal", currency: "PLN" },
            { uid: "r2", iban: "LT34…", name: "Personal", currency: "EUR" },
          ],
          account_map: { r1: "acc-2", r2: 42 },
        },
        { brak_id: true },
      ],
      pending: { state: "st", aspsp_name: "Revolut", aspsp_country: "PL", connection_id: "c-2" },
    });
    expect(parsed.connections).toHaveLength(2);
    expect(parsed.connections[1].aspsp_name).toBe("Revolut");
    expect(parsed.connections[1].account_map).toEqual({ r1: "acc-2" });
    expect(parsed.pending?.connection_id).toBe("c-2");
    expect(hasConnectedBank(parsed)).toBe(true);
  });

  it("nie wywraca się na null/śmieciach", () => {
    expect(parseBankCredentials(null)).toEqual({ connections: [] });
    expect(parseBankCredentials("x")).toEqual({ connections: [] });
    expect(hasConnectedBank(parseBankCredentials(null))).toBe(false);
  });
});

describe("wielobankowość", () => {
  it("dedupeExternalId: legacy bez prefiksu, nowe połączenia z prefiksem", () => {
    expect(dedupeExternalId(LEGACY_CONNECTION_ID, "REF-1")).toBe("REF-1");
    expect(dedupeExternalId("c-2", "REF-1")).toBe("c-2:REF-1");
  });

  it("isMappableAccount: tylko PLN (brak waluty traktujemy jak PLN)", () => {
    expect(isMappableAccount({ currency: "PLN" })).toBe(true);
    expect(isMappableAccount({ currency: "pln" })).toBe(true);
    expect(isMappableAccount({ currency: null })).toBe(true);
    expect(isMappableAccount({ currency: "EUR" })).toBe(false);
    expect(isMappableAccount({ currency: "USD" })).toBe(false);
  });
});

describe("nagłówki PSU i limit pobrań w tle", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config: EnableBankingConfig = {
    appId: "app-1",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("buduje nagłówki PSU z żądania przeglądarki za proxy", () => {
    const psu = psuHeadersFromRequest(
      new Headers({
        "x-forwarded-for": "83.12.34.56, 10.0.1.5",
        "user-agent": "Mozilla/5.0",
        "accept-language": "pl-PL",
      })
    );
    expect(psu).toEqual({
      "Psu-Ip-Address": "83.12.34.56",
      "Psu-User-Agent": "Mozilla/5.0",
      "Psu-Accept-language": "pl-PL",
    });
  });

  it("bez publicznego IP nie wysyła żadnych nagłówków PSU (komplet albo nic)", () => {
    expect(psuHeadersFromRequest(new Headers({ "user-agent": "Mozilla/5.0" }))).toBeNull();
    expect(psuHeadersFromRequest(new Headers({ "x-forwarded-for": "127.0.0.1" }))).toBeNull();
    expect(psuHeadersFromRequest(new Headers({ "x-forwarded-for": "192.168.1.20" }))).toBeNull();
    expect(psuHeadersFromRequest(new Headers({ "x-forwarded-for": "172.18.0.3" }))).toBeNull();
  });

  it("przekazuje nagłówki PSU na każdej stronie transakcji", async () => {
    const seen: Array<string | null> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push(new Headers(init?.headers).get("Psu-Ip-Address"));
      return String(input).includes("continuation_key")
        ? json({ transactions: [] })
        : json({ transactions: [], continuation_key: "next" });
    };
    await fetchAccountTransactions(config, "uid-1", "2026-12-01", fetchImpl, "mBank", {
      "Psu-Ip-Address": "83.12.34.56",
    });
    expect(seen).toEqual(["83.12.34.56", "83.12.34.56"]);
  });

  it("po 422 (brak wymaganego nagłówka PSU) ponawia bez nagłówków", async () => {
    const seen: Array<string | null> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const ip = new Headers(init?.headers).get("Psu-Ip-Address");
      seen.push(ip);
      return ip ? json({ message: "PSU_HEADER_NOT_PROVIDED" }, 422) : json({ transactions: [] });
    };
    await expect(
      fetchAccountTransactions(config, "uid-1", "2026-12-01", fetchImpl, "mBank", { "Psu-Ip-Address": "83.12.34.56" })
    ).resolves.toEqual([]);
    expect(seen).toEqual(["83.12.34.56", null]);
  });

  it("429 tłumaczy na zrozumiały komunikat o limicie", () => {
    const message = describeFetchError(
      new EnableBankingError("Enable Banking: HTTP 429 TPP daily requests limit of 4 reached.", 429)
    );
    expect(message).toContain("limit pobrań w tle");
    expect(message).not.toContain("HTTP 429");
    expect(describeFetchError(new EnableBankingError("Enable Banking: HTTP 500 boom", 500))).toContain("HTTP 500");
  });
});

describe("salda konta", () => {
  const raw = {
    balances: [
      { name: "Booked", balance_amount: { amount: "1234.56", currency: "PLN" }, balance_type: "CLBD", reference_date: "2026-12-14" },
      { name: "Available", balance_amount: { amount: "1200.00", currency: "PLN" }, balance_type: "ITAV" },
      { name: "EUR", balance_amount: { amount: "10.00", currency: "EUR" }, balance_type: "ITAV" },
      { name: "junk", balance_amount: { amount: "abc" }, balance_type: "CLBD" },
    ],
  };

  it("parseAccountBalances czyta kwoty i kody, pomija śmieci", () => {
    const parsed = parseAccountBalances(raw);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({ type: "CLBD", amount: 1234.56, currency: "PLN", referenceDate: "2026-12-14" });
    expect(parseAccountBalances({ transactions: [] })).toEqual([]);
    expect(parseAccountBalances(null)).toEqual([]);
  });

  it("do porównania z rejestrem bierze dostępne środki w walucie budżetu, księgowe tylko w ostateczności", () => {
    const parsed = parseAccountBalances(raw);
    expect(pickLedgerComparableBalance(parsed)).toMatchObject({ type: "ITAV", amount: 1200 });
    expect(pickLedgerComparableBalance(parsed.filter((b) => b.type === "CLBD"))).toMatchObject({ type: "CLBD" });
    expect(pickLedgerComparableBalance(parsed, "EUR")).toMatchObject({ type: "ITAV", amount: 10 });
    expect(pickLedgerComparableBalance([{ type: "ZZZZ", amount: 5, currency: null, referenceDate: null }])).toMatchObject({
      amount: 5,
    });
    expect(pickLedgerComparableBalance([], "PLN")).toBeNull();
  });
});
