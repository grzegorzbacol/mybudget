"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, Plus, RefreshCw, Trash2 } from "lucide-react";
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
import { formatCurrency } from "@/lib/format";

type BankAccount = { uid: string; iban: string | null; name: string | null; currency: string | null };

type BankConnection = {
  id: string;
  aspsp_name: string | null;
  aspsp_country: string | null;
  connected: boolean;
  expired: boolean;
  valid_until: string | null;
  days_left: number | null;
  accounts: BankAccount[];
  account_map: Record<string, string>;
};

type BankStatus = {
  env_ready: boolean;
  connections: BankConnection[];
  last_sync_at: string | null;
};

type AccountRow = { id: string; name: string; type: string };

type Aspsp = { name: string; country: string };

const NONE = "__none__";

/** Kraje obsługiwane przez Enable Banking (EOG + UK). */
const COUNTRIES: Array<{ code: string; label: string }> = [
  { code: "PL", label: "Polska" },
  { code: "LT", label: "Litwa" },
  { code: "DE", label: "Niemcy" },
  { code: "GB", label: "Wielka Brytania" },
  { code: "IE", label: "Irlandia" },
  { code: "CZ", label: "Czechy" },
  { code: "SK", label: "Słowacja" },
  { code: "NL", label: "Holandia" },
  { code: "FR", label: "Francja" },
  { code: "ES", label: "Hiszpania" },
  { code: "IT", label: "Włochy" },
  { code: "AT", label: "Austria" },
  { code: "BE", label: "Belgia" },
  { code: "SE", label: "Szwecja" },
  { code: "NO", label: "Norwegia" },
  { code: "DK", label: "Dania" },
  { code: "FI", label: "Finlandia" },
  { code: "EE", label: "Estonia" },
  { code: "LV", label: "Łotwa" },
  { code: "PT", label: "Portugalia" },
  { code: "GR", label: "Grecja" },
  { code: "HU", label: "Węgry" },
  { code: "RO", label: "Rumunia" },
  { code: "BG", label: "Bułgaria" },
  { code: "HR", label: "Chorwacja" },
  { code: "SI", label: "Słowenia" },
  { code: "LU", label: "Luksemburg" },
  { code: "MT", label: "Malta" },
  { code: "CY", label: "Cypr" },
  { code: "IS", label: "Islandia" },
  { code: "LI", label: "Liechtenstein" },
];

/** Budżet prowadzony jest w PLN — kont w innych walutach nie importujemy. */
function isMappable(account: BankAccount): boolean {
  return !account.currency || account.currency.toUpperCase() === "PLN";
}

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
  // Mapowania edytowane per połączenie; serwerowe wartości są stanem początkowym.
  const [maps, setMaps] = useState<Record<string, Record<string, string>>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [country, setCountry] = useState("PL");
  const [newBank, setNewBank] = useState<string>("");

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

  const aspsps = useQuery<{ aspsps: Aspsp[] }>({
    queryKey: ["bank-aspsps", country],
    queryFn: async () =>
      readJson(await fetch(`/api/integrations/enablebanking/connect?country=${encodeURIComponent(country)}`)),
    enabled: Boolean(status.data?.env_ready),
    staleTime: 10 * 60 * 1000,
  });

  // Mapowanie z serwera jako stan początkowy (dopóki użytkownik nic nie zmienił).
  useEffect(() => {
    if (!status.data) return;
    setMaps((prev) => {
      const next = { ...prev };
      for (const connection of status.data.connections) {
        if (!touched[connection.id]) next[connection.id] = connection.account_map;
      }
      return next;
    });
  }, [status.data, touched]);

  const connect = useMutation({
    mutationFn: async (body: { aspsp_name?: string; aspsp_country?: string; connection_id?: string }) =>
      readJson(
        await fetch("/api/integrations/enablebanking/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      ) as Promise<{ url: string }>,
    onSuccess: (data) => {
      window.location.href = data.url;
    },
    onError: (err) => toast.error(err.message),
  });

  const saveMap = useMutation({
    mutationFn: async (connectionId: string) =>
      readJson(
        await fetch("/api/integrations/enablebanking", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ connection_id: connectionId, account_map: maps[connectionId] ?? {} }),
        })
      ),
    onSuccess: (_data, connectionId) => {
      setTouched((prev) => ({ ...prev, [connectionId]: false }));
      toast.success("Zapisano przypisanie kont");
      queryClient.invalidateQueries({ queryKey: ["bank-integration"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const sync = useMutation({
    mutationFn: async () =>
      readJson(await fetch("/api/integrations/enablebanking/sync", { method: "POST" })),
    onSuccess: (data: {
      imported: number;
      skipped: number;
      duplicates?: number;
      pending?: number;
      confirmed?: number;
      reconciled?: number;
      fileDuplicates?: number;
      released?: number;
      transfersPaired?: number;
      balanceMismatches?: number;
      balances?: Array<{ accountName: string | null; diff: number }>;
      errors: string[];
    }) => {
      if (data.imported > 0) {
        toast.success(`Zaimportowano ${data.imported} transakcji z banku`);
      } else if (
        !data.pending &&
        !data.confirmed &&
        !data.reconciled &&
        !data.fileDuplicates &&
        !data.released &&
        !data.transfersPaired
      ) {
        toast.info("Brak nowych transakcji w banku");
      }
      if (data.pending) {
        toast.info(`Dodano blokady czekające na zaksięgowanie: ${data.pending}`);
      }
      if (data.confirmed) {
        toast.success(`Bank zaksięgował wcześniejsze blokady: ${data.confirmed}`);
      }
      if (data.reconciled) {
        toast.success(`Bank potwierdził ręczne wpisy czekające na rozliczenie: ${data.reconciled}`);
      }
      if (data.fileDuplicates) {
        toast.success(`Bank potwierdził wiersze z importu CSV/OFX zamiast dodać kopie: ${data.fileDuplicates}`);
      }
      if (data.released) {
        toast.info(`Usunięto blokady zwolnione przez bank: ${data.released}`);
      }
      if (data.transfersPaired) {
        toast.success(`Sparowano przelewy między własnymi kontami: ${data.transfersPaired}`);
      }
      if (data.duplicates) {
        toast.info(`Pominięto ${data.duplicates} płatności, które są już w budżecie jako paragony (np. Lidl)`);
      }
      if (data.balanceMismatches) {
        const first = (data.balances ?? []).find((check) => Math.abs(check.diff) >= 0.01);
        const detail = first
          ? ` — ${first.accountName ?? "konto"}: ${first.diff > 0 ? "brakuje" : "za dużo"} ${formatCurrency(Math.abs(first.diff))}`
          : "";
        toast.warning(
          `Saldo w aplikacji różni się od banku na ${data.balanceMismatches} ${
            data.balanceMismatches === 1 ? "koncie" : "kontach"
          }${detail}. Uzgodnij w Kontach.`,
          { duration: 15000 }
        );
      } else if (data.balances?.length) {
        toast.success("Salda kont zgadzają się z bankiem");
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

  // Część banków (np. Revolut) nie oddaje kont przy łączeniu — dociągnięcie z sesji.
  const refreshAccounts = useMutation({
    mutationFn: async (connectionId: string) =>
      readJson(
        await fetch("/api/integrations/enablebanking", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ connection_id: connectionId, refresh_accounts: true }),
        })
      ) as Promise<{ accounts: number }>,
    onSuccess: (data) => {
      if (data.accounts > 0) {
        toast.success(`Pobrano ${data.accounts} kont z banku — przypisz je do kont MyBudget`);
      } else {
        toast.info(
          "Bank nadal nie zwraca kont. Aplikacja Enable Banking w trybie restricted widzi tylko konta " +
            "podlinkowane do niej w Control Panelu — podlinkuj tam konta tego banku, a potem odnów zgodę.",
          { duration: 15000 }
        );
      }
      queryClient.invalidateQueries({ queryKey: ["bank-integration"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const remove = useMutation({
    mutationFn: async (connectionId: string) =>
      readJson(
        await fetch(`/api/integrations/enablebanking?connection_id=${encodeURIComponent(connectionId)}`, {
          method: "DELETE",
        })
      ),
    onSuccess: (_data, connectionId) => {
      setMaps((prev) => {
        const next = { ...prev };
        delete next[connectionId];
        return next;
      });
      setTouched((prev) => ({ ...prev, [connectionId]: false }));
      toast.success("Rozłączono bank");
      queryClient.invalidateQueries({ queryKey: ["bank-integration"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const data = status.data;
  const connections = data?.connections ?? [];
  const anyConnected = connections.some((connection) => connection.connected);
  const lastSync = formatDate(data?.last_sync_at ?? null);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Bank — automatyczny import transakcji (PSD2)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-muted-foreground">
          Codzienne pobieranie transakcji z banków (np. mBank, Revolut) przez Enable Banking
          (licencjonowany dostawca AIS). Zgodę nadajesz w banku; bank wymaga jej odnowienia mniej
          więcej co 180 dni. Budżet prowadzony jest w PLN — konta w innych walutach są pomijane.
        </p>

        {!data?.env_ready && !status.isLoading ? (
          <p className="rounded-md bg-muted p-3 text-muted-foreground">
            Serwer nie ma konfiguracji Enable Banking. Ustaw zmienne{" "}
            <code className="rounded bg-background px-1">ENABLE_BANKING_APP_ID</code> i{" "}
            <code className="rounded bg-background px-1">ENABLE_BANKING_PRIVATE_KEY</code> (instrukcja w
            docs/ENABLE_BANKING.md), a potem wróć tutaj.
          </p>
        ) : null}

        {connections.map((connection) => {
          const validUntil = formatDate(connection.valid_until);
          const daysLeft = connection.days_left;
          const expiryWarning = connection.expired
            ? "Zgoda PSD2 wygasła — połącz bank ponownie."
            : daysLeft !== null && daysLeft <= 14
              ? `Zgoda PSD2 wygasa za ${daysLeft} dni — odnów połączenie.`
              : null;
          const map = maps[connection.id] ?? {};
          return (
            <div key={connection.id} className="space-y-3 rounded-lg border p-3">
              <p>
                <span className="font-medium text-success">
                  {connection.aspsp_name ?? "Bank"}
                  {connection.aspsp_country && connection.aspsp_country !== "PL"
                    ? ` (${connection.aspsp_country})`
                    : ""}
                </span>{" "}
                {validUntil ? `Zgoda ważna do ${validUntil}.` : ""}
              </p>
              {expiryWarning ? <p className="font-medium text-destructive">{expiryWarning}</p> : null}

              <div className="space-y-2">
                <Label>Przypisz konta bankowe do kont MyBudget</Label>
                {connection.accounts.length === 0 ? (
                  <div className="space-y-2">
                    <p className="text-muted-foreground">
                      Bank nie zwrócił jeszcze listy kont — pobierz ją z istniejącej sesji. Jeśli lista
                      pozostaje pusta, podlinkuj konta tego banku do aplikacji w Control Panelu Enable
                      Banking (tryb restricted widzi tylko podlinkowane konta), a potem odnów zgodę.
                    </p>
                    <Button
                      variant="outline"
                      onClick={() => refreshAccounts.mutate(connection.id)}
                      disabled={refreshAccounts.isPending}
                    >
                      <RefreshCw className={`mr-2 h-4 w-4 ${refreshAccounts.isPending ? "animate-spin" : ""}`} />
                      {refreshAccounts.isPending ? "Pobieranie kont…" : "Pobierz konta ponownie"}
                    </Button>
                  </div>
                ) : (
                  connection.accounts.map((bankAccount) => (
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
                      {isMappable(bankAccount) ? (
                        <Select
                          value={map[bankAccount.uid] ?? NONE}
                          onValueChange={(value) => {
                            setTouched((prev) => ({ ...prev, [connection.id]: true }));
                            setMaps((prev) => {
                              const nextMap = { ...(prev[connection.id] ?? {}) };
                              if (value === NONE) delete nextMap[bankAccount.uid];
                              else nextMap[bankAccount.uid] = value;
                              return { ...prev, [connection.id]: nextMap };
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
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          Waluta {bankAccount.currency} — nieobsługiwana (budżet w PLN)
                        </span>
                      )}
                    </div>
                  ))
                )}
                <Button
                  variant="outline"
                  onClick={() => saveMap.mutate(connection.id)}
                  disabled={saveMap.isPending || connection.accounts.length === 0}
                >
                  {saveMap.isPending ? "Zapisywanie…" : "Zapisz przypisanie"}
                </Button>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => connect.mutate({ connection_id: connection.id })}
                  variant="outline"
                  disabled={connect.isPending}
                >
                  <Landmark className="mr-2 h-4 w-4" />
                  {connect.isPending ? "Przekierowanie…" : "Odnów zgodę"}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    if (window.confirm(`Rozłączyć ${connection.aspsp_name ?? "bank"}? Zaimportowane transakcje zostaną.`)) {
                      remove.mutate(connection.id);
                    }
                  }}
                  disabled={remove.isPending}
                >
                  <Trash2 className="mr-2 h-4 w-4" />
                  Rozłącz
                </Button>
              </div>
            </div>
          );
        })}

        {anyConnected ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => sync.mutate()} disabled={sync.isPending}>
                <RefreshCw className={`mr-2 h-4 w-4 ${sync.isPending ? "animate-spin" : ""}`} />
                {sync.isPending ? "Pobieranie transakcji…" : "Pobierz transakcje teraz"}
              </Button>
              {lastSync ? (
                <span className="text-xs text-muted-foreground">Ostatnia synchronizacja: {lastSync}</span>
              ) : (
                <span className="text-xs text-muted-foreground">Jeszcze nie synchronizowano.</span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Przy włączonej pętli synchronizacji na serwerze transakcje dociągają się same raz na dobę.
              Duplikaty z importu CSV/ręcznych wpisów wyłapie „Sprawdź duplikaty” poniżej.
            </p>
          </div>
        ) : null}

        {data?.env_ready ? (
          <div className="space-y-2 rounded-lg border border-dashed p-3">
            <Label>{connections.length > 0 ? "Dodaj kolejny bank" : "Połącz bank"}</Label>
            <div className="flex flex-wrap gap-2">
              <Select
                value={country}
                onValueChange={(value) => {
                  setCountry(value);
                  setNewBank("");
                }}
              >
                <SelectTrigger className="w-44">
                  <SelectValue placeholder="Kraj" />
                </SelectTrigger>
                <SelectContent>
                  {COUNTRIES.map((row) => (
                    <SelectItem key={row.code} value={row.code}>
                      {row.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={newBank || undefined} onValueChange={setNewBank}>
                <SelectTrigger className="w-56">
                  <SelectValue placeholder={aspsps.isLoading ? "Wczytywanie banków…" : "Wybierz bank"} />
                </SelectTrigger>
                <SelectContent>
                  {(aspsps.data?.aspsps ?? []).map((aspsp) => (
                    <SelectItem key={aspsp.name} value={aspsp.name}>
                      {aspsp.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                onClick={() => connect.mutate({ aspsp_name: newBank, aspsp_country: country })}
                disabled={connect.isPending || !newBank}
              >
                <Plus className="mr-2 h-4 w-4" />
                {connect.isPending ? "Przekierowanie do banku…" : "Połącz"}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              mBank i Revolut znajdziesz na liście dla Polski. Autoryzacja odbywa się na stronie banku
              (w Revolut — w aplikacji mobilnej).
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
