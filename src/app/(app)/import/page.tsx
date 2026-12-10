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
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Explainer } from "@/components/Explainer";

export default function ImportPage() {
  const { data: ais } = useQuery({
    queryKey: ["bank-sync"],
    queryFn: async () => {
      const res = await fetch("/api/bank/sync");
      return res.json();
    },
  });

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Operacje"
        title="Import danych finansowych"
        description="mBank i inne banki: CSV albo OFX, zrzut ekranu historii, albo automat (Enable Banking, Lidl Plus) z Konfiguracji."
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Plik CSV / OFX <Badge variant="success">działa dziś</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            Obsługiwane nagłówki: mBank, PKO, ING oraz ogólny CSV i OFX. Ruchy trafią na wybrane konto w budżecie.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <CsvImport />
            <RepairPayeesButton />
            <ImportDuplicatesButton />
            <Button variant="outline" asChild>
              <Link href="/transactions?filter=uncategorized">Kolejka bez kategorii</Link>
            </Button>
          </div>
          <Explainer title="Krok po kroku">
            <ol className="list-decimal space-y-1 pl-4">
              <li>
                mBank: Płatności → Historia → <strong>Zestawienie operacji</strong> → CSV (nie „Lista operacji” — tam nie ma
                nazwy sklepu). Albo OFX/QFX z innego banku.
              </li>
              <li>Wybierz konto w budżecie, do którego trafią ruchy.</li>
              <li>
                Po imporcie przypisz koperty filtrem <strong>„Bez kategorii”</strong> albo przyciskiem „Zastosuj reguły”
                (ostatnia kategoria dla odbiorcy).
              </li>
              <li>
                Jeśli lista pokazuje tylko „ZAKUP PRZY UŻYCIU KARTY”: wgraj ten sam CSV jeszcze raz — uzupełnimy nazwy
                sklepów przy istniejących importach (ta sama data i kwota), bez utraty kategorii.
              </li>
            </ol>
            <p>
              <strong>„Sprawdź duplikaty”</strong> znajduje transakcje zaimportowane podwójnie (np. e-paragon Lidl Plus i ten
              sam zakup z CSV banku — ta sama kwota i data) i pozwala usunąć kopie.
            </p>
          </Explainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Zrzut ekranu historii <Badge variant="info">AI</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            Zrób czytelny screen listy operacji w aplikacji banku (pełne wiersze z datą i kwotą). AI wyciągnie operacje i
            dopasuje koperty; przed zapisem sprawdzisz listę, pominiesz duplikaty i zatwierdzisz zaznaczone.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <BankScreenshotImport />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Połączenie na żywo (PSD2 / AIS) <Badge variant="neutral">plan</Badge>
          </CardTitle>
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
