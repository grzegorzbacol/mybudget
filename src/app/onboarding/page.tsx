"use client";

import { useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { BrandLogo, BrandWordmark } from "@/components/layout/BrandMark";
import { BRAND } from "@/lib/brand";


function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen bg-background">
      <aside className="relative hidden w-[46%] flex-col justify-between overflow-hidden bg-sidebar p-10 text-sidebar-foreground lg:flex xl:p-14">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-primary/25 blur-3xl"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -bottom-32 -left-16 h-80 w-80 rounded-full bg-primary/15 blur-3xl"
        />
        <div className="relative flex items-center gap-3">
          <BrandLogo size={44} />
          <BrandWordmark light />
        </div>
        <div className="relative space-y-6">
          <p className="eyebrow text-primary">{BRAND.eyebrow}</p>
          <h2 className="text-3xl font-bold leading-tight text-white xl:text-4xl">
            Budżet domowy, który widać na jednym ekranie.
          </h2>
          <p className="max-w-md text-sm leading-relaxed text-sidebar-muted">{BRAND.tagline}</p>
          <ul className="space-y-3 text-sm">
            {[
              ["Podgląd roku i miesiąca", "przychody, wydatki i saldo bez liczenia w arkuszu"],
              ["Koperty: plan vs wykonanie", "każda złotówka ma zadanie, a limit widać na pasku"],
              ["Import z banku i paragonów", "CSV, zrzut ekranu, Lidl Plus — bez przepisywania"],
            ].map(([title, hint]) => (
              <li key={title} className="flex items-start gap-3">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/20 text-primary">
                  <Check className="h-3.5 w-3.5" />
                </span>
                <span>
                  <span className="block font-semibold text-white">{title}</span>
                  <span className="block text-sidebar-muted">{hint}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-sidebar-muted">
          {BRAND.name} {BRAND.accent} · {BRAND.subtitle}
        </p>
      </aside>
      <div className="relative flex flex-1 items-center justify-center overflow-hidden px-4 py-10">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-32 left-1/2 h-96 w-[36rem] -translate-x-1/2 rounded-full bg-primary/10 blur-3xl"
        />
        {children}
      </div>
    </div>
  );
}

export default function OnboardingPage() {
  const [familyName, setFamilyName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    const code = searchParams.get("code");
    if (code) setInviteCode(code);
  }, [searchParams]);

  const createFamily = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/family/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: familyName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      toast.success("Gospodarstwo utworzone");
      router.push("/setup");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Błąd");
    } finally {
      setLoading(false);
    }
  };

  const joinFamily = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/family/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invite_code: inviteCode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      toast.success("Dołączono do wspólnego budżetu");
      router.push("/budget");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Błąd");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout>
      <Card className="relative w-full max-w-md shadow-xl shadow-black/5 dark:shadow-black/30">
        <CardHeader className="items-center text-center">
          <BrandLogo size={56} className="mb-3" />
          <BrandWordmark />
          <CardTitle className="pt-3 text-xl tracking-tight">Wspólny budżet</CardTitle>
          <CardDescription>
            Kilka osób, jeden budżet: wspólne koperty, konta i Do rozdzielenia. Utwórz gospodarstwo albo dołącz kodem.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue={inviteCode ? "join" : "create"}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="create">Nowy budżet</TabsTrigger>
              <TabsTrigger value="join">Dołącz</TabsTrigger>
            </TabsList>
            <TabsContent value="create" className="space-y-4 pt-4">
              <div>
                <Label>Nazwa gospodarstwa</Label>
                <Input
                  value={familyName}
                  onChange={(e) => setFamilyName(e.target.value)}
                  placeholder="np. Dom Kowalskich"
                />
              </div>
              <Button
                className="w-full"
                onClick={createFamily}
                disabled={loading || familyName.length < 2}
              >
                Utwórz wspólny budżet
              </Button>
            </TabsContent>
            <TabsContent value="join" className="space-y-4 pt-4">
              <div>
                <Label>Kod zaproszenia</Label>
                <Input
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  placeholder="Wklej kod od współmałżonka"
                />
              </div>
              <Button
                className="w-full"
                onClick={joinFamily}
                disabled={loading || inviteCode.length < 4}
              >
                Dołącz do wspólnego budżetu
              </Button>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
