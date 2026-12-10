"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Camera, Menu, Plus, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ThemeToggle";
import { TransactionForm } from "@/components/transactions/TransactionForm";
import { PlanForm } from "@/components/plan/PlanForm";
import { ReceiptScanner } from "@/components/ReceiptScanner";
import { currentNavItem } from "@/lib/navigation";
import { BRAND } from "@/lib/brand";
import { BrandLink } from "./BrandMark";
import { MobileDrawer } from "./MobileDrawer";

/**
 * Górny pasek: na telefonie logo + hamburger, na desktopie nazwa sekcji,
 * globalne „Dodaj transakcję”, skaner paragonów i motyw.
 */
export function TopBar() {
  const pathname = usePathname();
  const current = currentNavItem(pathname);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/85 backdrop-blur-xl supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2 md:hidden">
            <Button variant="ghost" size="icon" aria-label="Otwórz menu" onClick={() => setDrawerOpen(true)}>
              <Menu className="h-5 w-5" />
            </Button>
            <BrandLink compact />
          </div>
          <div className="hidden min-w-0 items-center gap-2 md:flex">
            <p className="eyebrow">{BRAND.eyebrow}</p>
            {current ? (
              <>
                <span className="text-muted-foreground/50">/</span>
                <p className="truncate text-sm font-medium text-muted-foreground">{current.label}</p>
              </>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="icon" className="hidden md:inline-flex" aria-label="Skanuj paragon" onClick={() => setScanOpen(true)}>
              <Camera className="h-5 w-5" />
            </Button>
            <Button size="sm" className="hidden md:inline-flex" onClick={() => setFormOpen(true)}>
              <Plus className="h-4 w-4" />
              Dodaj transakcję
            </Button>
            <Button variant="ghost" size="icon" asChild className="hidden md:inline-flex">
              <Link href="/settings" aria-label="Konfiguracja">
                <Settings className="h-5 w-5" />
              </Link>
            </Button>
            <ThemeToggle />
          </div>
        </div>
      </header>
      <MobileDrawer open={drawerOpen} onOpenChange={setDrawerOpen} />
      <TransactionForm open={formOpen} onOpenChange={setFormOpen} onPlanInstead={() => setPlanOpen(true)} />
      <PlanForm open={planOpen} onOpenChange={setPlanOpen} />
      <ReceiptScanner open={scanOpen} onOpenChange={setScanOpen} />
    </>
  );
}
