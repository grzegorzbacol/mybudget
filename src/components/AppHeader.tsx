"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useFamily } from "@/hooks/use-family";
import { ThemeToggle } from "./ThemeToggle";
import { Button } from "./ui/button";
import { Settings, Users, BarChart3, ClipboardCheck, History, Wallet } from "lucide-react";
import { cn } from "@/lib/utils";

const navItems = [
  { href: "/budget", label: "Budżet" },
  { href: "/transactions", label: "Transakcje" },
  { href: "/cashflow", label: "Przepływy" },
  { href: "/payments", label: "Płatności" },
  { href: "/wealth", label: "Majątek" },
  { href: "/accounts", label: "Konta" },
  { href: "/savings", label: "Oszczędności" },
  { href: "/import", label: "Import" },
];

export function AppHeader() {
  const { data } = useFamily();
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-30 border-b border-border/60 bg-background/80 backdrop-blur-xl supports-[backdrop-filter]:bg-background/60">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
        <div className="flex items-center gap-6">
          <Link href="/budget" className="flex items-center gap-2.5">
            <span className="bg-brand-gradient flex h-8 w-8 shrink-0 items-center justify-center rounded-lg shadow-sm shadow-primary/30">
              <Wallet className="h-4 w-4 text-white" />
            </span>
            <span className="leading-tight">
              <span className="block text-base font-bold tracking-tight">MyBudget</span>
              {data?.family && (
                <span className="block text-[11px] leading-3 text-muted-foreground">{data.family.name}</span>
              )}
            </span>
          </Link>
          {/* Desktop nav */}
          <nav className="hidden md:flex items-center gap-0.5">
            {navItems.map(({ href, label }) => (
              <Link
                key={href}
                href={href}
                className={cn(
                  "rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
                  pathname.startsWith(href)
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted"
                )}
              >
                {label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/review" aria-label="Przegląd">
              <ClipboardCheck className="h-5 w-5" />
            </Link>
          </Button>
          <Button variant="ghost" size="icon" asChild>
            <Link href="/reports" aria-label="Raporty">
              <BarChart3 className="h-5 w-5" />
            </Link>
          </Button>
          <Button variant="ghost" size="icon" asChild>
            <Link href="/household" aria-label="Wspólny budżet">
              <Users className="h-5 w-5" />
            </Link>
          </Button>
          <Button variant="ghost" size="icon" asChild>
            <Link href="/history" aria-label="Historia zmian">
              <History className="h-5 w-5" />
            </Link>
          </Button>
          <Button variant="ghost" size="icon" asChild>
            <Link href="/settings" aria-label="Ustawienia">
              <Settings className="h-5 w-5" />
            </Link>
          </Button>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
