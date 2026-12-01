import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFakeClient, seedDB, ADMIN_ID, type FakeDB } from "@/test/fakeSupabase";

const h = vi.hoisted(() => ({
  client: null as unknown,
  calls: [] as { method: string; path: string; opts?: { body?: unknown; idempotencyKey?: string } }[],
  responses: {} as Record<string, unknown>,
}));
vi.mock("@/utils/supabase/server", () => ({ createClient: async () => h.client }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/utils/siigo/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/utils/siigo/api")>();
  const siigo = {
    request: async (method: string, path: string, opts?: { body?: unknown; idempotencyKey?: string }) => {
      h.calls.push({ method, path, opts });
      const r = h.responses[`${method} ${path}`];
      if (r instanceof Error) throw r;
      if (r === undefined) throw new Error(`unexpected Siigo call ${method} ${path}`);
      return r;
    },
    listAll: async (path: string, query?: Record<string, unknown>) => {
      h.calls.push({ method: "LIST", path, opts: { body: query } });
      return (h.responses[`LIST ${path}`] as unknown[]) ?? [];
    },
  };
  return { ...real, getSiigoClient: () => siigo, siigoConfigFromEnv: () => ({ username: "u", accessKey: "k", partnerId: "CafeAmantti" }) };
});

import { annulInvoice, createCreditNote, createInvoice, deletePayment, refreshInvoice, registerPayment, sendPendingToSiigo, stampInvoice } from "../actions";
import { updateOrderStatus, deleteManualAdminOrder } from "../../../actions";

const SETTINGS = {
  invoice_document_id: 24446, seller_id: 629, payment_transfer_id: 5638, payment_credit_id: 5640, credit_term_days: 30, sales_tax_id: 13156,
  final_consumer_identification: "222222222222", voucher_document_id: 9001, voucher_transfer_id: 77, voucher_cash_id: 78, voucher_web_id: 79,
  stamp_dian: true, expense_accounts: {}, fixed_asset_codes: {},
};
const ORDER = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";

let db: FakeDB;
beforeEach(() => {
  h.calls = [];
  h.responses = {};
  db = seedDB({
    siigo_settings: [{ id: 1, config: SETTINGS }],
    inventory: [{ id: "inv1", product_code: "CAFT-250G", product_name: "Premium 250 g", category: "cafe", siigo_code: "004", current_stock: 10 }],
    clients: [{ id: "cl1", name: "Hotel Andino", document_type: "NIT", document_number: "900123456-7", address: "Cra 43A #1-50", city_code: "05001", email: "compras@andino.co", siigo_customer_id: "c-1" }],
    orders: [{ id: ORDER, status: "pending", total_amount: 70000, client_id: "cl1", shipping_info: { shipping_cost: 0 }, siigo_invoice_id: null }],
    order_items: [{ id: "oi1", order_id: ORDER, product_id: "Premium 250 g", inventory_id: "inv1", quantity: 2, price_at_time: 35000 }],
  });
  h.client = createFakeClient(db, { id: ADMIN_ID });
});

const invoice = () => db.rows("sales_invoices")[0];
const stock = () => db.byId("inventory", "inv1")!.current_stock;

describe("credit sales invoice", () => {
  it("a draft from a pending order snapshots the lines and deducts the stock", async () => {
    const res = await createInvoice(ORDER, { terms: "credito", termDays: 15 });
    expect(res).toMatchObject({ success: true, problems: [] });
    expect(invoice()).toMatchObject({ status: "borrador", payment_terms: "credito", term_days: 15, total: 70000, customer_name: "Hotel Andino", customer_identification: "900123456" });
    expect(invoice().lines).toEqual([expect.objectContaining({ code: "004", quantity: 2, unit_price: 35000, linked: true })]);
    expect(stock()).toBe(8);
    expect(db.byId("orders", ORDER)!.status).toBe("pending");
    expect(await createInvoice(ORDER, { terms: "credito" })).toMatchObject({ success: false, error: "Este pedido ya tiene factura." });
  });

  it("without enough stock no invoice is left behind", async () => {
    db.byId("inventory", "inv1")!.current_stock = 1;
    expect(await createInvoice(ORDER, { terms: "credito" })).toMatchObject({ success: false, error: expect.stringMatching(/Stock insuficiente de "Premium 250 g"/) });
    expect(db.rows("sales_invoices")).toHaveLength(0);
  });

  it("a cash sale takes the coffee out when invoiced, but is paid only when its money is confirmed", async () => {
    expect(await createInvoice(ORDER, { terms: "contado" })).toMatchObject({ success: false, error: "Indica cómo pagó el cliente." });
    expect(await createInvoice(ORDER, { terms: "contado", method: "transfer" })).toMatchObject({ success: true });
    expect(db.byId("orders", ORDER)!.payment_status ?? "pending").toBe("pending");
    expect(stock()).toBe(8);
    expect(db.rows("cashflow_incomes")).toHaveLength(0);

    // The transfer arrives three days later: confirmed with its date, it enters Flujo de Caja then; no recibo de caja.
    const total = Number(invoice().total);
    expect(await registerPayment(invoice().id, { date: "2026-10-17", amount: total, method: "transfer" })).toMatchObject({ success: true, fullyPaid: true });
    const [pay] = db.rows("invoice_payments");
    expect(pay).toMatchObject({ siigo_status: "no_aplica", income_owned: true });
    const income = db.byId("cashflow_incomes", pay.cashflow_income_id)!;
    expect(income).toMatchObject({ amount: total, category: "Ventas Físicas" });
    expect(db.byId("daily_cashflows", income.cashflow_id)!.date).toBe("2026-10-17");
    expect(db.byId("orders", ORDER)!.payment_status).toBe("paid");
  });

  it("a cash sale whose money already arrived is paid and enters Flujo de Caja in the same step", async () => {
    expect(await createInvoice(ORDER, { terms: "contado", method: "transfer", receivedOn: "2026-10-11" })).toMatchObject({ success: true });
    const total = Number(invoice().total);
    expect(db.rows("invoice_payments")).toEqual([expect.objectContaining({ amount: total, payment_date: "2026-10-11", siigo_status: "no_aplica", income_owned: true })]);
    const income = db.rows("cashflow_incomes")[0];
    expect(income).toMatchObject({ amount: total });
    expect(db.byId("daily_cashflows", income.cashflow_id)!.date).toBe("2026-10-11");
    expect(db.byId("orders", ORDER)!.payment_status).toBe("paid");
  });

  it("each credit payment enters Flujo de Caja on its date, and leaves with it", async () => {
    await createInvoice(ORDER, { terms: "credito" });
    await registerPayment(invoice().id, { date: "2026-10-10", amount: 20000, method: "transfer" });
    const [pay] = db.rows("invoice_payments");
    expect(db.byId("cashflow_incomes", pay.cashflow_income_id)!.amount).toBe(20000);
    expect(await deletePayment(pay.id)).toMatchObject({ success: true });
    expect(db.rows("cashflow_incomes")).toHaveLength(0);
  });

  it("no new income when the order's money is already a manual income, nor for a web order", async () => {
    db.rows("daily_cashflows").push({ id: "d1", date: "2026-10-10" });
    db.rows("cashflow_incomes").push({ id: "manual", cashflow_id: "d1", amount: 50000 });
    db.byId("orders", ORDER)!.cashflow_income_id = "manual";
    await createInvoice(ORDER, { terms: "credito" });
    await registerPayment(invoice().id, { date: "2026-10-10", amount: 20000, method: "transfer" });
    expect(db.rows("invoice_payments")[0].cashflow_income_id ?? null).toBeNull();
    expect(db.rows("cashflow_incomes").map((i) => i.id)).toEqual(["manual"]);
  });

  it("a payment reconciled with the bank can't be deleted until the reconciliation is undone", async () => {
    await createInvoice(ORDER, { terms: "credito" });
    await registerPayment(invoice().id, { date: "2026-10-10", amount: 20000, method: "transfer" });
    const [pay] = db.rows("invoice_payments");
    db.rows("bank_match_rows").push({ id: "bm", match_id: "m", income_id: pay.cashflow_income_id });
    expect(await deletePayment(pay.id)).toMatchObject({ success: false, error: expect.stringMatching(/conciliado con el banco/) });
    expect(db.byId("invoice_payments", pay.id)).toBeDefined();
  });

  it("annulling the draft returns the stock; the invoiced order can't be cancelled meanwhile", async () => {
    await createInvoice(ORDER, { terms: "credito" });
    expect(await updateOrderStatus(ORDER, "cancelled")).toMatchObject({ success: false, error: expect.stringContaining("factura en borrador") });
    expect(await deleteManualAdminOrder(ORDER)).toMatchObject({ success: false, error: expect.stringContaining("factura en borrador") });
    expect(await annulInvoice(invoice().id)).toMatchObject({ success: true });
    expect(invoice().status).toBe("anulada");
    expect(stock()).toBe(10);
  });

  it("the batch sends the invoice with credit terms, then its payments as cash receipts", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-20T15:00:00Z") });
    await createInvoice(ORDER, { terms: "credito", termDays: 30 });
    const id = invoice().id;
    // Paid before being sent: the receipt waits for its invoice.
    expect(await registerPayment(id, { date: "2026-10-14", amount: 30000, method: "transfer" })).toMatchObject({ success: true, fullyPaid: false });

    h.responses["POST /v1/invoices"] = { id: "sg-inv", name: "FV-1-55", prefix: "FEA", number: 55, public_url: "https://x", stamp: { status: "Accepted", cufe: "cufe1" } };
    h.responses["POST /v1/vouchers"] = { id: "sg-rc", name: "RC-1-9" };
    const res = await sendPendingToSiigo();
    expect(res).toMatchObject({ success: true, invoicesSent: ["FV-1-55"], vouchersSent: ["RC-1-9"], invoicesFailed: [], vouchersFailed: [] });

    const inv = h.calls.find((c) => c.path === "/v1/invoices")!;
    expect(inv.opts?.idempotencyKey).toMatch(/^INV/);
    expect(inv.opts?.body).toMatchObject({ customer: { identification: "900123456" }, payments: [{ id: 5640, value: 70000 }] });
    expect(invoice()).toMatchObject({ status: "emitida", siigo_name: "FV-1-55", siigo_cufe: "cufe1", siigo_invoice_id: "sg-inv" });
    expect(invoice().due_date).toBe((inv.opts?.body as { payments: { due_date: string }[] }).payments[0].due_date);
    expect(db.byId("orders", ORDER)).toMatchObject({ siigo_invoice_id: "sg-inv", siigo_invoice: "FV-1-55" });

    const rc = h.calls.find((c) => c.path === "/v1/vouchers")!;
    expect(rc.opts?.body).toMatchObject({ type: "DebtPayment", items: [{ due: { prefix: "FV-1", consecutive: 55 }, value: 30000 }], payment: { id: 77, value: 30000 } });
    expect(db.rows("invoice_payments")[0]).toMatchObject({ siigo_status: "enviado", siigo_voucher_name: "RC-1-9" });

    // Sent payments stay; the issued invoice can't be annulled here.
    expect(await deletePayment(db.rows("invoice_payments")[0].id)).toMatchObject({ success: false });
    expect(await annulInvoice(id)).toMatchObject({ success: false });

    // The rest of the payment: the order becomes paid.
    expect(await registerPayment(id, { date: "2026-10-20", amount: 40000, method: "cash" })).toMatchObject({ success: true, fullyPaid: true, balance: 0 });
    expect(db.byId("orders", ORDER)).toMatchObject({ status: "pending", payment_status: "paid" });
    expect(stock()).toBe(8); // still deducted once
    expect(await registerPayment(id, { date: "2026-10-20", amount: 1000, method: "cash" })).toMatchObject({ success: false, error: "El pago supera el saldo de la factura." });
    vi.useRealTimers();
  });

  it("a Siigo rejection is kept on the invoice and the batch goes on", async () => {
    await createInvoice(ORDER, { terms: "credito" });
    h.responses["POST /v1/invoices"] = new Error("El código 004 no existe");
    const res = await sendPendingToSiigo();
    expect(res).toMatchObject({ success: true, invoicesSent: [], invoicesFailed: [{ error: "El código 004 no existe" }] });
    expect(invoice()).toMatchObject({ status: "error", siigo_error: "El código 004 no existe" });
  });
});

describe("paid in an earlier month than the invoice (anticipo)", () => {
  const ADV = { ...SETTINGS, advance_journal_document_id: 31, customer_advance_account: "28050501", receivable_account: "13050501" };
  beforeEach(() => {
    db.rows("siigo_settings")[0].config = ADV;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-02T15:00:00Z") });
    h.responses["POST /v1/invoices"] = { id: "sg-inv", name: "FV-1-80", stamp: { status: "Accepted" } };
    h.responses["POST /v1/vouchers"] = { id: "sg-rca", name: "RC-1-40" };
    h.responses["POST /v1/journals"] = { id: "sg-cc", name: "CC-3-12" };
  });
  afterEach(() => vi.useRealTimers());

  it("a cash sale paid in November goes on credit; the payment is an anticipo on its date crossed with the invoice", async () => {
    await createInvoice(ORDER, { terms: "contado", method: "transfer", receivedOn: "2026-11-18" });
    expect(db.rows("invoice_payments")[0].siigo_status).toBe("no_aplica");
    const res = await sendPendingToSiigo();
    expect(res).toMatchObject({ success: true, invoicesSent: ["FV-1-80"], vouchersSent: ["RC-1-40 + CC-3-12"], vouchersFailed: [] });

    const inv = h.calls.find((c) => c.path === "/v1/invoices")!;
    expect(inv.opts?.body).toMatchObject({ date: "2026-12-02", payments: [{ id: 5640, value: 70000, due_date: "2026-12-02" }] });
    const rc = h.calls.find((c) => c.path === "/v1/vouchers")!;
    expect(rc.opts?.body).toMatchObject({ type: "AdvancePayment", date: "2026-11-18", customer: { identification: "900123456" }, payment: { id: 77, value: 70000 } });
    expect(rc.opts?.body).not.toHaveProperty("items");
    const cc = h.calls.find((c) => c.path === "/v1/journals")!;
    expect(cc.opts?.body).toMatchObject({
      document: { id: 31 },
      date: "2026-12-02",
      items: [
        { account: { code: "28050501", movement: "Debit" }, due: { prefix: "RC-1", consecutive: 40, date: "2026-11-18" }, value: 70000 },
        { account: { code: "13050501", movement: "Credit" }, due: { prefix: "FV-1", consecutive: 80 }, value: 70000 },
      ],
    });
    expect(db.rows("invoice_payments")[0]).toMatchObject({ siigo_status: "enviado", siigo_voucher_name: "RC-1-40", siigo_cross_name: "CC-3-12" });
  });

  it("a cash sale paid this month is still a cash invoice with no receipt", async () => {
    await createInvoice(ORDER, { terms: "contado", method: "transfer", receivedOn: "2026-12-01" });
    await sendPendingToSiigo();
    expect(h.calls.find((c) => c.path === "/v1/invoices")!.opts?.body).toMatchObject({ payments: [{ id: 5638 }] });
    expect(h.calls.some((c) => c.path === "/v1/vouchers" || c.path === "/v1/journals")).toBe(false);
    expect(db.rows("invoice_payments")[0].siigo_status).toBe("no_aplica");
  });

  it("if the cross fails, the retry doesn't make a second anticipo, and the payment can't be deleted", async () => {
    await createInvoice(ORDER, { terms: "credito" });
    await registerPayment(invoice().id, { date: "2026-11-10", amount: 70000, method: "transfer" });
    h.responses["POST /v1/journals"] = new Error("Cuenta inválida");
    expect(await sendPendingToSiigo()).toMatchObject({ vouchersFailed: [{ error: "Cuenta inválida" }] });
    expect(db.rows("invoice_payments")[0]).toMatchObject({ siigo_status: "error", siigo_voucher_name: "RC-1-40" });
    expect(await deletePayment(db.rows("invoice_payments")[0].id)).toMatchObject({ success: false, error: expect.stringContaining("anticipo ya está en Siigo") });

    h.responses["POST /v1/journals"] = { id: "sg-cc", name: "CC-3-12" };
    expect(await sendPendingToSiigo()).toMatchObject({ vouchersSent: ["RC-1-40 + CC-3-12"] });
    expect(h.calls.filter((c) => c.path === "/v1/vouchers")).toHaveLength(1);
  });

  it("without the accounts configured nothing goes to Siigo for the payment", async () => {
    db.rows("siigo_settings")[0].config = { ...ADV, customer_advance_account: "" };
    await createInvoice(ORDER, { terms: "credito" });
    await registerPayment(invoice().id, { date: "2026-11-10", amount: 70000, method: "transfer" });
    expect(await sendPendingToSiigo()).toMatchObject({ vouchersFailed: [{ error: expect.stringContaining("cuenta de anticipos de clientes") }] });
    expect(h.calls.some((c) => c.path === "/v1/vouchers")).toBe(false);
  });
});

describe("an invoice annulled in Siigo", () => {
  it("is voided on refresh, frees the order (which can then be deleted) and returns the stock", async () => {
    await createInvoice(ORDER, { terms: "credito" });
    h.responses["POST /v1/invoices"] = { id: "sg-inv", name: "FV-2-719", prefix: "FEA", number: 719, stamp: { status: "Draft" } };
    await sendPendingToSiigo();
    expect(await deleteManualAdminOrder(ORDER)).toMatchObject({ success: false, error: expect.stringContaining("FV-2-719") });

    h.responses["GET /v1/invoices/sg-inv"] = { id: "sg-inv", name: "FV-2-719", annulled: true, stamp: { status: "Draft" } };
    expect(await refreshInvoice(invoice().id)).toMatchObject({ success: true, annulled: true });
    expect(invoice()).toMatchObject({ status: "anulada", siigo_error: "Anulada en Siigo" });
    expect(db.byId("orders", ORDER)).toMatchObject({ siigo_invoice_id: null });
    expect(stock()).toBe(10);

    expect(await deleteManualAdminOrder(ORDER)).toMatchObject({ success: true });
    expect(db.byId("orders", ORDER)).toBeUndefined();
  });
});

describe("sending a draft invoice to the DIAN", () => {
  beforeEach(async () => {
    await createInvoice(ORDER, { terms: "credito", termDays: 15 });
    h.responses["POST /v1/invoices"] = { id: "sg-inv", name: "FV-2-720", stamp: { status: "Draft" } };
    await sendPendingToSiigo();
  });

  it("updates the same Siigo invoice with stamp.send and today's date, keeping its number", async () => {
    h.responses["GET /v1/invoices/sg-inv"] = { id: "sg-inv", name: "FV-2-720", stamp: { status: "Draft" } };
    h.responses["PUT /v1/invoices/sg-inv"] = { id: "sg-inv", name: "FV-2-720", public_url: "https://doc", stamp: { status: "Accepted", cufe: "cufe-720" } };
    expect(await stampInvoice(invoice().id)).toMatchObject({ success: true, invoice: { siigo_status: "Accepted", siigo_cufe: "cufe-720" } });
    const put = h.calls.find((c) => c.method === "PUT")!;
    expect(put.path).toBe("/v1/invoices/sg-inv");
    expect(put.opts?.body).toMatchObject({ stamp: { send: true }, customer: { identification: "900123456" }, payments: [{ id: 5640, value: 70000 }] });
    expect(invoice()).toMatchObject({ siigo_name: "FV-2-720", siigo_status: "Accepted", siigo_cufe: "cufe-720" });
    expect(db.byId("orders", ORDER)).toMatchObject({ siigo_invoice: "FV-2-720", siigo_status: "Accepted" });
  });

  it("reads the invoice again while Siigo is still sending it", async () => {
    let reads = 0;
    h.responses["PUT /v1/invoices/sg-inv"] = { id: "sg-inv", name: "FV-2-720", stamp: { status: "Sending" } };
    h.responses["GET /v1/invoices/sg-inv"] = { id: "sg-inv", name: "FV-2-720", stamp: { status: "Draft" } };
    const draftThenAccepted = h.responses;
    Object.defineProperty(draftThenAccepted, "GET /v1/invoices/sg-inv", {
      get: () => (reads++ === 0 ? { id: "sg-inv", stamp: { status: "Draft" } } : reads < 3 ? { id: "sg-inv", stamp: { status: "Sending" } } : { id: "sg-inv", stamp: { status: "Accepted", cufe: "cufe-720" } }),
      configurable: true,
    });
    expect(await stampInvoice(invoice().id)).toMatchObject({ success: true, invoice: { siigo_status: "Accepted", siigo_cufe: "cufe-720" } });
    expect(invoice().siigo_status).toBe("Accepted");
  });

  it("refuses one the DIAN already accepted or that has cash receipts", async () => {
    h.responses["GET /v1/invoices/sg-inv"] = { id: "sg-inv", stamp: { status: "Accepted" } };
    expect(await stampInvoice(invoice().id)).toMatchObject({ success: false, error: "La factura ya fue aceptada por la DIAN." });
    h.responses["GET /v1/invoices/sg-inv"] = { id: "sg-inv", stamp: { status: "Draft" } };
    db.rows("invoice_payments").push({ id: "p1", invoice_id: invoice().id, amount: 1000, siigo_status: "enviado" });
    expect(await stampInvoice(invoice().id)).toMatchObject({ success: false, error: expect.stringContaining("recibos de caja") });
    expect(h.calls.some((c) => c.method === "PUT")).toBe(false);
  });
});

describe("credit notes", () => {
  const NC_SETTINGS = { ...SETTINGS, credit_note_document_id: 27178, payment_credit_id: 5640 };
  beforeEach(async () => {
    db.rows("siigo_settings")[0].config = NC_SETTINGS;
    db.byId("inventory", "inv1")!.category = "cafe";
    await createInvoice(ORDER, { terms: "credito", termDays: 15 });
    h.responses["POST /v1/invoices"] = { id: "sg-inv", name: "FV-2-720", stamp: { status: "Accepted", cufe: "c" } };
    await sendPendingToSiigo();
    h.calls = [];
  });
  const movementsOf = (kind: string) => db.rows("inventory_movements").filter((m) => m.type === kind);

  it("a partial return sends the chosen units and puts back only those that came back fine", async () => {
    h.responses["POST /v1/credit-notes"] = { id: "nc-1", name: "NC-2-41", stamp: { status: "Accepted", cude: "x" } };
    const res = await createCreditNote(invoice().id, { reason: 1, items: [{ index: 0, quantity: 1, restock: true }] });
    expect(res).toMatchObject({ success: true, name: "NC-2-41", annulled: false });
    const body = h.calls.find((c) => c.path === "/v1/credit-notes")!.opts?.body;
    expect(body).toMatchObject({ document: { id: 27178 }, invoice: "sg-inv", reason: 1, items: [{ code: "004", quantity: 1 }], payments: [{ id: 5640, value: 35000 }] });
    expect(stock()).toBe(9); // 10 − 2 sold + 1 returned
    expect(movementsOf("entrada")).toEqual([expect.objectContaining({ quantity: 1, credit_note_id: expect.any(String) })]);
    expect(movementsOf("entrada")[0].order_id ?? null).toBeNull();
    expect(db.rows("credit_notes")[0]).toMatchObject({ reason: 1, total: 35000, status: "enviada", siigo_name: "NC-2-41" });
    // What the customer owes drops; more units than invoiced can't come back.
    expect(await createCreditNote(invoice().id, { reason: 1, items: [{ index: 0, quantity: 2, restock: true }] })).toMatchObject({ success: false, error: expect.stringContaining("solo quedan 1") });
    expect(await registerPayment(invoice().id, { date: "2026-10-15", amount: 35000, method: "transfer" })).toMatchObject({ success: true, fullyPaid: true, balance: 0 });
  });

  it("a discount only lowers what is owed; the inventory stays", async () => {
    h.responses["POST /v1/credit-notes"] = { id: "nc-2", name: "NC-2-42", stamp: { status: "Accepted" } };
    expect(await createCreditNote(invoice().id, { reason: 3, items: [{ index: 0, amount: 10000 }] })).toMatchObject({ success: true });
    const body = h.calls.find((c) => c.path === "/v1/credit-notes")!.opts?.body as { items: { quantity: number }[]; payments: { value: number }[] };
    expect(body.items[0].quantity).toBe(2);
    expect(body.payments[0].value).toBe(10000);
    expect(stock()).toBe(8);
    expect(movementsOf("entrada")).toHaveLength(0);
  });

  it("an annulment voids the invoice and, if asked, cancels the order with all its stock back", async () => {
    h.responses["POST /v1/credit-notes"] = { id: "nc-3", name: "NC-2-43", stamp: { status: "Accepted" } };
    expect(await createCreditNote(invoice().id, { reason: 2, cancelOrder: true })).toMatchObject({ success: true, annulled: true });
    expect((h.calls.find((c) => c.path === "/v1/credit-notes")!.opts?.body as { payments: { value: number }[] }).payments[0].value).toBe(70000);
    expect(invoice()).toMatchObject({ status: "anulada" });
    expect(db.byId("orders", ORDER)).toMatchObject({ status: "cancelled", siigo_invoice_id: null });
    expect(stock()).toBe(10);
  });

  it("a draft that never reached the DIAN is annulled in Siigo instead", async () => {
    db.rows("sales_invoices")[0].siigo_status = "Draft";
    h.responses["GET /v1/invoices/sg-inv"] = { id: "sg-inv", stamp: { status: "Draft" } };
    h.responses["POST /v1/invoices/sg-inv/annul"] = { id: "sg-inv", Annul: true };
    expect(await createCreditNote(invoice().id, { reason: 2, cancelOrder: false })).toMatchObject({ success: true, annulled: true });
    expect(h.calls.some((c) => c.path === "/v1/credit-notes")).toBe(false);
    expect(invoice().status).toBe("anulada");
    expect(stock()).toBe(10); // pending order without invoice: stock back
  });

  it("a Siigo rejection leaves nothing applied", async () => {
    h.responses["POST /v1/credit-notes"] = new Error("El producto 004 no existe");
    expect(await createCreditNote(invoice().id, { reason: 1, items: [{ index: 0, quantity: 1, restock: true }] })).toMatchObject({ success: false, error: "El producto 004 no existe" });
    expect(db.rows("credit_notes")).toHaveLength(0);
    expect(stock()).toBe(8);
  });

  it("refresh finds a credit note made in Siigo (like NC-2-40 annulling FV-2-720) and voids the invoice", async () => {
    h.responses["GET /v1/invoices/sg-inv"] = { id: "sg-inv", name: "FV-2-720", stamp: { status: "Accepted", cufe: "c" } };
    h.responses["LIST /v1/credit-notes"] = [
      { id: "nc-40", name: "NC-2-40", reason: 2, total: 70000, invoice: { id: "sg-inv", name: "FV-2-720" }, stamp: { status: "Accepted" }, items: [{ code: "004", quantity: 2, price: 33333 }] },
      { id: "other", name: "NC-2-39", reason: 2, total: 1, invoice: { id: "another" } },
    ];
    expect(await refreshInvoice(invoice().id)).toMatchObject({ success: true, annulled: true, creditNotes: ["NC-2-40"] });
    expect(db.rows("credit_notes")).toEqual([expect.objectContaining({ siigo_id: "nc-40", origin: "siigo", reason: 2 })]);
    expect(invoice().status).toBe("anulada");
    expect(stock()).toBe(10);
    // Read again: not duplicated.
    db.rows("sales_invoices")[0].status = "emitida";
    await refreshInvoice(invoice().id);
    expect(db.rows("credit_notes")).toHaveLength(1);
  });
});

describe("manual order prices before IVA", () => {
  beforeEach(() => {
    db.rows("siigo_settings")[0].config = { ...SETTINGS, manual_prices_include_tax: false };
    h.responses["GET /v1/taxes"] = [{ id: 13156, name: "IVA 5%", type: "IVA", percentage: 5 }, { id: 9757, name: "Retefuente 10%", type: "Retefuente", percentage: 10 }];
  });

  it("the invoice adds the IVA on top and Siigo gets the price before IVA", async () => {
    expect(await createInvoice(ORDER, { terms: "credito", termDays: 15 })).toMatchObject({ success: true, problems: [] });
    expect(invoice()).toMatchObject({ total: 73500 }); // 2 × 35.000 + 5%
    expect(invoice().lines[0]).toMatchObject({ unit_price: 35000, tax_included: false, tax_rate: 5 });
    h.responses["POST /v1/invoices"] = { id: "sg-inv", name: "FV-2-724", stamp: { status: "Accepted" } };
    await sendPendingToSiigo();
    const body = h.calls.find((c) => c.path === "/v1/invoices")!.opts?.body as { items: Record<string, unknown>[]; payments: { value: number }[] };
    expect(body.items[0]).toMatchObject({ code: "004", quantity: 2, price: 35000, taxes: [{ id: 13156 }] });
    expect(body.items[0]).not.toHaveProperty("taxed_price");
    expect(body.payments[0].value).toBe(73500);
    // What the customer owes includes the IVA.
    expect(await registerPayment(invoice().id, { date: "2026-10-16", amount: 73500, method: "transfer" })).toMatchObject({ success: true, fullyPaid: true });
  });

  it("the IVA chosen on the order line wins over the product's", async () => {
    Object.assign(db.rows("order_items")[0], { tax_id: 9756, tax_rate: 19 });
    await createInvoice(ORDER, { terms: "credito" });
    expect(invoice().lines[0]).toMatchObject({ tax_id: 9756, tax_rate: 19, tax_included: false });
    expect(invoice().total).toBe(83300); // 70.000 + 19%
  });

  it("an order marked «Precio con IVA incluido» is invoiced for exactly its price, IVA inside", async () => {
    db.byId("orders", ORDER)!.prices_include_tax = true;
    await createInvoice(ORDER, { terms: "credito" });
    expect(invoice().total).toBe(70000);
    expect(invoice().lines[0].tax_included).not.toBe(false);
  });

  it("web store orders keep IVA included (the customer paid that price)", async () => {
    db.byId("orders", ORDER)!.source = "web";
    await createInvoice(ORDER, { terms: "credito" });
    expect(invoice().total).toBe(70000);
    expect(h.calls.some((c) => c.path === "/v1/taxes")).toBe(false);
  });
});

describe("invoice notes", () => {
  it("go to Siigo as the invoice observations, after the order number", async () => {
    await createInvoice(ORDER, { terms: "credito", notes: "  Orden de compra 1234  " });
    expect(invoice().notes).toBe("Orden de compra 1234");
    h.responses["POST /v1/invoices"] = { id: "sg-inv", name: "FV-2-725", stamp: { status: "Accepted" } };
    await sendPendingToSiigo();
    const body = h.calls.find((c) => c.path === "/v1/invoices")!.opts?.body as { observations: string };
    expect(body.observations).toBe(`Pedido Café Amantti #${ORDER.split("-")[0]} · Orden de compra 1234`);
  });
});

describe("sedes: one NIT, an invoice per sede to its Siigo branch", () => {
  const SITE = { id: "s1", client_id: "cl1", name: "Sede Poblado", address: "Calle 10 # 43 E 60", city: "Medellín", city_code: "05001", active: true, siigo_branch_office: null };
  beforeEach(() => {
    db.rows("client_sites").push({ ...SITE });
    db.byId("orders", ORDER)!.site_id = "s1";
    h.responses["GET /v1/customers"] = { results: [{ id: "c-1", branch_office: 0, name: ["HOTEL ANDINO"] }] };
    h.responses["POST /v1/customers"] = { id: "c-br1" };
    h.responses["POST /v1/invoices"] = { id: "sg-1", name: "FV-2-800", stamp: { status: "Accepted" } };
  });
  const posted = (path: string) => h.calls.filter((c) => c.method === "POST" && c.path === path).map((c) => c.opts?.body as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any

  it("the first invoice of a sede creates it in Siigo as branch 1 of the NIT and goes to that branch, with the sede in its observations", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-05T15:00:00Z") });
    await createInvoice(ORDER, { terms: "credito", termDays: 30 });
    expect(invoice().site_id).toBe("s1");
    expect(await sendPendingToSiigo()).toMatchObject({ success: true, invoicesSent: ["FV-2-800"] });
    expect(posted("/v1/customers")[0]).toMatchObject({ identification: "900123456", branch_office: 1, name: ["Hotel Andino - Sede Poblado"], address: { address: "Calle 10 # 43 E 60", city: { city_code: "05001" } } });
    const inv = posted("/v1/invoices")[0];
    expect(inv.customer).toEqual({ identification: "900123456", branch_office: 1 });
    expect(inv.observations).toMatch(/^Sede: Sede Poblado — Calle 10 # 43 E 60, Medellín · Pedido Café Amantti/);
    expect(invoice()).toMatchObject({ status: "emitida", branch_office: 1 });
    expect(db.byId("client_sites", "s1")).toMatchObject({ siigo_branch_office: 1, siigo_customer_id: "c-br1" });

    // Its payments go to the same branch.
    h.responses["POST /v1/vouchers"] = { id: "rc-1", name: "RC-1-50" };
    await registerPayment(invoice().id, { date: "2026-11-05", amount: 30000, method: "transfer" });
    await sendPendingToSiigo();
    expect(posted("/v1/vouchers")[0].customer).toEqual({ identification: "900123456", branch_office: 1 });
    expect(posted("/v1/customers")).toHaveLength(1); // the branch was made once
    vi.useRealTimers();
  });

  it("a branch already in Siigo with the sede's name is linked, not duplicated", async () => {
    h.responses["GET /v1/customers"] = { results: [{ id: "c-1", branch_office: 0, name: ["HOTEL ANDINO"] }, { id: "c-br3", branch_office: 3, name: ["HOTEL ANDINO - SEDE POBLADO"] }] };
    await createInvoice(ORDER, { terms: "credito" });
    await sendPendingToSiigo();
    expect(posted("/v1/customers")).toHaveLength(0);
    expect(posted("/v1/invoices")[0].customer.branch_office).toBe(3);
    expect(db.byId("client_sites", "s1")!.siigo_branch_office).toBe(3);
  });

  it("a new sede takes the next free branch number", async () => {
    h.responses["GET /v1/customers"] = { results: [{ id: "c-1", branch_office: 0, name: ["HOTEL ANDINO"] }, { id: "c-x", branch_office: 2, name: ["HOTEL ANDINO - LAURELES"] }] };
    await createInvoice(ORDER, { terms: "credito" });
    await sendPendingToSiigo();
    expect(posted("/v1/customers")[0].branch_office).toBe(3);
  });
});
