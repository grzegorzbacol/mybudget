"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";
import { safeInternalPath } from "@/lib/paths";
import { translateAuthError } from "@/lib/auth-errors";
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

function RegisterForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = safeInternalPath(searchParams.get("next"), "/onboarding");
  const supabase = createClient();

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { display_name: displayName },
        emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
      },
    });

    if (error) {
      toast.error(translateAuthError(error.message));
      setLoading(false);
      return;
    }

    toast.success("Konto utworzone! Sprawdź email lub zaloguj się.");
    router.push(nextPath);
  };

  return (
    <AuthLayout>
      <Card className="relative w-full max-w-md shadow-xl shadow-black/5 dark:shadow-black/30">
        <CardHeader className="items-center text-center">
          <BrandLogo size={56} className="mb-3" />
          <BrandWordmark />
          <CardTitle className="pt-3 text-xl tracking-tight">Rejestracja</CardTitle>
          <CardDescription>Utwórz konto. {BRAND.tagline}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleRegister} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="name">Imię / nazwa</Label>
              <Input
                id="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Hasło</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={6}
                required
              />
            </div>
            <Button type="submit" className="w-full" disabled={loading}>
              Zarejestruj się
            </Button>
          </form>
          <p className="mt-4 text-center text-sm text-muted-foreground">
            Masz już konto?{" "}
            <Link
              href={nextPath === "/onboarding" ? "/login" : `/login?next=${encodeURIComponent(nextPath)}`}
              className="text-primary hover:underline"
            >
              Zaloguj się
            </Link>
          </p>
        </CardContent>
      </Card>
    </AuthLayout>
  );
}

export default function RegisterPage() {
  return (
    <Suspense>
      <RegisterForm />
    </Suspense>
  );
}
