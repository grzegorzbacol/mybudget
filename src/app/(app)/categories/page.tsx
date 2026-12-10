"use client";

import { PageHeader } from "@/components/PageHeader";
import { Explainer } from "@/components/Explainer";
import { EnvelopesSettings } from "@/components/settings/EnvelopesSettings";
import { SectionErrorBoundary } from "@/components/SectionErrorBoundary";

export default function CategoriesPage() {
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Ustawienia"
        title="Kategorie i podkategorie"
        description="Dostosuj budżet do swojego stylu życia: grupy, koperty i ikony. Statystyki przy kopertach dotyczą bieżącego miesiąca."
      />
      <Explainer title="Grupy i koperty — jak to działa?">
        <p>
          <strong>Grupa</strong> (np. „Mieszkanie”) porządkuje koperty na liście i na wykresach struktury wydatków.{" "}
          <strong>Koperta</strong> (kategoria) to miejsce, do którego przydzielasz pieniądze i z którego schodzą wydatki.
        </p>
        <p>
          Koperty oznaczone jako <strong>przychód</strong> (np. Wynagrodzenie) zasilają „Do rozdzielenia” zamiast własnej puli.
          Kolejność zmienisz strzałkami albo przeciągając wiersz.
        </p>
      </Explainer>
      <SectionErrorBoundary fallbackTitle="Nie udało się pokazać kategorii">
        <EnvelopesSettings />
      </SectionErrorBoundary>
    </div>
  );
}
