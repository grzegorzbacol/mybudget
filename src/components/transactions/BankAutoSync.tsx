"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

const STALE_HOURS = 20;
/** Liczniki odpowiedzi, które oznaczają zmianę danych w rejestrze. */
const CHANGE_COUNTERS = [
  "imported",
  "reassigned",
  "flaggedCash",
  "pending",
  "confirmed",
  "reconciled",
  "fileDuplicates",
  "released",
  "transfersPaired",
] as const;

// Jedno wywołanie na załadowanie aplikacji (guard modułowy chroni też przed
// podwójnym mountem StrictMode) — serwer pomija, gdy last_sync_at jest świeży.
let fired = false;

/** Cicha synchronizacja banku (Enable Banking) przy wejściu na /transactions. */
export function BankAutoSync() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (fired) return;
    fired = true;
    let cancelled = false;

    fetch("/api/integrations/enablebanking/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ staleHours: STALE_HOURS }),
    })
      .then((res) =>
        res.ok
          ? (res.json() as Promise<
              Partial<Record<(typeof CHANGE_COUNTERS)[number], number>> & { balances?: unknown[] }
            >)
          : null
      )
      .then((data) => {
        if (cancelled) return;
        const changed = CHANGE_COUNTERS.some((key) => (data?.[key] ?? 0) > 0);
        if (changed) {
          queryClient.invalidateQueries();
        } else if (Array.isArray(data?.balances) && data.balances.length > 0) {
          // Nowe saldo z banku przy koncie — strona Konta pokazuje różnicę.
          queryClient.invalidateQueries({ queryKey: ["accounts"] });
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [queryClient]);

  return null;
}
