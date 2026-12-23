-- =====================================================================
-- ADR-0072 (M14c, ADR-0025), o prazo do envio ao DATASUS na central de avisos (contratos 0.95.0):
-- - `official_record_late`: as doses sem confirmação da RNDS que passaram do prazo oficial;
-- - `official_record_due_soon`: as que estão perto dele. As duas sem prazo próprio: vale a antecedência da tela do envio.
--   A chave do aviso ganha a origem `official_records`.
-- Só troca dois CHECKs por listas maiores: nenhuma linha gravada muda ou deixa de valer.
-- =====================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "notification_seen" DROP CONSTRAINT "notification_seen_key_check";
ALTER TABLE "notification_seen" ADD CONSTRAINT "notification_seen_key_check" CHECK (
  "notification_key" ~ '^(stock|finance|sales|companies|purchases|official_records):[a-z_]{3,60}:[0-9a-z-]{4,36}$');

ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_routine_check";
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_routine_check" CHECK ("routine" IN (
  'temperature_reading_late', 'lot_expiring', 'transfer_to_receive', 'package_dose_overdue', 'title_overdue',
  'cash_session_day_over', 'daily_stock_check', 'inventory_overdue', 'open_vial_expired',
  'title_due_soon', 'purchase_suggestion_weekly', 'official_record_late', 'official_record_due_soon'));

COMMIT;
