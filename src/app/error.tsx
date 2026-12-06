"use client";

import { Button } from "@/components/ui/button";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="text-2xl font-bold">Coś poszło nie tak</h1>
      <p className="max-w-md text-sm text-muted-foreground">
        Wystąpił nieoczekiwany błąd aplikacji. Spróbuj ponownie — jeśli problem wraca, odśwież stronę
        albo wróć do budżetu.
      </p>
      {error.digest && <p className="text-xs text-muted-foreground">Kod błędu: {error.digest}</p>}
      <div className="flex gap-2">
        <Button onClick={reset}>Spróbuj ponownie</Button>
        <Button variant="outline" onClick={() => (window.location.href = "/budget")}>
          Wróć do budżetu
        </Button>
      </div>
    </div>
  );
}
