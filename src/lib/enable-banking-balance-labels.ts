/**
 * Opisy kodów salda ISO 20022 zwracanych przez Enable Banking. Osobny moduł,
 * bo importuje go strona Konta (klient) — enable-banking.ts ciągnie node:crypto.
 */
export const BALANCE_TYPE_LABELS: Record<string, string> = {
  ITAV: "dostępne środki",
  CLAV: "dostępne środki",
  XPCD: "saldo oczekiwane",
  ITBD: "saldo księgowe",
  CLBD: "saldo księgowe",
  OPBD: "saldo otwarcia",
  PRCD: "saldo z poprzedniego dnia",
  FWAV: "dostępne (przyszłe)",
  OTHR: "saldo",
};
