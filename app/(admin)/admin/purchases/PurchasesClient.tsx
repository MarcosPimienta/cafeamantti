"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, FileMinus, Loader2, Pencil, Plus, RefreshCw, Search, Trash2, Undo2, Wallet, X } from "lucide-react";
import { annulBill, deleteBillCreditNote, deletePayablePayment, retryBill, retryPayablePayment } from "./actions";
import BillForm, { type EditableBill } from "./BillForm";
import PayablePaymentForm from "./PayablePaymentForm";
import BillCreditNoteForm from "./BillCreditNoteForm";
import AdvancesPanel, { type AdvanceMove } from "./AdvancesPanel";
import { billMatches, creditedOf, payableBalance, paidOf, type BillLine, type PayableMethod } from "@/utils/payables/ledger";
import { inRange, isRangeSet, sortRows } from "@/utils/lists/rangeSort";
import RangeSortBar, { emptyRange, toRange, type RangeSortState } from "@/app/(admin)/RangeSortBar";
import { useTr } from "@/app/(admin)/AdminI18n";

const cop = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);

export type PayablePayment = {
  id: string;
  payment_date: string;
  amount: number;
  method: PayableMethod;
  notes: string | null;
  siigo_status: "pendiente" | "enviado" | "error" | "no_aplica";
  siigo_name: string | null;
  siigo_error: string | null;
};
type Bill = {
  id: string;
  supplier_id: string | null;
  notes: string | null;
  supplier_name: string;
  supplier_identification: string;
  provider_prefix: string;
  provider_number: string;
  issue_date: string;
  due_date: string;
  lines: BillLine[];
  subtotal: number;
  iva: number;
  withheld: number;
  total: number;
  status: "borrador" | "registrada" | "error" | "anulada";
  siigo_name: string | null;
  siigo_error: string | null;
  payments: PayablePayment[];
};
/** The supplier's credit note that voided the invoice. */
type CreditNote = { id: string; bill_id: string; number: string; issue_date: string; total: number; paid: number; goods_returned: boolean; reason: string | null; siigo_name: string | null; partial?: boolean };
type Filter = "pendientes" | "vencidas" | "pagadas" | "todas" | "anuladas";
const METHOD_LABEL: Record<PayableMethod, string> = { bank: "Banco", cash: "Efectivo", advance: "Saldo a favor" };

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function PurchasesClient(props: {
  migrationApplied: boolean;
  bills: any[];
  suppliers: { id: string; name: string; document_type: string | null; document_number: string | null }[];
  cuentasCobro: { id: string; number: number; issuer_name: string; total: number; paid: number; date: string | null }[];
  categories: string[];
  assetCategories: string[];
  assetMonths: Record<string, number>;
  advances: AdvanceMove[] | null;
  creditNotes: CreditNote[] | null;
  inventory: { id: string; product_code: string; product_name: string; unit: string | null }[];
  accounts: { code: string; name: string }[];
  defaultAccounts: Record<string, string>;
  configured: boolean;
  today: string;
}) {
  /* eslint-enable @typescript-eslint/no-explicit-any */
  const tr = useTr();
  const router = useRouter();
  const bills = (props.bills as Bill[]).filter((b) => b.status !== "anulada");
  // The note that voided an invoice, and the partial ones that lowered it.
  const noteOf = new Map((props.creditNotes ?? []).filter((n) => !n.partial).map((n) => [n.bill_id, n]));
  const partialsOf = (billId: string) => (props.creditNotes ?? []).filter((n) => n.partial && n.bill_id === billId);
  const voided = (props.bills as Bill[]).filter((b) => b.status === "anulada" && noteOf.has(b.id));
  const [filter, setFilter] = useState<Filter>("pendientes");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<EditableBill | null>(null);
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [bar, setBar] = useState<RangeSortState>(emptyRange("fecha-desc"));

  if (!props.migrationApplied) {
    return <p className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-800">{tr("Falta aplicar la migración 20261025000000_purchases_payables.sql")}</p>;
  }

  const rows = bills.map((b) => {
    const partials = partialsOf(b.id);
    const balance = payableBalance(b.total, b.payments, creditedOf(partials));
    const overdue = balance > 0.5 && b.due_date < props.today;
    return { b, balance, overdue, partials };
  });
  const owed = rows.reduce((s, r) => s + r.balance, 0);
  const late = rows.reduce((s, r) => s + (r.overdue ? r.balance : 0), 0);
  const ccOwed = props.cuentasCobro.reduce((s, c) => s + Math.max(0, c.total - c.paid), 0);
  const ccOpen = props.cuentasCobro.filter((c) => c.total - c.paid > 0.5).length;
  // A search looks through every invoice whatever the filter (the voided ones keep their own tab).
  const searching = search.trim().length > 0;
  const range = toRange(bar);
  const ranged = isRangeSet(range);
  const keep = (b: Bill) => inRange(b.issue_date, Number(b.total), range) && billMatches(b, search);
  const shown = sortRows(
    rows.filter(({ b, balance, overdue }) =>
      keep(b) && (searching || (filter === "pendientes" ? balance > 0.5 : filter === "vencidas" ? overdue : filter === "pagadas" ? balance <= 0.5 : true))
    ),
    bar.sort,
    (r) => ({ date: r.b.issue_date, amount: Number(r.b.total), balance: r.balance, due: r.b.due_date, tiebreak: r.b.id })
  );
  const voidedShown = sortRows(voided.filter(keep), bar.sort, (b) => ({ date: b.issue_date, amount: Number(b.total), due: b.due_date, tiebreak: b.id }));
  const listing = filter === "anuladas" && !searching ? voidedShown : shown;
  const done = (msg: string) => {
    setNotice(msg);
    router.refresh();
  };

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label={tr("Facturas de compra por pagar")} value={cop(owed)} />
        <Stat label={tr("Vencido")} value={cop(late)} warn={late > 0} />
        <Link href="/admin/cuentas-cobro" className="rounded-2xl border border-foreground/10 p-4 hover:bg-foreground/[0.02]">
          <p className="text-[10px] font-bold uppercase tracking-widest text-foreground/50">{tr("Cuentas de cobro por pagar")}</p>
          <p className="mt-1 text-2xl font-serif">{cop(ccOwed)}</p>
          <p className="text-xs text-foreground/50">{tr("{n} pendientes · ir a Cuentas de Cobro", { n: String(ccOpen) })}</p>
        </Link>
      </div>

      {notice && (
        <div className="flex justify-between gap-3 rounded-xl bg-green-50 p-3 text-sm text-green-800">
          <span className="flex gap-2"><CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />{notice}</span>
          <button type="button" onClick={() => setNotice("")} aria-label={tr("Cerrar")}><X className="w-4 h-4" /></button>
        </div>
      )}

      <AdvancesPanel moves={props.advances} suppliers={props.suppliers} today={props.today} onDone={done} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className={`flex flex-wrap gap-2 ${searching ? "opacity-40" : ""}`}>
          {([["pendientes", "Por pagar"], ["vencidas", "Vencidas"], ["pagadas", "Pagadas"], ["todas", "Todas"], ...(voided.length ? [["anuladas", "Anuladas con nota crédito"]] : [])] as [Filter, string][]).map(([f, label]) => (
            <button key={f} type="button" onClick={() => { setFilter(f); setSearch(""); }}
              className={`px-3 py-1.5 rounded-full text-xs font-bold border ${filter === f && !searching ? "bg-foreground text-background border-foreground" : "border-foreground/15 text-foreground/60 hover:bg-foreground/5"}`}>
              {tr(label)}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => setCreating(true)} disabled={!props.configured}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#C59F59] text-white text-sm font-bold hover:bg-[#B38E4D] disabled:opacity-40">
          <Plus className="w-4 h-4" />{" "}{tr("Nueva factura de compra")}
        </button>
      </div>
      {!props.configured && <p className="text-xs text-red-600">{tr("Siigo no está configurado en el servidor.")}</p>}

      <RangeSortBar value={bar} onChange={setBar} sorts={["fecha-desc", "fecha-asc", "valor-desc", "valor-asc", "saldo-desc", "vence-asc"]}>
        <label className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-foreground/40" />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr("Buscar proveedor, # de factura o producto")} aria-label={tr("Buscar proveedor, # de factura o producto")}
            className="w-full rounded-full border border-foreground/15 py-1.5 pl-9 pr-3 text-sm focus:border-[#C59F59] focus:outline-none" />
        </label>
      </RangeSortBar>
      {(searching || ranged) && (
        <p className="text-xs text-foreground/50">
          {searching
            ? tr("{n} resultado(s) en todas las facturas de compra · {total}", { n: String(listing.length), total: cop(shown.reduce((s, r) => s + Number(r.b.total), 0)) })
            : tr("{n} factura(s) · {total}", { n: String(listing.length), total: cop(filter === "anuladas" ? voidedShown.reduce((s, b) => s + Number(b.total), 0) : shown.reduce((s, r) => s + Number(r.b.total), 0)) })}
        </p>
      )}

      {filter === "anuladas" && !searching ? (
        voidedShown.length === 0 ? (
          <p className="text-sm text-foreground/50">{tr("Ninguna factura en esas fechas y valores.")}</p>
        ) : (
          <div className="space-y-3">
            {voidedShown.map((b) => <VoidedCard key={b.id} b={b} note={noteOf.get(b.id)!} onDone={done} />)}
          </div>
        )
      ) : shown.length === 0 ? (
        <p className="text-sm text-foreground/50">
          {bills.length === 0 ? tr("Aún no hay facturas de compra. Registra la primera con «Nueva factura de compra».") : searching ? tr("Ninguna factura coincide con «{q}».", { q: search.trim() }) : ranged ? tr("Ninguna factura en esas fechas y valores.") : tr("No hay facturas en este filtro.")}
        </p>
      ) : (
        <div className="space-y-3">
          {shown.map((r) => <BillCard key={r.b.id} {...r} today={props.today} inventory={props.inventory} creditNotesReady={props.creditNotes !== null} onDone={done} onEdit={() => setEditing(r.b)} />)}
        </div>
      )}

      {editing && (
        <BillForm bill={editing} suppliers={props.suppliers} categories={props.categories} assetCategories={props.assetCategories} assetMonths={props.assetMonths} inventory={props.inventory} accounts={props.accounts} defaultAccounts={props.defaultAccounts} today={props.today}
          onClose={() => setEditing(null)} onDone={(msg) => { setEditing(null); done(msg); }} />
      )}

      {creating && (
        <BillForm suppliers={props.suppliers} categories={props.categories} assetCategories={props.assetCategories} assetMonths={props.assetMonths} inventory={props.inventory} accounts={props.accounts} defaultAccounts={props.defaultAccounts} today={props.today}
          onClose={() => setCreating(false)} onDone={(msg) => { setCreating(false); done(msg); }} />
      )}
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded-2xl border border-foreground/10 p-4">
      <p className="text-[10px] font-bold uppercase tracking-widest text-foreground/50">{label}</p>
      <p className={`mt-1 text-2xl font-serif ${warn ? "text-red-600" : "text-foreground"}`}>{value}</p>
    </div>
  );
}

function BillCard({ b, balance, overdue, partials, today, inventory, creditNotesReady, onDone, onEdit }: { b: Bill; balance: number; overdue: boolean; partials: CreditNote[]; today: string; inventory: { id: string; product_name: string; unit: string | null }[]; creditNotesReady: boolean; onDone: (msg: string) => void; onEdit: () => void }) {
  const tr = useTr();
  const [paying, setPaying] = useState(false);
  const [crediting, setCrediting] = useState(false);
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();
  const run = (action: () => Promise<{ success: boolean; error?: string }>, ok: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    startTransition(async () => {
      setError("");
      const res = await action();
      if (!res.success) return setError(res.error ?? "");
      onDone(ok);
    });
  };
  const invoiceNo = `${b.provider_prefix}${b.provider_prefix ? "-" : ""}${b.provider_number}`;

  return (
    <div className={`rounded-2xl border p-4 space-y-3 ${overdue ? "border-red-200" : "border-foreground/10"}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-bold truncate">{b.supplier_name}</p>
          <p className="text-xs text-foreground/50">
            {tr("Factura {n}", { n: invoiceNo })} · {b.siigo_name ?? (b.status === "error" ? tr("Error al enviar") : tr("Por enviar a Siigo"))}
          </p>
        </div>
        <div className="text-right">
          <p className="font-bold">{cop(Number(b.total))}</p>
          <p className="text-xs text-foreground/50">{balance > 0.5 ? tr("Saldo {balance}", { balance: cop(balance) }) : tr("Pagada")}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-foreground/60">
        <span>{tr("Fecha {date}", { date: b.issue_date })}</span>
        <span className={overdue ? "font-bold text-red-600" : ""}>{tr("Vence {date}", { date: b.due_date })}</span>
        <span>{tr("Subtotal {s} · IVA {i}", { s: cop(Number(b.subtotal)), i: cop(Number(b.iva)) })}{Number(b.withheld) > 0 ? tr(" · Retención {r}", { r: cop(Number(b.withheld)) }) : ""}</span>
        <span>{tr("Pagado {paid}", { paid: cop(paidOf(b.payments)) })}</span>
      </div>
      {b.siigo_error && !b.siigo_name && <p className="text-xs text-red-600 break-words">{tr.msg(b.siigo_error)}</p>}
      {b.lines.some((l) => l.inventory_id) && (
        <p className="text-xs text-foreground/50">
          {tr("Entró al inventario: {items}.", {
            items: b.lines
              .filter((l) => l.inventory_id)
              .map((l) => {
                const p = inventory.find((x) => x.id === l.inventory_id);
                return p ? `${l.inventory_qty} ${p.unit ?? ""} ${p.product_name}`.replace(/\s+/g, " ") : `${l.inventory_qty} · ${l.description}`;
              })
              .join(", "),
          })}
        </p>
      )}
      {partials.length > 0 && (
        <ul className="text-xs divide-y divide-foreground/5 rounded-xl bg-amber-50/50 px-3">
          {partials.map((n) => (
            <li key={n.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <strong>{tr("Nota crédito {nc}", { nc: n.number })}</strong> · {n.issue_date}{n.reason ? ` · ${n.reason}` : ""}
                {Number(n.paid) > 0.5 && <span className="text-foreground/60"> · {tr("{amount} quedó como saldo a favor", { amount: cop(Number(n.paid)) })}</span>}
                {n.siigo_name && <span className="text-foreground/60"> · {tr("En Siigo: {name}", { name: n.siigo_name })}</span>}
              </span>
              <span className="flex items-center gap-2">
                <strong>−{cop(Number(n.total))}</strong>
                <button type="button" disabled={isPending}
                  onClick={() => run(() => deleteBillCreditNote(n.id), tr("Nota crédito deshecha."), tr("¿Deshacer la nota crédito {nc}? La factura vuelve a deber ese valor.", { nc: n.number }))}
                  aria-label={tr("Deshacer nota crédito")} className="text-foreground/40 hover:text-red-600 disabled:opacity-40">
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <PaymentList payments={b.payments} onDone={onDone} />
      <div className="flex flex-wrap gap-3">
        {balance > 0.5 && (
          <button type="button" onClick={() => setPaying(true)} className="inline-flex items-center gap-1 text-xs font-bold text-[#C59F59] hover:underline">
            <Wallet className="w-3.5 h-3.5" />{" "}{tr("Registrar pago")}
          </button>
        )}
        {!b.siigo_name && (
          <>
            <button type="button" disabled={isPending} onClick={onEdit} className="inline-flex items-center gap-1 text-xs font-bold text-foreground/60 hover:text-foreground disabled:opacity-50">
              <Pencil className="w-3.5 h-3.5" />{" "}{tr("Editar")}
            </button>
            <button type="button" disabled={isPending} onClick={() => run(() => retryBill(b.id), tr("Factura enviada a Siigo."))} className="inline-flex items-center gap-1 text-xs font-bold text-foreground/60 hover:text-foreground disabled:opacity-50">
              {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}{" "}{tr("Enviar a Siigo")}
            </button>
            {b.payments.length === 0 && (
              <button type="button" disabled={isPending} onClick={() => run(() => annulBill(b.id), tr("Factura anulada."), tr("¿Anular esta factura de compra?"))} className="inline-flex items-center gap-1 text-xs font-bold text-foreground/40 hover:text-red-600 disabled:opacity-50">
                <X className="w-3.5 h-3.5" />{" "}{tr("Anular")}
              </button>
            )}
          </>
        )}
        {creditNotesReady && (
          <button type="button" disabled={isPending} onClick={() => setCrediting(true)} className="inline-flex items-center gap-1 text-xs font-bold text-foreground/40 hover:text-red-600 disabled:opacity-50">
            <FileMinus className="w-3.5 h-3.5" />{" "}{tr("Nota crédito del proveedor")}
          </button>
        )}
      </div>
      {error && <p className="text-xs text-red-600 break-words">{tr.msg(error)}</p>}
      {crediting && (
        <BillCreditNoteForm billId={b.id} title={`${b.supplier_name} · ${tr("Factura {n}", { n: invoiceNo })}`} total={Number(b.total)} credited={creditedOf(partials)} paid={paidOf(b.payments)} supplier={b.supplier_name}
          hasStock={b.lines.some((l) => l.inventory_id && Number(l.inventory_qty) > 0)} today={today}
          onClose={() => setCrediting(false)} onDone={(msg) => { setCrediting(false); onDone(msg); }} />
      )}
      {paying && (
        <PayablePaymentForm target={{ billId: b.id }} title={`${b.supplier_name} · ${tr("Factura {n}", { n: invoiceNo })}`} balance={balance} today={today}
          onClose={() => setPaying(false)} onDone={(msg) => { setPaying(false); onDone(msg); }} />
      )}
    </div>
  );
}

/** An invoice the supplier voided with a credit note; undone only while its saldo a favor is unused. */
function VoidedCard({ b, note, onDone }: { b: Bill; note: CreditNote; onDone: (msg: string) => void }) {
  const tr = useTr();
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();
  const invoiceNo = `${b.provider_prefix}${b.provider_prefix ? "-" : ""}${b.provider_number}`;
  const undo = () => {
    if (!window.confirm(tr("¿Deshacer la nota crédito? La factura vuelve a quedar por pagar con sus pagos."))) return;
    startTransition(async () => {
      setError("");
      const res = await deleteBillCreditNote(note.id);
      if (!res.success) return setError(res.error);
      onDone(tr("Nota crédito deshecha: la factura volvió."));
    });
  };
  return (
    <div className="rounded-2xl border border-foreground/10 bg-foreground/[0.02] p-4 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-bold truncate">{b.supplier_name}</p>
          <p className="text-xs text-foreground/50">{tr("Factura {n}", { n: invoiceNo })} · {tr("Anulada con la nota crédito {nc} del {date}", { nc: note.number, date: note.issue_date })}</p>
        </div>
        <p className="font-bold text-foreground/40 line-through">{cop(Number(b.total))}</p>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-foreground/60">
        {Number(note.paid) > 0.5 && <span>{tr("Lo pagado ({amount}) quedó como saldo a favor", { amount: cop(Number(note.paid)) })}</span>}
        <span>{note.goods_returned ? tr("La mercancía salió del inventario") : tr("La mercancía se quedó en el inventario")}</span>
        <span>{note.siigo_name ? tr("En Siigo: {name}", { name: note.siigo_name }) : tr("Contabilidad la registra en Siigo")}</span>
        {note.reason && <span>{note.reason}</span>}
      </div>
      <button type="button" disabled={isPending} onClick={undo} className="inline-flex items-center gap-1 text-xs font-bold text-foreground/40 hover:text-red-600 disabled:opacity-50">
        {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Undo2 className="w-3.5 h-3.5" />}{" "}{tr("Deshacer nota crédito")}
      </button>
      {error && <p className="text-xs text-red-600 break-words">{tr.msg(error)}</p>}
    </div>
  );
}

/** Payments of a purchase invoice or cuenta de cobro, with their Siigo egreso. */
export function PaymentList({ payments, onDone }: { payments: PayablePayment[]; onDone: (msg: string) => void }) {
  const tr = useTr();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState("");
  if (!payments.length) return null;
  const run = (action: () => Promise<{ success: boolean; error?: string }>, ok: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    startTransition(async () => {
      setError("");
      const res = await action();
      if (!res.success) return setError(res.error ?? "");
      onDone(ok);
    });
  };
  return (
    <div className="space-y-1">
      <ul className="text-xs divide-y divide-foreground/5 rounded-xl bg-foreground/[0.02] px-3">
        {[...payments].sort((a, b) => a.payment_date.localeCompare(b.payment_date)).map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>{p.payment_date} · {tr(METHOD_LABEL[p.method])} · <strong>{cop(Number(p.amount))}</strong>{p.notes ? ` · ${p.notes}` : ""}</span>
            <span className="flex items-center gap-2">
              <span className={p.siigo_status === "enviado" ? "text-green-700" : p.siigo_status === "error" ? "text-red-600" : "text-foreground/50"}>
                {p.method === "advance" && p.siigo_status === "enviado" ? tr("Cruce {name}", { name: p.siigo_name ?? "" }) : p.method === "advance" && p.siigo_status === "pendiente" ? tr("Cruce pendiente") : p.siigo_status === "enviado" ? tr("Egreso {name}", { name: p.siigo_name ?? "" }) : p.siigo_status === "no_aplica" ? tr("Egreso a mano en Siigo") : p.siigo_status === "error" ? tr("Error al enviar") : tr("Egreso pendiente")}
              </span>
              {(p.siigo_status === "error" || p.siigo_status === "pendiente") && (
                <button type="button" disabled={isPending} onClick={() => run(() => retryPayablePayment(p.id), tr("Enviado a Siigo."))} aria-label={tr("Reintentar")} className="text-foreground/50 hover:text-foreground disabled:opacity-40">
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              )}
              {p.siigo_status !== "enviado" ? (
                <button type="button" disabled={isPending} onClick={() => run(() => deletePayablePayment(p.id), tr("Pago eliminado (también su salida en Flujo de Caja)."), tr("¿Eliminar este pago? También se borra su salida en Flujo de Caja."))} aria-label={tr("Eliminar pago")} className="text-foreground/40 hover:text-red-600 disabled:opacity-40">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              ) : p.method !== "advance" && (
                // The API cannot annul an egreso: once annulled by hand in Siigo, the payment can go here.
                <button type="button" disabled={isPending} onClick={() => run(() => deletePayablePayment(p.id, { annulledInSiigo: true }), tr("Pago eliminado (también su salida en Flujo de Caja)."), tr("¿Ya anulaste el egreso {name} en Siigo? Solo entonces elimina este pago: también se borra su salida en Flujo de Caja.", { name: p.siigo_name ?? "" }))} aria-label={tr("Eliminar pago (egreso anulado en Siigo)")} title={tr("Eliminar pago (egreso anulado en Siigo)")} className="text-foreground/30 hover:text-red-600 disabled:opacity-40">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </span>
            {p.siigo_error && p.siigo_status === "error" && <span className="w-full text-red-600 break-words flex gap-1"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{tr.msg(p.siigo_error)}</span>}
          </li>
        ))}
      </ul>
      {error && <p className="text-xs text-red-600 break-words">{tr.msg(error)}</p>}
    </div>
  );
}
