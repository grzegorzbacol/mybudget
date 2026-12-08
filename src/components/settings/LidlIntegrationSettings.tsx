"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type LidlStatus = {
  configured: boolean;
  account_id: string | null;
  country: string | null;
  last_sync_at: string | null;
};

type AccountRow = { id: string; name: string; type: string };

async function readJson(res: Response) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data?.error === "string" ? data.error : "Błąd serwera");
  }
  return data;
}

export function LidlIntegrationSettings() {
  const queryClient = useQueryClient();
  const [token, setToken] = useState("");
  const [accountId, setAccountId] = useState("");

  const status = useQuery<LidlStatus>({
    queryKey: ["lidl-integration"],
    queryFn: async () => readJson(await fetch("/api/integrations/lidl")),
  });

  const accounts = useQuery<AccountRow[]>({
    queryKey: ["accounts", "lidl-picker"],
    queryFn: async () => readJson(await fetch("/api/accounts")),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!token.trim()) throw new Error("Wklej refresh token z Lidl Plus");
      if (!accountId) throw new Error("Wybierz konto, którym płacisz w Lidlu");
      return readJson(
        await fetch("/api/integrations/lidl", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refresh_token: token.trim(), account_id: accountId }),
        })
      );
    },
    onSuccess: () => {
      setToken("");
      toast.success("Zapisano integrację Lidl Plus");
      queryClient.invalidateQueries({ queryKey: ["lidl-integration"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const sync = useMutation({
    mutationFn: async () => readJson(await fetch("/api/integrations/lidl/sync", { method: "POST" })),
    onSuccess: (data: { imported: number; skipped: number; replaced?: number; errors: string[] }) => {
      if (data.imported > 0) {
        toast.success(`Zaimportowano ${data.imported} paragonów z Lidl Plus`);
      } else {
        toast.info("Brak nowych paragonów w Lidl Plus");
      }
      if (data.replaced) {
        toast.info(`Paragony zastąpiły ${data.replaced} bankowych kopii tych samych płatności`);
      }
      if (data.errors?.length) {
        const detail = data.errors[0] ? ` — ${data.errors[0].slice(0, 160)}` : "";
        toast.warning(`Część paragonów pominięto (${data.errors.length})${detail}`, { duration: 15000 });
      }
      queryClient.invalidateQueries({ queryKey: ["lidl-integration"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const recategorize = useMutation({
    mutationFn: async () =>
      readJson(
        await fetch("/api/integrations/lidl/sync", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ recategorize: true }),
        })
      ),
    onSuccess: (data: { updated: number; skipped: number; errors: string[] }) => {
      if (data.updated > 0) {
        toast.success(`Rozdzielono ${data.updated} paragonów po kopertach`);
      } else {
        toast.info("Wszystkie zaimportowane paragony są już rozdzielone");
      }
      if (data.errors?.length) {
        const detail = data.errors[0] ? ` — ${data.errors[0].slice(0, 160)}` : "";
        toast.warning(`Nie udało się rozdzielić ${data.errors.length}${detail}`, { duration: 15000 });
      }
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const remove = useMutation({
    mutationFn: async () => readJson(await fetch("/api/integrations/lidl", { method: "DELETE" })),
    onSuccess: () => {
      toast.success("Usunięto integrację Lidl Plus");
      queryClient.invalidateQueries({ queryKey: ["lidl-integration"] });
    },
    onError: (err) => toast.error(err.message),
  });

  const configured = status.data?.configured ?? false;
  const lastSync = status.data?.last_sync_at
    ? new Intl.DateTimeFormat("pl-PL", { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(status.data.last_sync_at)
      )
    : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Lidl Plus — e-paragony (eksperymentalne)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Automatyczny import e-paragonów z konta Lidl Plus: każdy paragon trafia jako jeden wydatek z listą
          zakupów w notatce. To nieoficjalne API aplikacji Lidl Plus — może przestać działać po zmianach u Lidla.
        </p>

        {configured ? (
          <div className="space-y-2">
            <p>
              <span className="font-medium text-success">Połączono z Lidl Plus.</span>{" "}
              {lastSync ? `Ostatnia synchronizacja: ${lastSync}.` : "Jeszcze nie synchronizowano."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => sync.mutate()} disabled={sync.isPending}>
                <RefreshCw className={`mr-2 h-4 w-4 ${sync.isPending ? "animate-spin" : ""}`} />
                {sync.isPending ? "Pobieranie paragonów…" : "Pobierz nowe paragony"}
              </Button>
              <Button
                variant="outline"
                onClick={() => recategorize.mutate()}
                disabled={recategorize.isPending}
              >
                {recategorize.isPending ? "Rozdzielanie…" : "Rozdziel stare paragony"}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  if (window.confirm("Usunąć integrację Lidl Plus? Zaimportowane transakcje zostaną.")) {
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
              Token odświeża się przy każdej synchronizacji. Jeśli import przestanie działać, wygeneruj nowy
              token i zapisz go poniżej jeszcze raz.
            </p>
          </div>
        ) : (
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>
              Na komputerze zainstaluj narzędzie:{" "}
              <code className="rounded bg-muted px-1">pip install &quot;lidl-plus[auth]&quot;</code>
            </li>
            <li>
              Uruchom <code className="rounded bg-muted px-1">lidl-plus auth</code> i zaloguj się danymi Lidl Plus.
            </li>
            <li>Skopiuj wyświetlony refresh token i wklej go poniżej.</li>
          </ol>
        )}

        <div className="space-y-2">
          <div>
            <Label htmlFor="lidl-token">Refresh token Lidl Plus</Label>
            <Input
              id="lidl-token"
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder={configured ? "Wklej nowy token, aby podmienić" : "Wklej token z lidl-plus auth"}
              autoComplete="off"
            />
          </div>
          <div>
            <Label htmlFor="lidl-account">Konto, którym płacisz w Lidlu</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger id="lidl-account">
                <SelectValue placeholder="Wybierz konto" />
              </SelectTrigger>
              <SelectContent>
                {(accounts.data ?? []).map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {account.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? "Zapisywanie…" : configured ? "Zapisz nowy token" : "Połącz z Lidl Plus"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
