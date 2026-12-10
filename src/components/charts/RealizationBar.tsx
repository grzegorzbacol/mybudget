import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { formatPercent, realizationTone } from "./chart-theme";

const FILL: Record<ReturnType<typeof realizationTone>, string> = {
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  neutral: "bg-muted-foreground/40",
};

/**
 * Pasek realizacji planu + procent w plakietce. Kolor mówi: zielony — w normie,
 * bursztynowy — blisko limitu, czerwony — przekroczony.
 */
export function RealizationBar({
  percent,
  className,
  showBadge = true,
  size = "md",
}: {
  percent: number;
  className?: string;
  showBadge?: boolean;
  size?: "sm" | "md";
}) {
  const tone = realizationTone(percent);
  const width = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <div
        className={cn("relative flex-1 overflow-hidden rounded-full bg-muted", size === "sm" ? "h-1.5" : "h-2")}
        role="progressbar"
        aria-valuenow={Math.round(width)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className={cn("h-full rounded-full transition-[width]", FILL[tone])} style={{ width: `${width}%` }} />
      </div>
      {showBadge ? (
        <Badge variant={tone === "neutral" ? "neutral" : tone} className="tnum min-w-[3.25rem] justify-center">
          {Number.isFinite(percent) ? formatPercent(percent) : "—"}
        </Badge>
      ) : null}
    </div>
  );
}
