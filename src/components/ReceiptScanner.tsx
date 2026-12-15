"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Upload, X, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ImageFileButton } from "@/components/ImageFileButton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCreateTransaction } from "@/hooks/use-transactions";
import { useFamily } from "@/hooks/use-family";
import { createClient } from "@/lib/supabase/client";
import { useQuery } from "@tanstack/react-query";
import type { OcrReceiptResult } from "@/lib/types";
import { formatCurrency } from "@/lib/format";
import { rasterizeImageFile } from "@/lib/rasterize-image";
import { buildReceiptTransaction } from "@/lib/receipt-transaction";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface ReceiptScannerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function matchCategory(
  hint: string,
  categories: Array<{ id: string; name: string; group_name: string }>
): string {
  if (!hint) return "";
  const h = hint.toLowerCase();
  return (
    categories.find(
      (c) =>
        c.name.toLowerCase().includes(h) ||
        h.includes(c.name.toLowerCase()) ||
        c.group_name.toLowerCase().includes(h) ||
        h.includes(c.group_name.toLowerCase())
    )?.id ?? ""
  );
}

export function ReceiptScanner({ open, onOpenChange }: ReceiptScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [processingError, setProcessingError] = useState<string | null>(null);
  const [preview, setPreview] = useState<OcrReceiptResult | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [accountId, setAccountId] = useState("");
  // per-item category: index → category id
  const [itemCategories, setItemCategories] = useState<Record<number, string>>({});
  // per-item name edits
  const [itemNames, setItemNames] = useState<Record<number, string>>({});
  // per-item amount edits
  const [itemAmounts, setItemAmounts] = useState<Record<number, string>>({});

  const { data: familyData } = useFamily();
  const createTransaction = useCreateTransaction();
  const supabase = createClient();

  const { data: categories } = useQuery({
    queryKey: ["categories", familyData?.family.id],
    enabled: open && !!familyData?.family.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("budget_categories")
        .select("*")
        .eq("family_id", familyData!.family.id)
        .order("sort_order");
      return data ?? [];
    },
  });

  const { data: accounts } = useQuery({
    queryKey: ["accounts", familyData?.family.id],
    enabled: open && !!familyData?.family.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("accounts")
        .select("*")
        .eq("family_id", familyData!.family.id);
      return data ?? [];
    },
  });

  const stopStream = () => {
    const video = videoRef.current;
    const stream = video?.srcObject as MediaStream | null;
    stream?.getTracks().forEach((t) => t.stop());
    if (video) video.srcObject = null;
  };

  const stopCamera = () => {
    stopStream();
    setCameraActive(false);
  };

  // Otwarcie/zamknięcie arkusza zaczyna od wyłączonej kamery; sam strumień gasi efekt poniżej.
  const [seenOpen, setSeenOpen] = useState(open);
  if (open !== seenOpen) {
    setSeenOpen(open);
    setCameraActive(false);
  }

  useEffect(() => {
    if (!open) stopStream();
    return () => stopStream();
  }, [open]);

  const startCamera = async () => {
    setProcessingError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      const message = "Kamera w przeglądarce jest niedostępna — użyj „Zrób zdjęcie” albo „Dołącz zdjęcie”.";
      setProcessingError(message);
      toast.error(message);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      setCameraActive(true);
    } catch (err) {
      const denied = err instanceof DOMException && err.name === "NotAllowedError";
      const message = denied
        ? "Brak zgody na kamerę — użyj „Zrób zdjęcie” albo „Dołącz zdjęcie”."
        : "Nie udało się uruchomić kamery — użyj „Zrób zdjęcie” albo „Dołącz zdjęcie”.";
      setProcessingError(message);
      toast.error(message);
    }
  };

  const processReceipt = async (source: Blob) => {
    setProcessing(true);
    setProcessingError(null);
    let blob: Blob;
    try {
      blob = (await rasterizeImageFile(source)).blob;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Nie udało się odczytać zdjęcia";
      setProcessingError(message);
      toast.error(message);
      setProcessing(false);
      return;
    }
    setPreviewUrl(URL.createObjectURL(blob));

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 90_000);

    try {
      const formData = new FormData();
      formData.append("file", blob, "receipt.jpg");

      const res = await fetch("/api/ocr", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.includes("application/json")) {
        throw new Error(
          res.status === 401
            ? "Sesja wygasła — zaloguj się ponownie"
            : `Nieoczekiwana odpowiedź serwera (${res.status})`
        );
      }

      const data: OcrReceiptResult = await res.json();
      if (!res.ok) throw new Error((data as unknown as { error: string }).error || "Błąd OCR");

      setPreview(data);
      stopCamera();

      // Auto-match categories for each item
      if (categories) {
        const cats: Record<number, string> = {};
        data.items?.forEach((item, idx) => {
          cats[idx] = matchCategory(item.category_hint, categories);
        });
        setItemCategories(cats);
      }

      if (accounts?.[0]) setAccountId(accounts[0].id);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.name === "AbortError"
            ? "Przetwarzanie trwało zbyt długo — spróbuj ponownie"
            : err.message
          : "Błąd przetwarzania";
      setProcessingError(message);
      toast.error(message);
    } finally {
      clearTimeout(timeoutId);
      setProcessing(false);
    }
  };

  const capturePhoto = () => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    ctx?.drawImage(video, 0, 0);
    canvas.toBlob((blob) => blob && processReceipt(blob), "image/jpeg", 0.9);
  };

  const handleSave = async () => {
    if (!preview || !accountId || !familyData?.family.id) return;

    const items = preview.items ?? [];
    const payload = buildReceiptTransaction({
      storeName: preview.store_name,
      date: preview.date,
      total: preview.total,
      receiptUrl: preview.receipt_url ?? null,
      accountId,
      items: items.map((item, i) => ({
        name: itemNames[i] ?? item.name,
        amount: parseFloat(itemAmounts[i] ?? "") || item.amount,
        category_id: itemCategories[i] || "",
      })),
    });

    try {
      await createTransaction.mutateAsync(payload);
      handleClose();
    } catch {
      /* toast from hook */
    }
  };

  const handleClose = () => {
    stopCamera();
    setPreview(null);
    setPreviewUrl(null);
    setItemCategories({});
    setItemNames({});
    setItemAmounts({});
    setProcessingError(null);
    onOpenChange(false);
  };

  const cashAccounts = accounts?.filter((a) => a.type === "cash") ?? [];
  const bankAccounts = accounts?.filter((a) => a.type !== "cash") ?? [];

  const editedItemsSum =
    preview?.items?.reduce(
      (sum, item, idx) => sum + (parseFloat(itemAmounts[idx] ?? "") || item.amount),
      0
    ) ?? 0;
  const sumMismatch =
    (preview?.items?.length ?? 0) > 0 &&
    Math.abs(editedItemsSum - (preview?.total ?? 0)) > 0.05;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
    >
      <DialogContent className="inset-x-0 bottom-0 top-auto max-h-[90dvh] w-full max-w-lg translate-x-0 translate-y-0 overflow-y-auto rounded-b-none rounded-t-2xl pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:inset-auto sm:bottom-auto sm:left-[50%] sm:top-[50%] sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-lg sm:pb-6">
        <DialogHeader>
          <DialogTitle>Skanuj paragon</DialogTitle>
        </DialogHeader>

        {!preview ? (
          <div className="space-y-4">
            <div
              className={cn(
                "relative overflow-hidden rounded-lg bg-muted",
                cameraActive ? "aspect-[3/4]" : "flex min-h-[8.5rem] items-center justify-center py-8"
              )}
            >
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className={cn("h-full w-full object-cover", !cameraActive && "hidden")}
              />
              {!cameraActive && (
                <div className="flex flex-col items-center justify-center gap-2 px-4 text-center">
                  <Camera className="h-10 w-10 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">
                    Zrób zdjęcie aparatem albo dołącz zdjęcie z galerii
                  </p>
                </div>
              )}
            </div>
            <canvas ref={canvasRef} className="hidden" />

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {cameraActive ? (
                <Button onClick={capturePhoto} className="w-full" disabled={processing}>
                  <Camera className="mr-2 h-4 w-4" />
                  Zrób zdjęcie
                </Button>
              ) : (
                <ImageFileButton
                  variant="default"
                  className="w-full"
                  disabled={processing}
                  capture="environment"
                  aria-label="Zrób zdjęcie paragonu"
                  onFile={(file) => void processReceipt(file)}
                >
                  <Camera className="mr-2 h-4 w-4" />
                  Zrób zdjęcie
                </ImageFileButton>
              )}
              <ImageFileButton
                className="w-full"
                disabled={processing}
                aria-label="Dołącz zdjęcie paragonu"
                onFile={(file) => void processReceipt(file)}
              >
                <Upload className="mr-2 h-4 w-4" />
                Dołącz zdjęcie
              </ImageFileButton>
            </div>
            {!cameraActive && (
              <Button
                type="button"
                variant="ghost"
                className="hidden w-full sm:inline-flex"
                disabled={processing}
                onClick={() => void startCamera()}
              >
                Kamera w przeglądarce
              </Button>
            )}

            {processing && (
              <p className="text-center text-sm text-muted-foreground">
                Przetwarzanie paragonu...
              </p>
            )}
            {processingError && !processing && (
              <p className="text-center text-sm text-destructive">{processingError}</p>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {/* Receipt image + header */}
            <div className="flex items-start gap-3">
              {previewUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewUrl}
                  alt="Paragon"
                  className="h-20 w-16 shrink-0 rounded object-cover border"
                />
              )}
              <div className="flex-1 space-y-2">
                <div>
                  <Label>Sklep</Label>
                  <Input
                    value={preview.store_name}
                    onChange={(e) => setPreview({ ...preview, store_name: e.target.value })}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label>Data</Label>
                    <Input
                      type="date"
                      value={preview.date}
                      onChange={(e) => setPreview({ ...preview, date: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label>Suma</Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={preview.total}
                      onChange={(e) =>
                        setPreview({ ...preview, total: parseFloat(e.target.value) })
                      }
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Account */}
            <div>
              <Label>Konto / gotówka</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger>
                  <SelectValue placeholder="Wybierz skąd płacisz" />
                </SelectTrigger>
                <SelectContent>
                  {cashAccounts.length > 0 && (
                    <>
                      <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">💵 Gotówka</div>
                      {cashAccounts.map((a) => (
                        <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
                      ))}
                    </>
                  )}
                  {bankAccounts.length > 0 && (
                    <>
                      <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">🏦 Konto bankowe</div>
                      {bankAccounts.map((a) => (
                        <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
                      ))}
                    </>
                  )}
                </SelectContent>
              </Select>
            </div>

            {/* Items */}
            {(preview.items?.length ?? 0) > 0 ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">
                  Pozycje paragonu ({preview.items!.length})
                </p>
                {sumMismatch && (
                  <p className="rounded-lg border border-yellow-500/40 bg-yellow-500/10 p-2 text-xs text-yellow-600 dark:text-yellow-500">
                    Suma pozycji ({formatCurrency(editedItemsSum)}) różni się od sumy
                    paragonu ({formatCurrency(preview.total)}) — OCR mógł źle odczytać
                    kwoty, sprawdź je przed zapisem.
                  </p>
                )}
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {preview.items!.map((item, idx) => (
                    <div key={idx} className="rounded-lg border p-3 space-y-2 bg-muted/30">
                      <div className="flex items-start gap-2">
                        <div className="flex-1 min-w-0">
                          <Input
                            className="h-7 text-sm"
                            value={itemNames[idx] ?? item.name}
                            onChange={(e) =>
                              setItemNames((prev) => ({ ...prev, [idx]: e.target.value }))
                            }
                          />
                        </div>
                        <div className="w-24 shrink-0">
                          <Input
                            className="h-7 text-sm text-right"
                            type="number"
                            step="0.01"
                            value={itemAmounts[idx] ?? item.amount}
                            onChange={(e) =>
                              setItemAmounts((prev) => ({ ...prev, [idx]: e.target.value }))
                            }
                          />
                        </div>
                      </div>
                      <Select
                        value={itemCategories[idx] ?? ""}
                        onValueChange={(val) =>
                          setItemCategories((prev) => ({ ...prev, [idx]: val }))
                        }
                      >
                        <SelectTrigger className="h-7 text-xs">
                          <SelectValue placeholder="Wybierz kategorię…" />
                        </SelectTrigger>
                        <SelectContent>
                          {categories?.map((c) => (
                            <SelectItem key={c.id} value={c.id}>
                              {c.icon} {c.group_name} / {c.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Pozycje zostaną zapisane jako jedna transakcja z podziałem na koperty.
                </p>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                Brak pozycji — zostanie zapisana jedna transakcja na kwotę {formatCurrency(preview.total)}
              </div>
            )}

            {preview.raw_text && (
              <details className="rounded-lg border bg-muted/30 p-2 text-xs">
                <summary className="cursor-pointer text-muted-foreground">
                  Surowy odczyt OCR (diagnostyka)
                </summary>
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-tight">
                  {preview.raw_text}
                </pre>
              </details>
            )}

            <div className="flex gap-2 pt-1">
              <Button variant="outline" onClick={() => setPreview(null)} className="flex-1">
                <X className="mr-2 h-4 w-4" />
                Ponów
              </Button>
              <Button
                onClick={handleSave}
                className="flex-1"
                disabled={createTransaction.isPending || !accountId}
              >
                <Check className="mr-2 h-4 w-4" />
                Zapisz
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
