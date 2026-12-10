"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MoreHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ALL_NAV_ITEMS, BOTTOM_NAV_HREFS, NAV_GROUPS, isNavActive } from "@/lib/navigation";

const navItems = BOTTOM_NAV_HREFS.map((href) => ALL_NAV_ITEMS.find((item) => item.href === href)!).filter(Boolean);

export function BottomNav() {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreActive = !navItems.some((item) => isNavActive(pathname, item.href));

  return (
    <>
      <nav className="pb-safe fixed bottom-0 left-0 right-0 z-40 border-t border-border/60 bg-background/85 backdrop-blur-xl supports-[backdrop-filter]:bg-background/75 md:hidden">
        <div className="flex h-16 items-center justify-around px-1">
          {navItems.map(({ href, label, short, icon: Icon }) => {
            const active = isNavActive(pathname, href);
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  "flex min-w-0 flex-col items-center gap-0.5 px-1 py-1.5 text-[10px] font-medium transition-colors sm:text-xs",
                  active ? "text-primary" : "text-muted-foreground"
                )}
              >
                <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", active && "bg-primary/12")}>
                  <Icon className="h-5 w-5" />
                </span>
                <span>{short ?? label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className={cn(
              "flex min-w-0 flex-col items-center gap-0.5 px-1 py-1.5 text-[10px] font-medium transition-colors sm:text-xs",
              moreActive ? "text-primary" : "text-muted-foreground"
            )}
          >
            <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", moreActive && "bg-primary/12")}>
              <MoreHorizontal className="h-5 w-5" />
            </span>
            <span>Więcej</span>
          </button>
        </div>
      </nav>
      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Wszystkie ekrany</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {NAV_GROUPS.map((group) => (
              <div key={group.title}>
                <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">{group.title}</p>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {group.items.map(({ href, label, hint, icon: Icon }) => (
                    <Link
                      key={href}
                      href={href}
                      onClick={() => setMoreOpen(false)}
                      className={cn(
                        "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm transition-colors",
                        isNavActive(pathname, href) ? "border-primary/40 bg-primary/10 text-primary" : "border-border/70 hover:bg-muted/60"
                      )}
                    >
                      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                      <span className="min-w-0">
                        <span className="block font-medium">{label}</span>
                        {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
