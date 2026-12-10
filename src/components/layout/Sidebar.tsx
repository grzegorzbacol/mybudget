"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Sparkles } from "lucide-react";
import { NAV_GROUPS, SETUP_NAV, isNavActive } from "@/lib/navigation";
import { useFamily } from "@/hooks/use-family";
import { cn } from "@/lib/utils";
import { BrandLink } from "./BrandMark";

export function SidebarNav({ onNavigate, className }: { onNavigate?: () => void; className?: string }) {
  const pathname = usePathname();
  return (
    <nav className={cn("flex flex-col gap-5", className)} aria-label="Główna nawigacja">
      {NAV_GROUPS.map((group) => (
        <div key={group.title}>
          <p className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[0.2em] text-sidebar-muted">{group.title}</p>
          <ul className="space-y-0.5">
            {group.items.map(({ href, label, icon: Icon }) => {
              const active = isNavActive(pathname, href);
              return (
                <li key={href}>
                  <Link
                    href={href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group flex items-center gap-3 rounded-lg px-3 py-2 text-[13.5px] font-medium transition-colors",
                      active
                        ? "bg-sidebar-accent text-sidebar-accent-foreground shadow-sm shadow-black/20"
                        : "text-sidebar-foreground/85 hover:bg-white/5 hover:text-white"
                    )}
                  >
                    <Icon className={cn("h-4 w-4 shrink-0", active ? "text-white" : "text-sidebar-muted group-hover:text-white")} />
                    <span className="truncate">{label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function Sidebar() {
  const { data } = useFamily();
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex">
      <div className="border-b border-sidebar-border px-5 py-5">
        <BrandLink light />
        {data?.family?.name ? (
          <p className="mt-3 truncate rounded-md bg-white/5 px-2.5 py-1.5 text-xs text-sidebar-muted">
            Gospodarstwo: <span className="font-medium text-sidebar-foreground">{data.family.name}</span>
          </p>
        ) : null}
      </div>
      <div className="scrollbar-thin flex-1 overflow-y-auto px-3 py-4">
        <SidebarNav />
      </div>
      <div className="border-t border-sidebar-border p-3">
        <Link
          href={SETUP_NAV.href}
          className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-sidebar-muted transition-colors hover:bg-white/5 hover:text-white"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {SETUP_NAV.label}
        </Link>
      </div>
    </aside>
  );
}
