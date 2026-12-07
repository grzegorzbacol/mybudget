"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Wallet } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";
import { safeInternalPath } from "@/lib/paths";
import { translateAuthError } from "@/lib/auth-errors";

function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = safeInternalPath(searchParams.get("next"), "/");
  const supabase = createClient();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    const { error } = await supabase.auth.signInWithPassword({ email, password });

    if (error) {
      toast.error(translateAuthError(error.message));
      setLoading(false);
      return;
    }

    router.push(nextPath);
    router.refresh();
  };

  const handleMagicLink = async () => {
    if (!email) {
      toast.error("Podaj adres email");
      return;
    }

    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
      },
    });

    if (error) toast.error(translateAuthError(error.message));
    else toast.success("Link logowania wysłany na email");
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4">
      {/* Decorative brand glow */}
      <div
        aria-hidden
        className="pointer-events-none absolute -top-32 left-1/2 h-96 w-[36rem] -translate-x-1/2 rounded-full bg-primary/15 blur-3xl dark:bg-primary/10"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-40 right-0 h-80 w-80 rounded-full bg-fuchsia-500/10 blur-3xl"
      />
      <Card className="relative w-full max-w-md shadow-xl shadow-black/5 dark:shadow-black/30">
        <CardHeader className="items-center text-center">
          <span className="bg-brand-gradient mb-2 flex h-12 w-12 items-center justify-center rounded-2xl shadow-lg shadow-primary/30">
            <Wallet className="h-6 w-6 text-white" />
          </span>
          <CardTitle className="text-2xl tracking-tight">MyBudget</CardTitle>
          <CardDescription>
            Budżet kopertowy: nadaj każdej złotówce zadanie. Do rozdzielenia, kategorie, konta i przepływy.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleLogin} className="flex flex-col gap-4">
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
                required
              />
            </div>
            <Button type="submit" className="w-full" disabled={loading}>
              Zaloguj się
            </Button>
            <Button type="button" variant="outline" className="w-full" onClick={handleMagicLink}>
              Wyślij link logowania
            </Button>
          </form>
          <p className="mt-4 text-center text-sm text-muted-foreground">
            Nie masz konta?{" "}
            <Link
              href={nextPath === "/" ? "/register" : `/register?next=${encodeURIComponent(nextPath)}`}
              className="text-primary hover:underline"
            >
              Zarejestruj się
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
