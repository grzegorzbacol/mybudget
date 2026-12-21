"use client";

import { useId, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import { searchCategories } from "@/lib/category-search";
import { cn } from "@/lib/utils";

export type CategoryOption = { id: string; name: string; group_name?: string | null; icon?: string | null };

interface CategoryComboboxProps {
  categories: CategoryOption[];
  /** Id wybranej kategorii; pusty napis = nic (albo opcja `emptyLabel`). */
  value: string;
  onChange: (id: string) => void;
  placeholder?: string;
  /** Dodaje na górze listy pozycję czyszczącą wybór. */
  emptyLabel?: string;
  "aria-label"?: string;
}

const label = (c: CategoryOption) => [c.icon, c.name].filter(Boolean).join(" ");

/**
 * Pole z wyszukiwarką kategorii. Lista rozwija się w układzie formularza (bez portalu),
 * więc przewija się razem z oknem dialogowym i nie ucina jej klawiatura telefonu.
 */
export function CategoryCombobox({
  categories,
  value,
  onChange,
  placeholder = "Wybierz kategorię",
  emptyLabel,
  "aria-label": ariaLabel,
}: CategoryComboboxProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);

  const selected = categories.find((c) => c.id === value);
  const selectedText = selected ? label(selected) : (emptyLabel ?? "");
  const matches: Array<CategoryOption | null> = [
    ...(emptyLabel && !query.trim() ? [null] : []),
    ...searchCategories(categories, query),
  ];

  const show = () => {
    if (open) return;
    setQuery("");
    setHighlight(0);
    setOpen(true);
  };

  const pick = (option: CategoryOption | null) => {
    onChange(option?.id ?? "");
    setOpen(false);
  };

  const move = (next: number) => {
    const index = Math.max(0, Math.min(next, matches.length - 1));
    setHighlight(index);
    document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) show();
      else move(highlight + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter" && open) {
      // Enter wybiera kategorię, nie wysyła formularza.
      event.preventDefault();
      if (matches.length > 0) pick(matches[highlight] ?? matches[0]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div className="min-w-0">
      <div className="relative">
        <Input
          role="combobox"
          aria-label={ariaLabel ?? placeholder}
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && matches.length > 0 ? `${listId}-${highlight}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          className="pr-9"
          value={open ? query : selectedText}
          placeholder={open ? selectedText || "Szukaj kategorii…" : placeholder}
          onFocus={show}
          onClick={show}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            setQuery(e.target.value);
            setHighlight(0);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
        />
        <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 opacity-50" />
      </div>
      {open && (
        <ul
          id={listId}
          role="listbox"
          className="mt-1 max-h-56 overflow-y-auto overscroll-contain rounded-md border bg-popover p-1 text-sm shadow-md"
          // Klik w listę nie może zabrać fokusu z pola, inaczej lista znika przed wyborem.
          onMouseDown={(e) => e.preventDefault()}
        >
          {matches.map((option, index) => (
            <li
              key={option?.id ?? "empty"}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={(option?.id ?? "") === value}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-2",
                index === highlight && "bg-accent text-accent-foreground"
              )}
              onMouseMove={() => setHighlight(index)}
              onClick={() => pick(option)}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{option ? label(option) : emptyLabel}</span>
                {option?.group_name ? (
                  <span className="block truncate text-xs text-muted-foreground">{option.group_name}</span>
                ) : null}
              </span>
              {(option?.id ?? "") === value && <Check className="h-4 w-4 shrink-0" />}
            </li>
          ))}
          {matches.length === 0 && <li className="px-2 py-3 text-muted-foreground">Brak takiej kategorii</li>}
        </ul>
      )}
    </div>
  );
}
