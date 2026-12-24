# Funções compartilhadas por scripts/e2e-seed.sh e scripts/db-reset-dev.sh (carregue com `.`).
# Nenhuma delas imprime a URL do banco (ela tem a senha do papel sl_owner).

# Carrega o .env da raiz quando DATABASE_MIGRATION_URL não veio do ambiente.
#   sl_load_env <raiz-do-repositório>
sl_load_env() {
  if [ -z "${DATABASE_MIGRATION_URL:-}" ] && [ -f "$1/.env" ]; then
    set -a
    # shellcheck disable=SC1091
    . "$1/.env"
    set +a
  fi
  if [ -z "${DATABASE_MIGRATION_URL:-}" ]; then
    echo "DATABASE_MIGRATION_URL ausente (configure o .env da raiz com 'pnpm setup')." >&2
    exit 1
  fi
}

# Parte da URL de conexão, sem a senha: name (banco), host ou port.
#   sl_db_url_part <url> <name|host|port>
sl_db_url_part() {
  node -e '
    const url = new URL(process.argv[1]);
    const part = process.argv[2];
    const value =
      part === "name" ? decodeURIComponent(url.pathname.slice(1))
      : part === "host" ? url.hostname.replace(/^\[|\]$/g, "")
      : url.port || "5432";
    console.log(value);
  ' "$1" "$2"
}

# APAGA todos os dados de tenant e os contadores de login do banco de DATABASE_MIGRATION_URL
# (TRUNCATE ignora RLS; papel dono das tabelas). O catálogo `permissions` e o histórico de
# migrações ficam. Mesmas tabelas de apps/api/test/support/db.ts; uma tabela nova fora da lista
# gera um aviso (inclua-a aqui e lá).
#   sl_wipe_tenant_data <raiz-do-repositório>
sl_wipe_tenant_data() {
  (cd "$1/apps/api" && node --input-type=module -e '
    import pg from "pg";
    const TABLES = ["tenants", "legal_entities", "units", "users", "roles", "role_permissions", "memberships",
      "sessions", "trusted_devices", "mfa_totp", "mfa_recovery_codes", "audit_events", "idempotency_keys",
      "patients", "patient_guardians", "consent_terms", "consent_events", "patient_recent_views",
      "usage_counters", "usage_subjects",
      "vaccines", "vaccine_products", "vaccine_aliases", "vaccine_product_images", "vaccine_product_leaflets",
      "vaccine_clinical_sheets", "suppliers", "purchase_approval_limits", "purchase_orders",
      "purchase_order_items", "stock_lots", "stock_recalls", "stock_receipts", "stock_receipt_drafts", "stock_receipt_items",
      "stock_receipt_item_lots", "stock_receipt_refusals", "stock_supplier_codes", "purchase_quotes", "purchase_quote_items",
      "purchase_quote_suppliers", "purchase_quote_prices", "stock_margin_settings", "stock_block_evaluations",
      "stock_block_appointment_items", "cold_equipment_events", "stock_lot_locations", "stock_disposals",
      "stock_disposal_items", "stock_attachments", "stock_alert_rules", "stock_routine_runs",
      "stock_scheduled_reports", "stock_pending_items", "stock_pending_movements", "stock_inventory_pending_counts",
      "stock_requests", "stock_blocks", "stock_balances", "stock_cost_positions", "stock_cost_adjustments",
      "stock_movements", "stock_inventories", "stock_inventory_counts", "stock_open_vials", "stock_minimums", "cold_equipments",
      "temperature_readings", "consumable_movements", "stock_transfer_consumables", "consumable_balances", "consumable_cost_positions",
      "consumable_supplier_codes", "consumable_receipt_items", "consumables",
      "sale_services", "sale_prices", "sale_discount_limits", "sales", "sale_items", "dose_entitlements",
      "sale_revenue_entries", "sale_requests", "sale_payments", "sale_refunds", "cash_sessions", "cash_expenses", "cash_incomes",
      "cash_reversal_requests", "finance_recurring_payables", "finance_accounts",
      "finance_balances", "finance_movements", "bank_statement_imports", "bank_statement_lines",
      "bank_reconciliations", "bank_reconciliation_items", "finance_transfers", "finance_openings", "finance_unit_settings",
      "finance_categories", "card_acquirers", "card_fee_rules", "finance_titles", "finance_title_attachments",
      "finance_boletos", "finance_title_operations", "finance_boleto_draft_files", "finance_boleto_drafts",
      "client_companies", "company_contracts", "company_contract_prices", "company_contract_units", "company_contract_terms",
      "company_contract_imports", "company_contract_amendments", "company_contract_documents",
      "company_contract_price_tables", "company_contract_price_items", "finance_settlement_batches",
      "finance_settlements",
      "professional_registries", "screening_questionnaires", "screening_questions", "vaccine_applications",
      "dose_forecasts", "vaccination_schedule_approvals", "adverse_events", "adverse_event_entries",
      "application_screening_answers", "external_doses", "fiscal_settings", "fiscal_documents", "fiscal_certificates",
      "fiscal_description_settings", "fiscal_dps_sequences", "fiscal_tax_rates", "fiscal_tax_classifications",
      "fiscal_document_snapshots", "fiscal_document_snapshot_items", "fiscal_distribution_syncs",
      "fiscal_distribution_documents", "nfe_documents", "nfe_document_items", "fiscal_credits",
      "fiscal_credit_entries", "fiscal_credit_loss_reviews", "fiscal_assessments", "fiscal_assessment_lines", "fiscal_assessment_entities",
      "fiscal_assessment_adjustments", "fiscal_assessment_references", "company_contract_withholdings", "fiscal_ibpt_settings", "fiscal_ibpt_rates", "crm_contacts",
      "accounting_settings", "accounting_accounts", "accounting_cost_centers", "accounting_mappings", "accounting_closings",
      "accounting_entries", "accounting_lines", "accounting_document_waivers", "accounting_loss_reviews",
      "fixed_assets", "fixed_asset_moves", "fixed_asset_undone_disposals",
      "vaccine_packages", "vaccine_package_versions", "vaccine_package_items", "package_terms", "package_contracts",
      "package_term_settings", "package_term_documents", "package_term_signers", "rnds_outbox",
      "rnds_events", "rnds_versions", "rnds_unit_settings",
      "unit_schedule_settings", "unit_opening_hours", "unit_schedule_exceptions", "appointments", "appointment_items",
      "appointment_reservations", "appointment_service_transfers", "appointment_contacts", "outbound_messages", "outbound_message_events",
      "service_message_opt_outs", "held_message_events", "patient_legacy_refs", "calendar_feeds",
      "stock_transfers", "stock_transfer_items", "stock_transfer_lines", "stock_transfer_movements",
      "stock_transfer_fiscal_issues",
      "intercompany_settings", "intercompany_entries", "intercompany_closings", "intercompany_closing_pairs",
      "intercompany_closing_entries",
      "notification_seen", "notification_settings",
      "tenant_exports", "tenant_export_chunks", "tenant_brands", "tenant_domains", "password_reset_tokens",
      "login_attempts", "platform_events", "document_ai_reads"];
    const KEPT = ["permissions", "_prisma_migrations"];
    const client = new pg.Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
    await client.connect();
    const { rows } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = current_schema()");
    const unknown = rows.map((r) => r.tablename).filter((t) => !TABLES.includes(t) && !KEPT.includes(t));
    if (unknown.length)
      console.error(`AVISO: tabela(s) fora da lista, não apagada(s): ${unknown.join(", ")} (scripts/lib/tenant-data.sh)`);
    await client.query(`TRUNCATE ${TABLES.join(", ")}`);
    await client.end();
  ')
}
