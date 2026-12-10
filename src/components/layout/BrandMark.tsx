import Link from "next/link";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

/** Logo: domek ze słupkami (jak na makiecie) + nazwa z akcentem. */
export function BrandLogo({ className, size = 36 }: { className?: string; size?: number }) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#0d2838] to-[#143d55] text-white shadow-md shadow-black/20 ring-1 ring-white/10",
        className
      )}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg viewBox="0 0 24 24" width={size * 0.62} height={size * 0.62} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3.5 11 12 4l8.5 7" />
        <path d="M5.5 9.5V20h13V9.5" />
        <path d="M9 17v-3" stroke="#2fd3a8" strokeWidth="2.2" />
        <path d="M12 17v-5.5" stroke="#2fd3a8" strokeWidth="2.2" />
        <path d="M15 17v-8" stroke="#2fd3a8" strokeWidth="2.2" />
      </svg>
    </span>
  );
}

export function BrandWordmark({ light = false, compact = false }: { light?: boolean; compact?: boolean }) {
  return (
    <span className="min-w-0 leading-none">
      <span className={cn("block truncate text-[15px] font-extrabold tracking-tight", light ? "text-white" : "text-foreground")}>
        {BRAND.name} <span className="text-primary">{BRAND.accent}</span>
      </span>
      {!compact && (
        <span className={cn("mt-1 block text-[9px] font-semibold uppercase tracking-[0.28em]", light ? "text-sidebar-muted" : "text-muted-foreground")}>
          {BRAND.subtitle}
        </span>
      )}
    </span>
  );
}

export function BrandLink({ href = "/overview", light = false, compact = false }: { href?: string; light?: boolean; compact?: boolean }) {
  return (
    <Link href={href} className="flex items-center gap-2.5" aria-label={`${BRAND.name} — strona główna`}>
      <BrandLogo size={compact ? 32 : 38} />
      <BrandWordmark light={light} compact={compact} />
    </Link>
  );
}
