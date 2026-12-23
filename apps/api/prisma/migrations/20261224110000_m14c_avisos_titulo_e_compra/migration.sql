-- =====================================================================
-- ADR-0025 (M14c), as duas rotinas da central de avisos que faltavam (contratos 0.92.0):
-- - `title_due_soon`: o título em aberto que vence de hoje até N dias (de 1 a 30);
-- - `purchase_suggestion_weekly`: a sugestão de compra da unidade, uma vez por semana, para quem faz pedidos (nasce desligada).
--   A chave do aviso ganha a origem `purchases`.
-- Só troca três CHECKs por listas maiores: nenhuma linha gravada muda ou deixa de valer.
-- =====================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "notification_seen" DROP CONSTRAINT "notification_seen_key_check";
ALTER TABLE "notification_seen" ADD CONSTRAINT "notification_seen_key_check" CHECK (
  "notification_key" ~ '^(stock|finance|sales|companies|purchases):[a-z_]{3,60}:[0-9a-z-]{4,36}$');

ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_routine_check";
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_routine_check" CHECK ("routine" IN (
  'temperature_reading_late', 'lot_expiring', 'transfer_to_receive', 'package_dose_overdue', 'title_overdue',
  'cash_session_day_over', 'daily_stock_check', 'inventory_overdue', 'open_vial_expired',
  'title_due_soon', 'purchase_suggestion_weekly'));

-- Com prazo: o lote perto do vencimento (1 a 90), o inventário (1 a 180) e o título vencendo (1 a 30). As outras, sem prazo.
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_days_check";
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_days_check" CHECK (
  ("routine" IN ('lot_expiring', 'inventory_overdue', 'title_due_soon')) = ("days" IS NOT NULL)
  AND ("days" IS NULL
    OR ("routine" = 'lot_expiring' AND "days" BETWEEN 1 AND 90)
    OR ("routine" = 'inventory_overdue' AND "days" BETWEEN 1 AND 180)
    OR ("routine" = 'title_due_soon' AND "days" BETWEEN 1 AND 30)));

COMMIT;
