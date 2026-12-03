"use client";

import React, { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  Search,
  UploadCloud,
  X,
  Mail,
  Phone,
  MapPin,
  CalendarClock,
  AlertTriangle,
  MessageCircle,
  Loader2,
  Package,
  Clock,
  CheckCircle2,
  Hourglass,
  Wallet,
  Coffee,
  Truck,
  PackageCheck,
  Ban,
  ArrowRight,
  type LucideIcon,
} from "lucide-react";
import { updateOrderStatus, updateOrderDueDate, sendPendingOrdersWhatsApp, setOrderPayment, removeDuplicateSalida, getStockReview, linkSalidaToOrder, unlinkSalidaFromOrder, deductReviewedOrderNow, type StockReviewInfo } from "../../actions";
import ManualOrderModal from "./ManualOrderModal";
import {
  type BoardOrder,
  UNDELIVERED,
  NEXT_STATUS,
  boardColumn,
  isPaid,
  deliveredOn,
  isClosed,
  needsInvoice,
  bogotaToday,
  relDays,
  fmtDay,
  customerOf,
  siigoOf,
  dueState,
  waLink,
  groupOrdersByStatus,
} from "./boardUtils";
import OrderActions from "./OrderActions";
import SiigoInvoiceSection from "./SiigoInvoiceSection";
import { useTr } from "@/app/(admin)/AdminI18n";

// ─── Types & vocabulary ───────────────────────────────────────────────────────


type InventoryItem = { id: string; product_code: string; product_name: string; current_stock: number };

const COLUMNS: { id: string; label: string; Icon: LucideIcon }[] = [
  // Payment is not a column: every card says whether it is paid.
  { id: "processing", label: "Preparando", Icon: Coffee },
  { id: "shipped", label: "Enviado", Icon: Truck },
  { id: "delivered", label: "Entregado", Icon: PackageCheck },
  { id: "cancelled", label: "Cancelado", Icon: Ban },
];
const ICON: Record<string, LucideIcon> = Object.fromEntries(COLUMNS.map((c) => [c.id, c.Icon]));

/** Status icon in a soft chip — the board's only status marker. */
function StatusIcon({ status, size = "md" }: { status: string; size?: "sm" | "md" }) {
  const Icon = ICON[status] ?? Hourglass;
  return (
    <span
      className={`inline-flex items-center justify-center rounded-lg bg-[#C59F59]/10 text-[#C59F59] shrink-0 ${
        size === "sm" ? "w-6 h-6" : "w-7 h-7"
      }`}
      aria-hidden="true"
    >
      <Icon className={size === "sm" ? "w-3.5 h-3.5" : "w-4 h-4"} />
    </span>
  );
}
const LABEL: Record<string, string> = Object.fromEntries(COLUMNS.map((c) => [c.id, c.label]));
// ─── Helpers ──────────────────────────────────────────────────────────────────

const cop = (n: number) =>
  new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);

// ─── Board ────────────────────────────────────────────────────────────────────

export default function OrdersBoard({
  orders: initialOrders,
  inventory,
  crmClients,
  whatsappConfigured,
  lastNotification,
}: {
  orders: BoardOrder[];
  inventory: InventoryItem[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  crmClients: any[];
  whatsappConfigured: boolean;
  lastNotification: { created_at: string; success: boolean; error: string | null; trigger: string } | null;
}) {
  const tr = useTr();
  // Local copy for optimistic moves; re-synced whenever the server sends new data.
  const [snapshot, setSnapshot] = useState(initialOrders);
  const [orders, setOrders] = useState(initialOrders);
  if (snapshot !== initialOrders) {
    setSnapshot(initialOrders);
    setOrders(initialOrders);
  }

  const [search, setSearch] = useState("");
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [onlyUnpaid, setOnlyUnpaid] = useState(false);
  const [onlyUninvoiced, setOnlyUninvoiced] = useState(false);
  const [onlyReview, setOnlyReview] = useState(false);
  const [showCancelled, setShowCancelled] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  // ?order=<id> opens that order's panel (links from Facturas).
  const linkedOrder = useSearchParams().get("order");
  const [selectedId, setSelectedId] = useState<string | null>(linkedOrder);
  // Mobile shows one status at a time; start on the first one with work in it.
  const [mobileCol, setMobileCol] = useState<string>(
    () => COLUMNS.find((c) => UNDELIVERED.has(c.id) && initialOrders.some((o) => boardColumn(o) === c.id))?.id ?? "processing"
  );
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: "success" | "error"; msg: string } | null>(null);
  const [isSending, startSending] = useTransition();
  const [, startMoving] = useTransition();

  const today = bogotaToday();
  const sensors = useSensors(
    // A small drag threshold keeps a plain click free to open the card.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor)
  );

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (onlyOverdue && dueState(o, today) !== "overdue") return false;
      if (onlyUnpaid && (isPaid(o) || o.status === "cancelled")) return false;
      if (onlyUninvoiced && !needsInvoice(o)) return false;
      if (onlyReview && !o.stock_review) return false;
      if (!term) return true;
      const hay = [
        o.id,
        customerOf(o),
        o.site_name,
        o.contact_email,
        o.contact_phone,
        o.shipping_info?.city,
        siigoOf(o),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(term);
    });
  }, [orders, search, onlyOverdue, onlyUnpaid, onlyUninvoiced, onlyReview, today]);

  const byColumn = useMemo(
    // A search also looks through closed orders: that is how the history is found.
    () => groupOrdersByStatus(filtered, COLUMNS.map((c) => c.id), { showClosed: showClosed || !!search.trim() || onlyReview }),
    [filtered, showClosed, search, onlyReview]
  );
  const hiddenClosed = showClosed || search.trim() ? 0 : filtered.filter(isClosed).length;
  const closedNote = hiddenClosed ? tr("{n} cerradas ocultas", { n: String(hiddenClosed) }) : undefined;

  const pending = orders.filter((o) => UNDELIVERED.has(o.status));
  const overdueCount = pending.filter((o) => dueState(o, today) === "overdue").length;
  const pendingValue = pending.reduce((s, o) => s + Number(o.total_amount || 0), 0);
  // Owed: not paid yet, whatever the delivery stage (with IVA when it goes on top).
  const unpaid = orders.filter((o) => o.status !== "cancelled" && !isPaid(o));
  const unpaidValue = unpaid.reduce((s, o) => s + Number(o.total_amount || 0) + Number(o.tax_amount || 0), 0);
  const uninvoiced = orders.filter(needsInvoice);
  const uninvoicedValue = uninvoiced.reduce((s, o) => s + Number(o.total_amount || 0), 0);
  const toReview = orders.filter((o) => o.stock_review && o.status !== "cancelled");
  const visibleColumns = COLUMNS.filter((c) => c.id !== "cancelled" || showCancelled);
  const activeMobileCol = visibleColumns.some((c) => c.id === mobileCol) ? mobileCol : visibleColumns[0].id;
  const mobileOrders = byColumn.get(activeMobileCol) ?? [];

  const selected = orders.find((o) => o.id === selectedId) ?? null;
  const dragging = orders.find((o) => o.id === draggingId) ?? null;

  /** Moves a card to a delivery column; the payment never changes here. */
  function moveOrder(orderId: string, column: string) {
    const prev = orders.find((o) => o.id === orderId);
    if (!prev || boardColumn(prev) === column) return;
    if (column === "cancelled" && !confirm(tr("¿Cancelar la orden #{v}?", { v: orderId.split("-")[0] }))) return;
    const status = column;

    const now = new Date().toISOString();
    setOrders((list) =>
      list.map((o) =>
        o.id === orderId
          ? {
              ...o,
              status,
              status_changed_at: o.status === status ? o.status_changed_at : now,
              delivered_at: status === "delivered" ? (o.status === "delivered" ? o.delivered_at : now) : null,
            }
          : o
      )
    );
    startMoving(async () => {
      try {
        const res: { success: boolean; error?: unknown } = await updateOrderStatus(orderId, column);
        if (!res.success) throw new Error(tr.msg(String(res.error ?? "")));
      } catch (err) {
        setOrders((list) => list.map((o) => (o.id === orderId ? prev : o)));
        setNotice({ type: "error", msg: err instanceof Error ? err.message : tr("No se pudo mover la orden") });
      }
    });
  }

  /** Marks an order paid (today) or unpaid, without touching its delivery stage. */
  function setPayment(orderId: string, paid: boolean) {
    const prev = orders.find((o) => o.id === orderId);
    if (!prev) return;
    const now = new Date().toISOString();
    setOrders((list) => list.map((o) => (o.id === orderId ? { ...o, payment_status: paid ? "paid" : "pending", paid_at: paid ? now : null } : o)));
    startMoving(async () => {
      try {
        const res = await setOrderPayment(orderId, paid);
        if (!res.success) throw new Error(tr.msg("error" in res ? res.error : ""));
      } catch (err) {
        setOrders((list) => list.map((o) => (o.id === orderId ? prev : o)));
        setNotice({ type: "error", msg: err instanceof Error ? err.message : tr("No se pudo actualizar el pago") });
      }
    });
  }

  function onDragStart(e: DragStartEvent) {
    setDraggingId(String(e.active.id));
  }

  function onDragEnd(e: DragEndEvent) {
    setDraggingId(null);
    if (e.over) moveOrder(String(e.active.id), String(e.over.id));
  }

  function sendWhatsApp() {
    startSending(async () => {
      try {
        const res = await sendPendingOrdersWhatsApp();
        setNotice(
          res.success
            ? { type: "success", msg: tr("✓ Enviado a WhatsApp ({pendingCount} pendientes) → {recipients}", { pendingCount: res.pendingCount, recipients: res.recipients.join(", ") }) }
            : { type: "error", msg: res.error || tr("No se pudo enviar") }
        );
      } catch (err) {
        setNotice({ type: "error", msg: err instanceof Error ? err.message : tr("No se pudo enviar") });
      }
    });
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-serif text-foreground mb-1">{tr("Órdenes")}</h1>
          <p className="text-foreground/60 text-sm">
            <span className="hidden md:inline">{tr("Arrastra cada tarjeta a la columna de su estado. Haz clic para ver el detalle.")}</span>
            <span className="md:hidden">{tr("Toca una orden para ver el detalle o pásala al siguiente estado.")}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/orders/import"
            className="flex items-center gap-2 px-4 py-2.5 bg-white border border-foreground/10 hover:bg-foreground/5 rounded-xl text-xs font-bold uppercase tracking-widest"
          >
            <UploadCloud className="w-4 h-4" />
            {tr("Importar")}
          </Link>
          <button
            onClick={sendWhatsApp}
            disabled={isSending || !whatsappConfigured}
            title={
              whatsappConfigured
                ? tr("Enviar al WhatsApp de la empresa el listado de órdenes por entregar")
                : tr("Configura WHATSAPP_PROVIDER y WHATSAPP_TO en el servidor")
            }
            className="flex items-center gap-2 px-4 py-2.5 bg-[#25D366] hover:bg-[#1ebe5b] text-white rounded-xl text-xs font-bold uppercase tracking-widest disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <MessageCircle className="w-4 h-4" />}
            <span className="sm:hidden">{tr("WhatsApp")}</span>
            <span className="hidden sm:inline">{tr("Pendientes a WhatsApp")}</span>
          </button>
          <ManualOrderModal inventory={inventory} crmClients={crmClients} />
        </div>
      </div>

      {/* Summary */}
      {uninvoiced.length > 0 && (
        <button
          type="button"
          onClick={() => setOnlyUninvoiced(!onlyUninvoiced)}
          className={`w-full flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-left text-sm ${onlyUninvoiced ? "border-red-300 bg-red-100 text-red-800" : "border-red-200 bg-red-50 text-red-700 hover:bg-red-100"}`}
        >
          <span className="flex items-center gap-2 font-bold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {tr("{n} pedido(s) sin factura · {total}", { n: String(uninvoiced.length), total: cop(uninvoicedValue) })}
          </span>
          <span className="text-xs font-bold underline">{onlyUninvoiced ? tr("Ver todos los pedidos") : tr("Ver solo los que faltan por facturar")}</span>
        </button>
      )}

      {toReview.length > 0 && (
        <button
          type="button"
          onClick={() => setOnlyReview(!onlyReview)}
          className={`w-full flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-left text-sm ${onlyReview ? "border-amber-300 bg-amber-100 text-amber-900" : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"}`}
        >
          <span className="flex items-center gap-2 font-bold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {tr("{n} pedido(s) con inventario por revisar: falta saber qué salida fue esa venta", { n: String(toReview.length) })}
          </span>
          <span className="text-xs font-bold underline">{onlyReview ? tr("Ver todos los pedidos") : tr("Ver solo esos")}</span>
        </button>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Stat label={tr("Por entregar")} value={String(pending.length)} icon={<Package className="w-4 h-4" />} />
        <Stat
          label={tr("Atrasadas")}
          value={String(overdueCount)}
          icon={<AlertTriangle className="w-4 h-4" />}
          tone={overdueCount ? "danger" : undefined}
          onClick={overdueCount ? () => setOnlyOverdue(!onlyOverdue) : undefined}
          active={onlyOverdue}
        />
        <Stat label={tr("Valor por entregar")} value={cop(pendingValue)} icon={<Clock className="w-4 h-4" />} />
        <Stat
          label={tr("Por cobrar ({n})", { n: String(unpaid.length) })}
          value={cop(unpaidValue)}
          icon={<Wallet className="w-4 h-4" />}
          onClick={unpaid.length ? () => setOnlyUnpaid(!onlyUnpaid) : undefined}
          active={onlyUnpaid}
        />
        <Stat
          label={tr("Último aviso WhatsApp")}
          value={lastNotification ? relDays(lastNotification.created_at) : "—"}
          sub={
            !whatsappConfigured
              ? "No configurado"
              : lastNotification
              ? `${lastNotification.trigger === "cron" ? "Automático" : "Manual"} · ${lastNotification.success ? "enviado" : "falló"}`
              : "Diario 8:00 a. m."
          }
          icon={<MessageCircle className="w-4 h-4" />}
          tone={lastNotification && !lastNotification.success ? "danger" : undefined}
        />
      </div>

      {notice && (
        <div
          className={`flex items-start justify-between gap-3 px-4 py-3 rounded-xl text-sm ${
            notice.type === "success" ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700"
          }`}
        >
          <span>{notice.msg}</span>
          <button onClick={() => setNotice(null)} aria-label={tr("Cerrar aviso")}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative w-full md:w-80">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-foreground/40" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr("Buscar cliente, #orden, teléfono, ciudad...")}
            aria-label={tr("Buscar órdenes")}
            className="w-full pl-10 pr-4 py-2.5 bg-white border border-foreground/10 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#C59F59]/20"
          />
        </div>
        <div className="flex gap-2 text-xs overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0 md:flex-wrap pb-1 md:pb-0">
          <Toggle checked={onlyOverdue} onChange={setOnlyOverdue} label={tr("Solo atrasadas")} />
          <Toggle checked={onlyUnpaid} onChange={setOnlyUnpaid} label={tr("Solo por cobrar")} />
          <Toggle checked={onlyUninvoiced} onChange={setOnlyUninvoiced} label={tr("Solo sin factura")} />
          <Toggle checked={showCancelled} onChange={setShowCancelled} label={tr("Mostrar canceladas")} />
          <Toggle checked={showClosed} onChange={setShowClosed} label={tr("Ver cerradas (pagadas y entregadas)")} />
        </div>
      </div>

      {/* Mobile: status tabs + one list. No drag and drop — it fights touch scrolling. */}
      <div className="md:hidden space-y-3">
        <div role="tablist" aria-label={tr("Estados")} className="flex gap-2 overflow-x-auto -mx-4 px-4 pb-1 snap-x">
          {visibleColumns.map((col) => {
            const active = col.id === activeMobileCol;
            const count = byColumn.get(col.id)?.length ?? 0;
            return (
              <button
                key={col.id}
                role="tab"
                aria-selected={active}
                onClick={() => setMobileCol(col.id)}
                className={`snap-start shrink-0 flex items-center gap-2 pl-2 pr-3 py-2 rounded-xl border text-xs font-bold whitespace-nowrap transition-all ${
                  active ? "bg-foreground text-background border-foreground" : "bg-white text-foreground/70 border-foreground/10"
                }`}
              >
                <col.Icon className={`w-4 h-4 ${active ? "" : "text-[#C59F59]"}`} />
                {tr(col.label)}
                <span className={`px-1.5 rounded-md ${active ? "bg-background/20" : "bg-foreground/5"}`}>{count}</span>
              </button>
            );
          })}
        </div>
        <p className="text-[11px] text-foreground/40">
          {cop(mobileOrders.reduce((s, o) => s + Number(o.total_amount || 0), 0))}
          {activeMobileCol === "delivered" && closedNote ? ` · ${closedNote}` : ""}
        </p>
        {mobileOrders.length === 0 ? (
          <p className="text-sm text-foreground/40 text-center py-12 border border-dashed border-foreground/10 rounded-2xl">
            {tr("Sin órdenes en «{v}»", { v: LABEL[activeMobileCol] })}
          </p>
        ) : (
          <div className="space-y-2.5">
            {mobileOrders.map((o) => (
              <MobileCard key={o.id} order={o} today={today} onOpen={setSelectedId} onAdvance={moveOrder} />
            ))}
          </div>
        )}
      </div>

      {/* Desktop board */}
      <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDraggingId(null)}>
        <div className="hidden md:flex gap-4 overflow-x-auto pb-4 -mx-4 px-4 snap-x">
          {visibleColumns.map((col) => (
            <Column
              key={col.id}
              col={col}
              orders={byColumn.get(col.id) ?? []}
              today={today}
              onOpen={setSelectedId}
              draggingId={draggingId}
              note={col.id === "delivered" ? closedNote : undefined}
            />
          ))}
        </div>
        <DragOverlay>
          {dragging ? <Card order={dragging} today={today} overlay /> : null}
        </DragOverlay>
      </DndContext>

      {selected && (
        <OrderPanel
          order={selected}
          today={today}
          inventory={inventory}
          crmClients={crmClients}
          onClose={() => setSelectedId(null)}
          onStatus={(s) => moveOrder(selected.id, s)}
          onPayment={(paid) => setPayment(selected.id, paid)}
          onDueDate={(d) => {
            const prev = selected.delivery_due_date ?? null;
            setOrders((list) => list.map((o) => (o.id === selected.id ? { ...o, delivery_due_date: d } : o)));
            startMoving(async () => {
              try {
                await updateOrderDueDate(selected.id, d);
              } catch (err) {
                setOrders((list) => list.map((o) => (o.id === selected.id ? { ...o, delivery_due_date: prev } : o)));
                setNotice({ type: "error", msg: err instanceof Error ? err.message : tr("No se pudo guardar la fecha") });
              }
            });
          }}
        />
      )}
    </div>
  );
}

// ─── Pieces ───────────────────────────────────────────────────────────────────

function Stat({
  label,
  value,
  sub,
  icon,
  tone,
  onClick,
  active,
}: {
  label: string;
  value: string;
  sub?: string;
  icon: React.ReactNode;
  tone?: "danger";
  onClick?: () => void;
  active?: boolean;
}) {
  const tr = useTr();
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      onClick={onClick}
      className={`text-left bg-white rounded-2xl border p-3 sm:p-4 shadow-sm min-w-0 ${
        active ? "border-red-300 ring-2 ring-red-100" : "border-foreground/5"
      } ${onClick ? "hover:border-foreground/20 cursor-pointer" : ""}`}
    >
      <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider sm:tracking-widest text-foreground/40">
        {icon}
        {tr(label)}
      </p>
      <p className={`text-lg sm:text-2xl font-serif font-bold mt-1 truncate ${tone === "danger" ? "text-red-600" : "text-foreground"}`}>{value}</p>
      {sub && <p className="text-[11px] text-foreground/40 mt-0.5">{tr(sub)}</p>}
    </Tag>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  const tr = useTr();
  return (
    <button
      type="button"
      aria-pressed={checked}
      onClick={() => onChange(!checked)}
      className={`shrink-0 whitespace-nowrap px-3 py-2 rounded-xl border font-bold transition-all ${
        checked ? "bg-foreground text-background border-foreground" : "bg-white text-foreground/60 border-foreground/10 hover:bg-foreground/5"
      }`}
    >
      {tr(label)}
    </button>
  );
}

function Column({
  col,
  orders,
  today,
  onOpen,
  draggingId,
  note,
}: {
  col: (typeof COLUMNS)[number];
  orders: BoardOrder[];
  today: string;
  onOpen: (id: string) => void;
  draggingId: string | null;
  note?: string;
}) {
  const tr = useTr();
  const { setNodeRef, isOver } = useDroppable({ id: col.id });
  const total = orders.reduce((s, o) => s + Number(o.total_amount || 0), 0);
  return (
    <section
      ref={setNodeRef}
      aria-label={tr(col.label)}
      className={`snap-start shrink-0 w-[290px] rounded-2xl p-3 flex flex-col transition-colors ${
        isOver ? "ring-2 ring-[#C59F59]/50 bg-[#C59F59]/10" : "bg-foreground/[0.03]"
      }`}
    >
      <header className="px-1 pb-3">
        <div className="flex items-center gap-2">
          <StatusIcon status={col.id} />
          <h2 className="text-sm font-bold">{tr(col.label)}</h2>
          <span className="text-xs text-foreground/40 font-bold">{orders.length}</span>
        </div>
        <p className="text-[11px] text-foreground/40 mt-1 pl-9">
          {cop(total)}
          {note ? ` · ${note}` : ""}
        </p>
      </header>
      <div className="flex-1 space-y-2.5 min-h-[120px]">
        {orders.length === 0 ? (
          <p className="text-xs text-foreground/30 text-center py-8 border border-dashed border-foreground/10 rounded-xl">
            {tr("Arrastra aquí")}
          </p>
        ) : (
          orders.map((o) => <DraggableCard key={o.id} order={o} today={today} onOpen={onOpen} hidden={draggingId === o.id} />)
        )}
      </div>
    </section>
  );
}

function DraggableCard({
  order,
  today,
  onOpen,
  hidden,
}: {
  order: BoardOrder;
  today: string;
  onOpen: (id: string) => void;
  hidden: boolean;
}) {
  const { attributes, listeners, setNodeRef } = useDraggable({ id: order.id });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={() => onOpen(order.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen(order.id);
        listeners?.onKeyDown?.(e);
      }}
      className={`touch-none ${hidden ? "opacity-30" : ""}`}
    >
      <Card order={order} today={today} />
    </div>
  );
}

function Card({
  order,
  today,
  overlay,
  draggable = true,
  embedded = false,
}: {
  order: BoardOrder;
  today: string;
  overlay?: boolean;
  draggable?: boolean;
  /** Inside another container (mobile): no own border/shadow, keeps the overdue stripe. */
  embedded?: boolean;
}) {
  const tr = useTr();
  const due = dueState(order, today);
  const items = order.order_items ?? [];
  const siigo = siigoOf(order);
  const city = order.shipping_info?.city;
  return (
    <article
      className={`bg-white p-3 select-none ${draggable ? "cursor-grab active:cursor-grabbing" : ""} ${
        embedded
          ? "border-0"
          : overlay
          ? "rounded-xl border shadow-2xl rotate-2 border-[#C59F59]/40"
          : "rounded-xl border shadow-sm hover:shadow-md border-foreground/5"
      } ${due === "overdue" ? "border-l-4 border-l-red-500" : ""}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] font-bold text-foreground/50">#{order.id.split("-")[0]}</span>
        {siigo && (
          <span className="text-[10px] font-bold text-[#C59F59] bg-[#C59F59]/10 px-1.5 py-0.5 rounded">{tr("Siigo #{siigo}", { siigo: siigo })}</span>
        )}
      </div>
      <p className="font-bold text-sm mt-1 leading-snug line-clamp-2">{customerOf(order)}</p>
      {order.site_name && <p className="text-[11px] font-bold text-[#9a7a3c] mt-0.5">{order.site_name}</p>}
      {items.length > 0 && (
        <p className="text-xs text-foreground/50 mt-1 line-clamp-2">
          {items
            .slice(0, 2)
            .map((it) => `${it.quantity}× ${it.product_id}${it.weight ? ` ${it.weight}` : ""}`)
            .join(" · ")}
          {items.length > 2 ? ` · +${items.length - 2}` : ""}
        </p>
      )}
      <p className="font-serif text-[#C59F59] font-bold mt-2">{cop(Number(order.total_amount || 0))}</p>
      <div className="flex flex-wrap items-center gap-1.5 mt-2 text-[10px]">
        {order.status !== "cancelled" && (
          isPaid(order)
            ? <span className="font-bold text-green-700 bg-green-50 px-1.5 py-0.5 rounded">{tr("Pagado")}</span>
            : <span className="font-bold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded">{tr("Por cobrar")}</span>
        )}
        {order.status === "delivered" && !isPaid(order) ? (
          <span className="font-bold text-amber-800">{tr("Entregada {when}", { when: relDays(deliveredOn(order)) })}</span>
        ) : (
          <span className="text-foreground/40">{relDays(order.created_at)}</span>
        )}
        {needsInvoice(order) && (
          <span className="inline-flex items-center gap-0.5 font-bold text-red-700 bg-red-50 px-1.5 py-0.5 rounded"><AlertTriangle className="w-3 h-3" />{tr("Sin factura")}</span>
        )}
        {(order.duplicate_salidas?.length ?? 0) > 0 && (
          <span className="inline-flex items-center gap-0.5 font-bold text-red-700 bg-red-50 px-1.5 py-0.5 rounded"><AlertTriangle className="w-3 h-3" />{tr("¿Descontada dos veces?")}</span>
        )}
        {order.stock_review && order.status !== "cancelled" && (
          <span className="inline-flex items-center gap-0.5 font-bold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded"><AlertTriangle className="w-3 h-3" />{tr("Inventario por revisar")}</span>
        )}
        {order.invoice && !order.invoice.siigo_name && (
          <span className="font-bold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded">{tr("Factura por enviar")}</span>
        )}
        {city && <span className="text-foreground/40">· {city}</span>}
        {due && order.delivery_due_date && (
          <span
            className={`ml-auto px-1.5 py-0.5 rounded font-bold ${
              due === "overdue"
                ? "bg-red-100 text-red-700"
                : due === "today"
                ? "bg-amber-100 text-amber-800"
                : due === "soon"
                ? "bg-amber-50 text-amber-700"
                : "bg-foreground/5 text-foreground/50"
            }`}
          >
            {due === "overdue" ? tr("Atrasada · ") : due === "today" ? tr("Hoy · ") : ""}
            {fmtDay(order.delivery_due_date)}
          </span>
        )}
      </div>
    </article>
  );
}

function MobileCard({
  order,
  today,
  onOpen,
  onAdvance,
}: {
  order: BoardOrder;
  today: string;
  onOpen: (id: string) => void;
  onAdvance: (id: string, status: string) => void;
}) {
  const tr = useTr();
  const next = NEXT_STATUS[boardColumn(order)];
  const NextIcon = next ? ICON[next] : null;
  return (
    <div className="rounded-xl overflow-hidden shadow-sm border border-foreground/5 bg-white">
      <button type="button" onClick={() => onOpen(order.id)} className="block w-full text-left">
        <Card order={order} today={today} draggable={false} embedded />
      </button>
      {next && NextIcon && (
        <button
          type="button"
          onClick={() => onAdvance(order.id, next)}
          className="w-full flex items-center justify-center gap-2 py-3 border-t border-foreground/5 text-xs font-bold text-foreground/70 active:bg-[#C59F59]/10"
        >
          {tr("Pasar a")}
          <NextIcon className="w-4 h-4 text-[#C59F59]" />
          {LABEL[next]}
          <ArrowRight className="w-3.5 h-3.5 text-foreground/30" />
        </button>
      )}
    </div>
  );
}

function OrderPanel({
  order,
  today,
  inventory,
  crmClients,
  onClose,
  onStatus,
  onPayment,
  onDueDate,
}: {
  order: BoardOrder;
  today: string;
  inventory: InventoryItem[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  crmClients: any[];
  onClose: () => void;
  onStatus: (status: string) => void;
  onPayment: (paid: boolean) => void;
  onDueDate: (date: string | null) => void;
}) {
  const tr = useTr();
  const due = dueState(order, today);
  const ship = order.shipping_info || {};
  const wa = waLink(order.contact_phone);
  const siigo = siigoOf(order);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-[2px]" onClick={onClose}>
      <aside
        className="bg-white w-full max-w-xl h-full overflow-y-auto shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        aria-label={tr("Orden {v}", { v: order.id.split("-")[0] })}
      >
        <div className="sticky top-0 bg-white/95 backdrop-blur px-5 sm:px-8 pt-5 sm:pt-7 pb-4 sm:pb-5 border-b border-foreground/5 z-10">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-mono text-xs text-foreground/40">
                #{order.id.split("-")[0]}
                {siigo ? tr(" · Siigo #{siigo}", { siigo: siigo }) : ""}
              </p>
              <h2 className="text-xl sm:text-2xl font-serif mt-1 break-words">{customerOf(order)}</h2>
              {order.site_name && <p className="text-sm font-bold text-[#9a7a3c]">{tr("Sede: {name}", { name: order.site_name })}</p>}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <OrderActions order={order} inventory={inventory} crmClients={crmClients} />
              <button onClick={onClose} className="p-2 rounded-xl hover:bg-foreground/5" aria-label={tr("Cerrar")}>
                <X className="w-5 h-5 text-foreground/40" />
              </button>
            </div>
          </div>
        </div>

        <div className="px-5 sm:px-8 py-6 space-y-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          {/* Properties, Notion-style. Label above value on phones, side by side from sm. */}
          <dl className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-y-1 sm:gap-y-3 gap-x-4 text-sm sm:items-center [&>dt]:text-xs sm:[&>dt]:text-sm [&>dt]:pt-2 sm:[&>dt]:pt-0">
            <dt className="text-foreground/40">{tr("Estado")}</dt>
            <dd className="flex items-center gap-2">
              <StatusIcon status={boardColumn(order)} size="sm" />
              <select
                value={boardColumn(order)}
                onChange={(e) => onStatus(e.target.value)}
                aria-label={tr("Estado de la orden")}
                className="flex-1 sm:flex-none px-3 py-2.5 sm:py-1.5 rounded-lg border border-foreground/10 bg-white text-sm font-bold"
              >
                {COLUMNS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {tr(c.label)}
                  </option>
                ))}
              </select>
            </dd>

            <dt className="text-foreground/40 flex items-center gap-1.5">
              <CalendarClock className="w-4 h-4" />{" "}{tr("Entrega prometida")}
            </dt>
            <dd className="flex items-center gap-2">
              <input
                type="date"
                value={order.delivery_due_date ?? ""}
                onChange={(e) => onDueDate(e.target.value || null)}
                aria-label={tr("Fecha de entrega prometida")}
                className="flex-1 sm:flex-none px-3 py-2.5 sm:py-1.5 rounded-lg border border-foreground/10 text-sm bg-white"
              />
              {due === "overdue" && <span className="text-xs font-bold text-red-600">{tr("Atrasada")}</span>}
              {due === "today" && <span className="text-xs font-bold text-amber-700">{tr("Es hoy")}</span>}
            </dd>

            <dt className="text-foreground/40">{tr("Pago")}</dt>
            <dd className="flex flex-wrap items-center gap-2">
              {isPaid(order) ? (
                <span className="text-sm font-bold text-green-700">
                  {tr("Pagado")}{order.paid_at ? ` · ${new Date(order.paid_at).toLocaleDateString("es-CO", { dateStyle: "medium" })}` : ""}
                </span>
              ) : (
                <span className="text-sm font-bold text-amber-800">{tr("Pendiente de pago")}</span>
              )}
              {order.status !== "cancelled" && (
                <button type="button" onClick={() => onPayment(!isPaid(order))}
                  className="px-2.5 py-1 rounded-lg border border-foreground/10 text-xs font-bold text-foreground/60 hover:bg-foreground/5">
                  {isPaid(order) ? tr("Marcar sin pagar") : tr("Marcar pagado")}
                </button>
              )}
              {order.source !== "web" && order.status !== "cancelled" && (
                <span className="w-full text-[11px] text-foreground/50">
                  {tr("Marcarla pagada no la suma a Flujo de Caja: la plata entra cuando registras el pago en Facturas (o la ligas a un ingreso).")}
                </span>
              )}
            </dd>

            <dt className="text-foreground/40">{tr("Total")}</dt>
            <dd className="font-serif text-xl text-[#C59F59] font-bold">{cop(Number(order.total_amount || 0))}</dd>

            <dt className="text-foreground/40">{tr("Creada")}</dt>
            <dd>
              {new Date(order.created_at).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" })}
              <span className="text-foreground/40"> · {relDays(order.created_at)}</span>
            </dd>

            {order.status_changed_at && (
              <>
                <dt className="text-foreground/40">{tr("En «{v}»", { v: LABEL[order.status === "paid" ? "pending" : order.status] ?? order.status })}</dt>
                <dd>{tr("desde {relDays}", { relDays: relDays(order.status_changed_at) })}</dd>
              </>
            )}

            {order.delivered_at && order.status === "delivered" && (
              <>
                <dt className="text-foreground/40">{tr("Entregada")}</dt>
                <dd className="flex items-center gap-1.5 text-green-700">
                  <CheckCircle2 className="w-4 h-4" />
                  {new Date(order.delivered_at).toLocaleDateString("es-CO", { dateStyle: "medium" })}
                </dd>
              </>
            )}
          </dl>

          {(order.duplicate_salidas?.length ?? 0) > 0 && <DuplicateSalidas order={order} />}
          {order.stock_review && order.status !== "cancelled" && <StockReview key={`review-${order.id}`} order={order} />}
          <SiigoInvoiceSection key={order.id} order={order} />

          {/* Contact */}
          <section className="space-y-2">
            <h3 className="text-[10px] font-bold uppercase tracking-widest text-[#C59F59]">{tr("Contacto")}</h3>
            <div className="space-y-1.5 text-sm">
              {order.contact_email && (
                <p className="flex items-center gap-2 min-w-0">
                  <Mail className="w-4 h-4 text-foreground/40 shrink-0" />
                  <a href={`mailto:${order.contact_email}`} className="hover:underline truncate">{order.contact_email}</a>
                </p>
              )}
              {order.contact_phone && (
                <p className="flex flex-wrap items-center gap-2">
                  <Phone className="w-4 h-4 text-foreground/40" />
                  <a href={`tel:${order.contact_phone}`} className="hover:underline">{order.contact_phone}</a>
                  {wa && (
                    <a
                      href={wa}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#25D366]/10 text-[#128C7E] text-xs font-bold hover:bg-[#25D366]/20"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />{" "}{tr("Escribir")}
                    </a>
                  )}
                </p>
              )}
            </div>
          </section>

          {/* Shipping */}
          <section className="space-y-2">
            <h3 className="text-[10px] font-bold uppercase tracking-widest text-[#C59F59]">{tr("Envío")}</h3>
            <p className="flex items-start gap-2 text-sm text-foreground/80">
              <MapPin className="w-4 h-4 text-foreground/40 mt-0.5 shrink-0" />
              <span>
                {ship.address || "—"}
                {ship.details && <><br />{ship.details}</>}
                {(ship.city || ship.state) && <><br />{[ship.city, ship.state || ship.department].filter(Boolean).join(", ")}</>}
              </span>
            </p>
          </section>

          {/* Items */}
          <section className="space-y-2">
            <h3 className="text-[10px] font-bold uppercase tracking-widest text-[#C59F59]">{tr("Productos")}</h3>
            <div className="rounded-xl bg-[#f9f7f0] divide-y divide-foreground/5">
              {(order.order_items ?? []).length === 0 ? (
                <p className="p-4 text-sm text-foreground/40">{tr("Sin productos")}</p>
              ) : (
                (order.order_items ?? []).map((it) => (
                  <div key={it.id} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                    <span>
                      <span className="font-bold">{it.quantity}×</span> {it.product_id}
                      {it.weight ? <span className="text-foreground/50"> · {it.weight}</span> : null}
                      {it.grind ? <span className="text-foreground/50"> · {it.grind}</span> : null}
                    </span>
                    <span className="font-mono text-xs">{cop(Number(it.price_at_time || 0) * Number(it.quantity || 1))}</span>
                  </div>
                ))
              )}
            </div>
          </section>

          {order.notes && (
            <section className="space-y-2">
              <h3 className="text-[10px] font-bold uppercase tracking-widest text-[#C59F59]">{tr("Notas")}</h3>
              <p className="text-sm text-foreground/70 whitespace-pre-wrap">{order.notes}</p>
            </section>
          )}
        </div>
      </aside>
    </div>
  );
}

/**
 * "Inventario por revisar": the sale happened (e.g. invoiced straight in
 * Siigo) but which salida took its products out is not known. Pick the
 * manual salida that was this sale, or deduct now if none was.
 */
function StockReview({ order }: { order: BoardOrder }) {
  const tr = useTr();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [info, setInfo] = useState<StockReviewInfo | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    getStockReview(order.id).then((res) => {
      if (!alive) return;
      if (res.success) setInfo(res.info);
      else setError(res.error);
    });
    return () => { alive = false; };
  }, [order.id, tick]);

  const run = (fn: () => Promise<{ success: boolean; error?: string }>, ask?: string) => {
    if (ask && !window.confirm(ask)) return;
    startTransition(async () => {
      setError("");
      const res = await fn();
      if (!res.success) return setError(res.error ?? "");
      setTick((t) => t + 1);
      router.refresh();
    });
  };
  const units = (n: number) => n.toLocaleString("es-CO", { maximumFractionDigits: 2 });

  return (
    <section className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4 space-y-3">
      <p className="flex items-center gap-2 text-sm font-bold text-amber-900"><AlertTriangle className="w-4 h-4" />{tr("Inventario por revisar")}</p>
      <p className="text-xs text-amber-900/70">{tr("Esta venta no ha descontado inventario por sí sola, porque es probable que alguien ya sacó sus productos a mano en Inventario → Salidas. Escoge la salida que fue esta venta; si ninguna lo fue, descuenta ahora.")}</p>
      {!info && !error && <Loader2 className="w-4 h-4 animate-spin text-amber-700" />}
      {info && (
        <>
          {info.missing.length > 0 && (
            <p className="text-xs font-bold text-amber-900">
              {tr("Falta salida para: {items}", { items: info.missing.map((m) => `${units(m.units)} ${m.name}`).join(", ") })}
            </p>
          )}
          {info.linked.length > 0 && (
            <ul className="divide-y divide-amber-100 text-xs">
              {info.linked.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span className="text-green-800">✓ {l.date} · {l.reason ?? ""} · {units(l.quantity)} {l.name}</span>
                  <button type="button" disabled={isPending} onClick={() => run(() => unlinkSalidaFromOrder(order.id, l.id))}
                    className="text-[11px] font-bold text-amber-800 underline disabled:opacity-50">{tr("No era esta")}</button>
                </li>
              ))}
            </ul>
          )}
          {info.missing.length > 0 && (
            info.candidates.length === 0 ? (
              <p className="text-xs text-amber-900/70">{tr("No hay salidas manuales sin pedido de esos productos a 20 días o menos.")}</p>
            ) : (
              <ul className="divide-y divide-amber-100 text-xs">
                {info.candidates.slice(0, 8).map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      {String(c.movement_date).slice(0, 10)} · <b>{c.reason ?? ""}</b> · {units(Math.abs(Number(c.quantity)))} {c.name}
                      {c.named && <span className="ml-1 rounded bg-green-100 px-1 font-bold text-green-800">{tr("nombra al cliente")}</span>}
                      {!c.sameQty && <span className="ml-1 text-amber-800">{tr("otra cantidad")}</span>}
                    </span>
                    <button type="button" disabled={isPending} onClick={() => run(() => linkSalidaToOrder(order.id, c.id))}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-700 px-2.5 py-1 font-bold text-white hover:bg-amber-800 disabled:opacity-50">
                      {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}{tr("Es esta salida")}
                    </button>
                  </li>
                ))}
              </ul>
            )
          )}
          {info.missing.length > 0 && (
            <button type="button" disabled={isPending}
              onClick={() => run(() => deductReviewedOrderNow(order.id), tr("Se descontará del inventario hoy lo que le falta a este pedido. Hazlo solo si ninguna salida manual fue esta venta. ¿Continuar?"))}
              className="text-xs font-bold text-amber-900 underline disabled:opacity-50">
              {tr("Ninguna fue esta venta: descontar ahora")}
            </button>
          )}
        </>
      )}
      {error && <p className="text-xs text-red-700 break-words">{tr.msg(error)}</p>}
    </section>
  );
}

/**
 * Manual salidas that look like this same sale typed again before the order
 * existed: the product left the inventory twice. Removing one gives its stock
 * back; a paid salida's income stays and holds the order's money.
 */
function DuplicateSalidas({ order }: { order: BoardOrder }) {
  const tr = useTr();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const remove = (id: string, label: string) => {
    if (!window.confirm(tr("Se borrará la salida manual «{label}» y su producto vuelve al inventario. La orden conserva su descuento. ¿Continuar?", { label }))) return;
    startTransition(async () => {
      setError("");
      const res = await removeDuplicateSalida(order.id, id);
      if (!res.success) return setError(res.error);
      router.refresh();
    });
  };
  return (
    <section className="rounded-2xl border border-red-200 bg-red-50/60 p-4 space-y-2">
      <p className="flex items-center gap-2 text-sm font-bold text-red-800"><AlertTriangle className="w-4 h-4" />{tr("Posible venta descontada dos veces")}</p>
      <p className="text-xs text-red-900/70">{tr("Esta orden ya descontó estos productos, y además hay salidas manuales en Inventario, sin orden, del mismo producto y cantidad, con el nombre del cliente y a 3 días o menos de la orden. Si es la misma venta, quita la salida manual.")}</p>
      <ul className="divide-y divide-red-100 text-xs">
        {order.duplicate_salidas!.map((s) => {
          const label = `${s.movement_date.slice(0, 10)} · ${s.reason ?? ""} · ${Math.abs(Number(s.quantity))} ${s.product_name}`;
          return (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{label}{s.income_id ? <span className="text-red-900/60"> · {tr("venta pagada: su ingreso se queda en Flujo de Caja")}</span> : null}</span>
              <button type="button" disabled={isPending} onClick={() => remove(s.id, label)}
                className="inline-flex items-center gap-1 rounded-lg bg-red-700 px-2.5 py-1 font-bold text-white hover:bg-red-800 disabled:opacity-50">
                {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}{tr("Es la misma venta: quitar salida")}
              </button>
            </li>
          );
        })}
      </ul>
      {error && <p className="text-xs text-red-700 break-words">{tr.msg(error)}</p>}
    </section>
  );
}

