import type OpenAI from "openai";
import { getOpenAIClient, VISION_MODEL } from "./openai-client";

/**
 * Kategoryzacja pozycji paragonów Lidl Plus: jedno zbiorcze wywołanie LLM na
 * synchronizację (unikalne nazwy produktów → nazwa koperty z listy rodziny),
 * ten sam wzorzec co category_hints w OCR paragonów.
 */

export type CategoryOption = { id: string; name: string };

/** Mapuje odpowiedzi modelu (nazwy kategorii) z powrotem na id kopert. */
export function matchCategoryIds(
  hints: string[],
  categories: CategoryOption[]
): (string | null)[] {
  const byName = new Map(categories.map((c) => [c.name.trim().toLowerCase(), c.id]));
  return hints.map((hint) => byName.get(hint.trim().toLowerCase()) ?? null);
}

/**
 * Jedna kategoria dla każdej nazwy produktu (null = model nie dopasował).
 * Zwraca null, gdy kategoryzacja jest niedostępna (brak klucza, błąd API,
 * niezgodna odpowiedź) — wtedy synchronizacja używa kategorii z historii.
 */
export async function categorizeLidlItemNames(
  names: string[],
  categories: CategoryOption[],
  client: OpenAI | null = getOpenAIClient()
): Promise<Map<string, string> | null> {
  if (!client || names.length === 0 || categories.length === 0) return null;

  const unique = Array.from(new Set(names.map((n) => n.trim()).filter(Boolean)));
  if (unique.length === 0) return null;

  try {
    const completion = await client.chat.completions.create({
      model: VISION_MODEL,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: `Przypisujesz produkty z paragonów Lidla do kopert budżetu domowego. Zwróć JSON {"categories": string[]} o długości dokładnie ${unique.length} — i-ty element to kategoria i-tego produktu z listy. Kategoria MUSI być dokładnie jedną z: ${categories
            .map((c) => `"${c.name}"`)
            .join(", ")}. Wybierz najlepiej pasującą; jeśli żadna nie pasuje, użyj "".`,
        },
        {
          role: "user",
          content: unique.map((name, i) => `${i + 1}. ${name}`).join("\n"),
        },
      ],
    });
    const parsed = JSON.parse(completion.choices[0]?.message?.content ?? "{}") as {
      categories?: unknown;
    };
    if (!Array.isArray(parsed.categories) || parsed.categories.length !== unique.length) {
      return null;
    }
    const ids = matchCategoryIds(parsed.categories.map(String), categories);
    const result = new Map<string, string>();
    unique.forEach((name, i) => {
      const id = ids[i];
      if (id) result.set(name, id);
    });
    return result;
  } catch (error) {
    console.warn(
      "[lidl-sync] kategoryzacja LLM nie powiodła się:",
      error instanceof Error ? error.message : error
    );
    return null;
  }
}
