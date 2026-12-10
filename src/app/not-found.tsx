import Link from "next/link";
import { Button } from "@/components/ui/button";
import { BrandLogo, BrandWordmark } from "@/components/layout/BrandMark";

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-5 px-4 text-center">
      <div className="flex items-center gap-3">
        <BrandLogo size={44} />
        <BrandWordmark />
      </div>
      <div className="space-y-2">
        <p className="eyebrow">Błąd 404</p>
        <h1 className="text-2xl font-bold tracking-tight">Nie ma takiej strony</h1>
        <p className="max-w-md text-sm text-muted-foreground">
          Adres jest nieprawidłowy albo strona została przeniesiona.
        </p>
      </div>
      <Button asChild>
        <Link href="/overview">Wróć do podglądu roku</Link>
      </Button>
    </div>
  );
}
