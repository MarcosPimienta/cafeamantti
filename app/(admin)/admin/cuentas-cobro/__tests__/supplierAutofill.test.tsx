// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const create = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ success: true })));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), usePathname: () => "/admin/cuentas-cobro" }));
vi.mock("@/utils/supabase/client", () => ({ createClient: () => ({}) }));
vi.mock("../actions", () => ({
  getCuentasCobro: async () => [],
  getClients: async () => [],
  getSuppliers: async () => [
    { id: "s1", name: "Tostadora Andina", document_number: "900123456", email: "pagos@andina.co", phone: "3001112233", bank_name: "Bancolombia", bank_account_type: "Ahorros", bank_account_number: "123-456" },
  ],
  getStockProducts: async () => [],
  createCuentaCobro: create,
  deleteCuentaCobro: async () => ({ success: true }),
  registerCuentaCobroExpense: async () => ({ success: true }),
  registerCuentaCobroIncome: async () => ({ success: true }),
}));
vi.mock("../SupportDocumentSiigo", () => ({ default: () => null }));
vi.mock("../CuentaCobroPayments", () => ({ default: () => null }));
vi.mock("../../settings/categories/useExpenseCategories", () => ({ useExpenseCategories: () => [] }));

import { AdminI18nProvider } from "@/app/(admin)/AdminI18n";
import CuentasCobroPage from "../page";

describe("new supplier cuenta de cobro", () => {
  it("fills the issuer with the supplier picked from the directory", async () => {
    render(<AdminI18nProvider locale="es"><CuentasCobroPage /></AdminI18nProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /Nueva|Crear/i }));
    const select = await screen.findByDisplayValue("-- Rellenar manualmente (o auto-registrar) --");
    await waitFor(() => expect(screen.getByRole("option", { name: /Tostadora Andina/ })).toBeTruthy());
    fireEvent.change(select, { target: { value: "s1" } });
    expect(screen.getByPlaceholderText("Ej. Juan Pérez")).toHaveProperty("value", "Tostadora Andina");
    expect(screen.getByPlaceholderText("correo@ejemplo.com")).toHaveProperty("value", "pagos@andina.co");

    // Its bank account goes into the cuenta de cobro, so the supplier doesn't type it again.
    fireEvent.change(screen.getByPlaceholderText("Descripción del servicio prestado..."), { target: { value: "Transporte" } });
    const [, price] = screen.getAllByRole("spinbutton");
    fireEvent.change(price, { target: { value: "50000" } });
    fireEvent.submit(price.closest("form")!);
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][1]).toMatchObject({ issuer_name: "Tostadora Andina", bank_name: "Bancolombia", bank_account_type: "Ahorros", bank_account_number: "123-456" });
  });
});
