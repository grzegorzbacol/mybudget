"use client";

import { useState } from "react";
import { Pencil, Receipt, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatCurrency } from "@/lib/format";
import { displayPayee } from "@/lib/display-payee";
import { cn } from "@/lib/utils";
import { isExpenseCategory, isTransferTx } from "@/lib/budget";
import { needsCardTopUpSource } from "@/lib/transfer-scan";
import { isOpeningBalanceTx } from "@/lib/opening-balance";
import { transferDirectionLabel } from "@/lib/transaction-list";
import type { Account, BudgetCategory, FamilyMember, Transaction } from "@/lib/types";
import { fetchJson } from "@/lib/http";
import { createClient } from "@/lib/supabase/client";
import {
  mergeTransactionDetail,
  showEnvelopeSplitList,
  visibleCategorySplits,
  type CategorySplitView,
  type ExpenseSplitView,
  type TransactionDetailView,
} from "@/lib/transaction-detail";
import { useCategories } from "@/hooks/use-categories";
import {
  useCreateTransfer,
  useDeleteTransaction,
  usePairOwnTransfers,
  useUpdateTransaction,
} from "@/hooks/use-transactions";
import {
  needsSubaccountTarget,
  SUBACCOUNT_TRANSFER_LABEL,
  VAT_SUBACCOUNT_NAME,
  type SubaccountTransferKind,
} from "@/lib/subaccount-detect";
import { TransactionForm } from "./TransactionForm";
import { AiCategoryPanel } from "./AiCategoryPanel";
import { ReceiptPhoto } from "@/components/ReceiptPhoto";
import { useFamily, useFamilyMembers } from "@/hooks/use-family";
import { useQuery } from "@tanstack/react-query";

interface TransactionDetailProps {
  transaction: Transaction | null;
  transactionId?: string | null;
  onOpenChange: (open: boolean) => void;
}

export function TransactionDetail({
  transaction,
  transactionId,
  onOpenChange,
}: TransactionDetailProps) {
  const id = transactionId ?? transaction?.id ?? null;
  const updateTx = useUpdateTransaction();
  const deleteTx = useDeleteTransaction();
  const [editing, setEditing] = useState(false);
  const { data: members } = useFamilyMembers();
  const { data: familyData } = useFamily();
  const { data: categoryList } = useCategories(!!id);
  const categories = categoryList?.categories ?? [];
  const supabase = createClient();

  const { data: accounts } = useQuery({
    queryKey: ["accounts", familyData?.family.id],
    enabled: !!familyData?.family.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("accounts")
        .select("id, name, type")
        .eq("family_id", familyData!.family.id);
      return (data ?? []) as Pick<Account, "id" | "name" | "type">[];
    },
  });

  // Inna transakcja (klik na liście, zmiana ?tx=) zawsze otwiera się w podglądzie, nie w edycji.
  const [seenId, setSeenId] = useState(id);
  if (id !== seenId) {
    setSeenId(id);
    setEditing(false);
  }

  const { data: hydrated } = useQuery({
    queryKey: ["transaction-detail", id],
    enabled: !!id,
    queryFn: () => fetchJson<TransactionDetailView>(`/api/transactions/${id}`),
  });

  const view: TransactionDetailView | null = (() => {
    if (hydrated?.id) return hydrated;
    if (!transaction?.id) return null;
    return mergeTransactionDetail(
      transaction,
      transaction.category_splits ?? [],
      [],
      (categories ?? []).map((c) => ({ id: c.id, name: c.name, icon: c.icon }))
    );
  })();

  const open = !!id && !editing;
  const display = view ?? (transaction?.id ? transaction : null);
  const categorySplits = visibleCategorySplits(
    view?.category_splits ?? display?.category_splits ?? []
  ).map((line) => {
    const cat =
      view?.category_splits?.find((row) => row.category_id === line.category_id)?.category ??
      (categories ?? []).find((c) => c.id === line.category_id);
    return { ...line, category: cat ?? null };
  });
  const expenseSplits = view?.expense_splits ?? [];

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) onOpenChange(false);
        }}
      >
        <DialogContent
          className={cn(
            "flex max-h-[min(92dvh,40rem)] w-[calc(100%-1rem)] max-w-md flex-col gap-0 overflow-hidden p-0",
            "bottom-20 top-auto translate-y-0 data-[state=open]:slide-in-from-bottom-3",
            "md:bottom-auto md:top-[50%] md:translate-y-[-50%] md:data-[state=open]:slide-in-from-top-[48%]"
          )}
        >
          <div className="overflow-y-auto overscroll-contain p-4 pb-6 sm:p-6">
            <DialogHeader className="pr-8">
              <DialogTitle className="flex items-center gap-2">
                <Receipt className="h-5 w-5" />
                Szczegóły transakcji
              </DialogTitle>
            </DialogHeader>

            {!display ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Ładowanie…</p>
            ) : (
              <TransactionDetailBody
                transaction={display}
                categorySplits={categorySplits}
                expenseSplits={expenseSplits}
                categories={(categories ?? []) as BudgetCategory[]}
                accounts={accounts}
                members={members}
                updateTx={updateTx}
                deleteTx={deleteTx}
                onClose={() => onOpenChange(false)}
                onEdit={() => setEditing(true)}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
      <TransactionForm
        open={editing}
        onOpenChange={(next) => {
          setEditing(next);
          if (!next) onOpenChange(false);
        }}
        editTransaction={display}
      />
    </>
  );
}

function TransactionDetailBody({
  transaction,
  categorySplits,
  expenseSplits,
  categories,
  accounts,
  members,
  updateTx,
  deleteTx,
  onClose,
  onEdit,
}: {
  transaction: Transaction;
  categorySplits: CategorySplitView[];
  expenseSplits: ExpenseSplitView[];
  categories: BudgetCategory[];
  accounts: Array<Pick<Account, "id" | "name" | "type">> | undefined;
  members: FamilyMember[] | undefined;
  updateTx: ReturnType<typeof useUpdateTransaction>;
  deleteTx: ReturnType<typeof useDeleteTransaction>;
  onClose: () => void;
  onEdit: () => void;
}) {
  const transfer = isTransferTx(transaction);
  const opening = isOpeningBalanceTx(transaction);
  const openingOutflow = opening && transaction.amount < 0;
  const isExpense = transaction.amount < 0 && !transfer && !opening;
  const isIncome = transaction.amount > 0 && !transfer;
  const title = displayPayee(transaction.payee, transaction.memo);
  const showRawPayee = title !== transaction.payee && transaction.memo !== transaction.payee;
  const envelopeSplitList = showEnvelopeSplitList(categorySplits);
  const subaccountKind = needsSubaccountTarget(transaction);
  const cardTopUp = needsCardTopUpSource(transaction);

  return (
    <div className="mt-4 space-y-4" data-testid="transaction-detail">
      <div className="rounded-lg bg-muted/50 p-4 text-center">
        <p
          className={cn(
            "text-3xl font-bold",
            transaction.amount < 0 ? "text-destructive" : "text-success"
          )}
        >
          {formatCurrency(transaction.amount)}
        </p>
        <p className="mt-1 text-lg font-medium">{title}</p>
        {showRawPayee && (
          <p className="break-all text-xs text-muted-foreground">{transaction.payee}</p>
        )}
        <p className="text-sm text-muted-foreground">{transaction.date}</p>
      </div>

      {transaction.cleared === false && (
        <div className="rounded-lg border border-amber-500/60 bg-amber-500/5 p-3 text-sm">
          <p className="font-medium text-amber-600 dark:text-amber-400">Blokada w banku</p>
          <p className="mt-1 text-muted-foreground">
            Bank widzi tę płatność, ale jeszcze jej nie zaksięgował (zwykle 1–3 dni robocze).
            Po zaksięgowaniu oznaczenie zniknie samo, a koperta zostanie. Jeśli bank zwolni
            blokadę bez obciążenia, transakcja zniknie przy synchronizacji.
          </p>
        </div>
      )}

      {subaccountKind && (
        <SubaccountTargetPanel
          kind={subaccountKind}
          transaction={transaction}
          accounts={accounts ?? []}
          onDone={onClose}
        />
      )}

      {cardTopUp && !subaccountKind && (
        <CardTopUpSourcePanel transaction={transaction} accounts={accounts ?? []} onDone={onClose} />
      )}

      {transaction.payment_unconfirmed && (
        <div className="rounded-lg border border-destructive/60 bg-destructive/5 p-3 text-sm">
          <p className="font-medium text-destructive">Nie znaleziono tej płatności w banku</p>
          <p className="mt-1 text-muted-foreground">
            Paragon trafił na domyślne konto Lidla, ale bank nie pokazał takiej płatności —
            prawdopodobnie zapłacono gotówką. Zmień konto transakcji (np. na gotówkowe),
            a podświetlenie zgaśnie. Jeśli bank zaksięguje ją później, konto poprawi się samo.
          </p>
        </div>
      )}

      <div className="space-y-2 text-sm">
        {isIncome && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Kategoria</span>
            <span className="font-medium">Do rozdzielenia</span>
          </div>
        )}
        {openingOutflow && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Kategoria</span>
            <span className="font-medium">Saldo konta</span>
          </div>
        )}
        {isExpense && envelopeSplitList ? (
          <div className="space-y-1">
            <span className="text-muted-foreground">Kategoria (podział)</span>
            {categorySplits.map((line, index) => (
              <div key={`${line.category_id}-${index}`} className="flex justify-between text-sm">
                <span className="font-medium">
                  {line.category ? `${line.category.icon} ${line.category.name}` : "Koperta"}
                </span>
                <span>{formatCurrency(Number(line.amount))}</span>
              </div>
            ))}
          </div>
        ) : isExpense ? (
          <div className="space-y-1">
            <span className="text-muted-foreground">Kategoria</span>
            <Select
              value={transaction.category_id ?? ""}
              onValueChange={(value) => updateTx.mutate({ id: transaction.id, category_id: value })}
            >
              <SelectTrigger>
                <SelectValue placeholder="Przypisz kategorię" />
              </SelectTrigger>
              <SelectContent>
                {categories.filter(isExpenseCategory).map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.icon} {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <AiCategoryPanel
              payee={transaction.payee}
              memo={transaction.memo}
              amount={Math.abs(transaction.amount)}
              disabled={updateTx.isPending}
              announce={false}
              onAssign={(categoryId) =>
                updateTx.mutateAsync({ id: transaction.id, category_id: categoryId })
              }
            />
          </div>
        ) : null}
        {transfer && (
          <div className="flex justify-between gap-3">
            <span className="shrink-0 text-muted-foreground">Kierunek</span>
            <span className="text-right font-medium">{transferDirectionLabel(transaction, accounts ?? [])}</span>
          </div>
        )}
        {transaction.account && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">{transfer ? "To konto" : "Konto"}</span>
            <span className="font-medium">
              {transaction.account.name}
              <span className="ml-1 text-xs capitalize text-muted-foreground">
                ({transaction.account.type === "cash" ? "gotówka" : transaction.account.type})
              </span>
            </span>
          </div>
        )}
        {transaction.memo && (
          <div className="flex justify-between gap-3">
            <span className="shrink-0 text-muted-foreground">Notatka</span>
            <span className="text-right font-medium">{transaction.memo}</span>
          </div>
        )}
        {transaction.profile?.display_name && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Dodał</span>
            <span className="font-medium">{transaction.profile.display_name}</span>
          </div>
        )}
        {isExpense && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Zapłacił</span>
            <span className="font-medium">
              {members?.find((m) => m.user_id === (transaction.paid_by ?? transaction.added_by))?.profile
                ?.display_name ?? "Domownik"}
            </span>
          </div>
        )}
        {isExpense && expenseSplits.length > 0 && (
          <div className="space-y-1">
            <span className="text-muted-foreground">Podział (kto komu)</span>
            {expenseSplits.map((share) => (
              <div key={share.user_id} className="flex justify-between text-xs">
                <span>
                  {members?.find((m) => m.user_id === share.user_id)?.profile?.display_name ?? "Domownik"}
                </span>
                <span>{formatCurrency(Number(share.amount))}</span>
              </div>
            ))}
            <p className="text-xs text-muted-foreground">Koperta i konto schodzą w całości.</p>
          </div>
        )}
        <div className="flex justify-between">
          <span className="text-muted-foreground">Źródło</span>
          <span className="font-medium">
            {transfer
              ? "Transfer"
              : opening
                ? "Saldo początkowe"
                : transaction.source === "ocr"
                ? "Skan paragonu"
                : transaction.source === "import"
                  ? "Import CSV/OFX"
                  : "Ręczne"}
          </span>
        </div>
      </div>

      {transaction.receipt_url && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Zdjęcie paragonu</p>
          <ReceiptPhoto url={transaction.receipt_url} />
        </div>
      )}

      <div className="flex gap-2">
        <Button variant="outline" className="flex-1" onClick={onClose}>
          <X className="mr-2 h-4 w-4" />
          Zamknij
        </Button>
        <Button variant="outline" onClick={onEdit}>
          <Pencil className="mr-2 h-4 w-4" />
          Edytuj
        </Button>
        <Button
          variant="destructive"
          disabled={deleteTx.isPending}
          onClick={async () => {
            try {
              await deleteTx.mutateAsync(transaction.id);
              onClose();
            } catch {
              /* toast from hook */
            }
          }}
        >
          <Trash2 className="mr-2 h-4 w-4" />
          {deleteTx.isPending ? "Usuwanie…" : "Usuń"}
        </Button>
      </div>
    </div>
  );
}

/**
 * Wiersz z wyciągu, który jest przelewem na własne subkonto (Cele mBanku,
 * rachunek VAT), a trafił do rejestru jako wydatek albo przychód. Użytkownik
 * wskazuje konto, a wiersz staje się transferem: −X to wpłata na tamto konto,
 * +X powrót z niego. Przelew VAT ma stałe konto docelowe — Subkonto VAT.
 */
/**
 * Zasilenie kartą („Apple Pay Top-Up by *7118”), dla którego automat nie ustalił
 * konta źródłowego: użytkownik wskazuje konto, wiersz staje się transferem.
 * Końcówkę karty warto też wpisać przy koncie (Konta → Edytuj), żeby następne
 * zasilenia parowały się same.
 */
function CardTopUpSourcePanel({
  transaction,
  accounts,
  onDone,
}: {
  transaction: Transaction;
  accounts: Array<Pick<Account, "id" | "name" | "type">>;
  onDone: () => void;
}) {
  const createTransfer = useCreateTransfer();
  const candidates = accounts.filter((account) => account.id !== transaction.account_id && account.type !== "cash");
  const [sourceId, setSourceId] = useState(candidates.length === 1 ? candidates[0]!.id : "");
  const source = candidates.find((account) => account.id === sourceId);

  const saveAsTransfer = async () => {
    if (!sourceId || !transaction.account_id) return;
    try {
      await createTransfer.mutateAsync({
        from_account_id: sourceId,
        to_account_id: transaction.account_id,
        amount: Math.abs(transaction.amount),
        date: transaction.date,
        memo: [transaction.payee, transaction.memo].filter(Boolean).join(" · "),
        cleared: transaction.cleared !== false,
        category_id: null,
        replace_transaction_id: transaction.id,
      });
      onDone();
    } catch {
      /* toast from hook */
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-destructive/60 bg-destructive/5 p-3 text-sm">
      <p className="font-medium text-destructive">Zasilenie kartą — to nie jest przychód</p>
      <p className="text-muted-foreground">
        Wpłata kartą (Apple Pay) z innego Twojego konta. Wskaż konto, z którego przyszła; żeby następne
        zasilenia tą kartą parowały się same, wpisz jej końcówkę przy tym koncie (Konta → Edytuj → Końcówki kart).
      </p>
      <div className="flex flex-wrap gap-2">
        <Select value={sourceId} onValueChange={setSourceId}>
          <SelectTrigger className="min-w-[200px] flex-1" aria-label="Konto źródłowe zasilenia">
            <SelectValue placeholder="Konto, z którego przyszły" />
          </SelectTrigger>
          <SelectContent>
            {candidates.map((account) => (
              <SelectItem key={account.id} value={account.id}>
                🏦 {account.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" disabled={!source || createTransfer.isPending} onClick={saveAsTransfer}>
          {createTransfer.isPending ? "Zapisywanie…" : "Zapisz jako transfer"}
        </Button>
      </div>
    </div>
  );
}

function SubaccountTargetPanel({
  kind,
  transaction,
  accounts,
  onDone,
}: {
  kind: SubaccountTransferKind;
  transaction: Transaction;
  accounts: Array<Pick<Account, "id" | "name" | "type">>;
  onDone: () => void;
}) {
  const createTransfer = useCreateTransfer();
  const routeVat = usePairOwnTransfers();
  const outflow = transaction.amount < 0;
  const candidates = accounts.filter((account) => account.id !== transaction.account_id);
  const savingsOnly = candidates.filter((account) => account.type === "savings");
  const [targetId, setTargetId] = useState(savingsOnly.length === 1 ? savingsOnly[0]!.id : "");
  const target = candidates.find((account) => account.id === targetId);
  const pending = createTransfer.isPending || routeVat.isPending;

  const saveAsTransfer = async () => {
    if (!targetId || !transaction.account_id) return;
    try {
      await createTransfer.mutateAsync({
        from_account_id: outflow ? transaction.account_id : targetId,
        to_account_id: outflow ? targetId : transaction.account_id,
        amount: Math.abs(transaction.amount),
        date: transaction.date,
        memo: [transaction.payee, transaction.memo].filter(Boolean).join(" · "),
        cleared: transaction.cleared !== false,
        category_id: null,
        replace_transaction_id: transaction.id,
      });
      onDone();
    } catch {
      /* toast from hook */
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-destructive/60 bg-destructive/5 p-3 text-sm">
      <p className="font-medium text-destructive">{SUBACCOUNT_TRANSFER_LABEL[kind]} — to nie jest {outflow ? "wydatek" : "przychód"}</p>
      {kind === "vat" ? (
        <>
          <p className="text-muted-foreground">
            Podzielona płatność: bank {outflow ? "odkłada VAT z faktury na rachunek VAT" : "zwraca VAT z rachunku VAT"}.
            Pieniądze zostają w firmie, więc to transfer {outflow ? "na" : "z"} konta „{VAT_SUBACCOUNT_NAME}”
            (powstaje samo przy pierwszym przeksięgowaniu).
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => routeVat.mutate(undefined, { onSuccess: ({ converted }) => converted > 0 && onDone() })}
          >
            {routeVat.isPending ? "Przeksięgowanie…" : `Przeksięguj na ${VAT_SUBACCOUNT_NAME}`}
          </Button>
        </>
      ) : (
        <>
          <p className="text-muted-foreground">
            {outflow
              ? "Pieniądze poszły na Twoje oszczędności (Cele w banku), nie do sklepu. Wskaż konto, na którym je trzymasz."
              : "Pieniądze wróciły z Twoich oszczędności (Cele w banku), to nie nowy przychód. Wskaż konto, z którego przyszły."}
          </p>
          <div className="flex flex-wrap gap-2">
            <Select value={targetId} onValueChange={setTargetId}>
              <SelectTrigger className="min-w-[200px] flex-1" aria-label="Konto oszczędności">
                <SelectValue placeholder={outflow ? "Konto, na które trafiły" : "Konto, z którego przyszły"} />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {account.type === "cash" ? "💵 " : account.type === "savings" ? "🐷 " : "🏦 "}
                    {account.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" disabled={!target || pending} onClick={saveAsTransfer}>
              {createTransfer.isPending ? "Zapisywanie…" : "Zapisz jako transfer"}
            </Button>
          </div>
          {candidates.length === 0 && (
            <p className="text-xs text-muted-foreground">
              Najpierw dodaj konto oszczędnościowe w zakładce Konta.
            </p>
          )}
        </>
      )}
    </div>
  );
}
