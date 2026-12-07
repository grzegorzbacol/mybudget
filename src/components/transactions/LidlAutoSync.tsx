"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

const STALE_HOURS = 12;

// Jedno wywołanie na załadowanie aplikacji (guard modułowy chroni też przed
// podwójnym mountem StrictMode) — serwer i tak pomija, gdy last_sync_at jest świeży.
let fired = false;

/** Cicha synchronizacja Lidl Plus przy wejściu na /transactions (fire-and-forget). */
export function LidlAutoSync() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (fired) return;
    fired = true;
    let cancelled = false;

    fetch("/api/integrations/lidl/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ staleHours: STALE_HOURS }),
    })
      .then((res) => (res.ok ? (res.json() as Promise<{ imported?: number }>) : null))
      .then((data) => {
        if (!cancelled && data && typeof data.imported === "number" && data.imported > 0) {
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
