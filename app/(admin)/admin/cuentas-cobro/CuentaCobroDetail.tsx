"use client";

import React, { useEffect, useMemo, useState } from "react";
import { X, Plus, Trash2, Package } from "lucide-react";
import { useTr } from "@/app/(admin)/AdminI18n";
import { formatCOP, formatDateSpanish } from "@/utils/pdf/cuentasCobroHelpers";
import { getCuentaCobroStock, setCuentaCobroStock, type CuentaCobroItem, type CuentaCobroStockLine } from "./actions";
import type { WarehousesState } from "../inventory/bodegas/useWarehouses";

type StockProduct = { id: string; product_code: string; product_name: string; unit: string | null };

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * A cuenta de cobro as it was saved (who, items, total) and, for a supplier's,
 * what entered the inventory with it — editable: kg, product and bodega of
 * each entrada, or more parts of an item (some kg to Bodega Mateo…). The
 * value, signature and Siigo document are not touched.
 */
export default function CuentaCobroDetail({
  cc,
  stockProducts,
  wh,
  onClose,
  onChanged,
}: {
  cc: any;
  stockProducts: StockProduct[];
  wh: WarehousesState;
  onClose: () => void;
  onChanged: () => void;
}) {
  /* eslint-enable @typescript-eslint/no-explicit-any */
  const tr = useTr();
  const items = (cc.items ?? []) as CuentaCobroItem[];
  const isGasto = cc.type !== "ingreso";
  const [lines, setLines] = useState<CuentaCobroStockLine[] | null>(null);
  const [saved, setSaved] = useState<CuentaCobroStockLine[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isGasto) return;
    getCuentaCobroStock(cc.id).then((res) => {
      if (!res.success) return setError(res.error ?? "");
      setLines(res.lines ?? []);
      setSaved(res.lines ?? []);
    });
  }, [cc.id, isGasto]);

  const unitOf = (id: string) => stockProducts.find((p) => p.id === id)?.unit ?? "";
  const mainId = wh.main?.id ?? null;
  const whName = (id: string | null | undefined) => wh.all.find((w) => w.id === (id ?? mainId))?.name ?? "";

  // What each item's kg cost: its value over everything of it that entered.
  const qtyOfItem = useMemo(() => {
    const m = new Map<number, number>();
    for (const l of lines ?? []) m.set(l.item_index, (m.get(l.item_index) ?? 0) + (Number(l.qty) || 0));
    return m;
  }, [lines]);
  const costOf = (l: CuentaCobroStockLine) => {
    const q = qtyOfItem.get(l.item_index) ?? 0;
    return q > 0 ? Number(items[l.item_index]?.total_price ?? 0) / q : 0;
  };

  // A saved entrada whose cost per kg is not the item's (e.g. kg edited in Entradas).
  const wrongCost = (l: CuentaCobroStockLine) => !!l.id && l.unit_cost != null && Math.abs(Number(l.unit_cost) - costOf(l)) > 0.5;
  const costsToFix = (lines ?? []).some(wrongCost);
  const dirty = JSON.stringify(lines) !== JSON.stringify(saved) || costsToFix;
  const change = (idx: number, patch: Partial<CuentaCobroStockLine>) =>
    setLines((ls) => (ls ?? []).map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  const addLine = () =>
    setLines((ls) => {
      const prev = (ls ?? [])[(ls ?? []).length - 1];
      return [
        ...(ls ?? []),
        { item_index: prev?.item_index ?? 0, inventory_id: prev?.inventory_id ?? items[0]?.inventory_id ?? "", qty: 0, warehouse_id: mainId },
      ];
    });

  async function save() {
    if (!lines) return;
    setSaving(true);
    setError("");
    setNotice("");
    const res = await setCuentaCobroStock(
      cc.id,
      lines.map((l) => ({ ...l, qty: Number(l.qty), warehouse_id: l.warehouse_id ?? mainId }))
    );
    setSaving(false);
    if (!res.success) return setError(res.error ?? "");
    const fresh = await getCuentaCobroStock(cc.id);
    setLines(fresh.lines ?? []);
    setSaved(fresh.lines ?? []);
    setNotice(tr("Inventario actualizado."));
    onChanged();
  }

  const total = (lines ?? []).reduce((a, l) => a + (Number(l.qty) || 0), 0);

  return (
    <div className="fixed inset-0 bg-stone-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[90vh] overflow-hidden border border-foreground/5 shadow-2xl flex flex-col">
        <div className="p-6 border-b border-foreground/5 flex justify-between items-center bg-[#f9f7f0]">
          <div>
            <h2 className="text-xl font-serif font-bold text-foreground">
              {tr("Cuenta de cobro No. {n} · {name}", { n: String(cc.number), name: isGasto ? cc.issuer_name : cc.debtor_name })}
            </h2>
            <p className="text-xs text-foreground/50">
              {formatDateSpanish(cc.issue_date || cc.created_at)} · {isGasto ? cc.issuer_document : cc.debtor_document}
              {cc.siigo_ds_name ? ` · Siigo ${cc.siigo_ds_name}` : ""}
            </p>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-stone-200/50 rounded-full transition-colors">
            <X className="w-5 h-5 text-foreground/50" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <section className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-foreground/50">{tr("Ítems")}</h3>
            {cc.concept && <p className="text-sm text-foreground/70">{cc.concept}</p>}
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-foreground/50 border-b border-foreground/5">
                  <th className="py-2">#</th>
                  <th className="py-2">{tr("Descripción")}</th>
                  <th className="py-2 text-right">{tr("Cantidad")}</th>
                  <th className="py-2 text-right">{tr("Valor unitario")}</th>
                  <th className="py-2 text-right">{tr("Total")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-foreground/5">
                {items.map((it, i) => (
                  <tr key={i}>
                    <td className="py-2 text-foreground/40">{i + 1}</td>
                    <td className="py-2">{it.description}</td>
                    <td className="py-2 text-right">{it.quantity}</td>
                    <td className="py-2 text-right">{formatCOP(Number(it.unit_price))}</td>
                    <td className="py-2 text-right font-semibold">{formatCOP(Number(it.total_price))}</td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={4} className="py-2 text-right font-bold">{tr("Total")}</td>
                  <td className="py-2 text-right font-bold text-[#C59F59]">{formatCOP(Number(cc.total_amount))}</td>
                </tr>
              </tbody>
            </table>
          </section>

          {isGasto && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-foreground/50 inline-flex items-center gap-1">
                  <Package className="w-3.5 h-3.5" /> {tr("Lo que entró al inventario")}
                </h3>
                <span className="text-xs text-foreground/50">{tr("Total: {qty}", { qty: String(Math.round(total * 1000) / 1000) })}</span>
              </div>
              <p className="text-xs text-foreground/50">
                {tr("Corrige los kg, el producto o la bodega de cada entrada, o agrega otra parte (por ejemplo, lo que se entregó en otra bodega). El valor, la firma y el documento en Siigo no cambian.")}
              </p>

              {lines === null && !error ? (
                <p className="text-sm text-foreground/40">{tr("Cargando…")}</p>
              ) : (
                <div className="space-y-2">
                  {(lines ?? []).length === 0 && <p className="text-sm text-foreground/40">{tr("No entró nada al inventario con esta cuenta de cobro.")}</p>}
                  {(lines ?? []).map((l, idx) => (
                    <div key={l.id ?? `new-${idx}`} className="flex flex-wrap items-center gap-2 p-3 rounded-xl border border-foreground/10 bg-stone-50/40">
                      {items.length > 1 && (
                        <select
                          value={l.item_index}
                          onChange={(e) => change(idx, { item_index: Number(e.target.value) })}
                          className="px-2 py-1.5 text-xs border border-foreground/10 rounded-lg bg-white max-w-[12rem]"
                          title={tr("Ítem de la cuenta de cobro")}
                        >
                          {items.map((it, i) => (
                            <option key={i} value={i}>{`${i + 1}. ${it.description}`}</option>
                          ))}
                        </select>
                      )}
                      <select
                        value={l.inventory_id}
                        onChange={(e) => change(idx, { inventory_id: e.target.value })}
                        className="px-2 py-1.5 text-xs border border-foreground/10 rounded-lg bg-white flex-1 min-w-[10rem]"
                      >
                        <option value="">{tr("Producto…")}</option>
                        {stockProducts.map((p) => (
                          <option key={p.id} value={p.id}>{`${p.product_name} (${p.product_code})`}</option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={l.qty ? l.qty : ""}
                        onChange={(e) => change(idx, { qty: e.target.value === "" ? 0 : Number(e.target.value) })}
                        className="w-24 px-2 py-1.5 text-xs border border-foreground/10 rounded-lg bg-white text-right"
                      />
                      <span className="text-xs text-foreground/50 w-8">{unitOf(l.inventory_id)}</span>
                      {wh.migrated && wh.warehouses.length > 0 && (
                        <select
                          value={l.warehouse_id ?? mainId ?? ""}
                          onChange={(e) => change(idx, { warehouse_id: e.target.value || null })}
                          className="px-2 py-1.5 text-xs border border-foreground/10 rounded-lg bg-white"
                          title={whName(l.warehouse_id)}
                        >
                          {wh.warehouses.map((w) => (
                            <option key={w.id} value={w.id}>{w.name}</option>
                          ))}
                        </select>
                      )}
                      <span className="text-[11px] text-foreground/50 whitespace-nowrap">
                        {wrongCost(l) && (
                          <span className="text-red-600 line-through mr-1" title={tr("Costo guardado hoy")}>
                            {tr("{cost}/{unit}", { cost: formatCOP(Number(l.unit_cost)), unit: unitOf(l.inventory_id) || "u" })}
                          </span>
                        )}
                        {tr("{cost}/{unit}", { cost: formatCOP(costOf(l)), unit: unitOf(l.inventory_id) || "u" })}
                      </span>
                      <button
                        type="button"
                        onClick={() => setLines((ls) => (ls ?? []).filter((_, i) => i !== idx))}
                        title={tr("Quitar esta entrada")}
                        className="p-1.5 text-foreground/40 hover:text-red-500 rounded-lg"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={addLine}
                    className="inline-flex items-center gap-1 text-xs font-bold text-[#C59F59] hover:underline"
                  >
                    <Plus className="w-3.5 h-3.5" /> {tr("Agregar entrada")}
                  </button>
                </div>
              )}
              {costsToFix && (
                <p className="text-xs text-red-600">
                  {tr("Hay entradas guardadas con un costo por kg distinto al de su ítem (tachado). «Guardar inventario» las corrige.")}
                </p>
              )}
              {error && <p className="text-xs text-red-600">{error}</p>}
              {notice && <p className="text-xs text-green-700">{notice}</p>}
            </section>
          )}
        </div>

        <div className="p-4 border-t border-foreground/5 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-xl border border-foreground/10 hover:bg-stone-50">
            {tr("Cerrar")}
          </button>
          {isGasto && (
            <button
              onClick={save}
              disabled={!dirty || saving || lines === null}
              className="px-4 py-2 text-sm font-bold rounded-xl bg-[#C59F59] text-white disabled:opacity-40"
            >
              {saving ? tr("Guardando…") : tr("Guardar inventario")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
