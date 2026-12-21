type SearchableCategory = { name: string; group_name?: string | null };

/** Małe litery bez polskich znaków: „zywnosc” znajduje „Żywność”. */
export function foldText(value: string): string {
  return value
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Każde słowo zapytania musi wystąpić w nazwie albo grupie. Trafienia od początku
 * nazwy idą pierwsze, reszta zachowuje kolejność z budżetu.
 */
export function searchCategories<T extends SearchableCategory>(categories: T[], query: string): T[] {
  const needle = foldText(query).trim();
  if (!needle) return categories;
  const words = needle.split(/\s+/);
  const hits = categories.filter((c) => {
    const haystack = foldText(`${c.group_name ?? ""} ${c.name}`);
    return words.every((word) => haystack.includes(word));
  });
  const starts = (c: T) => (foldText(c.name).startsWith(needle) ? 0 : 1);
  return hits.sort((a, b) => starts(a) - starts(b));
}
