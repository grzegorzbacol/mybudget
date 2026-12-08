"use client";

import { useEffect, useMemo, useState } from "react";
import { Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCreateTransaction, useCreateTransfer, useUpdateTransaction } from "@/hooks/use-transactions";
import type { Transaction } from "@/lib/types";
import { todayIso } from "@/lib/format";
import { displayPayee } from "@/lib/display-payee";
import { categorySplitsValid } from "@/lib/category-splits";
import { useFamily, useFamilyMembers } from "@/hooks/use-family";
import { createClient } from "@/lib/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { isExpenseCategory, isOnBudget, isTransferTx } from "@/lib/budget";
import { customSplits, equalSplits, splitsMatchTotal } from "@/lib/splits";
import { buildPayeeCategoryRules, suggestCategoryForPayee } from "@/lib/categorize";
import { RECEIPTS_BUCKET, receiptObjectPath } from "@/lib/receipts";
import { rasterizeImageFile } from "@/lib/rasterize-image";
import { ReceiptPhoto } from "@/components/ReceiptPhoto";
import { AiCategoryPanel } from "@/components/transactions/AiCategoryPanel";
import { ImageFileButton } from "@/components/ImageFileButton";
import { cn } from "@/lib/utils";

interface TransactionFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prefill?: {
    payee?: string;
    amount?: number;
    date?: string;
    categoryId?: string;
    accountId?: string;
    receiptUrl?: string;
  };
  editTransaction?: Transaction | null;
  onPlanInstead?: () => void;
}

type EntryType = "expense" | "income" | "transfer";

export function TransactionForm({ open, onOpenChange, prefill, editTransaction, onPlanInstead }: TransactionFormProps) {
  const { data: familyData } = useFamily();
  const { data: members } = useFamilyMembers();
  const createTransaction = useCreateTransaction();
  const createTransfer = useCreateTransfer();
  const updateTransaction = useUpdateTransaction();
  const queryClient = useQueryClient();
  const supabase = createClient();

  const [type, setType] = useState<EntryType>(
    prefill?.amount != null && prefill.amount > 0 ? "income" : "expense"
  );
  const [payee, setPayee] = useState(prefill?.payee ?? "");
  const [amount, setAmount] = useState(prefill?.amount != null ? String(Math.abs(prefill.amount)) : "");
  const [date, setDate] = useState(prefill?.date ?? todayIso());
  const [memo, setMemo] = useState("");
  const [accountId, setAccountId] = useState(prefill?.accountId ?? "");
  const [toAccountId, setToAccountId] = useState("");
  const [categoryId, setCategoryId] = useState(prefill?.categoryId ?? "");
  const [splitMode, setSplitMode] = useState<"none" | "equal" | "custom">("none");
  const [splitUnit, setSplitUnit] = useState<"pln" | "pct">("pln");
  const [customAmounts, setCustomAmounts] = useState<Record<string, string>>({});
  const [paidBy, setPaidBy] = useState("");
  const [receiptUrl, setReceiptUrl] = useState(prefill?.receiptUrl ?? "");
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [envelopeSplit, setEnvelopeSplit] = useState(false);
  const [categoryLines, setCategoryLines] = useState<Array<{ category_id: string; amount: string }>>([
    { category_id: "", amount: "" },
    { category_id: "", amount: "" },
  ]);

  useEffect(() => {
    if (!open) return;
    const source = editTransaction
      ? {
          amount: editTransaction.amount,
          payee: editTransaction.payee,
          date: editTransaction.date.slice(0, 10),
          categoryId: editTransaction.category_id ?? "",
          accountId: editTransaction.account_id,
          receiptUrl: editTransaction.receipt_url ?? "",
        }
      : prefill;
    const isIncome = source?.amount != null && source.amount > 0;
    setType(editTransaction && isTransferTx(editTransaction) ? "transfer" : isIncome ? "income" : "expense");
    setPayee(
      editTransaction
        ? displayPayee(editTransaction.payee, editTransaction.memo)
        : (source?.payee ?? "")
    );
    setAmount(source?.amount != null ? String(Math.abs(source.amount)) : "");
    setDate(source?.date ?? todayIso());
    setCategoryId(source?.categoryId ?? "");
    setAccountId(source?.accountId ?? "");
    setReceiptUrl(source?.receiptUrl ?? "");
    setMemo(editTransaction?.memo ?? "");
    setToAccountId(editTransaction?.transfer_account_id ?? "");
    setSplitMode("none");
    setSplitUnit("pln");
    setCustomAmounts({});
    setEnvelopeSplit(false);
    setCategoryLines([
      { category_id: source?.categoryId ?? "", amount: source?.amount != null ? String(Math.abs(source.amount)) : "" },
      { category_id: "", amount: "" },
    ]);
    if (editTransaction?.id) {
      const client = createClient();
      void client
        .from("transaction_category_splits")
        .select("category_id, amount")
        .eq("transaction_id", editTransaction.id)
        .then(({ data }) => {
          if (data?.length) {
            setEnvelopeSplit(true);
            setCategoryLines(data.map((row) => ({ category_id: row.category_id, amount: String(row.amount) })));
          }
        });
    }
  }, [open, prefill, editTransaction]);

  const createDefaultAccount = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Konto główne", type: "checking", on_budget: true }),
      });
      const json = await res.json();
      if (!res.ok || !json?.id) {
        throw new Error(typeof json.error === "string" ? json.error : "Nie udało się utworzyć konta");
      }
      return json as { id: string };
    },
    onSuccess: (account) => {
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      setAccountId(account.id);
      toast.success("Utworzono Konto główne");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Nie udało się utworzyć konta"),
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

  const { data: payees } = useQuery({
    queryKey: ["payees", familyData?.family.id],
    enabled: open && !!familyData?.family.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("transactions")
        .select("payee, category_id, amount, date")
        .eq("family_id", familyData!.family.id)
        .order("created_at", { ascending: false })
        .limit(200);
      return data ?? [];
    },
  });
  const payeeNames = Array.from(new Set((payees ?? []).map((row) => row.payee).filter(Boolean)));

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

  const expenseCategories = (categories ?? []).filter(isExpenseCategory);
  const memberIds = useMemo(() => (members ?? []).map((m) => m.user_id), [members]);
  const currentUserId = familyData?.membership.user_id;

  useEffect(() => {
    if (!open) return;
    if (!accounts?.length) return;
    const onBudget = accounts.filter(isOnBudget);
    if (type !== "transfer" && accountId && !onBudget.some((a) => a.id === accountId)) {
      setAccountId(onBudget[0]?.id ?? "");
      return;
    }
    if (!accountId) {
      const checking = accounts.find((a) => a.type === "checking" && isOnBudget(a));
      setAccountId(checking?.id ?? onBudget[0]?.id ?? accounts[0].id);
    }
  }, [open, accounts, accountId, type]);

  useEffect(() => {
    if (!open) return;
    if (!paidBy && currentUserId) setPaidBy(currentUserId);
  }, [open, paidBy, currentUserId]);

  useEffect(() => {
    if (!open || type !== "expense" || categoryId || !payee.trim()) return;
    const rules = buildPayeeCategoryRules(payees ?? []);
    const suggested = suggestCategoryForPayee(payee, rules);
    if (suggested) setCategoryId(suggested);
  }, [open, type, payee, payees, categoryId]);

  useEffect(() => {
    if (splitMode !== "equal" || memberIds.length === 0) return;
    const abs = Math.abs(parseFloat(amount) || 0);
    const shares = equalSplits(memberIds, abs);
    setCustomAmounts(Object.fromEntries(shares.map((s) => [s.user_id, String(s.amount)])));
  }, [splitMode, amount, memberIds]);

  const fromAccount = accounts?.find((a) => a.id === accountId);
  const toAccount = accounts?.find((a) => a.id === toAccountId);
  const trackingTransfer =
    type === "transfer" && (fromAccount?.on_budget === false || toAccount?.on_budget === false);

  const handlePhotoUpload = async (file: File) => {
    if (!familyData?.family.id) return;
    setUploading(true);
    setReceiptPreview(URL.createObjectURL(file));
    try {
      const { blob, mime } = await rasterizeImageFile(file);
      const buffer = await blob.arrayBuffer();
      const fileName = receiptObjectPath(familyData.family.id, file.name, Date.now(), mime);
      const { data, error } = await supabase.storage
        .from(RECEIPTS_BUCKET)
        .upload(fileName, buffer, { contentType: mime, upsert: false });
      if (error) throw error;
      setReceiptUrl(data.path);
    } catch {
      toast.error("Nie udało się przesłać zdjęcia");
      setReceiptPreview(null);
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!familyData?.family.id) return;
    if (!accountId) {
      toast.error("Wybierz konto");
      return;
    }
    const absAmount = Math.abs(parseFloat(amount));
    if (!absAmount) {
      toast.error("Podaj kwotę");
      return;
    }
    const parsedLines = categoryLines
      .map((line) => ({ category_id: line.category_id, amount: Math.abs(parseFloat(line.amount.replace(",", ".")) || 0) }))
      .filter((line) => line.category_id && line.amount > 0);
    if (type === "expense" && envelopeSplit) {
      if (parsedLines.length < 2 || !categorySplitsValid(absAmount, parsedLines)) {
        toast.error("Podziel kwotę na koperty — suma musi się zgadzać");
        return;
      }
    } else if (type === "expense" && !categoryId) {
      toast.error("Wybierz kopertę");
      return;
    }
    if (type === "expense" && fromAccount && !isOnBudget(fromAccount)) {
      toast.error("Wydatek z koperty księguj na koncie w budżecie. Konto śledzone: transfer z koperty.");
      return;
    }

    if (type === "transfer") {
      if (!toAccountId) {
        toast.error("Wybierz konto docelowe");
        return;
      }
      await createTransfer.mutateAsync({
        from_account_id: accountId,
        to_account_id: toAccountId,
        amount: absAmount,
        date,
        memo,
        cleared: true,
        category_id: trackingTransfer ? categoryId || null : null,
        replace_transaction_id: editTransaction?.id,
      });
    } else {
      const numAmount = type === "expense" ? -absAmount : absAmount;
      let splits = undefined;
      if (type === "expense" && splitMode !== "none" && memberIds.length > 1) {
        splits =
          splitMode === "equal"
            ? equalSplits(memberIds, absAmount)
            : customSplits(
                memberIds.map((id) => {
                  const raw = parseFloat((customAmounts[id] ?? "0").replace(",", ".")) || 0;
                  return {
                    user_id: id,
                    amount: splitUnit === "pct" ? (absAmount * raw) / 100 : raw,
                  };
                }),
                absAmount
              );
        if (!splitsMatchTotal(splits, absAmount)) {
          toast.error("Suma udziałów musi być równa kwocie wydatku");
          return;
        }
      }
      const payload = {
        account_id: accountId,
        category_id:
          type === "income"
            ? selectedOnBudget && categoryId
              ? categoryId
              : null
            : envelopeSplit
              ? parsedLines[0]?.category_id
              : categoryId || null,
        amount: numAmount,
        payee,
        memo,
        date,
        source: "manual" as const,
        cleared: true,
        receipt_url: receiptUrl || null,
        paid_by: paidBy || currentUserId || null,
        splits,
        category_splits: type === "expense" && envelopeSplit ? parsedLines : undefined,
      };
      if (editTransaction) {
        await updateTransaction.mutateAsync({ id: editTransaction.id, ...payload });
      } else {
        await createTransaction.mutateAsync(payload);
      }
    }

    onOpenChange(false);
  };

  const listedAccounts =
    type === "transfer" ? (accounts ?? []) : (accounts ?? []).filter(isOnBudget);
  const cashAccounts = listedAccounts.filter((a) => a.type === "cash");
  const bankAccounts = listedAccounts.filter((a) => a.type !== "cash");
  const pending =
    createTransaction.isPending || createTransfer.isPending || updateTransaction.isPending || uploading;
  const selectedOnBudget = fromAccount ? isOnBudget(fromAccount) : true;

  const accountOptions = (
    <>
      {cashAccounts.length > 0 && (
        <>
          <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">💵 Gotówka</div>
          {cashAccounts.map((a) => (
            <SelectItem key={a.id} value={a.id}>
              {a.name}
            </SelectItem>
          ))}
        </>
      )}
      {bankAccounts.length > 0 && (
        <>
          <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">🏦 Konto bankowe</div>
          {bankAccounts.map((a) => (
            <SelectItem key={a.id} value={a.id}>
              {a.name}
              {a.on_budget === false ? " (śledzone)" : ""}
            </SelectItem>
          ))}
        </>
      )}
    </>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          // Telefon: arkusz od dołu na całą szerokość. Nagłówek i przycisk zapisu
          // stoją w miejscu, przewija się tylko środek formularza.
          "inset-x-0 bottom-0 top-auto flex max-h-[92dvh] w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-t-2xl p-0",
          "data-[state=closed]:slide-out-to-left-0 data-[state=open]:slide-in-from-left-0 data-[state=closed]:slide-out-to-bottom-8 data-[state=open]:slide-in-from-bottom-8 data-[state=closed]:zoom-out-100 data-[state=open]:zoom-in-100",
          "sm:inset-x-auto sm:bottom-auto sm:left-[50%] sm:top-[50%] sm:max-h-[min(90dvh,48rem)] sm:max-w-lg sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-2xl"
        )}
      >
        <DialogHeader className="shrink-0 border-b px-4 py-4 pr-12 text-left sm:px-6">
          <DialogTitle>{editTransaction ? "Edytuj transakcję" : "Dodaj transakcję"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
            {(
              [
                ["expense", "Wydatek", "text-destructive"],
                ["income", "Przychód", "text-success"],
                ["transfer", "Transfer", "text-foreground"],
              ] as const
            ).map(([value, label, active]) => (
              <button
                key={value}
                type="button"
                onClick={() => setType(value)}
                className={`rounded-md py-1.5 text-sm font-medium transition-colors ${
                  type === value ? `bg-background shadow-sm ${active}` : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {type !== "transfer" && (
            <div>
              <Label>{type === "income" ? "Źródło przychodu" : "Sklep / odbiorca"}</Label>
              <Input
                list="payee-suggestions"
                value={payee}
                onChange={(e) => setPayee(e.target.value)}
                required
                placeholder={type === "income" ? "np. Wynagrodzenie" : "np. Biedronka"}
              />
              <datalist id="payee-suggestions">
                {payeeNames.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0">
              <Label>Kwota (PLN)</Label>
              <Input
                type="number"
                step="0.01"
                min="0"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                required
              />
            </div>
            <div className="min-w-0">
              <Label>Data</Label>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          {!editTransaction && date > todayIso() && (
            <p className="text-sm text-warning">
              Data w przyszłości. Zapis jako transakcja ruszy saldo i koperty od razu.
              {onPlanInstead ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="font-medium underline"
                    onClick={() => {
                      onOpenChange(false);
                      onPlanInstead();
                    }}
                  >
                    Zaplanuj zamiast tego
                  </button>
                  — plan nie księguje, dopóki go nie wprowadzisz.
                </>
              ) : null}
            </p>
          )}

          {(!accounts || accounts.length === 0) && (
            <div className="space-y-2 rounded-md border border-warning/40 px-3 py-2">
              <p className="text-sm text-warning">
                Nie masz jeszcze konta — bez niego nie da się dodać wydatku.
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={createDefaultAccount.isPending}
                onClick={() => createDefaultAccount.mutate()}
              >
                {createDefaultAccount.isPending ? "Tworzenie..." : "Utwórz Konto główne"}
              </Button>
            </div>
          )}

          <div>
            <Label>{type === "transfer" ? "Z konta" : "Konto"}</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger>
                <SelectValue placeholder="Wybierz konto" />
              </SelectTrigger>
              <SelectContent>{accountOptions}</SelectContent>
            </Select>
          </div>

          {type === "transfer" && (
            <div>
              <Label>Na konto</Label>
              <Select value={toAccountId} onValueChange={setToAccountId}>
                <SelectTrigger>
                  <SelectValue placeholder="Wybierz konto docelowe" />
                </SelectTrigger>
                <SelectContent>{accountOptions}</SelectContent>
              </Select>
            </div>
          )}

          {type === "transfer" && (
            <p className="text-sm text-muted-foreground">
              Przelew między kontami nie zwiększa <strong>Do rozdzielenia</strong> — suma pieniędzy zostaje ta sama.
            </p>
          )}
          {type === "transfer" && (fromAccount?.type === "credit" || toAccount?.type === "credit") && (
            <p className="text-sm text-muted-foreground">
              Spłata karty to przelew, nie wydatek. Kwota schodzi z kategorii „Płatność”, a nie drugi raz z kategorii zakupów i nie liczy się jako wydatek w raportach.
            </p>
          )}
          {type === "expense" && fromAccount?.type === "credit" && (
            <p className="text-sm text-muted-foreground">
              Zakup kartą zmniejsza wybraną kategorię. Pokryta kwota zostaje odłożona w „Płatność: {fromAccount.name}” na spłatę. To, czego kategoria nie pokryje, zostaje nowym długiem.
            </p>
          )}
          {type === "income" && selectedOnBudget && (
            <div>
              <Label>Zwrot do koperty (opcjonalnie)</Label>
              <Select value={categoryId || "rta"} onValueChange={(value) => setCategoryId(value === "rta" ? "" : value)}>
                <SelectTrigger>
                  <SelectValue placeholder="Do rozdzielenia" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="rta">Bez kategorii — Do rozdzielenia</SelectItem>
                  {expenseCategories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.icon} {c.group_name} / {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {type === "income" && (
            <p className="text-sm text-muted-foreground">
              {selectedOnBudget && categoryId ? (
                <>
                  Zwrot wraca do wybranej koperty i zmniejsza wydatki w tej kategorii. Nie zwiększa{" "}
                  <strong>Do rozdzielenia</strong> i nie liczy się jako przychód.
                </>
              ) : selectedOnBudget ? (
                <>
                  Przychód trafia do <strong>Do rozdzielenia</strong>. Potem przydzielasz go do kopert w budżecie.
                </>
              ) : (
                <>Przychód na koncie śledzonym nie zmienia Do rozdzielenia — tylko saldo tego konta.</>
              )}
            </p>
          )}
          {type === "expense" && (
            <p className="text-xs text-muted-foreground">
              Koperta schodzi z konta w budżecie. Inwestycje i inne śledzone: użyj transferu z koperty.
            </p>
          )}

          {(type === "expense" || trackingTransfer) && !envelopeSplit && (
            <div className="space-y-2">
              <div>
                <Label>{trackingTransfer ? "Kategoria (wyjście z budżetu)" : "Kategoria"}</Label>
                <Select value={categoryId} onValueChange={setCategoryId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Wybierz kategorię" />
                  </SelectTrigger>
                  <SelectContent>
                    {expenseCategories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.icon} {c.group_name} / {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {type === "expense" && (
                <AiCategoryPanel
                  payee={payee}
                  memo={memo}
                  amount={Math.abs(parseFloat(amount) || 0) || null}
                  disabled={pending}
                  onAssign={(id) => setCategoryId(id)}
                />
              )}
            </div>
          )}

          {type === "expense" && (
            <div className="space-y-2 rounded-md border p-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={envelopeSplit}
                  onChange={(e) => setEnvelopeSplit(e.target.checked)}
                />
                Podziel na kilka kopert (np. Jedzenie + Rozrywka)
              </label>
              {envelopeSplit &&
                categoryLines.map((line, index) => (
                  <div key={index} className="grid grid-cols-2 gap-2">
                    <Select
                      value={line.category_id}
                      onValueChange={(value) => {
                        const next = [...categoryLines];
                        next[index] = { ...next[index], category_id: value };
                        setCategoryLines(next);
                      }}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Koperta" />
                      </SelectTrigger>
                      <SelectContent>
                        {expenseCategories.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.icon} {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      value={line.amount}
                      placeholder="Kwota"
                      onChange={(e) => {
                        const next = [...categoryLines];
                        next[index] = { ...next[index], amount: e.target.value };
                        setCategoryLines(next);
                      }}
                    />
                  </div>
                ))}
              {envelopeSplit && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setCategoryLines([...categoryLines, { category_id: "", amount: "" }])}
                >
                  Dodaj kopertę
                </Button>
              )}
              {envelopeSplit && (
                <AiCategoryPanel
                  payee={payee}
                  memo={memo}
                  amount={Math.abs(parseFloat(amount) || 0) || null}
                  disabled={pending}
                  onAssign={(id) => {
                    setCategoryId(id);
                    setCategoryLines((lines) => {
                      const next = [...lines];
                      const empty = next.findIndex((line) => !line.category_id);
                      const index = empty >= 0 ? empty : 0;
                      next[index] = { ...next[index], category_id: id };
                      return next;
                    });
                  }}
                />
              )}
            </div>
          )}

          <div>
            <Label>Notatka</Label>
            <Input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Opcjonalnie" />
          </div>

          {type === "expense" && (members?.length ?? 0) > 1 && (
            <div className="space-y-2 rounded-lg border p-3">
              <div>
                <Label>Kto zapłacił</Label>
                <Select value={paidBy} onValueChange={setPaidBy}>
                  <SelectTrigger>
                    <SelectValue placeholder="Wybierz" />
                  </SelectTrigger>
                  <SelectContent>
                    {members?.map((m) => (
                      <SelectItem key={m.user_id} value={m.user_id}>
                        {m.profile?.display_name ?? "Domownik"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Podział między domowników</Label>
                <Select
                  value={splitMode}
                  onValueChange={(v) => setSplitMode(v as "none" | "equal" | "custom")}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Bez podziału (tylko budżet)</SelectItem>
                    <SelectItem value="equal">Równo</SelectItem>
                    <SelectItem value="custom">Własne kwoty / %</SelectItem>
                  </SelectContent>
                </Select>
                <p className="mt-1 text-xs text-muted-foreground">
                  Koperta i konto schodzą w całości. Podział służy do rozliczeń „kto komu”.
                </p>
              </div>
              {splitMode === "custom" && (
                <div className="flex gap-1 rounded-md bg-muted p-1 text-xs">
                  <button
                    type="button"
                    className={cn("flex-1 rounded py-1", splitUnit === "pln" && "bg-background shadow")}
                    onClick={() => setSplitUnit("pln")}
                  >
                    zł
                  </button>
                  <button
                    type="button"
                    className={cn("flex-1 rounded py-1", splitUnit === "pct" && "bg-background shadow")}
                    onClick={() => setSplitUnit("pct")}
                  >
                    %
                  </button>
                </div>
              )}
              {splitMode !== "none" && (
                <div className="space-y-2">
                  {members?.map((m) => (
                    <div key={m.user_id} className="flex items-center gap-2">
                      <Label className="w-28 truncate">{m.profile?.display_name ?? "Domownik"}</Label>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={customAmounts[m.user_id] ?? ""}
                        onChange={(e) =>
                          setCustomAmounts((prev) => ({ ...prev, [m.user_id]: e.target.value }))
                        }
                        disabled={splitMode === "equal"}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {type !== "transfer" && (
            <div>
              <Label>Zdjęcie paragonu (opcjonalnie)</Label>
              {receiptPreview ? (
                <div className="relative mt-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={receiptPreview}
                    alt="Paragon"
                    className="max-h-32 w-full rounded-lg border object-contain"
                  />
                  <button
                    type="button"
                    className="absolute right-1 top-1 rounded-full bg-background/80 p-0.5"
                    onClick={() => {
                      setReceiptPreview(null);
                      setReceiptUrl("");
                    }}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : receiptUrl ? (
                <div className="relative mt-1">
                  <ReceiptPhoto url={receiptUrl} className="max-h-32 w-full rounded-lg border object-contain" maxHeight={128} />
                  <button
                    type="button"
                    className="absolute right-1 top-1 rounded-full bg-background/80 p-0.5"
                    onClick={() => {
                      setReceiptPreview(null);
                      setReceiptUrl("");
                    }}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <ImageFileButton
                  variant="outline"
                  className="mt-1 w-full"
                  disabled={uploading}
                  aria-label="Dołącz zdjęcie paragonu"
                  onFile={(picked) => void handlePhotoUpload(picked)}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  {uploading ? "Wysyłanie…" : "Dodaj zdjęcie"}
                </ImageFileButton>
              )}
            </div>
          )}

          </div>
          <div className="shrink-0 border-t bg-card px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-4">
          <Button
            type="submit"
            className={`w-full ${type === "income" ? "bg-success hover:bg-success/90" : ""}`}
            disabled={pending || !accountId}
          >
            {pending
              ? "Zapisywanie..."
              : type === "income"
                ? "Zapisz przychód"
                : type === "transfer"
                  ? "Zapisz transfer"
                  : "Zapisz wydatek"}
          </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
