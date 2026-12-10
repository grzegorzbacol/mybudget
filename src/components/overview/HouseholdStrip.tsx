"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Users, ChevronRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useFamilyMembers } from "@/hooks/use-family";
import { formatCurrency } from "@/lib/format";

export function HouseholdStrip() {
  const { data: members } = useFamilyMembers();
  const { data: settle } = useQuery<{ debts?: Array<{ fromName: string; toName: string; amount: number }> }>({
    queryKey: ["settle"],
    queryFn: async () => {
      const res = await fetch("/api/settle");
      if (!res.ok) throw new Error("Nie udało się pobrać rozliczeń");
      return res.json();
    },
  });

  if (!members?.length) return null;
  const debt = settle?.debts?.[0];

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-4 py-4">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-info/12 text-info">
          <Users className="h-4 w-4" />
        </span>
        <div className="min-w-[180px] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">Wspólny budżet</p>
            <Badge variant="neutral">
              {members.length} {members.length === 1 ? "osoba" : members.length < 5 ? "osoby" : "osób"}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {members.map((m) => m.profile?.display_name ?? "Domownik").join(", ")} · wspólne koperty i Do rozdzielenia
          </p>
        </div>
        {debt ? (
          <p className="text-sm font-medium text-warning">
            {debt.fromName} oddaje {formatCurrency(debt.amount)} {debt.toName}
          </p>
        ) : members.length > 1 ? (
          <Badge variant="success">Rozliczenia na czysto</Badge>
        ) : (
          <p className="text-sm text-muted-foreground">Zaproś partnera kodem w Konfiguracji</p>
        )}
        <Link href="/household" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
          Członkowie i rozliczenia
          <ChevronRight className="h-4 w-4" />
        </Link>
      </CardContent>
    </Card>
  );
}
