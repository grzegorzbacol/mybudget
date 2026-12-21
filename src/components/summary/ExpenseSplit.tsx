import { formatCurrency } from "@/lib/format";

/** Ile z wydatków poszło z kont w banku, a ile gotówką (wiersze pod kwotą na karcie). */
export function ExpenseSplit({ bank, cash }: { bank: number; cash: number }) {
  return (
    <dl className="mt-2 space-y-1 border-t pt-2 text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <dt>🏦 Z konta w banku</dt>
        <dd className="tnum shrink-0 text-base font-bold">{formatCurrency(bank)}</dd>
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <dt>💵 Gotówką</dt>
        <dd className="tnum shrink-0 text-base font-bold">{formatCurrency(cash)}</dd>
      </div>
    </dl>
  );
}
