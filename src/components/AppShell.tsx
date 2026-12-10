"use client";

import { Sidebar } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import { BottomNav } from "@/components/BottomNav";
import { CaptureFab } from "@/components/CaptureFab";
import { OfflineSync } from "@/components/OfflineSync";
import { useRealtimeSync } from "@/hooks/use-realtime";

export function AppShell({ children }: { children: React.ReactNode }) {
  useRealtimeSync();

  return (
    <div className="min-h-screen">
      <OfflineSync />
      <Sidebar />
      <div className="flex min-h-screen min-w-0 flex-col pb-20 md:pb-0 md:pl-64">
        <TopBar />
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6 sm:py-6 lg:px-8">{children}</main>
      </div>
      <CaptureFab />
      <BottomNav />
    </div>
  );
}
