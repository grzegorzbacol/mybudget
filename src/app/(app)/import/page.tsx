"use client";

import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CsvImport } from "@/components/transactions/CsvImport";
import { BankScreenshotImport } from "@/components/transactions/BankScreenshotImport";
import { BANK_AIS_PROVIDERS } from "@/lib/bank-sync";
import { Button } from "@/components/ui/button";
import { RepairPayeesButton } from "@/components/transactions/RepairPayeesButton";
import { ImportDuplicatesButton } from "@/components/transactions/ImportDuplicatesButton";
import { useQuery } from "@tanstack/react-query";

export default function ImportPage() {
  const { data: ais } = useQuery({
    queryKey: ["bank-sync"],
    queryFn: async () => {
      const res = await fetch("/api/bank/sync");
      return res.json();
    },
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Import banku</h1>
        <p className="text-sm text-muted-foreground">
          mBank i inne: wgraj CSV albo OFX, albo screen historii. Żywe PSD2 (AIS) jest zaplanowane
          przez agregator — bez scrapowania banku.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">CSV / OFX (działa dziś)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
            <li>
              mBank: Płatności → Historia → <strong>Zestawienie operacji</strong> → CSV (nie „Lista
              operacji” — tam nie ma nazwy sklepu). Albo OFX/QFX z innego banku.
            </li>
            <li>Wybierz konto w budżecie, do którego trafią ruchy.</li>
            <li>
              Po imporcie przypisz koperty filtrem „Bez kategorii” albo przyciskiem „Zastosuj
              reguły” (ostatnia kategoria dla payee).
            </li>
            <li>
              Jeśli lista pokazuje tylko „ZAKUP PRZY UŻYCIU KARTY”: wgraj ten sam CSV jeszcze raz —
              uzupełnimy nazwy sklepów przy istniejących importach (ta sama data i kwota), bez
              utraty kategorii. Albo usuń zaznaczone importy i zaimportuj od nowa.
            </li>
          </ol>
          <p className="text-muted-foreground">Obsługiwane nagłówki: mBank, PKO, ING oraz ogólny CSV i OFX.</p>
          <div className="flex flex-wrap items-center gap-2">
            <CsvImport />
            <RepairPayeesButton />
            <ImportDuplicatesButton />
          </div>
          <p className="text-muted-foreground">
            „Sprawdź duplikaty” znajduje transakcje zaimportowane podwójnie (np. e-paragon Lidl
            Plus i ten sam zakup z CSV banku — ta sama kwota i data) i pozwala usunąć kopie.
          </p>
          <Button variant="outline" asChild>
            <Link href="/transactions?filter=uncategorized">Kolejka bez kategorii</Link>
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Screen historii (AI)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
            <li>Zrób czytelny screen listy operacji w aplikacji banku (pełne wiersze z datą i kwotą).</li>
            <li>Wybierz konto w budżecie i wgraj zdjęcie — AI wyciągnie operacje i dopasuje koperty.</li>
            <li>Sprawdź listę: edytuj payee/kategorię, pomiń duplikaty, zatwierdź zaznaczone.</li>
          </ol>
          <div className="flex flex-wrap items-center gap-2">
            <BankScreenshotImport />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Połączenie na żywo (PSD2 / AIS) — później</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            {typeof ais?.message === "string"
              ? ais.message
              : "Wymaga zgody banku i kluczy agregatora — ta wersja jeszcze tego nie obsługuje. Skorzystaj z importu CSV/OFX powyżej."}
          </p>
          <ul className="list-disc pl-4">
            {BANK_AIS_PROVIDERS.map((provider) => (
              <li key={provider.id}>
                {provider.name} ({provider.region}) — zaplanowane
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
