"use client";

import { Button } from "@/components/ui/button";
import { BrandLogo, BrandWordmark } from "@/components/layout/BrandMark";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-5 px-4 text-center">
      <div className="flex items-center gap-3">
        <BrandLogo size={44} />
        <BrandWordmark />
      </div>
      <div className="space-y-2">
        <p className="eyebrow">Coś poszło nie tak</p>
        <h1 className="text-2xl font-bold tracking-tight">Nieoczekiwany błąd aplikacji</h1>
        <p className="max-w-md text-sm text-muted-foreground">
          Spróbuj ponownie — jeśli problem wraca, odśwież stronę albo wróć do podglądu roku.
        </p>
        {error.digest && <p className="text-xs text-muted-foreground">Kod błędu: {error.digest}</p>}
      </div>
      <div className="flex gap-2">
        <Button onClick={reset}>Spróbuj ponownie</Button>
        <Button variant="outline" onClick={() => (window.location.href = "/overview")}>
          Wróć do podglądu roku
        </Button>
      </div>
    </div>
  );
}
