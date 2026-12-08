"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function ResetDataSettings() {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const router = useRouter();

  const reset = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/setup/reset", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Błąd");
      return data;
    },
    onSuccess: () => {
      setOpen(false);
      queryClient.invalidateQueries();
      toast.success("Dane wyzerowane — możesz zaczynać od nowa");
      router.push("/budget");
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Zacznij od zera</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p>
          Usuwa wszystkie transakcje, paragony Lidl, przypisania w kopertach, cele, płatności
          cykliczne i rozliczenia oraz zeruje salda kont. Zostają konta, koperty, członkowie
          rodziny i połączenie z Lidl Plus.
        </p>
        <Button variant="destructive" onClick={() => setOpen(true)}>
          <Trash2 className="mr-2 h-4 w-4" />
          Wyzeruj wszystkie dane
        </Button>

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Wyzerować wszystkie dane?</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              Tego nie da się cofnąć. Wszystkie transakcje, paragony, cele, płatności cykliczne i
              rozliczenia znikną, a salda kont wrócą do zera. Jeśli chcesz zachować historię,
              pobierz najpierw kopię JSON w sekcji „Kopia zapasowa”.
            </p>
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button variant="outline">Anuluj</Button>
              </DialogClose>
              <Button
                variant="destructive"
                onClick={() => reset.mutate()}
                disabled={reset.isPending}
              >
                {reset.isPending ? "Zeruję..." : "Tak, wyzeruj"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
