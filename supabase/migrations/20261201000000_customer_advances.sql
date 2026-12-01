-- ============================================================
-- Customer advances (anticipos de clientes)
--
-- A payment received in an earlier month than its invoice can't go to
-- Siigo as a recibo de caja of that invoice (it would be dated before it).
-- It goes as an anticipo recibo de caja on its own date (siigo_voucher_*)
-- and a comprobante contable on the invoice's date crosses it with the
-- invoice (siigo_cross_*). siigo_status is 'enviado' once both are in.
-- ============================================================

ALTER TABLE public.invoice_payments
  ADD COLUMN IF NOT EXISTS siigo_cross_id   TEXT,
  ADD COLUMN IF NOT EXISTS siigo_cross_name TEXT;
