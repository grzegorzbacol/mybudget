import { describe, expect, it } from "vitest";
import { searchCategories } from "./category-search";

const categories = [
  { name: "Restauracje", group_name: "Jedzenie" },
  { name: "Żywność", group_name: "Jedzenie" },
  { name: "Paliwo", group_name: "Samochód" },
];
const names = (query: string) => searchCategories(categories, query).map((c) => c.name);

describe("searchCategories", () => {
  it("returns everything for an empty query", () => {
    expect(names("  ")).toHaveLength(3);
  });
  it("ignores case and Polish diacritics", () => {
    expect(names("zywn")).toEqual(["Żywność"]);
  });
  it("matches the group and several words", () => {
    expect(names("samoch pal")).toEqual(["Paliwo"]);
  });
  it("puts names starting with the query first", () => {
    expect(searchCategories([{ name: "Opłaty za auto" }, { name: "Auto" }], "auto")[0].name).toBe("Auto");
  });
});
