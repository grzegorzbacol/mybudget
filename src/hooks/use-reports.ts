"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/http";
import type { MonthlyReport } from "@/lib/types";
import type { YearlyReport } from "@/lib/yearly-report";
import type { MonthSummary } from "@/lib/month-summary";

export function useYearlyReport(year: number, enabled = true) {
  return useQuery<YearlyReport>({
    queryKey: ["reports", "yearly", year],
    queryFn: () => fetchJson<YearlyReport>(`/api/reports/yearly?year=${year}`, undefined, 20_000),
    placeholderData: keepPreviousData,
    retry: 1,
    enabled,
  });
}

export function useMonthlyReport(year: number, month: number, enabled = true) {
  return useQuery<MonthlyReport>({
    queryKey: ["reports", year, month],
    queryFn: () => fetchJson<MonthlyReport>(`/api/reports/monthly?year=${year}&month=${month}`, undefined, 20_000),
    placeholderData: keepPreviousData,
    retry: 1,
    enabled,
  });
}

export function useMonthSummary(year: number, month: number, enabled = true) {
  return useQuery<MonthSummary>({
    queryKey: ["reports", "summary", year, month],
    queryFn: () => fetchJson<MonthSummary>(`/api/reports/summary?year=${year}&month=${month}`, undefined, 20_000),
    placeholderData: keepPreviousData,
    retry: 1,
    enabled,
  });
}
