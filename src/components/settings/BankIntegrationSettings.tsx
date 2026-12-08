"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type BankAccount = { uid: string; iban: string | null; name: string | null; currency: string | null };

type BankStatus = {
  env_ready: boolean;
  connected: boolean;
  expired: boolean;
  valid_until: string | null;
  days_left: number | null;
  aspsp_name: string | null;
  accounts: BankAccount[];
  account_map: Record<string, string>;
  last_sync_at: string | null;
};

type AccountRow = { id: string; name: string; type: string };

const NONE = "__none__";

async function readJson(res: Response) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data?.error === "string" ? data.error : "Błąd serwera");
  }
  return data;
}

function formatDate(value: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("pl-PL", { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}

/** IBAN w grupach po 4 znaki — czytelny i rozróżnialny w całości. */
function formatIban(iban: string | null): string | null {
  if (!iban) return null;
  return iban.replace(/(.{4})/g, "$1 ").trim();
}

export function BankIntegrationSettings() {
  const queryClient = useQueryClient();
  const [map, setMap] = useState<Record<string, string>>({});
  const [mapTouched, setMapTouched] = useState(false);

  // Powrót z banku: /settings?bank=connected|error&bank_error=…
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const bank = params.get("bank");
    if (!bank) return;
    if (bank === "connected") {
      toast.success("Połączono z bankiem — przypisz konta i pobierz transakcje");
    } else {
      toast.error(`Łączenie z bankiem nie powiodło się${params.get("bank_error") ? `: ${params.get("bank_error")}` : ""}`, {
        duration: 15000,
      });
    }
    params.delete("bank");
    params.delete("bank_error");
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    queryClient.invalidateQueries({ queryKey: ["bank-integration"] });
  }, [queryClient]);

  const status = useQuery<BankStatus>({
    queryKey: ["bank-integration"],
    queryFn: async () => readJson(await fetch("/api/integrations/enablebanking")),
  });

  const accounts = useQuery<AccountRow[]>({
    queryKey: ["accounts", "bank-picker"],
    queryFn: async () => readJson(await fetch("/api/accounts")),
  });

  // Mapowanie z serwera jako stan początkowy (dopóki użytkownik nic nie zmienił).
  useEffect(() => {
    if (!mapTouched && status.data) setMap(status.data.account_map);
  }, [status.data, mapTouched]);

  const connect = useMutation({
    mutationFn: async () =>
      readJson(await fetch("/api/integrations/enablebanking/connect", { method: "POST" })) as Promise<{
        url: string;
      }>,
    onSuccess: (data) => {
      window.location.href = data.url;
    },
    onError: (err) => toast.error(err.message),
  });

  const saveMap = useMutation({
    mutationFn: async () =>
      readJson(
        await fetch("/api/integrations/enablebanking", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ account_map: map }),
        })
      ),
    onSuccess: () => {
      setMapTouched(false);
      toast.success("Zapisano przypisanie kont");
      queryClient.invalidateQueries({ queryKey: ["bank-integration"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const sync = useMutation({
    mutationFn: async () =>
      readJson(await fetch("/api/integrations/enablebanking/sync", { method: "POST" })),
    onSuccess: (data: { imported: number; skipped: number; errors: string[] }) => {
      if (data.imported > 0) {
        toast.success(`Zaimportowano ${data.imported} transakcji z banku`);
      } else {
        toast.info("Brak nowych transakcji w banku");
      }
      if (data.errors?.length) {
        const detail = data.errors[0] ? ` — ${data.errors[0].slice(0, 160)}` : "";
        toast.warning(`Część transakcji pominięto (${data.errors.length})${detail}`, { duration: 15000 });
      }
      queryClient.invalidateQueries({ queryKey: ["bank-integration"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const remove = useMutation({
    mutationFn: async () => readJson(await fetch("/api/integrations/enablebanking", { method: "DELETE" })),
    onSuccess: () => {
      setMap({});
      setMapTouched(false);
      toast.success("Rozłączono bank");
      queryClient.invalidateQueries({ queryKey: ["bank-integration"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const data = status.data;
  const lastSync = formatDate(data?.last_sync_at ?? null);
  const validUntil = formatDate(data?.valid_until ?? null);
  const daysLeft = data?.days_left ?? null;
  const expiryWarning = data?.expired
    ? "Zgoda PSD2 wygasła — połącz bank ponownie."
    : daysLeft !== null && daysLeft <= 14
      ? `Zgoda PSD2 wygasa za ${daysLeft} dni — odnów połączenie.`
      : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Bank — automatyczny import transakcji (PSD2)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Codzienne pobieranie transakcji z mBanku przez Enable Banking (licencjonowany dostawca AIS).
          Zgodę nadajesz w banku; bank wymaga jej odnowienia mniej więcej co 180 dni.
        </p>

        {!data?.env_ready && !status.isLoading ? (
          <p className="rounded-md bg-muted p-3 text-muted-foreground">
            Serwer nie ma konfiguracji Enable Banking. Ustaw zmienne{" "}
            <code className="rounded bg-background px-1">ENABLE_BANKING_APP_ID</code> i{" "}
            <code className="rounded bg-background px-1">ENABLE_BANKING_PRIVATE_KEY</code> (instrukcja w
            docs/ENABLE_BANKING.md), a potem wróć tutaj.
          </p>
        ) : null}

        {data?.connected ? (
          <div className="space-y-3">
            <p>
              <span className="font-medium text-success">Połączono z {data.aspsp_name ?? "bankiem"}.</span>{" "}
              {validUntil ? `Zgoda ważna do ${validUntil}.` : ""}{" "}
              {lastSync ? `Ostatnia synchronizacja: ${lastSync}.` : "Jeszcze nie synchronizowano."}
            </p>
            {expiryWarning ? <p className="font-medium text-destructive">{expiryWarning}</p> : null}

            <div className="space-y-2">
              <Label>Przypisz konta bankowe do kont MyBudget</Label>
              {data.accounts.length === 0 ? (
                <p className="text-muted-foreground">Bank nie zwrócił żadnych kont.</p>
              ) : (
                data.accounts.map((bankAccount) => (
                  <div
                    key={bankAccount.uid}
                    className="flex flex-col gap-1 rounded-md border p-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium">
                        {[bankAccount.name ?? "Konto", bankAccount.currency].filter(Boolean).join(" · ")}
                      </span>
                      {bankAccount.iban ? (
                        <span className="block font-mono text-xs text-muted-foreground">
                          {formatIban(bankAccount.iban)}
                        </span>
                      ) : null}
                    </span>
                    <Select
                      value={map[bankAccount.uid] ?? NONE}
                      onValueChange={(value) => {
                        setMapTouched(true);
                        setMap((prev) => {
                          const next = { ...prev };
                          if (value === NONE) delete next[bankAccount.uid];
                          else next[bankAccount.uid] = value;
                          return next;
                        });
                      }}
                    >
                      <SelectTrigger className="w-56">
                        <SelectValue placeholder="Nie importuj" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>Nie importuj</SelectItem>
                        {(accounts.data ?? []).map((account) => (
                          <SelectItem key={account.id} value={account.id}>
                            {account.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))
              )}
              <Button
                variant="outline"
                onClick={() => saveMap.mutate()}
                disabled={saveMap.isPending || data.accounts.length === 0}
              >
                {saveMap.isPending ? "Zapisywanie…" : "Zapisz przypisanie"}
              </Button>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button onClick={() => sync.mutate()} disabled={sync.isPending}>
                <RefreshCw className={`mr-2 h-4 w-4 ${sync.isPending ? "animate-spin" : ""}`} />
                {sync.isPending ? "Pobieranie transakcji…" : "Pobierz transakcje teraz"}
              </Button>
              <Button onClick={() => connect.mutate()} variant="outline" disabled={connect.isPending}>
                <Landmark className="mr-2 h-4 w-4" />
                {connect.isPending ? "Przekierowanie…" : "Odnów zgodę"}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  if (window.confirm("Rozłączyć bank? Zaimportowane transakcje zostaną.")) {
                    remove.mutate();
                  }
                }}
                disabled={remove.isPending}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Rozłącz
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Przy włączonej pętli synchronizacji na serwerze transakcje dociągają się same raz na dobę.
              Duplikaty z importu CSV/ręcznych wpisów wyłapie „Sprawdź duplikaty” poniżej.
            </p>
          </div>
        ) : (
          <Button onClick={() => connect.mutate()} disabled={connect.isPending || !data?.env_ready}>
            <Landmark className="mr-2 h-4 w-4" />
            {connect.isPending ? "Przekierowanie do banku…" : "Połącz z mBankiem"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
