"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFamily, useFamilyMembers } from "@/hooks/use-family";
import { createClient } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import Link from "next/link";
import { RepairPayeesButton } from "@/components/transactions/RepairPayeesButton";
import { ImportDuplicatesButton } from "@/components/transactions/ImportDuplicatesButton";
import { EnvelopesSettings } from "@/components/settings/EnvelopesSettings";
import { BankIntegrationSettings } from "@/components/settings/BankIntegrationSettings";
import { CardTopUpSettings } from "@/components/settings/CardTopUpSettings";
import { DetectTransfersButton } from "@/components/transactions/DetectTransfersButton";
import { LidlIntegrationSettings } from "@/components/settings/LidlIntegrationSettings";
import { ResetDataSettings } from "@/components/settings/ResetDataSettings";
import { StartDateSettings } from "@/components/settings/StartDateSettings";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";

export default function SettingsPage() {
  const { data: familyData } = useFamily();
  const { data: members } = useFamilyMembers();
  const router = useRouter();
  const supabase = createClient();
  const queryClient = useQueryClient();
  const familyInviteCode = familyData?.family.invite_code ?? "";
  const [inviteCode, setInviteCode] = useState(familyInviteCode);
  // Kod z serwera (po wczytaniu i po odświeżeniu rodziny) nadpisuje pokazywany kod.
  const [seenInviteCode, setSeenInviteCode] = useState(familyInviteCode);
  if (familyInviteCode !== seenInviteCode) {
    setSeenInviteCode(familyInviteCode);
    if (familyInviteCode) setInviteCode(familyInviteCode);
  }

  const generateInvite = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/family/invite", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      return data;
    },
    onSuccess: (data) => {
      setInviteCode(data.invite_code);
      queryClient.invalidateQueries({ queryKey: ["family"] });
      toast.success("Nowy kod zaproszenia wygenerowany");
    },
    onError: (err) => toast.error(err.message),
  });

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.push("/login");
  };

  const copyCode = () => {
    navigator.clipboard.writeText(inviteCode);
    toast.success("Kod skopiowany");
  };

  const isOwner = familyData?.membership.role === "owner" || familyData?.membership.role === "admin";

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Ustawienia"
        title="Konfiguracja"
        description="Gospodarstwo, koperty, integracje z bankiem i Lidl Plus, kopia zapasowa."
      />

      <h2 className="eyebrow">Gospodarstwo</h2>

      <Card>
        <CardHeader>
          <CardTitle>Pierwsza sesja</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link href="/setup">Kreator startu</Link>
          </Button>
          <Button
            variant="outline"
            onClick={async () => {
              const res = await fetch("/api/setup/demo", { method: "POST" });
              const data = await res.json();
              if (!res.ok) {
                toast.error(typeof data.error === "string" ? data.error : "Błąd");
                return;
              }
              toast.success("Wczytano dane przykładowe");
              queryClient.invalidateQueries();
              router.push("/budget");
            }}
          >
            Wczytaj dane przykładowe
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Rodzina</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label>Nazwa</Label>
            <p className="font-medium">{familyData?.family.name}</p>
          </div>
          <div>
            <Label>Waluta</Label>
            <p className="font-medium">{familyData?.family.currency ?? "PLN"}</p>
          </div>
          {isOwner && (
            <div>
              <Label>Kod zaproszenia</Label>
              <div className="mt-1 flex gap-2">
                <Input value={inviteCode} readOnly />
                <Button variant="outline" size="icon" onClick={copyCode} aria-label="Skopiuj kod zaproszenia">
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() => generateInvite.mutate()}
              >
                Wygeneruj nowy kod
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Członkowie</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {members?.map((m) => (
            <div key={m.id} className="flex items-center gap-3">
              <Avatar className="h-8 w-8">
                <AvatarFallback>
                  {m.profile?.display_name?.slice(0, 2).toUpperCase() ?? "??"}
                </AvatarFallback>
              </Avatar>
              <div className="flex-1">
                <p className="font-medium">{m.profile?.display_name ?? "Użytkownik"}</p>
                <Badge variant="neutral">
                  {m.role === "owner" ? "Właściciel" : m.role === "admin" ? "Admin" : "Członek"}
                </Badge>
              </div>
            </div>
          ))}
          <Button variant="outline" asChild>
            <Link href="/household">Wspólny budżet i rozliczenia</Link>
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Wspólny budżet</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            Jeden budżet dla gospodarstwa: wspólne koperty, Do rozdzielenia i konta. Zaproś partnera kodem powyżej.
            Wydatki możesz dzielić między osoby — rozliczenia są w osobnym widoku.
          </p>
          <Button variant="outline" asChild>
            <Link href="/household">Otwórz wspólny budżet</Link>
          </Button>
        </CardContent>
      </Card>

      {isOwner && <StartDateSettings />}

      <h2 className="eyebrow pt-2">Koperty</h2>

      <EnvelopesSettings />

      <h2 className="eyebrow pt-2">Integracje</h2>

      <BankIntegrationSettings />

      {isOwner && <CardTopUpSettings />}

      <LidlIntegrationSettings />

      <Card>
        <CardHeader>
          <CardTitle>Import banku (mBank i inne)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            Ręczny zapas dla automatu powyżej: eksport CSV z mBank/PKO/ING albo plik OFX, potem Import na
            ekranie Transakcje.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" asChild>
              <Link href="/import">Import CSV/OFX (mBank)</Link>
            </Button>
            <RepairPayeesButton />
            <ImportDuplicatesButton />
            <DetectTransfersButton />
          </div>
          <p>
            „Sprawdź duplikaty” znajduje transakcje zaimportowane podwójnie (np. e-paragon Lidl Plus
            i ten sam zakup z CSV banku — ta sama kwota i data) i pozwala usunąć kopie.
          </p>
          <Button variant="ghost" asChild>
            <Link href="/reports">Raporty</Link>
          </Button>
        </CardContent>
      </Card>

      <h2 className="eyebrow pt-2">Dane</h2>

      <Card>
        <CardHeader>
          <CardTitle>Kopia zapasowa</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            Pobierz JSON z kontami, kopertami, transakcjami, celami i rozliczeniami. Przywracanie z pliku nie jest w tej
            wersji — to eksport do archiwum.
          </p>
          <Button
            variant="outline"
            onClick={async () => {
              const res = await fetch("/api/backup");
              if (!res.ok) {
                toast.error("Nie udało się pobrać kopii");
                return;
              }
              const blob = await res.blob();
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `mybudget-backup-${new Date().toISOString().slice(0, 10)}.json`;
              a.click();
              URL.revokeObjectURL(url);
              toast.success("Pobrano kopię JSON");
            }}
          >
            <Download className="mr-2 h-4 w-4" />
            Pobierz kopię JSON
          </Button>
          <Button variant="ghost" asChild>
            <Link href="/review">Rytuał tygodnia</Link>
          </Button>
        </CardContent>
      </Card>

      {isOwner && <ResetDataSettings />}

      <Button variant="destructive" onClick={handleLogout} className="w-full">
        <LogOut className="mr-2 h-4 w-4" />
        Wyloguj się
      </Button>
    </div>
  );
}
