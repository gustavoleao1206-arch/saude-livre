import { seedPermissionCatalog } from '../../src/core/access/permission-catalog.js';
import { createPrismaClient, databaseNameOf } from '../../src/core/prisma/create-prisma-client.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';

/** Todas as tabelas de tenant (RLS + FORCE). `permissions` é global e fica de fora. */
export const TENANT_TABLES = [
  'tenants',
  'legal_entities',
  'units',
  'users',
  'roles',
  'role_permissions',
  'memberships',
  'sessions',
  'trusted_devices',
  'mfa_totp',
  'mfa_recovery_codes',
  'audit_events',
  'idempotency_keys',
  // M02
  'patients',
  'patient_guardians',
  'consent_terms',
  'consent_events',
  'patient_recent_views',
  'usage_counters',
  'usage_subjects',
  // M03/M04
  'vaccines',
  'vaccine_products',
  // ADR-0060
  'vaccine_aliases',
  'vaccine_product_images',
  'vaccine_product_leaflets',
  'vaccine_clinical_sheets',
  'suppliers',
  'purchase_approval_limits',
  'purchase_orders',
  'purchase_order_items',
  'stock_lots',
  'stock_recalls',
  'stock_receipts',
  // ADR-0061: a conferência da nota em andamento.
  'stock_receipt_drafts',
  'stock_receipt_items',
  'stock_receipt_item_lots',
  'stock_receipt_refusals',
  // ADR-0045 etapa 2: código do produto no fornecedor.
  'stock_supplier_codes',
  // ADR-0045 etapa 3: cotações e parâmetros de rentabilidade.
  'purchase_quotes',
  'purchase_quote_items',
  'purchase_quote_suppliers',
  'purchase_quote_prices',
  'stock_margin_settings',
  // ADR-0045 etapa 4: gestão sanitária.
  'stock_block_evaluations',
  'stock_block_appointment_items',
  'cold_equipment_events',
  'stock_lot_locations',
  'stock_disposals',
  'stock_disposal_items',
  'stock_attachments',
  // ADR-0045 etapa 5: inteligência gerencial (o relatório aponta a execução).
  'stock_alert_rules',
  'stock_scheduled_reports',
  'stock_routine_runs',
  // (0.57.0) Cadastro pendente do saldo inicial (o registro aponta o pedido; o razão e a contagem apontam o registro).
  'stock_pending_items',
  'stock_pending_movements',
  'stock_inventory_pending_counts',
  'stock_requests',
  'stock_blocks',
  'stock_balances',
  // ADR-0053: o custo médio por CNPJ
  'stock_cost_positions',
  'stock_cost_adjustments',
  'stock_movements',
  // ADR-0054 §11: insumos
  'consumable_movements',
  'stock_transfer_consumables',
  'consumable_balances',
  'consumable_cost_positions',
  'consumable_supplier_codes',
  'consumable_receipt_items',
  'consumables',
  'stock_inventories',
  'stock_inventory_counts',
  // ADR-0038
  'stock_open_vials',
  'stock_minimums',
  'cold_equipments',
  'temperature_readings',
  // M05/M06 (Etapa 4a)
  'sale_services',
  'sale_prices',
  'sale_discount_limits',
  'sales',
  'sale_items',
  'dose_entitlements',
  'sale_requests',
  'sale_payments',
  'sale_refunds',
  'cash_sessions',
  'cash_expenses',
  // M06, revisão de 27/11 (0.16.0)
  'cash_incomes',
  'cash_reversal_requests',
  'finance_recurring_payables',
  'finance_accounts',
  'finance_balances',
  'finance_movements',
  // ADR-0059: o extrato do banco e a conciliação
  'bank_statement_imports',
  'bank_statement_lines',
  'bank_reconciliations',
  'bank_reconciliation_items',
  'finance_transfers',
  'finance_openings',
  'finance_unit_settings',
  'finance_categories',
  'card_acquirers',
  'card_fee_rules',
  'finance_title_attachments',
  // ADR-0071: os boletos vinculados à nota.
  'finance_boletos',
  'finance_title_operations',
  'finance_boleto_draft_files',
  'finance_boleto_drafts',
  'finance_titles',
  // M05 (Etapa 4b)
  'client_companies',
  'company_contracts',
  'company_contract_prices',
  // ADR-0067: condições, unidades, importação, aditivos, documentos e tabelas de preço.
  'company_contract_units',
  'company_contract_terms',
  'company_contract_imports',
  'company_contract_amendments',
  'company_contract_documents',
  'company_contract_price_tables',
  'company_contract_price_items',
  'finance_settlement_batches',
  'finance_settlements',
  // M08 (Etapa 5)
  'professional_registries',
  'screening_questionnaires',
  'screening_questions',
  'sale_revenue_entries',
  'vaccine_applications',
  'application_screening_answers',
  // ADR-0014
  'external_doses',
  // ADR-0068: as previsões, as regras aprovadas e as reações.
  'dose_forecasts',
  'vaccination_schedule_approvals',
  'adverse_events',
  'adverse_event_entries',
  // M13 (ADR-0015)
  'fiscal_settings',
  'fiscal_documents',
  // M13 (ADR-0020)
  'fiscal_certificates',
  // M13 (ADR-0049): descrição automática, numeração da DPS, IBS/CBS por vigência e o retrato da nota
  'fiscal_description_settings',
  'fiscal_dps_sequences',
  'fiscal_tax_rates',
  'fiscal_tax_classifications',
  'fiscal_ibpt_settings',
  'fiscal_ibpt_rates',
  'fiscal_document_snapshots',
  'fiscal_document_snapshot_items',
  // M13 (ADR-0050): a busca das notas no Ambiente Nacional
  'fiscal_distribution_syncs',
  'fiscal_distribution_documents',
  // M13 (ADR-0054): as notas de entrada em XML
  'nfe_documents',
  'nfe_document_items',
  // ADR-0054 §14: os créditos de CBS e IBS
  'fiscal_credits',
  'fiscal_credit_entries',
  'fiscal_credit_loss_reviews',
  'company_contract_withholdings',
  'fiscal_assessments',
  'fiscal_assessment_lines',
  'fiscal_assessment_entities',
  'fiscal_assessment_adjustments',
  'fiscal_assessment_references',
  // ADR-0056: o Contábil
  'accounting_settings',
  'accounting_accounts',
  'accounting_cost_centers',
  'accounting_mappings',
  'accounting_closings',
  'accounting_entries',
  'accounting_lines',
  'accounting_document_waivers',
  'accounting_loss_reviews',
  // ADR-0058: o imobilizado
  'fixed_assets',
  'fixed_asset_moves',
  'fixed_asset_undone_disposals',
  // M11 modo A (ADR-0017)
  'crm_contacts',
  // M09 Pacotes (ADR-0016)
  'vaccine_packages',
  'vaccine_package_versions',
  'vaccine_package_items',
  'package_terms',
  // ADR-0065: a contratação de cada pacote e o termo enviado.
  'package_contracts',
  'package_term_settings',
  'package_term_documents',
  'package_term_signers',
  // M09 C-27b (ADR-0013): o envio oficial à RNDS
  'rnds_outbox',
  // ADR-0066: o que aconteceu com cada envio, os documentos aceitos e a credencial da unidade
  'rnds_events',
  'rnds_versions',
  'rnds_unit_settings',
  // M07a (ADR-0018 e ADR-0019)
  'unit_schedule_settings',
  'unit_opening_hours',
  'unit_schedule_exceptions',
  'appointments',
  'appointment_items',
  'appointment_reservations',
  'appointment_contacts',
  // ADR-0074: quem assumiu o atendimento de outra pessoa.
  'appointment_service_transfers',
  'outbound_messages',
  'outbound_message_events',
  // ADR-0034: o que o webhook guarda para a rede em encerramento.
  'held_message_events',
  'service_message_opt_outs',
  // MIG-01 (ADR-0023): o código do paciente no sistema de origem (só inclusão).
  'patient_legacy_refs',
  // M07 (calendário externo): o link de assinatura .ics.
  'calendar_feeds',
  // M10a (ADR-0024): transferência entre unidades
  'stock_transfers',
  'stock_transfer_items',
  'stock_transfer_lines',
  'stock_transfer_fiscal_issues',
  'stock_transfer_movements',
  // M14 (ADR-0025): a central de avisos
  'notification_seen',
  'notification_settings',
  // M15 (ADR-0027): a exportação da rede
  'tenant_exports',
  'tenant_export_chunks',
  // M15d (ADR-0029): a marca e os endereços da rede
  'tenant_brands',
  'tenant_domains',
  // M10c (ADR-0030): o acerto entre CNPJs
  'intercompany_settings',
  'intercompany_entries',
  'intercompany_closings',
  'intercompany_closing_pairs',
  'intercompany_closing_entries',
  // ADR-0035: os links da redefinição de senha por e-mail
  'password_reset_tokens',
  // ADR-0037: a contagem das leituras por IA (o limite do mês e o custo)
  'document_ai_reads',
] as const;
export type TenantTable = (typeof TENANT_TABLES)[number];
/** Tabelas globais com estado gravado pela API (sem tenant e sem RLS). */
// M15c: a auditoria da plataforma (só INSERT pelo dono; o TRUNCATE dos testes passa, porque o gatilho é de linha).
export const GLOBAL_STATE_TABLES = ['login_attempts', 'platform_events'] as const;

function testUrl(name: 'DATABASE_URL' | 'DATABASE_MIGRATION_URL'): string {
  const url = process.env[name];
  if (!url) throw new Error(`${name} ausente no ambiente de testes`);
  // Trava de segurança: os testes apagam dados; só rodam contra um banco *_test.
  if (!databaseNameOf(url).endsWith('_test')) {
    throw new Error(`${name} não aponta para um banco de teste (defina ${name}_TEST no .env)`);
  }
  return url;
}

/** Papel da aplicação (sl_app): sujeito ao RLS, sem BYPASSRLS. */
export const createAppClient = (max = 4): PrismaClient => createPrismaClient(testUrl('DATABASE_URL'), { max });
/** Papel de migração (sl_owner): dono das tabelas, também sujeito ao RLS (FORCE). */
export const createOwnerClient = (max = 2): PrismaClient =>
  createPrismaClient(testUrl('DATABASE_MIGRATION_URL'), { max });

/**
 * Apaga todos os dados de tenant e os contadores globais de login (TRUNCATE ignora RLS e
 * gatilhos de linha) e garante o catálogo.
 */
export async function resetTenantData(owner: PrismaClient): Promise<void> {
  const [row] = await owner.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  if (!row?.db.endsWith('_test')) throw new Error('resetTenantData só roda em banco de teste');
  await owner.$executeRawUnsafe(`TRUNCATE ${[...TENANT_TABLES, ...GLOBAL_STATE_TABLES].join(', ')}`);
  await seedPermissionCatalog(owner);
}

/** Erro do banco como texto (código SQLSTATE + mensagem), para asserções. */
export async function dbError(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const meta = (error as { meta?: Record<string, unknown> }).meta;
    const message = error instanceof Error ? error.message : String(error);
    return `${message} ${meta ? JSON.stringify(meta) : ''}`;
  }
  throw new Error('Era esperado um erro do banco, mas a operação foi aceita');
}
