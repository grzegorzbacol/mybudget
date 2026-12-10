"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { SidebarNav } from "./Sidebar";
import { BrandLink } from "./BrandMark";
import { useFamily } from "@/hooks/use-family";

/** Wysuwane menu z lewej na telefonie (ikona hamburgera w górnym pasku). */
export function MobileDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { data } = useFamily();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          className="fixed inset-y-0 left-0 z-50 flex w-[84vw] max-w-xs flex-col bg-sidebar text-sidebar-foreground shadow-2xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left duration-200"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">Menu</DialogPrimitive.Title>
          <div className="flex items-center justify-between border-b border-sidebar-border px-4 py-4">
            <BrandLink light compact />
            <DialogPrimitive.Close
              className="rounded-md p-1.5 text-sidebar-muted hover:bg-white/5 hover:text-white"
              aria-label="Zamknij menu"
            >
              <X className="h-5 w-5" />
            </DialogPrimitive.Close>
          </div>
          {data?.family?.name ? (
            <p className="truncate border-b border-sidebar-border px-4 py-2 text-xs text-sidebar-muted">
              Gospodarstwo: <span className="text-sidebar-foreground">{data.family.name}</span>
            </p>
          ) : null}
          <div className="pb-safe flex-1 overflow-y-auto px-3 py-4">
            <SidebarNav onNavigate={() => onOpenChange(false)} />
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
