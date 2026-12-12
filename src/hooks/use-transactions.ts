"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { formatTransactionDeleteCount } from "@/lib/format";
import { monthRange, parseYearMonthFromDate } from "@/lib/money";
import { visibleLedgerTransactions } from "@/lib/transaction-list";
import type { BudgetMonthData, Transaction } from "@/lib/types";
import type { TransactionInput, TransferInput } from "@/lib/validators";

interface TransactionFilters {
  accountId?: string;
  categoryId?: string;
  year?: number;
  month?: number;
  userId?: string;
}

export function useTransactions(filters: TransactionFilters = {}) {
  const supabase = createClient();

  return useQuery({
    queryKey: ["transactions", filters],
    queryFn: async () => {
      const pageSize = 1000;
      const rows: Transaction[] = [];
      let offset = 0;

      while (true) {
        let query = supabase
          .from("transactions")
          .select("*, account:accounts(*), category:budget_categories(*)")
          .order("date", { ascending: false })
          .order("created_at", { ascending: false });
        if (filters.accountId) query = query.eq("account_id", filters.accountId);
        if (filters.categoryId) query = query.eq("category_id", filters.categoryId);
        if (filters.userId) query = query.eq("added_by", filters.userId);
        if (filters.year && filters.month) {
          const { start, end } = monthRange(filters.year, filters.month);
          query = query.gte("date", start).lt("date", end);
        }
        const { data, error } = await query.range(offset, offset + pageSize - 1);
        if (error) throw error;
        rows.push(...((data ?? []) as Transaction[]));
        if ((data ?? []).length < pageSize) break;
        offset += pageSize;
        if (offset >= pageSize * 20) break;
      }

      const transactions = visibleLedgerTransactions(rows, filters.accountId);

      const userIds = Array.from(
        new Set(transactions.map((t) => t.added_by).filter(Boolean))
      ) as string[];
      if (userIds.length > 0) {
        const { data: profiles } = await supabase.from("profiles").select("*").in("id", userIds);
        const profileById = new Map((profiles ?? []).map((p) => [p.id, p]));
        for (const t of transactions) {
          t.profile = t.added_by ? profileById.get(t.added_by) : undefined;
        }
      }

      const ids = transactions.map((t) => t.id).filter(Boolean);
      const splitRows: Array<{ transaction_id: string; category_id: string; amount: number }> = [];
      const splitChunk = 200;
      for (let i = 0; i < ids.length; i += splitChunk) {
        const { data } = await supabase
          .from("transaction_category_splits")
          .select("transaction_id, category_id, amount")
          .in("transaction_id", ids.slice(i, i + splitChunk));
        if (data?.length) splitRows.push(...data);
      }
      if (splitRows.length) {
        const byTx = new Map<string, NonNullable<Transaction["category_splits"]>>();
        for (const row of splitRows) {
          const list = byTx.get(row.transaction_id) ?? [];
          list.push({ category_id: row.category_id, amount: Number(row.amount) });
          byTx.set(row.transaction_id, list);
        }
        for (const t of transactions) {
          t.category_splits = byTx.get(t.id);
        }
      }
      return transactions;
    },
  });
}

export function useCreateTransaction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: TransactionInput) => {
      const res = await fetch("/api/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Nie udało się dodać transakcji");
      return data as Transaction;
    },
    onMutate: async (input) => {
      const ym = parseYearMonthFromDate(input.date);
      if (!ym) return;
      const key = ["budget", ym.year, ym.month] as const;
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<BudgetMonthData>(key);
      if (!previous) return { previous, key };
      const next = structuredClone(previous);
      if (Number(input.amount) > 0) {
        let refunded = false;
        if (input.category_id) {
          const add = Number(input.amount);
          for (const group of next.groups) {
            for (const row of group.categories) {
              if (row.category.id !== input.category_id) continue;
              row.activity += add;
              row.available += add;
              group.activity += add;
              group.available += add;
              next.totalActivity += add;
              next.totalAvailable += add;
              refunded = true;
            }
          }
        }
        next.onBudgetBalance += Number(input.amount);
        if (next.onBudgetCash != null) next.onBudgetCash += Number(input.amount);
        if (!refunded) {
          next.incomeThisMonth += Number(input.amount);
          next.readyToAssign += Number(input.amount);
        }
      } else {
        const lines = input.category_splits?.length
          ? input.category_splits
          : input.category_id
            ? [{ category_id: input.category_id, amount: Math.abs(Number(input.amount)) }]
            : [];
        for (const line of lines) {
          for (const group of next.groups) {
            for (const row of group.categories) {
              if (row.category.id !== line.category_id) continue;
              const add = -Math.abs(Number(line.amount));
              row.activity += add;
              row.available += add;
              group.activity += add;
              group.available += add;
              next.totalActivity += add;
              next.totalAvailable += add;
            }
          }
        }
        next.onBudgetBalance += Number(input.amount);
        if (next.onBudgetCash != null) next.onBudgetCash += Number(input.amount);
      }
      queryClient.setQueryData(key, next);
      return { previous, key };
    },
    onError: (err, _input, context) => {
      if (context?.previous && context.key) {
        queryClient.setQueryData(context.key, context.previous);
      }
      toast.error(err instanceof Error ? err.message : "Nie udało się dodać transakcji");
    },
    onSuccess: () => {
      toast.success("Transakcja dodana");
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["account-history"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      queryClient.invalidateQueries({ queryKey: ["settle"] });
    },
  });
}

export function useCreateTransfer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: TransferInput) => {
      const post = async () => {
        const res = await fetch("/api/transactions/transfer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
        const data = await res.json();
        return { res, data };
      };
      let { res, data } = await post();
      const err = typeof data.error === "string" ? data.error : "";
      if (!res.ok && /transfer_account_id|transfer_id|schema cache|PGRST204/i.test(err)) {
        await fetch("/api/setup/repair-transfer", { method: "POST" }).catch(() => undefined);
        ({ res, data } = await post());
      }
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Błąd transferu");
      return data;
    },
    onSuccess: () => {
      toast.success("Transfer zapisany");
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["account-history"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd transferu"),
  });
}

export function useUpdateTransaction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, ...patch }: { id: string } & Partial<TransactionInput>) => {
      const res = await fetch(`/api/transactions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Błąd zapisu");
      return data;
    },
    onSuccess: () => {
      toast.success("Zapisano zmiany");
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["transaction-detail"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["account-history"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Błąd zapisu"),
  });
}

export function useDeleteTransaction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/transactions/${id}`, { method: "DELETE" });
      const text = await res.text();
      let data: { error?: string; ok?: boolean } = {};
      if (text) {
        try {
          data = JSON.parse(text) as { error?: string; ok?: boolean };
        } catch {
          data = {};
        }
      }
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Błąd usuwania");
      return data;
    },
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ["transactions"] });
      const previous = queryClient.getQueriesData<Transaction[]>({ queryKey: ["transactions"] });
      queryClient.setQueriesData<Transaction[]>({ queryKey: ["transactions"] }, (current) =>
        current ? current.filter((row) => row.id !== id) : current
      );
      return { previous };
    },
    onError: (err, _id, context) => {
      for (const [key, data] of context?.previous ?? []) {
        queryClient.setQueryData(key, data);
      }
      toast.error(err instanceof Error ? err.message : "Błąd usuwania");
    },
    onSuccess: () => {
      toast.success("Transakcja usunięta");
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["transaction-detail"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["account-history"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
    },
  });
}

/** Przelewy między własnymi kontami z wyciągów → jeden transfer zamiast wydatku i przychodu. */
export function usePairOwnTransfers() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/transactions/detect-transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auto: true }),
      });
      const data = (await res.json()) as { converted?: number; errors?: string[]; error?: string };
      if (!res.ok) throw new Error(data.error || "Nie udało się sparować przelewów");
      return { converted: data.converted ?? 0, errors: data.errors ?? [] };
    },
    onSuccess: ({ converted, errors }) => {
      if (converted > 0) {
        toast.success(`Sparowano przelewy między własnymi kontami: ${converted}`);
        queryClient.invalidateQueries();
      } else {
        toast.info("Nie znaleziono nowych przelewów własnych do sparowania");
      }
      if (errors.length) {
        toast.warning(`Części par nie udało się zapisać (${errors.length}): ${errors[0]?.slice(0, 160) ?? ""}`);
      }
    },
    onError: (error: Error) => toast.error(error.message),
  });
}

export function useApplyCategoryMap() {
  const queryClient = useQueryClient();
  const supabase = createClient();

  return useMutation({
    mutationFn: async (updates: Array<{ id: string; categoryId: string }>) => {
      const grouped = new Map<string, string[]>();
      for (const row of updates) {
        const ids = grouped.get(row.categoryId) ?? [];
        ids.push(row.id);
        grouped.set(row.categoryId, ids);
      }
      for (const [categoryId, ids] of Array.from(grouped.entries())) {
        const { error } = await supabase
          .from("transactions")
          .update({ category_id: categoryId })
          .in("id", ids);
        if (error) throw error;
      }
      // Zapis poszedł obok API — unieważnij serwerowy cache budżetu,
      // inaczej /api/budget serwuje stare koperty przez TTL.
      await fetch("/api/budget/invalidate", { method: "POST" }).catch(() => undefined);
      return updates.length;
    },
    onSuccess: (count) => {
      toast.success(count ? `Przypisano ${count} wg reguł payee` : "Brak dopasowań");
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
    },
    onError: () => toast.error("Nie udało się zastosować reguł"),
  });
}

export function useBulkDeleteTransactions() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (ids: string[]) => {
      const res = await fetch("/api/transactions/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const text = await res.text();
      let data: { error?: string; ok?: boolean; deleted?: number } = {};
      if (text) {
        try {
          data = JSON.parse(text) as { error?: string; ok?: boolean; deleted?: number };
        } catch {
          data = {};
        }
      }
      if (!res.ok) {
        throw new Error(typeof data.error === "string" ? data.error : "Nie udało się usunąć transakcji");
      }
      return { ...data, ids };
    },
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: ["transactions"] });
      const idSet = new Set(ids);
      const previous = queryClient.getQueriesData<Transaction[]>({ queryKey: ["transactions"] });
      queryClient.setQueriesData<Transaction[]>({ queryKey: ["transactions"] }, (current) => {
        if (!current) return current;
        const transferIds = new Set(
          current.filter((row) => idSet.has(row.id) && row.transfer_id).map((row) => row.transfer_id as string)
        );
        return current.filter(
          (row) => !idSet.has(row.id) && !(row.transfer_id && transferIds.has(row.transfer_id))
        );
      });
      return { previous };
    },
    onError: (err, _ids, context) => {
      for (const [key, data] of context?.previous ?? []) {
        queryClient.setQueryData(key, data);
      }
      toast.error(err instanceof Error ? err.message : "Nie udało się usunąć transakcji");
    },
    onSuccess: (data, ids) => {
      const count = data.deleted ?? ids.length;
      toast.success(`Usunięto ${formatTransactionDeleteCount(count)}`);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["account-history"] });
      queryClient.invalidateQueries({ queryKey: ["cashflow"] });
      queryClient.invalidateQueries({ queryKey: ["settle"] });
    },
  });
}

export function useBulkUpdateCategory() {
  const queryClient = useQueryClient();
  const supabase = createClient();

  return useMutation({
    mutationFn: async ({
      ids,
      categoryId,
    }: {
      ids: string[];
      categoryId: string;
    }) => {
      const { error } = await supabase
        .from("transactions")
        .update({ category_id: categoryId })
        .in("id", ids);
      if (error) throw error;
      // Zapis poszedł obok API — unieważnij serwerowy cache budżetu.
      await fetch("/api/budget/invalidate", { method: "POST" }).catch(() => undefined);
    },
    onSuccess: () => {
      toast.success("Kategorie zaktualizowane");
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["budget"] });
    },
    onError: () => toast.error("Błąd aktualizacji kategorii"),
  });
}
