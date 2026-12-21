import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Kwota z karty (przychody, wydatki, saldo) rozbita na bank i gotówkę. */
export function MoneySplit({
  bank,
  cash,
  bankLabel,
  cashLabel = "Gotówką",
}: {
  bank: number;
  cash: number;
  /** „Z konta w banku” dla wydatków, „Na konto w banku” dla przychodów. */
  bankLabel: string;
  cashLabel?: string;
}) {
  const amountClass = (value: number) => cn("tnum shrink-0 text-base font-bold", value < -0.004 && "text-destructive");
  return (
    <dl className="mt-2 space-y-1 border-t pt-2 text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <dt>🏦 {bankLabel}</dt>
        <dd className={amountClass(bank)}>{formatCurrency(bank)}</dd>
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <dt>💵 {cashLabel}</dt>
        <dd className={amountClass(cash)}>{formatCurrency(cash)}</dd>
      </div>
    </dl>
  );
}
