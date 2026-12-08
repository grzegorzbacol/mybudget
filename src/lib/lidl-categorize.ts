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
 * Przy kilkuset nazwach w jednym wywołaniu model myli się w liczbie elementów
 * albo ucina JSON — mniejsze paczki odpowiadają niezawodnie.
 */
const CATEGORIZE_CHUNK_SIZE = 60;

async function categorizeChunk(
  client: OpenAI,
  chunk: string[],
  categories: CategoryOption[]
): Promise<(string | null)[] | null> {
  const completion = await client.chat.completions.create({
    model: VISION_MODEL,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content: `Przypisujesz produkty z paragonów Lidla do kopert budżetu domowego. Zwróć JSON {"categories": string[]} o długości dokładnie ${chunk.length} — i-ty element to kategoria i-tego produktu z listy. Kategoria MUSI być dokładnie jedną z: ${categories
          .map((c) => `"${c.name}"`)
          .join(", ")}. Wybierz najlepiej pasującą; jeśli żadna nie pasuje, użyj "".`,
      },
      {
        role: "user",
        content: chunk.map((name, i) => `${i + 1}. ${name}`).join("\n"),
      },
    ],
  });
  const parsed = JSON.parse(completion.choices[0]?.message?.content ?? "{}") as {
    categories?: unknown;
  };
  if (!Array.isArray(parsed.categories) || parsed.categories.length !== chunk.length) {
    return null;
  }
  return matchCategoryIds(parsed.categories.map(String), categories);
}

/**
 * Jedna kategoria dla każdej nazwy produktu (brak w mapie = nie dopasowano).
 * Nazwy idą do modelu w paczkach; padnięta paczka jest pomijana. Zwraca null
 * tylko, gdy kategoryzacja jest niedostępna w całości (brak klucza, wszystkie
 * paczki padły) — wtedy synchronizacja używa kategorii z historii.
 */
export async function categorizeLidlItemNames(
  names: string[],
  categories: CategoryOption[],
  client: OpenAI | null = getOpenAIClient(),
  chunkSize: number = CATEGORIZE_CHUNK_SIZE
): Promise<Map<string, string> | null> {
  if (!client || names.length === 0 || categories.length === 0) return null;

  const unique = Array.from(new Set(names.map((n) => n.trim()).filter(Boolean)));
  if (unique.length === 0) return null;

  const result = new Map<string, string>();
  let anyChunkOk = false;
  for (let start = 0; start < unique.length; start += chunkSize) {
    const chunk = unique.slice(start, start + chunkSize);
    try {
      const ids = await categorizeChunk(client, chunk, categories);
      if (!ids) {
        console.warn(
          `[lidl-sync] kategoryzacja LLM: paczka ${start / chunkSize + 1} ma niezgodną długość — pomijam`
        );
        continue;
      }
      anyChunkOk = true;
      chunk.forEach((name, i) => {
        const id = ids[i];
        if (id) result.set(name, id);
      });
    } catch (error) {
      console.warn(
        `[lidl-sync] kategoryzacja LLM: paczka ${start / chunkSize + 1} nie powiodła się:`,
        error instanceof Error ? error.message : error
      );
    }
  }
  return anyChunkOk ? result : null;
}
