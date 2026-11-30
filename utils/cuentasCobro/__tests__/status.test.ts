import { describe, it, expect } from "vitest";
import { canProcess, processBlocker } from "../status";

describe("cuenta de cobro status", () => {
  it("lets a supplier's go on unsigned, a client's only signed", () => {
    expect(canProcess({ type: "gasto", status: "pendiente" })).toBe(true);
    expect(canProcess({ type: "gasto", status: "firmada" })).toBe(true);
    expect(canProcess({ type: "ingreso", status: "pendiente" })).toBe(false);
    expect(canProcess({ type: "ingreso", status: "firmada" })).toBe(true);
  });

  it("never lets a rejected one go on, and says why", () => {
    expect(canProcess({ type: "gasto", status: "rechazada" })).toBe(false);
    expect(processBlocker({ type: "gasto", status: "rechazada" })).toBe("La cuenta de cobro fue rechazada.");
    expect(processBlocker({ type: "ingreso", status: "pendiente" })).toMatch(/firmada/);
    expect(processBlocker({ type: "gasto", status: "pendiente" })).toBeNull();
  });
});
