import { describe, it, expect } from "vitest";
import { packagingFor, defaultPackaging, cleanRecipe, isJarredCoffee, isBulkInstantCoffee, canHaveRecipe, recipeFromConsumption } from "../packaging";

describe("packaging recipes", () => {
  it("defaults to the bag plus the profile sticker", () => {
    expect(defaultPackaging("CAFT-HON-250G")).toEqual([
      { code: "EMP-BOLSA-HON-250G", qty: 1 },
      { code: "STK-AMT-HON", qty: 1 },
    ]);
    expect(packagingFor("CAFT-250G")).toMatchObject({ custom: false });
    expect(defaultPackaging("CAFT-001")).toEqual([]); // bulk is not packed
  });

  it("a saved recipe wins, including 'no sticker' and 'no packaging at all'", () => {
    const recipes = {
      "CAFT-2K5": [{ code: "EMP-BOLSA-FIR-2K5", qty: 1 }],
      "CAFT-125G": [],
    };
    expect(packagingFor("CAFT-2K5", recipes)).toEqual({ lines: [{ code: "EMP-BOLSA-FIR-2K5", qty: 1 }], custom: true });
    expect(packagingFor("CAFT-125G", recipes)).toEqual({ lines: [], custom: true });
    expect(packagingFor("CAFT-250G", recipes).custom).toBe(false);
  });

  it("cleans user input: drops blanks and zero quantities, merges duplicates", () => {
    expect(
      cleanRecipe([
        { code: " STK-AMT-FIR ", qty: "1" },
        { code: "STK-AMT-FIR", qty: 1 },
        { code: "", qty: 3 },
        { code: "ETQ-CAFE", qty: 0 },
        { code: "EMP-BOLSA", qty: "abc" },
      ])
    ).toEqual([{ code: "STK-AMT-FIR", qty: 2 }]);
  });
});

describe("jarred coffee", () => {
  it("lets roasted and jarred coffee have a recipe, nothing else", () => {
    expect(isJarredCoffee("CAFS-200G")).toBe(true);
    expect(isJarredCoffee("CAFT-250G")).toBe(false);
    expect(canHaveRecipe("CAFS-200G")).toBe(true);
    expect(canHaveRecipe("CAFT-MIC-250G")).toBe(true);
    expect(canHaveRecipe("EMP-FRASCO-200")).toBe(false);
    expect(canHaveRecipe(null)).toBe(false);
  });

  it("keeps the bulk freeze-dried coffee (kg) apart from the jars", () => {
    expect(isBulkInstantCoffee("CAFS-LIO-001")).toBe(true);
    expect(isBulkInstantCoffee("CAFS-LIO-50G")).toBe(false);
    expect(isJarredCoffee("CAFS-LIO-001")).toBe(false);
    expect(canHaveRecipe("CAFS-LIO-001")).toBe(false);
  });

  it("has no default packaging: its recipe is all it consumes", () => {
    expect(packagingFor("CAFS-200G").lines).toEqual([]);
  });

  it("turns what an alta consumed into one unit's recipe", () => {
    expect(
      recipeFromConsumption(
        [
          { code: "CAFS-001", qty: 2.4 },
          { code: "EMP-FRASCO", qty: 12 },
          { code: "EMP-FRASCO", qty: 0 },
          { code: "ETQ-SOL", qty: 12 },
        ],
        12
      )
    ).toEqual([
      { code: "CAFS-001", qty: 0.2 },
      { code: "EMP-FRASCO", qty: 1 },
      { code: "ETQ-SOL", qty: 1 },
    ]);
    expect(recipeFromConsumption([{ code: "X", qty: 1 }], 0)).toEqual([]);
  });
});
