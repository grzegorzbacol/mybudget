import type { LucideIcon } from "lucide-react";
import {
  ArrowLeftRight,
  BarChart3,
  CalendarCheck,
  CalendarRange,
  ClipboardCheck,
  FolderTree,
  History,
  Landmark,
  PiggyBank,
  Receipt,
  Scale,
  Settings,
  Sparkles,
  Upload,
  Users,
  Wallet,
  Waves,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  /** Krótsza etykieta do dolnego paska na telefonie. */
  short?: string;
  icon: LucideIcon;
  /** Jedno zdanie: co tu znajdę. Pokazywane w szufladzie „Więcej”. */
  hint?: string;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/** Nawigacja w jednym miejscu: pasek boczny, szuflada na telefonie i dolny pasek czytają to samo. */
export const NAV_GROUPS: NavGroup[] = [
  {
    title: "Przegląd",
    items: [
      { href: "/overview", label: "Podgląd roku", short: "Rok", icon: CalendarRange, hint: "Przychody, wydatki i saldo w całym roku" },
      { href: "/budget", label: "Budżet miesiąca", short: "Budżet", icon: Wallet, hint: "Koperty: plan i realizacja w miesiącu" },
      { href: "/summary", label: "Podsumowanie miesiąca", short: "Miesiąc", icon: CalendarCheck, hint: "Przychody, wydatki, kategorie i wnioski z miesiąca" },
      { href: "/reports", label: "Raporty", icon: BarChart3, hint: "Wykresy wydatków, trendy, eksport PDF" },
      { href: "/review", label: "Przegląd tygodnia", icon: ClipboardCheck, hint: "Rytuał tygodnia i analityka oszczędzania" },
    ],
  },
  {
    title: "Operacje",
    items: [
      { href: "/transactions", label: "Transakcje", icon: ArrowLeftRight, hint: "Rejestr wydatków, przychodów i transferów" },
      { href: "/payments", label: "Płatności", icon: Receipt, hint: "Rachunki cykliczne: do zapłaty i opłacone" },
      { href: "/cashflow", label: "Przepływy", icon: Waves, hint: "Plan vs fakt, prognoza salda, kiedy ciasno" },
      { href: "/import", label: "Import danych", short: "Import", icon: Upload, hint: "CSV/OFX z banku, zrzuty ekranu, Lidl Plus" },
    ],
  },
  {
    title: "Majątek",
    items: [
      { href: "/accounts", label: "Konta", icon: Landmark, hint: "Salda kont w budżecie i śledzonych" },
      { href: "/savings", label: "Oszczędności", icon: PiggyBank, hint: "Cele, postęp, fundusz awaryjny" },
      { href: "/wealth", label: "Wartość netto", icon: Scale, hint: "Aktywa minus zobowiązania, trend" },
    ],
  },
  {
    title: "Ustawienia",
    items: [
      { href: "/categories", label: "Kategorie", icon: FolderTree, hint: "Koperty, grupy i ikony" },
      { href: "/household", label: "Wspólny budżet", icon: Users, hint: "Domownicy, podziały i rozliczenia" },
      { href: "/history", label: "Historia zmian", icon: History, hint: "Dziennik każdej zmiany i importu" },
      { href: "/settings", label: "Konfiguracja", icon: Settings, hint: "Integracje, kopia zapasowa, reset" },
    ],
  },
];

export const SETUP_NAV: NavItem = { href: "/setup", label: "Kreator startu", icon: Sparkles, hint: "Salda początkowe albo dane przykładowe" };

export const ALL_NAV_ITEMS: NavItem[] = [...NAV_GROUPS.flatMap((group) => group.items), SETUP_NAV];

/** Pozycje dolnego paska na telefonie (reszta ląduje w „Więcej”). */
export const BOTTOM_NAV_HREFS = ["/overview", "/budget", "/transactions", "/cashflow"];

export function isNavActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function currentNavItem(pathname: string): NavItem | undefined {
  return ALL_NAV_ITEMS.find((item) => isNavActive(pathname, item.href));
}
