"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useFamily } from "@/hooks/use-family";
import { splitCashAndBank } from "@/lib/cash-split";
import { formatCurrency } from "@/lib/format";
import { createClient } from "@/lib/supabase/client";
import type { Account } from "@/lib/types";
import { cn } from "@/lib/utils";

interface BalanceBreakdownDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Przychody minus wydatki oglądanego miesiąca — liczba z kafelka. */
  monthNet: number;
  /** Nazwa oglądanego miesiąca i jego wydatki z podziałem na sposób płatności. */
  monthLabel: string;
  spentBank: number;
  spentCash: number;
}

function Section({ title, total, accounts }: { title: string; total?: number; accounts: Account[] }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 border-b pb-1">
        <p className="text-sm font-semibold">{title}</p>
        {total != null && (
          <p className={cn("text-base font-bold", total < -0.004 && "text-destructive")}>{formatCurrency(total)}</p>
        )}
      </div>
      <ul className="mt-1 space-y-1 text-sm text-muted-foreground">
        {accounts.map((a) => (
          <li key={a.id} className="flex justify-between gap-3">
            <span className="min-w-0 truncate">{a.name}</span>
            <span className="shrink-0 tabular-nums">{formatCurrency(Number(a.balance))}</span>
          </li>
        ))}
        {accounts.length === 0 && <li>Brak kont tego typu.</li>}
      </ul>
    </div>
  );
}

export function BalanceBreakdownDialog({
  open,
  onOpenChange,
  monthNet,
  monthLabel,
  spentBank,
  spentCash,
}: BalanceBreakdownDialogProps) {
  const { data: familyData } = useFamily();
  const supabase = createClient();
  const { data: accounts, isError } = useQuery({
    queryKey: ["accounts", familyData?.family.id],
    enabled: open && !!familyData?.family.id,
    queryFn: async () => {
      const { data, error } = await supabase.from("accounts").select("*").eq("family_id", familyData!.family.id);
      if (error) throw error;
      return (data ?? []) as Account[];
    },
  });
  const split = accounts ? splitCashAndBank(accounts) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-md grid-cols-[minmax(0,1fr)]">
        <DialogHeader className="text-left">
          <DialogTitle>Gdzie są pieniądze</DialogTitle>
          <p className="text-sm text-muted-foreground">
            Aktualne salda kont. Saldo miesiąca ({formatCurrency(monthNet)}) to przychody minus wydatki, więc to inna liczba.
          </p>
        </DialogHeader>
        {split ? (
          <div className="space-y-4">
            <Section title="💵 Gotówka" total={split.cashTotal} accounts={split.cash} />
            <Section title="🏦 Na kontach" total={split.bankTotal} accounts={split.bank} />
            {split.debts.length > 0 && (
              <Section title="Karty i długi (poza sumą)" total={split.debtTotal} accounts={split.debts} />
            )}
            {split.tracked.length > 0 && <Section title="Śledzone (poza sumą)" accounts={split.tracked} />}
            <dl className="space-y-1 rounded-lg bg-muted px-3 py-2 text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <dt>Łącznie na kontach bankowych</dt>
                <dd className="shrink-0 font-semibold tabular-nums">{formatCurrency(split.bankTotal)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt>Gotówka</dt>
                <dd className="shrink-0 font-semibold tabular-nums">{formatCurrency(split.cashTotal)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 border-t pt-1">
                <dt className="font-semibold">Razem</dt>
                <dd className={cn("shrink-0 text-xl font-bold", split.total < -0.004 && "text-destructive")}>
                  {formatCurrency(split.total)}
                </dd>
              </div>
            </dl>
            <div>
              <p className="border-b pb-1 text-sm font-semibold">Wydane: {monthLabel}</p>
              <dl className="mt-1 space-y-1 text-sm">
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Z kont (karta, BLIK, przelew)</dt>
                  <dd className="shrink-0 tabular-nums">{formatCurrency(spentBank)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Gotówką</dt>
                  <dd className="shrink-0 tabular-nums">{formatCurrency(spentCash)}</dd>
                </div>
                <div className="flex justify-between gap-3 font-semibold">
                  <dt>Razem wydatki</dt>
                  <dd className="shrink-0 tabular-nums">{formatCurrency(spentBank + spentCash)}</dd>
                </div>
              </dl>
            </div>
            <Button variant="outline" className="w-full" asChild>
              <Link href="/accounts">Przejdź do kont</Link>
            </Button>
          </div>
        ) : (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {isError ? "Nie udało się wczytać kont." : "Wczytuję konta…"}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
