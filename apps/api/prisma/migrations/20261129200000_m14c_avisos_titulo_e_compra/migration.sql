-- =====================================================================
-- M14c (ADR-0025), as duas rotinas da central de avisos que faltavam (contratos 0.30.1):
-- - `title_due_soon`: o título em aberto que vence de amanhã até N dias (de 1 a 30), pelo financeiro;
-- - `purchase_suggestion_weekly`: a sugestão de compra positiva da unidade, uma vez por semana, para quem faz pedidos
--   (nasce desligada). A chave do aviso ganha a origem `purchases`.
-- A migração da central (20261129140000) não muda: as CHECKs são trocadas aqui.
-- =====================================================================

ALTER TABLE "notification_seen" DROP CONSTRAINT "notification_seen_key_check";
ALTER TABLE "notification_seen" ADD CONSTRAINT "notification_seen_key_check" CHECK (
  "notification_key" ~ '^(stock|finance|sales|purchases):[a-z_]{3,60}:[0-9a-z-]{4,36}$');

ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_routine_check";
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_routine_check" CHECK ("routine" IN (
  'temperature_reading_late', 'lot_expiring', 'transfer_to_receive', 'package_dose_overdue', 'title_overdue',
  'cash_session_day_over', 'title_due_soon', 'purchase_suggestion_weekly'));

-- Com prazo: o lote perto do vencimento (1 a 90 dias) e o título vencendo (1 a 30 dias); as outras, sem prazo.
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_days_check";
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_days_check" CHECK (
  ("routine" IN ('lot_expiring', 'title_due_soon')) = ("days" IS NOT NULL)
  AND ("days" IS NULL
    OR ("routine" = 'lot_expiring' AND "days" BETWEEN 1 AND 90)
    OR ("routine" = 'title_due_soon' AND "days" BETWEEN 1 AND 30)));
