import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="text-2xl font-bold">Nie ma takiej strony</h1>
      <p className="max-w-md text-sm text-muted-foreground">
        Adres jest nieprawidłowy albo strona została przeniesiona.
      </p>
      <Button asChild>
        <Link href="/budget">Wróć do budżetu</Link>
      </Button>
    </div>
  );
}
