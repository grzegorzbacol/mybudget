import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { HelpTip } from "@/components/HelpTip";

export type StatTone = "positive" | "negative" | "info" | "neutral" | "warning" | "primary";

const TONE: Record<StatTone, { bar: string; icon: string; value?: string }> = {
  positive: { bar: "border-l-success", icon: "bg-success/12 text-success" },
  negative: { bar: "border-l-destructive", icon: "bg-destructive/12 text-destructive" },
  info: { bar: "border-l-info", icon: "bg-info/12 text-info" },
  warning: { bar: "border-l-warning", icon: "bg-warning/14 text-warning" },
  primary: { bar: "border-l-primary", icon: "bg-primary/12 text-primary" },
  neutral: { bar: "border-l-border", icon: "bg-muted text-muted-foreground" },
};

/**
 * Karta KPI jak na makiecie: kolorowa krawędź po lewej, mała etykieta,
 * duża kwota, krótkie wyjaśnienie, ikona w kółku po prawej.
 */
export function StatCard({
  label,
  value,
  hint,
  tone = "neutral",
  icon: Icon,
  help,
  helpTitle,
  valueClassName,
  className,
  children,
  onClick,
  active = false,
  activeHint,
  href,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: StatTone;
  icon?: LucideIcon;
  help?: React.ReactNode;
  helpTitle?: string;
  valueClassName?: string;
  className?: string;
  children?: React.ReactNode;
  /** Makes the card a toggle button (filter). */
  onClick?: () => void;
  /** Toggle state when onClick is set. */
  active?: boolean;
  /** Replaces `hint` while active, e.g. "Kliknij, żeby pokazać wszystkie". */
  activeHint?: React.ReactNode;
  /** Makes the card a link (e.g. to the transactions that add up to the value). */
  href?: string;
}) {
  const t = TONE[tone];
  const clickable = typeof onClick === "function";
  const isLink = typeof href === "string" && !clickable;
  const interactive = clickable || isLink;
  const classes = cn(
    "relative flex flex-col gap-1 rounded-xl border border-border/70 border-l-4 bg-card p-4 shadow-card sm:p-5",
    t.bar,
    interactive &&
      "w-full cursor-pointer text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    clickable && active && "bg-accent/60 ring-2 ring-ring/60",
    className
  );
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          {label}
          {help ? <HelpTip title={helpTitle}>{help}</HelpTip> : null}
        </p>
        {Icon ? (
          <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full", t.icon)}>
            <Icon className="h-4 w-4" />
          </span>
        ) : null}
      </div>
      <p className={cn("text-2xl font-bold tracking-tight sm:text-[1.75rem]", valueClassName)}>{value}</p>
      {active && activeHint ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{activeHint}</p>
      ) : hint ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>
      ) : null}
      {children}
    </>
  );
  if (isLink) {
    return (
      <Link href={href as string} className={classes}>
        {body}
      </Link>
    );
  }
  if (clickable) {
    return (
      <button type="button" onClick={onClick} aria-pressed={active} className={classes}>
        {body}
      </button>
    );
  }
  return <div className={classes}>{body}</div>;
}
