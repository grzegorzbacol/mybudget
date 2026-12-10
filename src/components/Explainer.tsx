"use client";

import { useState } from "react";
import { ChevronDown, Info } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Zwijany blok „Jak to czytać?” pod nagłówkiem sekcji. Domyślnie zwinięty,
 * żeby nie zabierał miejsca komuś, kto już wie; otwarty — tłumaczy pojęcia.
 */
export function Explainer({
  title = "Jak to czytać?",
  children,
  className,
  defaultOpen = false,
}: {
  title?: string;
  children: React.ReactNode;
  className?: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={cn("rounded-lg border border-info/25 bg-info/5 text-sm", className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left font-medium text-info"
      >
        <Info className="h-4 w-4 shrink-0" />
        <span className="flex-1">{title}</span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open ? <div className="space-y-2 px-3 pb-3 leading-relaxed text-muted-foreground [&_strong]:text-foreground">{children}</div> : null}
    </div>
  );
}
