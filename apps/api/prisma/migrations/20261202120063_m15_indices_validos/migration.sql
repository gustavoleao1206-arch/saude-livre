-- ADR-0034 (D1 da quinta revisão): todos os índices das migrações anteriores (os da eliminação e os dois da resposta
-- do WhatsApp) existem e estão válidos. Um índice inválido não é usado pelo banco: a eliminação voltaria a ler a tabela
-- de baixo inteira para cada linha apagada (a conferência da estrutura da eliminação também recusa).
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(n, ', ' ORDER BY n) INTO bad
  FROM unnest(ARRAY[
    'finance_titles_refund_purge_idx',
    'sale_payments_not_received_title_purge_idx',
    'sale_payments_correction_request_purge_idx',
    'sale_refunds_payable_title_purge_idx',
    'sale_refunds_payment_purge_idx',
    'sale_refunds_request_purge_idx',
    'sale_requests_payment_purge_idx',
    'stock_receipts_reversal_request_purge_idx',
    'stock_requests_receipt_purge_idx',
    'appointment_contacts_contacted_person_id_purge_idx',
    'appointment_contacts_patient_id_purge_idx',
    'appointment_items_application_id_purge_idx',
    'appointment_items_entitlement_id_purge_idx',
    'appointment_reservations_item_id_purge_idx',
    'appointment_reservations_lot_id_purge_idx',
    'cash_reversal_requests_expense_id_purge_idx',
    'cash_reversal_requests_income_id_purge_idx',
    'cash_reversal_requests_transfer_id_purge_idx',
    'consent_events_given_by_guardian_id_purge_idx',
    'crm_contacts_consent_event_id_purge_idx',
    'crm_contacts_contacted_person_id_purge_idx',
    'dose_entitlements_sale_id_purge_idx',
    'finance_movements_expense_id_purge_idx',
    'finance_movements_income_id_purge_idx',
    'finance_movements_payment_id_purge_idx',
    'finance_movements_refund_id_purge_idx',
    'finance_movements_settlement_id_purge_idx',
    'finance_movements_transfer_id_purge_idx',
    'finance_titles_person_id_purge_idx',
    'finance_titles_stock_receipt_id_purge_idx',
    'fiscal_documents_sale_id_purge_idx',
    'fiscal_documents_taker_person_id_purge_idx',
    'intercompany_closing_pairs_payable_title_id_purge_idx',
    'intercompany_closing_pairs_receivable_title_id_purge_idx',
    'intercompany_entries_lot_id_purge_idx',
    'outbound_messages_patient_id_purge_idx',
    'outbound_messages_recipient_person_id_purge_idx',
    'patient_recent_views_patient_id_purge_idx',
    'sale_items_beneficiary_person_id_purge_idx',
    'sale_refunds_session_id_purge_idx',
    'sale_requests_sale_id_purge_idx',
    'sale_requests_swap_entitlement_id_purge_idx',
    'service_message_opt_outs_message_id_purge_idx',
    'service_message_opt_outs_person_id_purge_idx',
    'stock_blocks_lot_id_purge_idx',
    'stock_blocks_receipt_id_purge_idx',
    'stock_blocks_request_id_purge_idx',
    'stock_inventory_counts_lot_id_purge_idx',
    'stock_movements_block_id_purge_idx',
    'stock_movements_lot_id_purge_idx',
    'stock_movements_receipt_item_lot_id_purge_idx',
    'stock_movements_request_id_purge_idx',
    'stock_receipt_item_lots_lot_id_purge_idx',
    'stock_receipt_refusals_receipt_id_purge_idx',
    'stock_requests_lot_id_purge_idx',
    'vaccine_applications_entitlement_id_purge_idx',
    'vaccine_applications_guardian_person_id_purge_idx',
    'vaccine_applications_lot_id_purge_idx',
    'outbound_message_events_sent_provider_key',
    'outbound_message_events_reply_provider_key'
  ]) AS n
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = n AND c.relnamespace = 'public'::regnamespace AND i.indisvalid AND i.indisready);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Índices ausentes ou inválidos: %', bad
      USING HINT = 'Recrie cada um como sl_owner (DROP INDEX CONCURRENTLY IF EXISTS do inválido e o CREATE INDEX '
        'CONCURRENTLY da migração dele), depois migrate resolve --rolled-back desta migração e novo deploy '
        '(infra/production/README.md, "Migração que falhou").';
  END IF;
END $$;
