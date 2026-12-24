-- Referência de conferência da Central de Vacinação (ADR-0074): cada registro e cada vínculo, numa linha, antes e depois da
-- migração. Só leitura. Não traz nome, CPF nem texto clínico: só ids, situações, quantidades e valores.
--
-- Uso (banco de teste ou cópia restaurada; nunca copiar a saída de produção para o repositório):
--   psql -At -f docs/central-vacinacao/conferencia.sql > antes.txt
--   (aplicar a migração)
--   psql -At -f docs/central-vacinacao/conferencia.sql > depois.txt
--   diff antes.txt depois.txt   → sem saída: nenhum vínculo mudou.
-- O papel precisa ler todas as redes (superusuário ou BYPASSRLS).
\set ON_ERROR_STOP on
\pset fieldsep '|'
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT 'atendimento', id, tenant_id, unit_id, patient_id, kind, status, slotted, starts_at, arrived_at, arrived_by,
       service_started_at, service_started_by, completed_at, left_at, cancelled_at, no_show_at, version
  FROM appointments ORDER BY id;
SELECT 'dose_do_atendimento', id, appointment_id, vaccine_id, entitlement_id, status, released_reason, application_id
  FROM appointment_items ORDER BY id;
SELECT 'reserva', id, item_id, lot_id, ended_at, end_reason FROM appointment_reservations ORDER BY id;
SELECT 'dose_contratada', id, sale_id, sale_item_id, beneficiary_person_id, vaccine_id, dose_index,
       package_item_position, status, sold_unit_id, usable_until
  FROM dose_entitlements ORDER BY id;
SELECT 'aplicacao', id, unit_id, patient_person_id, entitlement_id, product_id, lot_id, dose, applied_at, applied_by,
       stock_movement_id, reversed_at, reversal_movement_id, rectifies_id
  FROM vaccine_applications ORDER BY id;
SELECT 'saldo_do_lote', unit_id, lot_id, on_hand, reserved, blocked FROM stock_balances ORDER BY unit_id, lot_id;
SELECT 'movimento', id, unit_id, lot_id, kind, on_hand_delta, reserved_delta, blocked_delta, reverses_id, total_cost
  FROM stock_movements ORDER BY id;
SELECT 'previsao', id, patient_person_id, vaccine_id, entitlement_id, status, due_on, application_id
  FROM dose_forecasts ORDER BY id;
SELECT 'reacao', e.event_id, e.seq, e.kind, e.status, a.application_id
  FROM adverse_event_entries e JOIN adverse_events a ON a.id = e.event_id ORDER BY e.event_id, e.seq;
SELECT 'envio_datasus', id, application_id, status, attempts FROM rnds_outbox ORDER BY id;
SELECT 'dose_externa', id, patient_person_id, vaccine_id, applied_on, voided_at FROM external_doses ORDER BY id;
SELECT 'venda', id, unit_id, status, payment_status, total FROM sales ORDER BY id;
SELECT 'receita_da_dose', id, unit_id, applied_unit_id, entitlement_id, application_id, kind, doses, amount
  FROM sale_revenue_entries ORDER BY id;
SELECT 'recebimento', id, sale_id, unit_id, method, amount, corrected_at FROM sale_payments ORDER BY id;
SELECT 'titulo', id, unit_id, direction, origin, sale_id, payment_id, amount, settled_amount FROM finance_titles ORDER BY id;

-- Os totais, para ler de relance.
SELECT 'total_atendimentos', unit_id, status, count(*) FROM appointments GROUP BY 2, 3 ORDER BY 2, 3;
SELECT 'total_doses', sold_unit_id, status, count(*) FROM dose_entitlements GROUP BY 2, 3 ORDER BY 2, 3;
SELECT 'total_aplicacoes', unit_id, reversed_at IS NULL, count(*) FROM vaccine_applications GROUP BY 2, 3 ORDER BY 2, 3;
SELECT 'total_reservas', ended_at IS NULL, count(*) FROM appointment_reservations GROUP BY 2 ORDER BY 2;
SELECT 'total_envios', status, count(*) FROM rnds_outbox GROUP BY 2 ORDER BY 2;
SELECT 'total_receita', unit_id, kind, sum(doses), sum(amount) FROM sale_revenue_entries GROUP BY 2, 3 ORDER BY 2, 3;
COMMIT;
