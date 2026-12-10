"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Banknote,
  CalendarClock,
  Download,
  FolderPen,
  Landmark,
  Pencil,
  Plug,
  Plus,
  RotateCcw,
  Trash2,
  Users,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";

type ActivityEntry = {
  id: string;
  user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  details: Record<string, unknown>;
  source: string;
  created_at: string;
};

type ActivityResponse = {
  entries: ActivityEntry[];
  users: Record<string, string>;
  error?: string;
};

const SOURCE_LABELS: Record<string, string> = {
  app: "ręcznie",
  import_csv: "import CSV",
  import_screenshot: "import screen",
  bank_sync: "bank",
  lidl_sync: "Lidl Plus",
  cron: "automat",
};

function entryIcon(entry: ActivityEntry) {
  if (entry.action === "import") return Download;
  if (entry.action === "transfer") return ArrowLeftRight;
  if (entry.action === "delete") return Trash2;
  if (entry.action === "reset") return RotateCcw;
  if (entry.action === "connect" || entry.action === "disconnect") return Plug;
  if (entry.action === "pay" || entry.action === "unpay") return CalendarClock;
  if (entry.action === "settle") return Users;
  if (entry.entity_type === "account") return Landmark;
  if (entry.entity_type === "category") return FolderPen;
  if (entry.entity_type === "allocation") return Wallet;
  if (entry.action === "create") return Plus;
  if (entry.action === "update") return Pencil;
  return Banknote;
}

function timeOf(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" });
}

function dayOf(iso: string): string {
  return iso.slice(0, 10);
}

export default function HistoryPage() {
  const [limit, setLimit] = useState(100);
  const { data, isLoading, error } = useQuery<ActivityResponse>({
    queryKey: ["activity", limit],
    queryFn: async () => {
      const res = await fetch(`/api/activity?limit=${limit}`);
      const json = (await res.json()) as ActivityResponse;
      if (!res.ok) throw new Error(json.error ?? "Nie udało się pobrać historii");
      return json;
    },
  });

  const entries = data?.entries ?? [];
  const users = data?.users ?? {};

  const byDay = new Map<string, ActivityEntry[]>();
  for (const entry of entries) {
    const day = dayOf(entry.created_at);
    const list = byDay.get(day) ?? [];
    list.push(entry);
    byDay.set(day, list);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Ustawienia"
        title="Historia zmian"
        description="Każde dodanie, zmiana, usunięcie i import zostawiają tu ślad — razem z tym, kto i skąd (ręcznie, CSV, bank, Lidl Plus, automat)."
      />

      {error ? (
        <Card>
          <CardContent className="py-6 text-sm text-destructive">
            {(error as Error).message}
          </CardContent>
        </Card>
      ) : null}

      {isLoading ? (
        <Card>
          <CardContent className="py-6 text-sm text-muted-foreground">Wczytywanie…</CardContent>
        </Card>
      ) : null}

      {!isLoading && entries.length === 0 && !error ? (
        <Card>
          <CardContent className="py-6 text-sm text-muted-foreground">
            Jeszcze pusto — dziennik zapełni się przy kolejnych zmianach i importach.
          </CardContent>
        </Card>
      ) : null}

      {Array.from(byDay.entries()).map(([day, dayEntries]) => (
        <div key={day} className="space-y-2">
          <h2 className="eyebrow">{formatDate(day)}</h2>
          <Card>
            <CardContent className="divide-y p-0">
              {dayEntries.map((entry) => {
                const Icon = entryIcon(entry);
                const who = entry.user_id ? users[entry.user_id] ?? "Użytkownik" : "Automat";
                const source = SOURCE_LABELS[entry.source] ?? entry.source;
                return (
                  <div key={entry.id} className="flex items-start gap-3 px-4 py-3">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground" aria-hidden>
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">{entry.summary}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="tnum">{timeOf(entry.created_at)}</span>
                        <span>· {who}</span>
                        {entry.source !== "app" ? <Badge variant="neutral">{source}</Badge> : null}
                      </p>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>
      ))}

      {entries.length >= limit ? (
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => setLimit((prev) => Math.min(prev + 100, 300))}>
            Pokaż starsze
          </Button>
        </div>
      ) : null}
    </div>
  );
}
