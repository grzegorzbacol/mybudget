import { isTransferTx } from "./budget";

/**
 * Przelewy na własne subkonta, których bank nie pokazuje jako osobnego rachunku
 * w wyciągu: mechanizm podzielonej płatności (rachunek VAT) i „Cele” mBanku
 * (skarbonki). Z wyciągu głównego konta wychodzi jeden wiersz −X (albo wraca +X),
 * który bez obsługi liczy się jako wydatek / przychód. To nie jest wydatek:
 * pieniądze zostają w rodzinie, tylko na innym koncie.
 */
export type SubaccountTransferKind = "vat" | "savings_goal";

/**
 * Techniczny przelew banku między kontem głównym a rachunkiem VAT:
 * „PRZELEW VAT WYCHODZĄCY TECHN.” / „PRZELEW VAT PRZYCHODZĄCY TECHN.”.
 * Sam komunikat podzielonej płatności (/VAT/…/IDC/…/INV/…) to za mało — niesie go
 * też zapłata od klienta (+brutto, prawdziwy przychód) i do dostawcy (−brutto, wydatek).
 */
const VAT_RE = /\bPRZELEW\s+VAT\b/i;
/** mBank Cele: „CEL · PRZELEW NA TWOJE CELE”, „CEL SKARBONKA · WYPŁATA Z CELU”. */
const SAVINGS_GOAL_RE = /\bPRZELEW NA (TWOJE )?CELE?\b|\bWYP[ŁL]ATA Z CELU\b|\bWP[ŁL]ATA NA CEL\b|\bCEL SKARBONKA\b/i;

export const VAT_SUBACCOUNT_NAME = "Subkonto VAT";
/** Istniejące konto VAT rodziny: „Subkonto VAT”, „FIRMA VAT”, „Rachunek VAT”… — zanim powstanie nowe. */
const VAT_ACCOUNT_NAME_RE = /\bVAT\b/i;

export const SUBACCOUNT_TRANSFER_LABEL: Record<SubaccountTransferKind, string> = {
  vat: "Przelew VAT na subkonto",
  savings_goal: "Przelew na oszczędności",
};

export function detectSubaccountTransfer(tx: {
  payee?: string | null;
  memo?: string | null;
}): SubaccountTransferKind | null {
  const haystack = `${tx.payee ?? ""} ${tx.memo ?? ""}`;
  if (VAT_RE.test(haystack)) return "vat";
  if (SAVINGS_GOAL_RE.test(haystack)) return "savings_goal";
  return null;
}

/**
 * Wiersz, który wygląda na przelew na własne subkonto, a w rejestrze wciąż jest
 * wydatkiem albo przychodem — czeka, aż użytkownik wskaże konto docelowe
 * (czerwone podświetlenie w rejestrze).
 */
export function needsSubaccountTarget(tx: {
  payee?: string | null;
  memo?: string | null;
  transfer_id?: string | null;
  transfer_account_id?: string | null;
}): SubaccountTransferKind | null {
  if (isTransferTx(tx)) return null;
  return detectSubaccountTransfer(tx);
}

export function isVatSubaccountName(name: string | null | undefined): boolean {
  return VAT_ACCOUNT_NAME_RE.test(String(name ?? "").trim());
}

