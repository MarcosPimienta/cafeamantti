-- ============================================================
-- An annulled adjustment voucher nets to zero in its own month
-- Date: 2026-12-02
--
-- The annulment wrote the opposite movements dated the day of the
-- annulment, so the voucher's month kept the adjustment (Kardex, stock at
-- month end, "Ajustes de inventario" in the P&L) and the reversal landed in
-- another month. An annulled voucher never happened: its reversal now goes
-- on the voucher's own date. annulled_date still records when it was
-- annulled.
--
-- Also moves the reversals already written to their voucher's date.
-- Safe to run more than once.
-- ============================================================

CREATE OR REPLACE FUNCTION public.inventory_adjustment_annul(p_id UUID, p_date DATE, p_reason TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_adj   public.inventory_adjustments%ROWTYPE;
  v_label TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF NULLIF(trim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION 'Escribe por qué se anula el comprobante.';
  END IF;
  SELECT * INTO v_adj FROM public.inventory_adjustments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comprobante no encontrado.';
  END IF;
  IF v_adj.status = 'anulado' THEN
    RAISE EXCEPTION 'Este comprobante ya está anulado.';
  END IF;

  v_label := 'AJ-' || lpad(v_adj.number::text, 4, '0');

  -- Same date as each line it reverses: the voucher's month nets to zero.
  INSERT INTO public.inventory_movements
    (inventory_id, type, quantity, reason, created_by, movement_date, responsable, tab_source, molienda, warehouse_id, unit_cost, adjustment_id)
  SELECT m.inventory_id, 'ajuste', -m.quantity,
         'Anulación del comprobante ' || v_label || ' — ' || trim(p_reason),
         auth.uid(), m.movement_date, m.responsable, 'ajuste', m.molienda, m.warehouse_id, m.unit_cost, m.adjustment_id
    FROM public.inventory_movements m
   WHERE m.adjustment_id = p_id;

  UPDATE public.inventory_adjustments
     SET status = 'anulado', annulled_at = now(), annulled_date = COALESCE(p_date, CURRENT_DATE), annul_reason = trim(p_reason)
   WHERE id = p_id;
END;
$$;

-- Reversals already written: to their voucher's date (quantities don't change, so stock doesn't either).
UPDATE public.inventory_movements m
   SET movement_date = a.adjustment_date
  FROM public.inventory_adjustments a
 WHERE m.adjustment_id = a.id
   AND a.status = 'anulado'
   AND m.reason LIKE 'Anulación del comprobante %'
   AND m.movement_date IS DISTINCT FROM a.adjustment_date;
