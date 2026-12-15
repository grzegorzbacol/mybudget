"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency, formatDateShort } from "@/lib/format";
import { toast } from "sonner";

type ScanTx = {
  id: string;
  date: string;
  amount: number;
  payee: string;
};

type TransferPairDto = {
  out: ScanTx;
  in: ScanTx;
  day_diff: number;
  /** `card_topup` — zasilenie kartą (np. Apple Pay Top-Up), obie strony nazwane; inaczej zbieżność kwoty. */
  kind?: "amount" | "card_topup";
  from_account: string | null;
  to_account: string | null;
};

function pairKey(pair: TransferPairDto): string {
  return `${pair.out.id}|${pair.in.id}`;
}

export function DetectTransfersButton({
  variant = "outline",
  size = "sm",
}: {
  variant?: "outline" | "default" | "ghost";
  size?: "sm" | "default";
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [pairs, setPairs] = useState<TransferPairDto[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const scan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const res = await fetch("/api/transactions/detect-transfers");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Nie udało się wyszukać transferów");
      const found: TransferPairDto[] = Array.isArray(data.pairs) ? data.pairs : [];
      if (found.length === 0) {
        toast.success("Nie znaleziono par wyglądających na przelewy własne");
        return;
      }
      setPairs(found);
      // Ten sam dzień i zasilenia kartą (obie strony nazwane) zaznaczone od razu;
      // przesunięte daty bez takiej pewności wymagają spojrzenia.
      setSelected(new Set(found.filter((p) => p.day_diff === 0 || p.kind === "card_topup").map(pairKey)));
      setOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się wyszukać transferów");
    } finally {
      setScanning(false);
    }
  };

  const toggle = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const applySelected = async () => {
    if (applying || selected.size === 0) return;
    setApplying(true);
    try {
      const chosen = pairs
        .filter((pair) => selected.has(pairKey(pair)))
        .map((pair) => ({ out_id: pair.out.id, in_id: pair.in.id }));
      const res = await fetch("/api/transactions/detect-transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apply: true, pairs: chosen }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Nie udało się zamienić na transfery");
      toast.success(`Zamieniono na transfery: ${Number(data.converted) || 0}`);
      if (Array.isArray(data.errors) && data.errors.length > 0) {
        toast.warning(`Pominięto ${data.errors.length} — ${String(data.errors[0]).slice(0, 160)}`, {
          duration: 15000,
        });
      }
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      setOpen(false);
      setPairs([]);
      setSelected(new Set());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się zamienić na transfery");
    } finally {
      setApplying(false);
    }
  };

  return (
    <>
      <Button type="button" variant={variant} size={size} disabled={scanning} onClick={scan}>
        <ArrowLeftRight className="mr-2 h-4 w-4" />
        {scanning ? "Szukanie…" : "Wykryj transfery"}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Prawdopodobne przelewy własne ({pairs.length})</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Ta sama kwota wyszła z jednego konta i weszła na drugie w ciągu paru dni — to
            wygląda na przelew między Twoimi kontami. Zaznaczone pary zostaną połączone w
            transfer: znikną z przychodów i wydatków, salda kont się nie zmienią.
          </p>
          <div className="space-y-2">
            {pairs.map((pair) => {
              const key = pairKey(pair);
              return (
                <label
                  key={key}
                  className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm"
                >
                  <Checkbox
                    checked={selected.has(key)}
                    onCheckedChange={() => toggle(key)}
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 font-medium">
                      <span>{formatCurrency(pair.in.amount)}</span>
                      <span className="text-muted-foreground">
                        {formatDateShort(pair.out.date)}
                        {pair.day_diff > 0 && ` → ${formatDateShort(pair.in.date)}`}
                      </span>
                      {pair.kind === "card_topup" && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
                          zasilenie kartą
                        </span>
                      )}
                    </div>
                    <div className="truncate">
                      {pair.from_account ?? "?"} → {pair.to_account ?? "?"}
                      <span className="text-muted-foreground">
                        {" "}
                        ({pair.out.payee} / {pair.in.payee})
                      </span>
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Anuluj
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={applying || selected.size === 0}
              onClick={applySelected}
            >
              {applying ? "Łączenie…" : `Połącz w transfery (${selected.size})`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
