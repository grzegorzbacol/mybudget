"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency, formatDateShort } from "@/lib/format";
import { toast } from "sonner";

type DuplicateTx = {
  id: string;
  date: string;
  amount: number;
  payee: string;
};

type DuplicatePairDto = {
  keep: DuplicateTx;
  drop: DuplicateTx;
  exact_date: boolean;
  account_name: string | null;
  keep_is_receipt: boolean;
};

export function ImportDuplicatesButton({
  variant = "outline",
  size = "sm",
}: {
  variant?: "outline" | "default" | "ghost";
  size?: "sm" | "default";
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pairs, setPairs] = useState<DuplicatePairDto[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const scan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const res = await fetch("/api/transactions/duplicates");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Nie udało się sprawdzić duplikatów");
      const found: DuplicatePairDto[] = Array.isArray(data.pairs) ? data.pairs : [];
      if (found.length === 0) {
        toast.success("Nie znaleziono duplikatów wśród zaimportowanych transakcji");
        return;
      }
      setPairs(found);
      // Identyczna data zaznaczona od razu; różnica 1 dnia wymaga spojrzenia użytkownika.
      setSelected(new Set(found.filter((p) => p.exact_date).map((p) => p.drop.id)));
      setOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się sprawdzić duplikatów");
    } finally {
      setScanning(false);
    }
  };

  const toggle = (dropId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(dropId)) next.delete(dropId);
      else next.add(dropId);
      return next;
    });
  };

  const removeSelected = async () => {
    if (deleting || selected.size === 0) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/transactions/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: Array.from(selected) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Nie udało się usunąć duplikatów");
      toast.success(`Usunięto duplikaty: ${Number(data.deleted) || selected.size}`);
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      setOpen(false);
      setPairs([]);
      setSelected(new Set());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się usunąć duplikatów");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Button type="button" variant={variant} size={size} disabled={scanning} onClick={scan}>
        <Copy className="mr-2 h-4 w-4" />
        {scanning ? "Sprawdzanie…" : "Sprawdź duplikaty"}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Duplikaty importów ({pairs.length})</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Ta sama kwota i data (lub dzień różnicy) na jednym koncie; wiersz z pliku CSV/OFX
            i ta sama operacja z synchronizacji banku łączą się też przy kilku dniach różnicy
            (data zlecenia vs księgowania). Zostaje bogatsza transakcja (paragon Lidl Plus
            z podziałem na koperty, wpis ręczny, wpis z kopertą) — zaznaczona kopia zostanie
            usunięta.
          </p>
          <div className="space-y-2">
            {pairs.map((pair) => (
              <label
                key={pair.drop.id}
                className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm"
              >
                <Checkbox
                  checked={selected.has(pair.drop.id)}
                  onCheckedChange={() => toggle(pair.drop.id)}
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 font-medium">
                    <span>{formatCurrency(pair.keep.amount)}</span>
                    <span className="text-muted-foreground">
                      {formatDateShort(pair.keep.date)}
                      {!pair.exact_date && ` / ${formatDateShort(pair.drop.date)}`}
                    </span>
                    {pair.account_name ? (
                      <span className="text-xs text-muted-foreground">{pair.account_name}</span>
                    ) : null}
                  </div>
                  <div className="truncate">
                    <span className="text-emerald-600 dark:text-emerald-400">Zostaje:</span>{" "}
                    {pair.keep.payee}
                    {pair.keep_is_receipt ? " · e-paragon Lidl Plus" : ""}
                  </div>
                  <div className="truncate">
                    <span className="text-red-600 dark:text-red-400">Do usunięcia:</span>{" "}
                    {pair.drop.payee}
                  </div>
                </div>
              </label>
            ))}
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Anuluj
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={deleting || selected.size === 0}
              onClick={removeSelected}
            >
              {deleting ? "Usuwanie…" : `Usuń duplikaty (${selected.size})`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
