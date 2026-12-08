"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

const STALE_HOURS = 20;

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
          ? (res.json() as Promise<{ imported?: number; reassigned?: number; flaggedCash?: number }>)
          : null
      )
      .then((data) => {
        const changed =
          (typeof data?.imported === "number" && data.imported > 0) ||
          (typeof data?.reassigned === "number" && data.reassigned > 0) ||
          (typeof data?.flaggedCash === "number" && data.flaggedCash > 0);
        if (!cancelled && changed) {
          queryClient.invalidateQueries();
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [queryClient]);

  return null;
}
