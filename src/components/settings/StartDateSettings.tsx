"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFamily } from "@/hooks/use-family";

export function StartDateSettings() {
  const { data: familyData } = useFamily();
  const queryClient = useQueryClient();
  const saved = familyData?.family.start_date ?? "";
  const [startDate, setStartDate] = useState(saved);
  // Zapisana data z serwera (po wczytaniu, zapisie, wyłączeniu) nadpisuje pole.
  const [seenSaved, setSeenSaved] = useState(saved);
  if (saved !== seenSaved) {
    setSeenSaved(saved);
    setStartDate(saved);
  }

  const save = useMutation({
    mutationFn: async (value: string | null) => {
      const res = await fetch("/api/family", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start_date: value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Błąd");
      return data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["family"] });
      toast.success(
        data.start_date ? `Data startu: ${data.start_date}` : "Data startu wyłączona"
      );
    },
    onError: (err) => toast.error(err.message),
  });

  const dirty = startDate !== saved;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Data startu</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p>
          Transakcje sprzed tej daty są pomijane przy imporcie CSV/OFX, screenach banku i
          synchronizacji Lidl Plus. Transakcje dodawane ręcznie nie mają ograniczenia.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <Label htmlFor="start-date">Importuj od</Label>
            <Input
              id="start-date"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="mt-1 w-44"
            />
          </div>
          <Button
            onClick={() => save.mutate(startDate || null)}
            disabled={!dirty || save.isPending}
          >
            {save.isPending ? "Zapisuję..." : "Zapisz"}
          </Button>
          {saved && (
            <Button
              variant="outline"
              onClick={() => save.mutate(null)}
              disabled={save.isPending}
            >
              Wyłącz
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
