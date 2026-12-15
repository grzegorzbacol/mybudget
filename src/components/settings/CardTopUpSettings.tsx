"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFamily } from "@/hooks/use-family";
import { formatCardTopUpCount } from "@/lib/card-endings";

type AccountRow = { id: string; name: string; type: string };

const AUTO = "__auto__";

/**
 * Domyślne konto zasileń kartą: wpływ „Apple Pay Top-Up by *7118” na Revolucie
 * to zawsze przelew z innego własnego konta. Konto ustala kolejno sparowane
 * obciążenie karty, mapa końcówek kart (Konta → Edytuj), a na końcu to ustawienie.
 */
export function CardTopUpSettings() {
  const { data: familyData } = useFamily();
  const queryClient = useQueryClient();
  const saved = familyData?.family.card_topup_account_id ?? AUTO;
  const [value, setValue] = useState(saved);
  // Wartość z serwera (po wczytaniu, zapisie) nadpisuje pole — jak w StartDateSettings.
  const [seenSaved, setSeenSaved] = useState(saved);
  if (saved !== seenSaved) {
    setSeenSaved(saved);
    setValue(saved);
  }

  const accounts = useQuery<AccountRow[]>({
    queryKey: ["accounts", "card-topup-picker"],
    queryFn: async () => {
      const res = await fetch("/api/accounts");
      const data = await res.json().catch(() => []);
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Błąd serwera");
      return data as AccountRow[];
    },
  });

  const save = useMutation({
    mutationFn: async (accountId: string | null) => {
      const res = await fetch("/api/family", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ card_topup_account_id: accountId }),
      });
      const data = (await res.json()) as { error?: unknown; cardTopUps?: number; transfersPaired?: number };
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Błąd");
      return data;
    },
    onSuccess: (data, accountId) => {
      queryClient.invalidateQueries({ queryKey: ["family"] });
      toast.success(accountId ? "Zapisano domyślne konto zasileń kartą" : "Konto zasileń ustalane automatycznie");
      if (data.cardTopUps) {
        toast.success(`Sparowano ${formatCardTopUpCount(data.cardTopUps)} jako transfery`);
        queryClient.invalidateQueries({ queryKey: ["transactions"] });
        queryClient.invalidateQueries({ queryKey: ["budget"] });
        queryClient.invalidateQueries({ queryKey: ["accounts"] });
      }
    },
    onError: (err) => toast.error(err.message),
  });

  const dirty = value !== saved;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Zasilenia kartą (Apple Pay Top-Up)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p>
          Wpływ „…Top-Up by *1234” (np. Apple Pay na Revolucie) to zawsze przelew z innego własnego konta,
          nie przychód. Konto źródłowe ustala kolejno: zaksięgowane obciążenie karty, końcówka karty wpisana
          przy koncie (Konta → Edytuj) i dopiero to ustawienie. „Automatycznie” to jedyne inne konto bankowe
          albo to, z którego dotąd najczęściej zasilano.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <Label>Domyślne konto źródłowe</Label>
            <Select value={value} onValueChange={setValue}>
              <SelectTrigger className="mt-1 w-56" aria-label="Domyślne konto zasileń kartą">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTO}>Automatycznie</SelectItem>
                {(accounts.data ?? []).map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {account.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button onClick={() => save.mutate(value === AUTO ? null : value)} disabled={!dirty || save.isPending}>
            {save.isPending ? "Zapisuję..." : "Zapisz"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
