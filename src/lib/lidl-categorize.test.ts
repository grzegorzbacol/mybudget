import { describe, expect, it } from "vitest";
import { categorizeLidlItemNames, matchCategoryIds } from "./lidl-categorize";
import { categorizeLidlReceipt, fitSplitsToTotal } from "./lidl-sync";

const CATEGORIES = [
  { id: "cat-food", name: "Żywność" },
  { id: "cat-chem", name: "Chemia i higiena" },
  { id: "cat-alco", name: "Alkohol" },
];

describe("matchCategoryIds", () => {
  it("maps names to ids ignoring case and whitespace", () => {
    expect(matchCategoryIds(["żywność", " Alkohol ", "Nieznana", ""], CATEGORIES)).toEqual([
      "cat-food",
      "cat-alco",
      null,
      null,
    ]);
  });

  it("matches fuzzily like the OCR scanner: emoji, slashes, substrings, group names", () => {
    const cats = [
      { id: "cat-food", name: "🛒 Zakupy spożywcze", group_name: "Życie codzienne" },
      { id: "cat-chem", name: "Chemia / higiena", group_name: "Życie codzienne" },
      { id: "cat-fuel", name: "Paliwo", group_name: "Transport" },
    ];
    expect(matchCategoryIds(["Zakupy spożywcze", "Chemia", "zywnosc i chemia"], cats)).toEqual([
      "cat-food",
      "cat-chem",
      // "zywnosc i chemia" nie zawiera się w żadnej nazwie — ale i tak nie
      // powinno spaść na grupę innej koperty
      null,
    ]);
    // nazwa grupy jako zapasowe dopasowanie
    expect(matchCategoryIds(["Transport"], cats)).toEqual(["cat-fuel"]);
  });
});

describe("categorizeLidlItemNames", () => {
  it("returns null without a client", async () => {
    expect(await categorizeLidlItemNames(["Mleko"], CATEGORIES, null)).toBeNull();
  });

  it("asks once for unique names and maps answers back", async () => {
    const prompts: string[] = [];
    const fake = {
      chat: {
        completions: {
          create: async (req: { messages: Array<{ content: string }> }) => {
            prompts.push(req.messages[1].content);
            return {
              choices: [
                { message: { content: JSON.stringify({ categories: ["Żywność", "Alkohol"] }) } },
              ],
            };
          },
        },
      },
    };
    const map = await categorizeLidlItemNames(
      ["Mleko", "Piwo", "Mleko"],
      CATEGORIES,
      fake as never
    );
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toBe("1. Mleko\n2. Piwo");
    expect(map?.get("Mleko")).toBe("cat-food");
    expect(map?.get("Piwo")).toBe("cat-alco");
  });

  it("splits names into chunks and keeps partial results when one chunk fails", async () => {
    let call = 0;
    const fake = {
      chat: {
        completions: {
          create: async () => {
            call += 1;
            if (call === 2) throw new Error("boom");
            return {
              choices: [{ message: { content: JSON.stringify({ categories: ["Żywność"] }) } }],
            };
          },
        },
      },
    };
    const map = await categorizeLidlItemNames(["Mleko", "Piwo"], CATEGORIES, fake as never, 1);
    expect(call).toBe(2);
    expect(map?.get("Mleko")).toBe("cat-food");
    expect(map?.has("Piwo")).toBe(false);
  });

  it("returns null when the answer has the wrong length", async () => {
    const fake = {
      chat: {
        completions: {
          create: async () => ({
            choices: [{ message: { content: JSON.stringify({ categories: ["Żywność"] }) } }],
          }),
        },
      },
    };
    expect(await categorizeLidlItemNames(["Mleko", "Piwo"], CATEGORIES, fake as never)).toBeNull();
  });
});

describe("fitSplitsToTotal", () => {
  it("passes splits through when they already sum to the total", () => {
    const lines = [
      { category_id: "cat-food", amount: 10 },
      { category_id: "cat-chem", amount: 5 },
    ];
    expect(fitSplitsToTotal(lines, 15)).toEqual(lines);
  });

  it("closes a Lidl Plus coupon gap on the largest envelope", () => {
    const lines = [
      { category_id: "cat-food", amount: 10 },
      { category_id: "cat-chem", amount: 5 },
    ];
    // kupon -3 zł: suma pozycji 15, paragon 12
    expect(fitSplitsToTotal(lines, 12)).toEqual([
      { category_id: "cat-food", amount: 7 },
      { category_id: "cat-chem", amount: 5 },
    ]);
  });

  it("gives up when the gap would zero out the largest envelope", () => {
    expect(fitSplitsToTotal([{ category_id: "cat-food", amount: 3 }], 0)).toBeNull();
  });
});

describe("categorizeLidlReceipt", () => {
  const receipt = {
    total: 20,
    items: [
      { name: "Mleko", amount: 12 },
      { name: "Płyn do naczyń", amount: 8 },
    ],
  };
  const mapping = new Map([
    ["Mleko", "cat-food"],
    ["Płyn do naczyń", "cat-chem"],
  ]);

  it("falls back to history category without a mapping", () => {
    expect(categorizeLidlReceipt(receipt, null, "cat-food")).toEqual({
      mainCategoryId: "cat-food",
      splits: null,
    });
  });

  it("builds splits and picks the largest envelope as main", () => {
    const out = categorizeLidlReceipt(receipt, mapping, null);
    expect(out.mainCategoryId).toBe("cat-food");
    expect(out.splits).toEqual([
      { category_id: "cat-food", amount: 12 },
      { category_id: "cat-chem", amount: 8 },
    ]);
  });

  it("skips splits when some item is unmatched but keeps the dominant category", () => {
    const partial = new Map([["Mleko", "cat-food"]]);
    expect(categorizeLidlReceipt(receipt, partial, null)).toEqual({
      mainCategoryId: "cat-food",
      splits: null,
    });
  });

  it("merges one-category receipts without splits", () => {
    const sameCat = new Map([
      ["Mleko", "cat-food"],
      ["Płyn do naczyń", "cat-food"],
    ]);
    expect(categorizeLidlReceipt(receipt, sameCat, null)).toEqual({
      mainCategoryId: "cat-food",
      splits: null,
    });
  });
});
