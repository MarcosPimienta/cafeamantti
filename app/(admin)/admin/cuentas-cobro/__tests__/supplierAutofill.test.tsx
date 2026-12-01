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
  getStockProducts: async () => [{ id: "verde", product_code: "CAFV-001", product_name: "Café Verde", unit: "kg" }],
  createCuentaCobro: create,
  deleteCuentaCobro: async () => ({ success: true }),
  registerCuentaCobroExpense: async () => ({ success: true }),
  registerCuentaCobroIncome: async () => ({ success: true }),
}));
vi.mock("../SupportDocumentSiigo", () => ({ default: () => null }));
vi.mock("../CuentaCobroPayments", () => ({ default: () => null }));
vi.mock("../../settings/categories/useExpenseCategories", () => ({ useExpenseCategories: () => [] }));
vi.mock("../../inventory/bodegas/useWarehouses", () => {
  const warehouses = [{ id: "main", name: "Nueva Alejandría", is_default: true }, { id: "bod-maquila", name: "Café 11:11", is_default: false }];
  return { useWarehouses: () => ({ status: "ready", migrated: true, all: warehouses, warehouses, main: warehouses[0], maquila: warehouses[1], stock: {}, reload: () => {} }) };
});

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
    // It brings green coffee into the maquila's bodega.
    fireEvent.change(screen.getByLabelText("Producto que entra al inventario"), { target: { value: "verde" } });
    fireEvent.change(screen.getByLabelText("Bodega donde entra"), { target: { value: "bod-maquila" } });
    fireEvent.submit(price.closest("form")!);
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][2]).toEqual([expect.objectContaining({ inventory_id: "verde", inventory_warehouse_id: "bod-maquila" })]);
    expect(create.mock.calls[0][1]).toMatchObject({ issuer_name: "Tostadora Andina", bank_name: "Bancolombia", bank_account_type: "Ahorros", bank_account_number: "123-456" });
  });
});
