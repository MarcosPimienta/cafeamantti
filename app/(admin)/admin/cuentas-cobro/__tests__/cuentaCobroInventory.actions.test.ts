import { describe, it, expect, vi, beforeEach } from "vitest";
import { createFakeClient, seedDB, ADMIN_ID, type FakeDB } from "@/test/fakeSupabase";

const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/utils/supabase/server", () => ({ createClient: async () => h.client }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { createCuentaCobro, deleteCuentaCobro, getCuentaCobroStock, getStockProducts, setCuentaCobroStock, updateCuentaCobro } from "../actions";

let db: FakeDB;
const stock = () => db.byId("inventory", "verde")!.current_stock;
const daniel = { issuer_name: "Daniel Ospina", issuer_document: "1037", issuer_email: "d@x.co", issuer_phone: "300", concept: "Café verde" };
// Daniel bills 598 kg of green coffee at $31.000/kg.
const verde = (over: Record<string, unknown> = {}) => ({ description: "Café verde Carmelita", quantity: 598, unit_price: 31000, total_price: 18538000, inventory_id: "verde", inventory_qty: 598, ...over });

beforeEach(() => {
  db = seedDB({
    inventory: [
      { id: "verde", product_code: "CAF-VERDE", product_name: "Café Verde", category: "cafe", unit: "kg", current_stock: 0 },
      { id: "maquila", product_code: "SRV-MAQ", product_name: "Maquila", category: "servicio", unit: "kg", current_stock: 0 },
    ],
  });
  h.client = createFakeClient(db, { id: ADMIN_ID });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a supplier's cuenta de cobro that brings coffee", () => {
  it("only products that keep stock can be picked", async () => {
    expect((await getStockProducts()).map((p) => p.id)).toEqual(["verde"]);
  });

  it("the coffee enters the inventory when it is saved, at the unit cost of the item", async () => {
    const res = await createCuentaCobro("gasto", daniel, [verde()], undefined, "2026-09-18");
    expect(res).toMatchObject({ success: true });
    expect(stock()).toBe(598);
    const [mov] = db.rows("inventory_movements");
    expect(mov).toMatchObject({ inventory_id: "verde", type: "entrada", quantity: 598, unit_cost: 31000, movement_date: "2026-09-18", cuenta_cobro_id: res.id, responsable: "Daniel Ospina" });
  });

  it("enters the bodega chosen on the item; without one, the main bodega", async () => {
    await createCuentaCobro("gasto", daniel, [verde({ inventory_warehouse_id: "bod-maquila" }), verde({ description: "Otra bolsa", inventory_qty: 2, quantity: 2, total_price: 62000 })]);
    const [toMaquila, toMain] = db.rows("inventory_movements");
    expect(toMaquila).toMatchObject({ quantity: 598, warehouse_id: "bod-maquila" });
    expect(toMain.warehouse_id).toBeUndefined();
  });

  it("a client's cuenta de cobro drops the bodega with the product", async () => {
    await createCuentaCobro("ingreso", daniel, [verde({ inventory_warehouse_id: "bod-maquila" })], { debtor_name: "X", debtor_document: "1", debtor_email: "x@x.co", debtor_phone: "3" });
    expect(db.rows("cuentas_cobro")[0].items[0].inventory_warehouse_id).toBeUndefined();
  });

  it("an item with a product but no quantity is refused before anything is saved", async () => {
    expect(await createCuentaCobro("gasto", daniel, [verde({ inventory_qty: null })])).toMatchObject({ success: false, error: expect.stringMatching(/cuánto entra/) });
    expect(db.rows("cuentas_cobro")).toHaveLength(0);
    expect(stock()).toBe(0);
  });

  it("a service can't bring stock, and nothing is kept", async () => {
    expect(await createCuentaCobro("gasto", daniel, [verde({ inventory_id: "maquila" })])).toMatchObject({ success: false, error: expect.stringMatching(/no lleva inventario/) });
    expect(db.rows("cuentas_cobro")).toHaveLength(0);
  });

  it("a cuenta de cobro to a client (ingreso) never moves inventory", async () => {
    await createCuentaCobro("ingreso", daniel, [verde()], { debtor_name: "X", debtor_document: "1", debtor_email: "x@x.co", debtor_phone: "3" });
    expect(stock()).toBe(0);
    expect(db.rows("cuentas_cobro")[0].items[0].inventory_id).toBeUndefined();
  });

  it("editing it moves the stock by the new quantity", async () => {
    const { id } = await createCuentaCobro("gasto", daniel, [verde()]);
    expect(await updateCuentaCobro(id!, "gasto", daniel, [verde({ inventory_qty: 600, quantity: 600, total_price: 18600000 })])).toMatchObject({ success: true });
    expect(stock()).toBe(600);
    expect(db.rows("inventory_movements")).toHaveLength(1);
  });

  it("deleting it takes the coffee out; refused if it was already roasted", async () => {
    const { id } = await createCuentaCobro("gasto", daniel, [verde()]);
    db.rows("inventory_movements").push({ id: "tostion", inventory_id: "verde", type: "salida", quantity: -100, era: "v2" });
    db.byId("inventory", "verde")!.current_stock = 498;
    expect(await deleteCuentaCobro(id!)).toMatchObject({ success: false, error: expect.stringMatching(/ya se usó/) });
    expect(db.rows("cuentas_cobro")).toHaveLength(1);
    expect(stock()).toBe(498);

    db.rows("inventory_movements").splice(db.rows("inventory_movements").findIndex((m) => m.id === "tostion"), 1);
    db.byId("inventory", "verde")!.current_stock = 598;
    expect(await deleteCuentaCobro(id!)).toMatchObject({ success: true });
    expect(stock()).toBe(0);
    expect(db.rows("cuentas_cobro")).toHaveLength(0);
  });
});

describe("fixing what entered the inventory with a cuenta de cobro", () => {
  const signedInSiigo = async (over: Record<string, unknown> = {}) => {
    const { id } = await createCuentaCobro("gasto", daniel, [verde(over)], undefined, "2026-11-20");
    const cc = db.byId("cuentas_cobro", id!)!;
    Object.assign(cc, { status: "firmada", siigo_ds_id: "ds-53", expense_id: null });
    return id!;
  };

  it("shows the entradas as they are now", async () => {
    const id = await signedInSiigo({ inventory_qty: 94 });
    const res = await getCuentaCobroStock(id);
    expect(res.lines).toEqual([expect.objectContaining({ item_index: 0, inventory_id: "verde", qty: 94, movement_date: "2026-11-20" })]);
  });

  it("corrects the kg and sends a part to another bodega, even when it is signed and in Siigo", async () => {
    const id = await signedInSiigo({ inventory_qty: 94 });
    const [mov] = db.rows("inventory_movements");
    const res = await setCuentaCobroStock(id, [
      { id: mov.id as string, item_index: 0, inventory_id: "verde", qty: 498 },
      { item_index: 0, inventory_id: "verde", qty: 100, warehouse_id: "bod-mateo" },
    ]);
    expect(res).toMatchObject({ success: true });
    expect(stock()).toBe(598);
    const movs = db.rows("inventory_movements");
    expect(movs).toHaveLength(2);
    // Both parts cost the item's value over all its kg: $18.538.000 / 598 kg.
    expect(movs[0]).toMatchObject({ id: mov.id, quantity: 498, unit_cost: 31000 });
    expect(movs[1]).toMatchObject({ quantity: 100, warehouse_id: "bod-mateo", unit_cost: 31000, movement_date: "2026-11-20", cuenta_cobro_id: id });
    const cc = db.byId("cuentas_cobro", id)!;
    expect(cc.siigo_ds_id).toBe("ds-53");
    expect((cc.items as { inventory_splits?: unknown }[])[0].inventory_splits).toEqual([
      { inventory_id: "verde", qty: 498, warehouse_id: null },
      { inventory_id: "verde", qty: 100, warehouse_id: "bod-mateo" },
    ]);
  });

  it("lowering what was already used is refused, and nothing changes", async () => {
    const id = await signedInSiigo();
    db.rows("inventory_movements").push({ id: "tostion", inventory_id: "verde", type: "salida", quantity: -500, era: "v2" });
    db.byId("inventory", "verde")!.current_stock = 98;
    const [mov] = db.rows("inventory_movements");
    const res = await setCuentaCobroStock(id, [
      { item_index: 0, inventory_id: "verde", qty: 10, warehouse_id: "bod-mateo" },
      { id: mov.id as string, item_index: 0, inventory_id: "verde", qty: 400 },
    ]);
    expect(res).toMatchObject({ success: false, error: expect.stringMatching(/ya se usó/) });
    expect(stock()).toBe(98);
    expect(db.rows("inventory_movements").filter((m) => m.cuenta_cobro_id === id)).toEqual([expect.objectContaining({ quantity: 598 })]);
  });

  it("a line without kg or from a client's cuenta is refused", async () => {
    const id = await signedInSiigo();
    expect(await setCuentaCobroStock(id, [{ item_index: 0, inventory_id: "verde", qty: 0 }])).toMatchObject({ success: false, error: expect.stringMatching(/cuánto entra/) });
    expect(await setCuentaCobroStock(id, [{ item_index: 3, inventory_id: "verde", qty: 5 }])).toMatchObject({ success: false });
    expect(stock()).toBe(598);
  });

  it("two items of the same product: each entrada finds its own item (CC 43: 94 kg + 140 kg typed as 1)", async () => {
    const { id } = await createCuentaCobro("gasto", daniel, [
      verde({ description: "Típica", quantity: 94, inventory_qty: 94, total_price: 2820000 }),
      verde({ description: "11:11", quantity: 140, inventory_qty: 1, total_price: 4200000 }),
      verde({ description: "Mateo", quantity: 327, inventory_id: null, inventory_qty: null, total_price: 9810000 }),
    ]);
    // The 1 kg was corrected to 140 kg in Entradas, keeping $4.200.000/kg.
    const wrong = db.rows("inventory_movements").find((m) => m.quantity === 1)!;
    Object.assign(wrong, { quantity: 140 });
    const { lines } = await getCuentaCobroStock(id!);
    expect(lines!.map((l) => [l.qty, l.item_index])).toEqual([[94, 0], [140, 1]]);

    expect(await setCuentaCobroStock(id!, [...lines!, { item_index: 2, inventory_id: "verde", qty: 327, warehouse_id: "bod-mateo" }])).toMatchObject({ success: true });
    expect(db.rows("inventory_movements").map((m) => [m.quantity, m.unit_cost])).toEqual([[94, 30000], [140, 30000], [327, 30000]]);
  });

  it("after saving, every entrada is shown on its item even when all items cost the same per kg", async () => {
    const { id } = await createCuentaCobro("gasto", daniel, [
      verde({ description: "Típica", quantity: 94, inventory_qty: 94, total_price: 2820000 }),
      verde({ description: "11:11", quantity: 140, inventory_qty: 140, total_price: 4200000 }),
      verde({ description: "Mateo", quantity: 327, inventory_qty: 327, total_price: 9810000, inventory_warehouse_id: "bod-mateo" }),
    ]);
    // The Mateo entrada comes first from the database.
    const movs = db.rows("inventory_movements");
    movs.unshift(movs.pop()!);
    const { lines } = await getCuentaCobroStock(id!);
    expect(lines!.map((l) => [l.qty, l.item_index]).sort((a, b) => a[1] - b[1])).toEqual([[94, 0], [140, 1], [327, 2]]);
  });
});
