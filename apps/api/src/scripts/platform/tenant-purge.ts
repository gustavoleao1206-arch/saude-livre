import { runInTenantTransaction, type TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { isContention, isTimeout, limitTransaction } from './db-limits.js';
import { PlatformRefusedError, recordPlatformEvent, requireOperator, tenantBySlug } from './platform-ops.js';
import { deliveryProof, type ExportReference, exportsState, PURGE_DAYS_AFTER_DELIVERY } from './tenant-close.js';
import { EXCLUDED_TABLES } from './tenant-export/export-catalog.js';
import {
  ALLOWED_AFTER_EXPORT,
  compareFingerprint,
  type ExportFingerprint,
  type FingerprintDiff,
  type StatementBound,
  UNCHECKED_TABLES,
} from './tenant-export/fingerprint.js';
import { undeliveredOptOuts } from './tenant-addendum.js';

export { PURGE_DAYS_AFTER_DELIVERY } from './tenant-close.js';

/**
 * Eliminação dos dados da rede encerrada (ADR-0034, decisão M15-6 A): 30 dias depois da confirmação do recebimento da
 * exportação final, com o lacre de pé. A linha da rede em `tenants` fica, com `purged_at`, e a auditoria da plataforma
 * também.
 *
 * **Sem DDL.** O papel dono apaga só pelas políticas `tenant_purge_*` (sem `app.tenant_id`: o `tenant_isolation` não
 * deixa nada), e os gatilhos de "só inclusão" deixam de disparar só na linha da rede em eliminação. As duas coisas
 * dependem de `tenant_purge_target()`: o comando da plataforma (papel dono, na sessão dele), com `app.purge_tenant_id`,
 * e a rede lacrada, suspensa e com a eliminação começada. Nada de LOCK TABLE, DISABLE TRIGGER, NO FORCE RLS ou índice
 * temporário: o DELETE pega só ROW EXCLUSIVE e mexe só nas linhas da rede. As outras redes continuam lendo e gravando.
 *
 * **Em etapas, sem volta depois de começar.** Primeiro a conferência completa, com a linha da rede travada, e o começo
 * (`purge_started_at`) gravado na mesma transação: daí em diante a rede não volta (o banco recusa a reativação). Depois,
 * uma transação curta por etapa (`PURGE_STEPS`, das tabelas de baixo para as de cima nas chaves estrangeiras), cada uma
 * com prazo, e um VACUUM da tabela depois dela: a conferência das chaves estrangeiras de uma tabela de cima procura as
 * linhas na tabela de baixo, e sem o VACUUM leria, para cada linha apagada, todas as linhas mortas da rede lá. Por fim,
 * uma varredura de tudo, a conferência de que não sobrou nada e o `purged_at`, numa transação. Se algo para no meio
 * (prazo, conexão), o mesmo comando continua de onde parou.
 */

/** Tabelas com `tenant_id` que não são dados da rede: a auditoria da plataforma fica (é dela, não da rede). */
const KEPT_TABLES: ReadonlySet<string> = new Set(['platform_events']);

/**
 * A ordem da eliminação: cada etapa é um comando; as tabelas de baixo (as que apontam) antes das de cima (as
 * apontadas), e os ciclos de chaves estrangeiras juntos, num só comando (a conferência fica para o fim dele). TODA
 * tabela com `tenant_id` (menos a auditoria da plataforma) está aqui, e o comando recusa começar se o banco tiver uma
 * tabela de rede fora da lista ou uma chave estrangeira contra a ordem: uma tabela nova precisa ser classificada aqui
 * (o teste da lista falha antes).
 */
export const PURGE_STEPS: readonly (readonly string[])[] = [
  // ADR-0058: a mudança aponta o bem; o bem, a conta a pagar, o equipamento, a unidade e quem gravou.
  ['fixed_asset_moves'],
  ['fixed_asset_undone_disposals'],
  ['fixed_assets'],
  // ADR-0056: a linha aponta o lançamento, a conta e o centro de custo; o lançamento, o fechamento; o vínculo, a conta, o
  // centro, a categoria e a conta do Financeiro; as conferências, o título e o descarte.
  ['accounting_lines'],
  ['accounting_entries'],
  ['accounting_closings'],
  ['accounting_mappings'],
  ['accounting_document_waivers'],
  ['accounting_loss_reviews'],
  ['accounting_cost_centers'],
  ['accounting_accounts'],
  ['accounting_settings'],
  // ADR-0059: o item aponta a conciliação, o lançamento do banco e o movimento; o lançamento, o extrato; o extrato e a
  // conciliação, a conta e quem gravou.
  ['bank_reconciliation_items'],
  ['bank_reconciliations'],
  ['bank_statement_lines'],
  ['bank_statement_imports'],
  ['application_screening_answers'],
  ['appointment_contacts'],
  ['appointment_reservations'],
  // ADR-0074: a transferência aponta o atendimento e as duas pessoas.
  ['appointment_service_transfers'],
  ['audit_events'],
  ['calendar_feeds'],
  ['card_fee_rules'],
  ['cash_reversal_requests'],
  ['company_contract_prices'],
  // ADR-0057: aponta o contrato e quem gravou.
  ['company_contract_withholdings'],
  // ADR-0067: o item aponta a tabela e o documento; a tabela, o aditivo; o documento, o aditivo e a importação; o
  // aditivo, a importação; todos, o contrato (que sai depois da venda e do item, que o apontam).
  ['company_contract_price_items'],
  ['company_contract_price_tables'],
  ['company_contract_documents'],
  ['company_contract_amendments'],
  ['company_contract_imports'],
  ['company_contract_terms'],
  ['company_contract_units'],
  ['crm_contacts'],
  ['external_doses'],
  // ADR-0068: a anotação aponta a reação; a reação e a previsão, a aplicação (e a previsão, também o direito).
  ['adverse_event_entries'],
  ['adverse_events'],
  ['dose_forecasts'],
  ['vaccination_schedule_approvals'],
  ['finance_balances'],
  ['finance_movements'],
  ['finance_unit_settings'],
  ['fiscal_certificates'],
  // ADR-0049: as linhas do retrato apontam o retrato e a venda; a nota aponta o retrato; o retrato aponta as regras do
  // IBS/CBS e o CNPJ.
  ['fiscal_document_snapshot_items'],
  ['fiscal_documents'],
  // ADR-0050: a busca de cada CNPJ só aponta o CNPJ e quem ligou.
  ['fiscal_distribution_syncs'],
  // ADR-0054 §14: o razão aponta o crédito e a decisão sobre a perda; o crédito aponta a nota; a decisão, a perda.
  ['fiscal_credit_entries'],
  ['fiscal_credits'],
  ['fiscal_credit_loss_reviews'],
  // ADR-0057: só apontam quem gravou. A apuração fechada sai depois das contas que ela gerou.
  ['fiscal_assessment_adjustments'],
  ['fiscal_assessment_references'],
  ['fiscal_assessment_entities'],
  // ADR-0054: os itens apontam a nota.
  ['nfe_document_items'],
  // ADR-0054: a pendência fiscal aponta a transferência.
  ['stock_transfer_fiscal_issues'],
  ['fiscal_document_snapshots'],
  ['fiscal_description_settings'],
  ['fiscal_dps_sequences'],
  // ADR-0049 etapa 2: só apontam o CNPJ e quem gravou.
  ['fiscal_ibpt_rates'],
  ['fiscal_ibpt_settings'],
  ['fiscal_settings'],
  ['fiscal_tax_classifications'],
  ['fiscal_tax_rates'],
  ['held_message_events'],
  ['idempotency_keys'],
  ['intercompany_closing_entries'],
  ['intercompany_closing_pairs'],
  ['intercompany_settings'],
  ['memberships'],
  ['mfa_recovery_codes'],
  ['mfa_totp'],
  ['notification_seen'],
  ['notification_settings'],
  ['outbound_message_events'],
  ['password_reset_tokens'],
  ['patient_guardians'],
  ['patient_legacy_refs'],
  ['patient_recent_views'],
  ['professional_registries'],
  ['purchase_approval_limits'],
  // ADR-0066: o acontecido e a versão apontam o envio; a credencial, a unidade.
  ['rnds_events'],
  ['rnds_versions'],
  ['rnds_outbox'],
  ['rnds_unit_settings'],
  ['role_permissions'],
  ['sale_discount_limits'],
  // ADR-0055: a receita aponta a venda, o item, o direito, a aplicação e as unidades.
  ['sale_revenue_entries'],
  ['sale_prices'],
  ['service_message_opt_outs'],
  ['sessions'],
  ['stock_balances'],
  // ADR-0053: a posição aponta o CNPJ e a apresentação; o ajuste, também a unidade e o lote.
  ['stock_cost_positions', 'stock_cost_adjustments'],
  // ADR-0054 §11: o movimento do insumo aponta a linha da nota; o código do fornecedor e a linha, o recebimento.
  // §12: o movimento aponta também a linha da transferência, que aponta o insumo e a transferência.
  ['consumable_movements'],
  ['stock_transfer_consumables'],
  ['consumable_balances', 'consumable_cost_positions', 'consumable_supplier_codes', 'consumable_receipt_items'],
  ['consumables'],
  ['stock_inventory_counts'],
  ['stock_minimums'],
  ['stock_receipt_refusals'],
  // ADR-0045 etapa 2: aponta o fornecedor, a apresentação e o último recebimento.
  ['stock_supplier_codes'],
  // ADR-0045 etapa 3: o preço aponta a proposta e o item; a proposta e o item apontam a cotação, o fornecedor e a
  // apresentação; a cotação sai depois dos pedidos que a apontam.
  ['purchase_quote_prices'],
  ['purchase_quote_items', 'purchase_quote_suppliers'],
  ['stock_margin_settings'],
  // ADR-0045 etapa 4: os arquivos, a avaliação, os itens afetados, as ocorrências, o lote no equipamento e o item do
  // descarte apontam o bloqueio, o movimento, o pedido, o item do agendamento, o lote e o equipamento; o descarte sai
  // depois dos itens.
  [
    'stock_attachments',
    'stock_block_appointment_items',
    'stock_block_evaluations',
    'stock_disposal_items',
    'cold_equipment_events',
    'stock_lot_locations',
  ],
  ['stock_disposals'],
  // ADR-0045 etapa 5: o relatório programado aponta a execução da rotina; a regra do alerta não aponta nada.
  ['stock_alert_rules', 'stock_scheduled_reports'],
  ['stock_routine_runs'],
  // (0.57.0) O razão e a contagem do cadastro pendente apontam o registro, o lote, o pedido e o inventário; o registro
  // aponta o pedido do saldo inicial (o pedido de completar guarda o registro sem chave estrangeira).
  ['stock_pending_movements', 'stock_inventory_pending_counts'],
  ['stock_pending_items'],
  ['stock_transfer_items'],
  ['stock_transfer_movements'],
  ['tenant_brands'],
  ['tenant_domains'],
  ['tenant_export_chunks'],
  ['trusted_devices'],
  ['unit_opening_hours'],
  ['unit_schedule_exceptions'],
  ['document_ai_reads'],
  ['usage_counters'],
  ['usage_subjects'],
  ['vaccine_package_items'],
  ['cash_expenses'],
  ['cash_incomes'],
  ['consent_events'],
  ['finance_openings'],
  ['finance_settlements'],
  ['finance_transfers'],
  ['intercompany_entries'],
  ['outbound_messages'],
  ['roles'],
  ['screening_questions'],
  ['tenant_exports'],
  ['unit_schedule_settings'],
  ['consent_terms'],
  ['finance_settlement_batches'],
  // ADR-0071: o boleto aponta a mudança, a parcela e o arquivo; a mudança aponta a conferência; todos apontam a conta.
  ['finance_boletos'],
  ['finance_title_operations'],
  ['finance_boleto_draft_files'],
  ['finance_boleto_drafts'],
  // ADR-0064: o arquivo aponta a conta.
  ['finance_title_attachments'],
  ['finance_titles', 'sale_payments', 'sale_refunds', 'sale_requests'],
  // ADR-0057: a conta a pagar aponta a linha da apuração, que aponta a apuração.
  ['fiscal_assessment_lines'],
  ['fiscal_assessments'],
  // ADR-0054 §13: a conta a pagar aponta a nota recebida; as notas apontam os CNPJs, a unidade e quem enviou.
  ['fiscal_distribution_documents'],
  ['nfe_documents'],
  ['stock_transfer_lines'],
  // ADR-0065: quem assina aponta o documento, que aponta o item e a unidade; a contratação aponta o item e as pessoas.
  ['package_term_signers'],
  ['package_term_documents'],
  ['package_contracts'],
  ['package_term_settings'],
  // M05: a origem da venda aponta a dose da agenda, que aponta o direito e a aplicação.
  // O direito aponta o item da venda. As quatro tabelas formam um único ciclo de chaves.
  ['appointment_items', 'vaccine_applications', 'dose_entitlements', 'sale_items'],
  ['appointments'],
  // ADR-0038: o frasco aberto é apontado pela aplicação e aponta o lançamento, o pedido e o inventário.
  ['stock_open_vials'],
  ['card_acquirers'],
  ['cash_sessions'],
  ['finance_recurring_payables'],
  ['intercompany_closings'],
  ['screening_questionnaires'],
  ['stock_movements'],
  ['stock_transfers'],
  ['finance_accounts'],
  ['finance_categories'],
  ['stock_blocks'],
  // ADR-0045 etapa 4: a quarentena aponta a leitura que a motivou.
  ['temperature_readings'],
  ['stock_inventories'],
  ['stock_receipt_item_lots'],
  ['package_terms'],
  ['sale_services'],
  ['sales'],
  ['stock_recalls'],
  ['stock_receipt_items'],
  ['vaccine_package_versions'],
  ['company_contracts'],
  ['patients'],
  ['purchase_order_items'],
  ['stock_receipts', 'stock_requests'],
  // ADR-0061: a conferência da nota em andamento.
  ['stock_receipt_drafts'],
  ['vaccine_packages'],
  ['vaccine_aliases'],
  ['vaccine_product_images'],
  ['vaccine_product_leaflets'],
  ['vaccine_clinical_sheets'],
  ['client_companies'],
  ['cold_equipments'],
  ['purchase_orders'],
  ['purchase_quotes'],
  ['stock_lots'],
  ['suppliers'],
  ['units'],
  ['vaccine_products'],
  ['legal_entities'],
  ['vaccines'],
  ['users'],
];

/**
 * As tabelas de catálogo e configuração: poucas linhas por rede, que não crescem com o uso. A conferência das chaves
 * estrangeiras que apontam para elas pode ler a tabela de baixo para cada linha apagada (são poucas). Toda chave que
 * aponta para OUTRA tabela da rede precisa de índice na coluna (a migração do ADR-0034 criou os que faltavam): sem ele,
 * a eliminação de uma rede com dezenas de milhares de pessoas levaria horas. O teste da lista confere.
 */
export const SMALL_PARENT_TABLES: ReadonlySet<string> = new Set([
  'card_acquirers',
  'client_companies',
  'cold_equipments',
  'company_contracts',
  'consent_terms',
  'consumables',
  'finance_accounts',
  'finance_categories',
  'finance_openings',
  'finance_recurring_payables',
  'fiscal_certificates',
  'fiscal_settings',
  'intercompany_closings',
  'legal_entities',
  'package_terms',
  'roles',
  'sale_services',
  'screening_questionnaires',
  'screening_questions',
  'stock_inventories',
  'suppliers',
  'tenant_exports',
  'units',
  'users',
  'vaccine_package_versions',
  'vaccine_packages',
  'vaccine_products',
  'vaccines',
]);

/**
 * Depois do lacre, a rede não gera ação nenhuma: o login não acha as contas dela (nada grava, nem a senha conferida de
 * uma conta com o mesmo e-mail em outra rede). As ações do acesso de quem baixou (`ALLOWED_AFTER_EXPORT`) só passam até
 * `CLOSE_GRACE_MINUTES` depois do lacre: um pedido que já tinha passado pela porta antes da marca de "lacrando" pode
 * terminar logo depois dele.
 */
export const CLOSE_GRACE_MINUTES = 10;

/**
 * Tabelas que podem mudar de tamanho depois do lacre sem dado novo da rede: as que não saem no arquivo (sessões, tokens,
 * limpezas técnicas), a auditoria (conferida ação por ação) e o que o webhook guarda.
 */
const ROWS_UNCHECKED: ReadonlySet<string> = new Set([
  ...Object.keys(EXCLUDED_TABLES),
  ...Object.keys(UNCHECKED_TABLES),
  'audit_events',
]);

/** VACUUM depois da etapa só quando ela apagou pelo menos isto (abaixo, a conferência das chaves é barata). */
const VACUUM_MIN_ROWS = 1_000;
/** Linhas apagadas por transação nas etapas de uma tabela só (fora dos ciclos): cada lote tem o prazo dele. */
const BATCH_ROWS = 20_000;
/**
 * Os ciclos de chaves estrangeiras saem num só comando, sem lotes. O que limita o comando é a memória da fila de
 * gatilhos: cada linha apagada de uma tabela apontada põe na fila, até o fim do comando, um evento da conferência de cada
 * chave estrangeira que aponta para ela (um ponteiro de linha e as marcas, cerca de 16 bytes por evento, em memória do
 * processo do banco). Com mais de 10 milhões de eventos (cerca de 160 MB), a eliminação recusa começar, antes do ponto
 * sem volta (C10 da quarta revisão e E8 da quinta). A conferência mostra o número (`cycleTriggerEvents`); o ensaio
 * sintético não gera vendas (22 eventos), e o da cópia da maior rede real mede o de verdade.
 */
export const MAX_CYCLE_TRIGGER_EVENTS = 10_000_000;
const START_TIMEOUT_MS = 60 * 60 * 1000;
/** O tempo com a linha da rede travada no começo: só as conferências baratas, a recontagem e o registro. */
const START_LOCKED_TIMEOUT_MS = 5 * 60 * 1000;
const STEP_TIMEOUT_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

export type PurgeBlockerCode =
  | 'tenant_active'
  | 'not_closed'
  | 'no_delivered_export'
  | 'export_in_progress'
  | 'closing_export_mismatch'
  | 'too_early'
  | 'activity_after_close'
  | 'rows_changed_after_close'
  | 'changed_since_close'
  | 'opt_outs_not_delivered'
  | 'cycle_too_large'
  | 'structure';

export interface PurgeBlocker {
  readonly code: PurgeBlockerCode;
  readonly message: string;
}

export interface PurgeCheck {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
  readonly suspendedAt: Date | null;
  readonly closedAt: Date | null;
  /** A eliminação já começou: o comando com `--confirm` continua de onde parou. */
  readonly purgeStartedAt: Date | null;
  /** A exportação de referência: a última com o recebimento confirmado. */
  readonly export: ExportReference | null;
  /** A partir de quando a eliminação é permitida (30 dias depois da confirmação). */
  readonly eligibleAt: Date | null;
  /** Ações registradas depois do lacre que a rede suspensa não gera (não deveria haver nenhuma). */
  readonly activityAfterClose: readonly { action: string; count: number }[];
  /** Tabelas com outra quantidade de linhas da rede que no lacre (não deveria haver nenhuma). */
  readonly rowsChanged: readonly { table: string; sealed: number; now: number }[];
  /** O que o banco tem fora do que a eliminação conhece (tabela, ordem, política, gatilho, chave de fora). */
  readonly structure: readonly string[];
  /**
   * O que o webhook guardou depois da exportação final, por tipo (`read`, `reply:opt_out`…). Some na eliminação, menos
   * a oposição (SAIR), que antes vai à rede num adendo entregue e confirmado (`tenant-addendum`).
   */
  readonly held: Readonly<Record<string, number>>;
  /** As oposições guardadas (desde o começo do encerramento) que ainda não estão num adendo confirmado. */
  readonly optOutsPending: number;
  /**
   * A impressão da exportação lacrada conferida contra o banco (E1 da quinta revisão), só com o que ela gravou no dia.
   * Nulo quando a conferência não a refez (a retomada, ou faltou outra condição antes).
   */
  readonly changedSinceClose: Pick<FingerprintDiff, 'tables' | 'missing' | 'actions'> | null;
  /** Os eventos da fila de gatilhos do maior ciclo de chaves estrangeiras (0 quando a conferência não contou). */
  readonly cycleTriggerEvents: number;
  /** Linhas da rede em cada tabela (só as que têm alguma). Vazio quando a conferência não contou. */
  readonly tables: readonly { table: string; rows: number }[];
  readonly rows: number;
  /** Vazio: a eliminação pode seguir. */
  readonly blockers: readonly PurgeBlocker[];
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const quote = (name: string): string => {
  if (!IDENT.test(name)) throw new Error(`nome inesperado: ${name}`);
  return `"${name}"`;
};
const day = (at: Date): string => at.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

const alreadyPurged = (slug: string, at: Date): PlatformRefusedError =>
  new PlatformRefusedError(`A rede "${slug}" já teve os dados eliminados em ${day(at)}. Nada foi feito.`);

const refusal = (slug: string, what: string, blockers: readonly PurgeBlocker[], tail: string): PlatformRefusedError =>
  new PlatformRefusedError(
    `A rede "${slug}" não pode ${what}:\n- ${blockers.map((b) => b.message).join('\n- ')}\n${tail}`,
  );

/** A eliminação parou no meio de uma etapa: o que foi apagado fica apagado, e o mesmo comando continua. */
export class PurgeInterruptedError extends PlatformRefusedError {
  override readonly name = 'PurgeInterruptedError';
}

/** As tabelas da rede, pelo catálogo do banco. */
async function catalogTenantTables(tx: TenantTransactionClient): Promise<string[]> {
  const rows = await tx.$queryRaw<{ relname: string }[]>`
    SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
    ORDER BY c.relname`;
  return rows.map((r) => r.relname).filter((name) => !KEPT_TABLES.has(name));
}

const PURGE_TABLES: readonly string[] = PURGE_STEPS.flat();

/**
 * O que o banco tem e a eliminação não conhece, cada item uma frase. Vazio: a lista e a ordem batem com o banco, toda
 * tabela da rede tem as políticas da eliminação, todo gatilho que barra DELETE tem a exceção dela, e nenhuma tabela de
 * fora da rede (de qualquer schema) aponta para uma tabela da rede (a exclusão a alteraria sem ela estar no arquivo).
 */
export async function purgeStructureProblems(tx: TenantTransactionClient): Promise<string[]> {
  const problems: string[] = [];
  const catalog = await catalogTenantTables(tx);
  const known = new Set(PURGE_TABLES);
  const outside = catalog.filter((t) => !known.has(t));
  if (outside.length > 0) {
    problems.push(`Tabelas da rede fora da lista da eliminação (PURGE_STEPS): ${outside.join(', ')}.`);
  }
  const present = new Set(catalog);
  const gone = PURGE_TABLES.filter((t) => !present.has(t));
  if (gone.length > 0) problems.push(`Tabelas da lista da eliminação que o banco não tem: ${gone.join(', ')}.`);

  const step = new Map<string, number>();
  PURGE_STEPS.forEach((group, i) => group.forEach((t) => step.set(t, i)));
  const fks = await tx.$queryRaw<{ child: string; parent: string; child_ns: boolean; parent_ns: boolean }[]>`
    SELECT rel.relname AS child, ref.relname AS parent,
           rel.relnamespace = 'public'::regnamespace AS child_ns, ref.relnamespace = 'public'::regnamespace AS parent_ns
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_class ref ON ref.oid = con.confrelid
    WHERE con.contype = 'f'`;
  const order = new Set<string>();
  const foreign = new Set<string>();
  for (const fk of fks) {
    const parentIsTenant = fk.parent_ns && present.has(fk.parent);
    if (!parentIsTenant) continue;
    const childIsTenant = fk.child_ns && present.has(fk.child);
    if (!childIsTenant) {
      foreign.add(fk.child_ns ? fk.child : `${fk.child} (outro schema)`);
      continue;
    }
    if (fk.child === fk.parent) continue;
    const c = step.get(fk.child);
    const p = step.get(fk.parent);
    if (c !== undefined && p !== undefined && c > p) order.add(`${fk.child} antes de ${fk.parent}`);
  }
  if (order.size > 0) problems.push(`Ordem da eliminação contra as chaves estrangeiras: ${[...order].join('; ')}.`);
  if (foreign.size > 0) {
    problems.push(
      `Tabelas de fora da rede apontam para tabelas da rede (${[...foreign].join(', ')}): a eliminação as alteraria ` +
        'sem elas estarem no arquivo. Classifique-as antes (ADR-0034).',
    );
  }

  const policies = await tx.$queryRaw<{ table: string }[]>`
    SELECT c.relname AS "table" FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY(${catalog}::text[])
      AND (NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_purge_read')
        OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_purge_delete'))
    ORDER BY 1`;
  if (policies.length > 0) {
    problems.push(`Tabelas sem as políticas da eliminação: ${policies.map((p) => p.table).join(', ')}.`);
  }
  const triggers = await tx.$queryRaw<{ name: string }[]>`
    SELECT c.relname || '.' || t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY(${catalog}::text[])
      AND NOT t.tgisinternal AND t.tgenabled <> 'D' AND (t.tgtype & 8) <> 0
      AND pg_get_triggerdef(t.oid) NOT LIKE '%tenant_purge_target()%'
    ORDER BY 1`;
  if (triggers.length > 0) {
    problems.push(`Gatilhos que barram DELETE sem a exceção da eliminação: ${triggers.map((t) => t.name).join(', ')}.`);
  }
  // D1 da quinta revisão: um CREATE INDEX CONCURRENTLY que falhou deixa o índice inválido (o banco não o usa), e a
  // conferência das chaves estrangeiras voltaria a ler a tabela de baixo inteira para cada linha apagada.
  const invalid = await tx.$queryRaw<{ name: string }[]>`
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT i.indisvalid ORDER BY 1`;
  if (invalid.length > 0) {
    problems.push(
      `Índices inválidos (uma criação com CONCURRENTLY que falhou; infra/production/README.md): ` +
        `${invalid.map((i) => i.name).join(', ')}.`,
    );
  }
  return problems;
}

async function countRows(
  tx: TenantTransactionClient,
  tables: readonly string[],
  tenantId: string,
): Promise<{ table: string; rows: number }[]> {
  if (tables.length === 0) return [];
  const sql = tables
    .map((t) => `SELECT '${t}' AS t, count(*)::bigint AS n FROM ${quote(t)} WHERE tenant_id = $1::uuid`)
    .join(' UNION ALL ');
  const rows = await tx.$queryRawUnsafe<{ t: string; n: bigint }[]>(sql, tenantId);
  return rows.map((r) => ({ table: r.t, rows: Number(r.n) })).filter((r) => r.rows > 0);
}

interface TenantState {
  readonly status: string;
  readonly suspendedAt: Date | null;
  readonly closedAt: Date | null;
  readonly closingExportId: string | null;
  readonly purgeStartedAt: Date | null;
  readonly purgedAt: Date | null;
}

async function tenantState(tx: TenantTransactionClient, tenantId: string, lock: boolean): Promise<TenantState> {
  type Row = {
    status: string;
    suspended_at: Date | null;
    closed_at: Date | null;
    closing_export_id: string | null;
    purge_started_at: Date | null;
    purged_at: Date | null;
  };
  // NO KEY UPDATE: não barra as chaves estrangeiras que apontam para a rede. A espera é a do `lock_timeout` de quem
  // chama (5 s no começo da eliminação): o webhook segura a linha por instantes.
  const rows = lock
    ? await tx.$queryRaw<Row[]>`
        SELECT status, suspended_at, closed_at, closing_export_id, purge_started_at, purged_at FROM tenants
        WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`
    : await tx.$queryRaw<Row[]>`
        SELECT status, suspended_at, closed_at, closing_export_id, purge_started_at, purged_at FROM tenants
        WHERE id = ${tenantId}::uuid`;
  const row = rows[0]!;
  return {
    status: row.status,
    suspendedAt: row.suspended_at,
    closedAt: row.closed_at,
    closingExportId: row.closing_export_id,
    purgeStartedAt: row.purge_started_at,
    purgedAt: row.purged_at,
  };
}

const BLOCKER_TEXT = {
  tenant_active: 'A rede está ativa: o encerramento começa com tenant-close --start e termina com o lacre.',
  not_closed:
    'O encerramento não está lacrado: rode tenant-close (ele confere a exportação final entregue contra o banco e ' +
    'lacra).',
  no_delivered_export: 'Nenhuma exportação com o recebimento confirmado.',
  export_in_progress: 'Há uma exportação pedida ou pronta para baixar. Espere a entrega ou o vencimento.',
  closing_export_mismatch:
    'A exportação lacrada não é a última entregue: o lacre precisa ser refeito (reabra o encerramento com ' +
    'tenant-close --reopen e lacre de novo).',
  activity_after_close:
    'Há ações registradas depois do lacre que a rede suspensa não gera, e elas não estão no arquivo. Reabra o ' +
    'encerramento (tenant-close --reopen) e refaça a exportação final.',
  rows_changed_after_close:
    'Há tabelas com outra quantidade de linhas da rede que no lacre: algo gravou depois do arquivo. Reabra o ' +
    'encerramento (tenant-close --reopen) e refaça a exportação final.',
  opt_outs_not_delivered:
    'Há oposições (SAIR) guardadas desde o começo do encerramento que ainda não foram entregues à rede: gere o adendo ' +
    '(tenant-addendum), entregue e registre a confirmação antes de eliminar.',
  cycle_too_large:
    `Um ciclo de tabelas que sai num só comando poria mais de ${MAX_CYCLE_TRIGGER_EVENTS} eventos na fila de gatilhos ` +
    '(memória do banco). Ensaie numa cópia do banco e divida o ciclo antes.',
} as const;
const blocker = (code: keyof typeof BLOCKER_TEXT): PurgeBlocker => ({ code, message: BLOCKER_TEXT[code] });

/** As contagens gravadas no lacre (`tenant.closed`, na auditoria da plataforma, só números). */
async function sealedRows(
  tx: TenantTransactionClient,
  tenantId: string,
  exportId: string,
): Promise<Record<string, number> | null> {
  const [row] = await tx.$queryRaw<{ rows: Record<string, number> | null }[]>`
    SELECT details -> 'rows' AS rows FROM platform_events
    WHERE tenant_id = ${tenantId}::uuid AND action = 'tenant.closed' AND details ->> 'exportId' = ${exportId}
    ORDER BY occurred_at DESC LIMIT 1`;
  return row?.rows ?? null;
}

/** A impressão digital gravada numa exportação (só o papel dono a lê). */
async function storedFingerprint(
  tx: TenantTransactionClient,
  tenantId: string,
  exportId: string,
): Promise<ExportFingerprint | null> {
  const [row] = await tx.$queryRaw<{ fingerprint: ExportFingerprint | null }[]>`
    SELECT fingerprint FROM tenant_exports WHERE tenant_id = ${tenantId}::uuid AND id = ${exportId}::uuid`;
  return row?.fingerprint ?? null;
}

/**
 * Os eventos que o comando de cada ciclo poria na fila de gatilhos: cada linha da rede numa tabela do ciclo vezes as
 * chaves estrangeiras que apontam para aquela tabela. Devolve o maior dos ciclos.
 */
async function cycleTriggerEvents(
  tx: TenantTransactionClient,
  counted: readonly { table: string; rows: number }[],
): Promise<number> {
  const cycles = PURGE_STEPS.filter((g) => g.length > 1);
  const tables = cycles.flat();
  const refs = await tx.$queryRaw<{ table: string; n: bigint }[]>`
    SELECT ref.relname AS "table", count(*)::bigint AS n
    FROM pg_constraint con JOIN pg_class ref ON ref.oid = con.confrelid
    WHERE con.contype = 'f' AND ref.relnamespace = 'public'::regnamespace AND ref.relname = ANY(${tables}::text[])
    GROUP BY 1`;
  const fks = new Map(refs.map((r) => [r.table, Number(r.n)]));
  const rowsOf = (t: string) => counted.find((c) => c.table === t)?.rows ?? 0;
  return Math.max(0, ...cycles.map((g) => g.reduce((sum, t) => sum + rowsOf(t) * (fks.get(t) ?? 0), 0)));
}

/** Confere as condições da eliminação, dentro de uma transação da rede (papel dono, com `app.tenant_id`). */
async function evaluatePurge(
  tx: TenantTransactionClient,
  tenant: { id: string; slug: string; name: string },
  now: Date,
  /**
   * `compare`: refaz a conferência da impressão (cara: lê todas as linhas da rede), com o prazo de cada consulta.
   * `quick`: só o barato, para a conferência com a linha travada (sem as contagens por tabela).
   */
  options: { count: boolean; lock: boolean; compare?: StatementBound; quick?: boolean },
): Promise<PurgeCheck> {
  const state = await tenantState(tx, tenant.id, options.lock);
  if (state.purgedAt) throw alreadyPurged(tenant.slug, state.purgedAt);
  const exports = await exportsState(tx, tenant.id);
  const reference = exports.delivered;
  const structure = await purgeStructureProblems(tx);
  const blockers: PurgeBlocker[] = [];
  const eligibleAt: Date | null = reference
    ? new Date(reference.deliveredAt.getTime() + PURGE_DAYS_AFTER_DELIVERY * DAY_MS)
    : null;
  let activityAfterClose: { action: string; count: number }[] = [];
  const rowsChanged: { table: string; sealed: number; now: number }[] = [];
  let changedSinceClose: PurgeCheck['changedSinceClose'] = null;
  // A impressão da exportação lacrada: as listas do dia valem também para as ações aceitas depois do lacre.
  const sealedFingerprint = state.closingExportId
    ? await storedFingerprint(tx, tenant.id, state.closingExportId)
    : null;
  const allowedActions = [...(sealedFingerprint?.allowedActions ?? ALLOWED_AFTER_EXPORT)];
  const counted = options.count ? await countRows(tx, await catalogTenantTables(tx), tenant.id) : [];

  // Retomada: as condições valeram no começo, e o que já foi apagado mudaria as contagens. Só a estrutura importa.
  if (!state.purgeStartedAt) {
    if (state.status === 'active') blockers.push(blocker('tenant_active'));
    if (!state.closedAt) blockers.push(blocker('not_closed'));
    if (exports.open) blockers.push(blocker('export_in_progress'));
    if (!reference) {
      blockers.push(blocker('no_delivered_export'));
    } else {
      if (state.closedAt && reference.id !== state.closingExportId) blockers.push(blocker('closing_export_mismatch'));
      if (eligibleAt && now < eligibleAt) {
        blockers.push({
          code: 'too_early',
          message:
            `O prazo de ${PURGE_DAYS_AFTER_DELIVERY} dias depois da confirmação do recebimento (decisão M15-6) ` +
            `termina em ${day(eligibleAt)}.`,
        });
      }
    }
    if (state.closedAt) {
      // Com o lacre, a rede não gera ação nenhuma: qualquer uma, com ator ou sem (rotina, webhook, comando), é sinal de
      // que algo gravou depois do arquivo. Só o acesso de quem baixou passa, até a folga depois do lacre. "Depois" pela
      // hora do registro ou pela hora da gravação (o id é uuidv7, gerado pelo banco): uma linha gravada com a hora de
      // antes também aparece.
      const grace = new Date(state.closedAt.getTime() + CLOSE_GRACE_MINUTES * MINUTE_MS);
      const rows = await tx.$queryRaw<{ action: string; n: bigint }[]>`
        SELECT action, count(*)::bigint AS n FROM audit_events
        WHERE tenant_id = ${tenant.id}::uuid
          AND (occurred_at >= ${state.closedAt} OR uuid_extract_timestamp(id) >= ${state.closedAt})
          AND NOT (action = ANY(${allowedActions}::text[])
                   AND occurred_at < ${grace} AND uuid_extract_timestamp(id) < ${grace})
        GROUP BY action ORDER BY action`;
      activityAfterClose = rows.map((r) => ({ action: r.action, count: Number(r.n) }));
      if (activityAfterClose.length > 0) blockers.push(blocker('activity_after_close'));

      // As gravações sem auditoria (a situação de uma mensagem, uma reserva) aparecem na contagem.
      const sealed =
        state.closingExportId && !options.quick ? await sealedRows(tx, tenant.id, state.closingExportId) : null;
      if (options.quick) {
        // A conferência com a linha travada: as contagens foram feitas na conferência pesada, sem trava.
      } else if (!sealed) {
        // O lacre grava as contagens na mesma transação: sem elas, não há com o que comparar.
        blockers.push({
          code: 'rows_changed_after_close',
          message: 'O lacre não tem as contagens das tabelas (tenant.closed): refaça o encerramento.',
        });
      } else {
        const current = new Map(
          (options.count ? counted : await countRows(tx, await catalogTenantTables(tx), tenant.id)).map((t) => [
            t.table,
            t.rows,
          ]),
        );
        const tables = new Set([...Object.keys(sealed), ...current.keys()]);
        // As tabelas fora da conferência no dia, pela lista gravada na impressão (a de hoje pode ter mudado).
        const unchecked = sealedFingerprint?.skippedTables
          ? new Set([...sealedFingerprint.skippedTables, 'audit_events'])
          : ROWS_UNCHECKED;
        for (const table of [...tables].sort()) {
          if (unchecked.has(table)) continue;
          const before = sealed[table] ?? 0;
          const after = current.get(table) ?? 0;
          if (before !== after) rowsChanged.push({ table, sealed: before, now: after });
        }
        if (rowsChanged.length > 0) blockers.push(blocker('rows_changed_after_close'));
      }

      // E1 da quinta revisão: a impressão refeita só com o que ela gravou no dia (as colunas, as expressões, as tabelas
      // fora da conferência e as ações aceitas), na conferência sem --confirm e no começo, igual.
      if (options.compare && reference && reference.id === state.closingExportId) {
        if (!sealedFingerprint) {
          changedSinceClose = { tables: [], missing: [], actions: [] };
          blockers.push({ code: 'changed_since_close', message: 'A exportação lacrada não tem a impressão digital.' });
        } else {
          const diff = await compareFingerprint(tx, tenant.id, sealedFingerprint, options.compare, { mode: 'purge' });
          changedSinceClose = { tables: diff.tables, missing: diff.missing, actions: diff.actions };
          if (diff.tables.length > 0 || diff.actions.length > 0) {
            const what = [
              ...diff.tables.map((t) =>
                diff.missing.some((m) => m === t || m.startsWith(`${t}.`)) ? `${t} (estrutura)` : t,
              ),
              ...diff.actions.map((a) => a.action),
            ];
            blockers.push({
              code: 'changed_since_close',
              message:
                `A rede mudou depois do lacre (${what.join(', ')}): o banco não bate mais com a exportação entregue. ` +
                `Reabra o encerramento (tenant-close --slug ${tenant.slug} --reopen) e refaça a exportação final.`,
            });
          }
        }
      }
    }
  }
  if (structure.length > 0) {
    blockers.push({
      code: 'structure',
      message: `O banco tem o que a eliminação não conhece: ${structure.join(' ')}`,
    });
  }
  // B1 da quarta revisão: toda oposição (SAIR) guardada desde o começo do encerramento vai à rede num adendo, entregue e
  // confirmado, antes da eliminação. Os outros guardados aparecem por tipo e somem com a rede.
  const heldRows = await tx.$queryRaw<{ kind: string; n: bigint }[]>`
    SELECT CASE WHEN h.kind = 'reply' THEN 'reply:' || h.reply ELSE h.kind END AS kind, count(*)::bigint AS n
    FROM held_message_events h WHERE h.tenant_id = ${tenant.id}::uuid GROUP BY 1 ORDER BY 1`;
  const held = Object.fromEntries(heldRows.map((r) => [r.kind, Number(r.n)]));
  const optOutsPending = (await undeliveredOptOuts(tx, tenant.id)).length;
  if (!state.purgeStartedAt && optOutsPending > 0) blockers.push(blocker('opt_outs_not_delivered'));
  const cycleEvents = options.count ? await cycleTriggerEvents(tx, counted) : 0;
  if (!state.purgeStartedAt && cycleEvents > MAX_CYCLE_TRIGGER_EVENTS) blockers.push(blocker('cycle_too_large'));
  return {
    tenantId: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    suspendedAt: state.suspendedAt,
    closedAt: state.closedAt,
    purgeStartedAt: state.purgeStartedAt,
    export: reference
      ? {
          id: reference.id,
          fileName: reference.fileName,
          readyAt: reference.readyAt,
          deliveredAt: reference.deliveredAt,
        }
      : null,
    eligibleAt,
    activityAfterClose,
    rowsChanged,
    structure,
    held,
    optOutsPending,
    changedSinceClose,
    cycleTriggerEvents: cycleEvents,
    tables: counted,
    rows: counted.reduce((sum, t) => sum + t.rows, 0),
    blockers,
  };
}

/**
 * A conferência numa transação de prazo longo (E5 da quinta revisão): ela conta as linhas e, sem --confirm, refaz a
 * impressão. Cada consulta recebe o que falta do prazo; o prazo vencido e a disputa viram recusa com explicação.
 */
async function inCheckTransaction<T>(
  owner: PrismaClient,
  tenant: { id: string; slug: string },
  fn: (tx: TenantTransactionClient, bound: StatementBound) => Promise<T>,
): Promise<T> {
  try {
    return await runInTenantTransaction(
      owner,
      { tenantId: tenant.id },
      async (tx) => {
        const { bound } = await limitTransaction(tx, START_TIMEOUT_MS);
        return fn(tx, bound);
      },
      { timeout: START_TIMEOUT_MS, maxWait: 10_000 },
    );
  } catch (error) {
    if (error instanceof PlatformRefusedError) throw error;
    if (isTimeout(error)) {
      throw new PlatformRefusedError(
        `A conferência da eliminação de "${tenant.slug}" passou do prazo de 60 minutos. Nada foi apagado. Rode fora do ` +
          'horário de atendimento (o ensaio numa cópia do banco mede o tempo).',
      );
    }
    if (isContention(error)) {
      throw new PlatformRefusedError(
        `Outra operação estava mexendo na rede "${tenant.slug}" ao mesmo tempo. Rode de novo. Nada foi apagado.`,
      );
    }
    throw error;
  }
}

async function namedTenant(owner: PrismaClient, slug: string) {
  const tenant = await tenantBySlug(owner, slug);
  if (tenant.purged_at) throw alreadyPurged(slug, tenant.purged_at);
  return { id: tenant.id, slug, name: tenant.name, purgeStartedAt: tenant.purge_started_at };
}

/** `platform tenant-purge` sem `--confirm`: confere e mostra o que seria eliminado, sem apagar nada. */
export async function checkTenantPurge(
  owner: PrismaClient,
  input: { slug: string; operator: string },
  now: Date = new Date(),
): Promise<PurgeCheck> {
  const operator = requireOperator(input.operator);
  const tenant = await namedTenant(owner, input.slug);
  // A mesma conferência do começo, impressão incluída (E1 da quinta revisão), com o prazo longo (E5).
  const check = await inCheckTransaction(owner, tenant, (tx, bound) =>
    evaluatePurge(tx, tenant, now, { count: true, lock: false, compare: bound }),
  );
  await recordPlatformEvent(owner, operator, 'tenant.purge_checked', tenant.id, {
    slug: input.slug,
    eligible: check.blockers.length === 0,
    resuming: check.purgeStartedAt !== null,
    blockers: check.blockers.map((b) => b.code),
    held: check.held,
    exportId: check.export?.id ?? null,
    tables: check.tables.length,
    rows: check.rows,
  });
  return check;
}

export interface PurgeResult {
  readonly tenantId: string;
  readonly exportId: string | null;
  /** Tabelas com linhas apagadas e linhas apagadas por esta execução (na retomada, só o que faltava). */
  readonly tables: number;
  readonly rows: number;
  /** A eliminação tinha começado antes e esta execução continuou. */
  readonly resumed: boolean;
  /** Tabelas que receberam o VACUUM depois da etapa. */
  readonly vacuumed: number;
  readonly purgedAt: Date;
}

/** Só para os testes. */
export interface PurgeHooks {
  /** Roda depois da conferência sem travas, antes do começo. */
  readonly afterPreCheck?: () => Promise<void>;
  /** Roda dentro da transação do começo, depois da conferência com a linha travada e antes da recontagem final. */
  readonly beforeStartCommit?: () => Promise<void>;
  /** Roda depois de cada etapa gravada (uma falha aqui simula a interrupção no meio). */
  readonly afterStep?: (index: number, tables: readonly string[]) => Promise<void>;
  /** Roda dentro de cada lote, antes do DELETE (para simular o prazo vencido ou a conexão caída). */
  readonly inBatch?: (tx: TenantTransactionClient, tables: readonly string[]) => Promise<void>;
  /** O prazo de cada lote (o padrão é 60 minutos). */
  readonly stepTimeoutMs?: number;
  /** Linhas apagadas a partir das quais a etapa recebe o VACUUM (o padrão é 1.000). */
  readonly vacuumMinRows?: number;
  /** Linhas por lote nas etapas de uma tabela só (o padrão é 20 mil). */
  readonly batchRows?: number;
}

/**
 * `platform tenant-purge --confirm <rede>`: elimina os dados da rede (ver o comentário do módulo). Confere sem travar
 * (a recusa não para nada), começa com a linha da rede travada e as condições conferidas de novo, inclusive a impressão
 * digital da exportação lacrada contra o banco, e segue em etapas. Na rede com a eliminação já começada, continua de
 * onde parou.
 */
export async function purgeTenant(
  owner: PrismaClient,
  input: {
    slug: string;
    operator: string;
    confirm: string;
    /** Confere que as travas da plataforma continuam de pé (a conexão delas não caiu); lança se caíram (E7). */
    stillHeld?: () => Promise<void>;
  },
  now: Date = new Date(),
  hooks: PurgeHooks = {},
): Promise<PurgeResult> {
  const operator = requireOperator(input.operator);
  const tenant = await namedTenant(owner, input.slug);
  if (input.confirm.trim() !== input.slug) {
    throw new PlatformRefusedError(
      `Para eliminar, repita o identificador da rede em --confirm (${input.slug}). Nada foi apagado.`,
    );
  }
  const resumed = tenant.purgeStartedAt !== null;
  let exportId: string | null = null;
  if (!resumed) {
    // Sem a impressão: a conferência cara é feita uma vez, no começo, com a linha travada.
    const pre = await inCheckTransaction(owner, tenant, (tx) =>
      evaluatePurge(tx, tenant, now, { count: false, lock: false }),
    );
    if (pre.blockers.length > 0) throw refusal(input.slug, 'ser eliminada', pre.blockers, 'Nada foi apagado.');
    await hooks.afterPreCheck?.();
    await input.stillHeld?.();
    exportId = await startPurge(owner, tenant, operator, now, hooks);
  } else {
    const check = await inCheckTransaction(owner, tenant, (tx) =>
      evaluatePurge(tx, tenant, now, { count: false, lock: false }),
    );
    if (check.blockers.length > 0) {
      throw refusal(input.slug, 'continuar a eliminação', check.blockers, 'Nada mais foi apagado.');
    }
    exportId = check.export?.id ?? null;
  }

  const { selfRefs, uuidKeyed } = await runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => ({
    selfRefs: await selfReferences(tx),
    uuidKeyed: await uuidKeyedTables(tx),
  }));
  const minRows = hooks.vacuumMinRows ?? VACUUM_MIN_ROWS;
  let rows = 0;
  let tables = 0;
  let vacuumed = 0;
  // E7: as travas conferidas antes de cada lote (dentro de um lote, segundos, a perda não apaga nada errado: o banco
  // limita o DELETE à rede em eliminação; a trava só evita dois comandos juntos, e o lote seguinte para).
  const stillHeld = input.stillHeld ?? (() => Promise.resolve());
  for (const [index, group] of PURGE_STEPS.entries()) {
    await stillHeld();
    const deleted = await purgeStep(owner, tenant, group, selfRefs, uuidKeyed, hooks, stillHeld);
    for (const [table, n] of Object.entries(deleted)) {
      rows += n;
      if (n > 0) tables += 1;
      if (n >= minRows && (await vacuum(owner, table))) vacuumed += 1;
    }
    await hooks.afterStep?.(index, group);
  }
  await input.stillHeld?.();
  const swept = await finishPurge(owner, tenant, operator, now, { exportId, rows, tables, vacuumed, resumed });
  return {
    tenantId: tenant.id,
    exportId,
    tables: tables + swept.tables,
    rows: rows + swept.rows,
    resumed,
    vacuumed,
    purgedAt: now,
  };
}

/**
 * O começo, sem volta, em dois tempos (revisão final da sexta versão):
 * 1. a conferência pesada SEM trava (as contagens e a impressão digital da exportação lacrada refeita contra o banco,
 *    minutos numa rede grande): ninguém espera por ela, nem o webhook da rede;
 * 2. a linha da rede travada por pouco tempo (no máximo 5 s de espera): o barato conferido de novo (a fase, a exportação
 *    de referência, as ações depois do lacre, a estrutura), as oposições recontadas logo antes do ponto sem volta e
 *    `purge_started_at` gravado, só se o prazo já passou e a eliminação não tinha começado. Entre os dois tempos, a
 *    rede lacrada só recebe o guardado do webhook (as oposições são recontadas com a linha travada) e os comandos da
 *    plataforma, que a trava da rede e os UPDATE condicionados barram.
 */
async function startPurge(
  owner: PrismaClient,
  tenant: { id: string; slug: string; name: string },
  operator: string,
  now: Date,
  hooks: PurgeHooks,
): Promise<string> {
  // E6 da quinta revisão: outra execução começou depois da conferência sem trava desta (a retomada é outro caminho).
  const alreadyStarted = () =>
    new PlatformRefusedError(
      `A eliminação de "${tenant.slug}" já começou em outra execução. Rode o mesmo comando para continuar de onde ` +
        'parou. Nada mais foi feito.',
    );
  const heavy = await inCheckTransaction(owner, tenant, (tx, bound) =>
    evaluatePurge(tx, tenant, now, { count: true, lock: false, compare: bound }),
  );
  if (heavy.purgeStartedAt) throw alreadyStarted();
  if (heavy.blockers.length > 0) throw refusal(tenant.slug, 'ser eliminada', heavy.blockers, 'Nada foi apagado.');
  if (!heavy.export) throw refusal(tenant.slug, 'ser eliminada', [blocker('no_delivered_export')], 'Nada foi apagado.');
  const exportId = heavy.export.id;
  const deliveredAt = heavy.export.deliveredAt;
  try {
    return await runInTenantTransaction(
      owner,
      { tenantId: tenant.id },
      async (tx) => {
        const { bound } = await limitTransaction(tx, START_LOCKED_TIMEOUT_MS);
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '5s'`);
        const check = await evaluatePurge(tx, tenant, now, { count: false, lock: true, quick: true });
        if (check.purgeStartedAt) throw alreadyStarted();
        if (check.blockers.length > 0) {
          throw refusal(tenant.slug, 'ser eliminada', check.blockers, 'Nada foi apagado.');
        }
        if (check.export?.id !== exportId) {
          throw new PlatformRefusedError(
            `A exportação de referência de "${tenant.slug}" mudou durante a conferência. Rode de novo. Nada foi apagado.`,
          );
        }
        await hooks.beforeStartCommit?.();
        // E3 da quinta revisão: uma oposição que chegou durante a conferência (o webhook trava a linha da rede lacrada
        // antes de guardar e espera esta transação; a contagem logo antes do ponto sem volta fecha a janela).
        await bound();
        if ((await undeliveredOptOuts(tx, tenant.id)).length > 0) {
          throw refusal(tenant.slug, 'ser eliminada', [blocker('opt_outs_not_delivered')], 'Nada foi apagado.');
        }
        await bound();
        const updated = await tx.$executeRaw`
          UPDATE tenants SET purge_started_at = ${now}, updated_at = ${now}
          WHERE id = ${tenant.id}::uuid AND purge_started_at IS NULL AND closed_at IS NOT NULL
            AND purge_eligible_at <= ${now}`;
        if (updated !== 1) {
          throw new PlatformRefusedError(
            `A rede "${tenant.slug}" mudou ao mesmo tempo (ou ainda não chegou ao prazo). Nada foi apagado.`,
          );
        }
        const proof = await deliveryProof(tx, tenant.id, exportId);
        await tx.platformEvent.create({
          data: {
            operator,
            action: 'tenant.purge_started',
            tenantId: tenant.id,
            details: {
              slug: tenant.slug,
              exportId,
              deliveredAt: deliveredAt.toISOString(),
              ...proof,
              held: check.held,
              tables: heavy.tables.length,
              rows: heavy.rows,
            },
          },
        });
        return exportId;
      },
      { timeout: START_LOCKED_TIMEOUT_MS, maxWait: 10_000 },
    );
  } catch (error) {
    if (error instanceof PlatformRefusedError) throw error;
    if (isContention(error)) {
      throw new PlatformRefusedError(
        `Outra operação estava mexendo na rede "${tenant.slug}" ao mesmo tempo. Rode de novo. Nada foi apagado.`,
      );
    }
    if (isTimeout(error)) {
      throw new PlatformRefusedError('A conferência passou do prazo e foi desfeita. Nada foi apagado.');
    }
    throw error;
  }
}

/**
 * Uma transação de eliminação: só `app.purge_tenant_id` (sem `app.tenant_id`), com os prazos, conferindo no começo que
 * a rede continua em eliminação (`tenant_purge_target`).
 */
async function inPurgeTransaction<T>(
  owner: PrismaClient,
  tenantId: string,
  timeoutMs: number,
  fn: (tx: TenantTransactionClient, bound: () => Promise<void>) => Promise<T>,
): Promise<T> {
  return owner.$transaction(
    async (tx) => {
      const { bound } = await limitTransaction(tx, timeoutMs);
      await tx.$executeRaw`SELECT set_config('app.tenant_id', '', true), set_config('app.purge_tenant_id', ${tenantId}, true)`;
      const [target] = await tx.$queryRaw<{ id: string | null }[]>`SELECT tenant_purge_target()::text AS id`;
      if (target?.id !== tenantId) throw new Error('a rede deixou de estar em eliminação');
      return fn(tx, bound);
    },
    { timeout: timeoutMs, maxWait: 10_000 },
  );
}

/** As tabelas da rede com a coluna `id` uuid (os lotes vão em ordem dela, retomando de onde pararam). */
async function uuidKeyedTables(tx: TenantTransactionClient): Promise<Set<string>> {
  const rows = await tx.$queryRaw<{ table: string }[]>`
    SELECT c.relname AS "table" FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'id' AND NOT a.attisdropped
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.atttypid = 'uuid'::regtype`;
  return new Set(rows.map((r) => r.table));
}

/** As chaves estrangeiras de cada tabela da rede para ela mesma (as colunas de baixo e as de cima). */
type SelfRefs = ReadonlyMap<string, readonly { child: string[]; parent: string[] }[]>;

async function selfReferences(tx: TenantTransactionClient): Promise<SelfRefs> {
  const rows = await tx.$queryRaw<{ table: string; child: string[]; parent: string[] }[]>`
    SELECT c.relname AS "table",
           (SELECT array_agg(a.attname::text ORDER BY k.o) FROM unnest(con.conkey) WITH ORDINALITY k(n, o)
              JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n) AS child,
           (SELECT array_agg(a.attname::text ORDER BY k.o) FROM unnest(con.confkey) WITH ORDINALITY k(n, o)
              JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n) AS parent
    FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
    WHERE con.contype = 'f' AND con.conrelid = con.confrelid AND c.relnamespace = 'public'::regnamespace`;
  const out = new Map<string, { child: string[]; parent: string[] }[]>();
  for (const r of rows) out.set(r.table, [...(out.get(r.table) ?? []), { child: r.child, parent: r.parent }]);
  return out;
}

/**
 * Apaga as linhas da rede nas tabelas da etapa. Uma tabela só: em lotes, cada um na transação dele, até não sobrar
 * nada (as linhas que outras da mesma tabela apontam ficam para os lotes seguintes). Um ciclo: num só comando (as
 * chaves dentro dele são conferidas no fim do comando).
 */
async function purgeStep(
  owner: PrismaClient,
  tenant: { id: string; slug: string },
  group: readonly string[],
  selfRefs: SelfRefs,
  uuidKeyed: ReadonlySet<string>,
  hooks: PurgeHooks,
  stillHeld: () => Promise<void>,
): Promise<Record<string, number>> {
  const timeout = hooks.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  try {
    if (group.length > 1) {
      return await inPurgeTransaction(owner, tenant.id, timeout, async (tx, bound) => {
        await hooks.inBatch?.(tx, group);
        await bound();
        const ctes = group.map((t, i) => `d${i} AS (DELETE FROM ${quote(t)} WHERE tenant_id = $1::uuid RETURNING 1)`);
        const picks = group.map((_, i) => `(SELECT count(*) FROM d${i})::bigint AS c${i}`);
        const [deleted] = await tx.$queryRawUnsafe<Record<string, bigint>[]>(
          `WITH ${ctes.join(', ')} SELECT ${picks.join(', ')}`,
          tenant.id,
        );
        return Object.fromEntries(group.map((t, i) => [t, Number(deleted?.[`c${i}`] ?? 0)]));
      });
    }
    const table = group[0]!;
    const limit = hooks.batchRows ?? BATCH_ROWS;
    // Primeiro as linhas que nenhuma outra da mesma tabela aponta (o estorno antes do movimento estornado, a correção
    // antes da leitura corrigida); a chave de cima é conferida no fim de cada lote.
    const leaf = (selfRefs.get(table) ?? []).map(
      (fk) =>
        `NOT EXISTS (SELECT 1 FROM ${quote(table)} r WHERE (${fk.child.map((c) => `r.${quote(c)}`).join(', ')}) = ` +
        `(${fk.parent.map((c) => `x.${quote(c)}`).join(', ')}))`,
    );
    let total = 0;
    if (uuidKeyed.has(table)) {
      // E8 da quinta revisão: em ordem de (tenant_id, id), cada lote começando onde o anterior parou (sem reler as
      // linhas já vistas). Uma passada vai até o fim da rede; as linhas apontadas por outras da mesma tabela ficam para a
      // passada seguinte, e para quando uma passada não apaga nada.
      let after: string | null = null;
      let inPass = 0;
      for (;;) {
        const from: string | null = after;
        const where = ['x.tenant_id = $1::uuid', ...(from ? ['x.id > $2::uuid'] : []), ...leaf].join(' AND ');
        type Batch = { n: number; last: string | null };
        await stillHeld();
        const [batch]: Batch[] = await inPurgeTransaction(owner, tenant.id, timeout, async (tx, bound) => {
          await hooks.inBatch?.(tx, group);
          await bound();
          return tx.$queryRawUnsafe<Batch[]>(
            `WITH d AS (DELETE FROM ${quote(table)} WHERE ctid IN (SELECT x.ctid FROM ${quote(table)} x WHERE ${where} ` +
              `ORDER BY x.id LIMIT ${limit}) RETURNING id) ` +
              'SELECT count(*)::int AS n, (array_agg(id ORDER BY id DESC))[1]::text AS last FROM d',
            ...(from ? [tenant.id, from] : [tenant.id]),
          );
        });
        const n = batch?.n ?? 0;
        total += n;
        inPass += n;
        if (n === limit) {
          after = batch!.last;
          continue;
        }
        if (inPass === 0) break;
        after = null;
        inPass = 0;
      }
    } else {
      const where = ['x.tenant_id = $1::uuid', ...leaf].join(' AND ');
      for (;;) {
        await stillHeld();
        const n = await inPurgeTransaction(owner, tenant.id, timeout, async (tx, bound) => {
          await hooks.inBatch?.(tx, group);
          await bound();
          return tx.$executeRawUnsafe(
            `DELETE FROM ${quote(table)} WHERE ctid IN (SELECT x.ctid FROM ${quote(table)} x WHERE ${where} LIMIT ${limit})`,
            tenant.id,
          );
        });
        total += n;
        if (n === 0) break;
      }
    }
    // A rede inteira da tabela num comando, por segurança: o que os lotes não alcançaram (linhas que se apontam em
    // ciclo dentro da tabela; as chaves são conferidas no fim do comando). O normal é não sobrar nada.
    total += await inPurgeTransaction(owner, tenant.id, timeout, async (tx, bound) => {
      await bound();
      return tx.$executeRawUnsafe(`DELETE FROM ${quote(table)} WHERE tenant_id = $1::uuid`, tenant.id);
    });
    return { [table]: total };
  } catch (error) {
    const what = group.join(', ');
    const why = isTimeout(error) ? 'passou do prazo' : isContention(error) ? 'esbarrou em outra operação' : 'falhou';
    throw new PurgeInterruptedError(
      `A etapa da eliminação de "${tenant.slug}" em ${what} ${why} e foi desfeita (${(error as Error).message}). O que ` +
        'as etapas e os lotes anteriores apagaram continua apagado. A eliminação continua de onde parou: rode o mesmo ' +
        'comando de novo.',
    );
  }
}

/**
 * VACUUM da tabela depois da etapa (fora de transação; o banco não espera: `SKIP_LOCKED` pula a tabela em uso pela
 * limpeza automática). Tira dos índices as linhas apagadas: a conferência das chaves estrangeiras das tabelas de cima
 * deixa de lê-las. Sem ele, a eliminação só fica mais lenta.
 */
async function vacuum(owner: PrismaClient, table: string): Promise<boolean> {
  try {
    await owner.$executeRawUnsafe(`VACUUM (SKIP_LOCKED) ${quote(table)}`);
    return true;
  } catch {
    return false;
  }
}

/**
 * O fim: com a linha da rede travada (`FOR UPDATE`: uma gravação nova da rede, que aponta para ela, espera o fim e já
 * não acha nada), varre de novo todas as tabelas, confere que não sobrou nada e grava `purged_at` e `tenant.purged`,
 * só com números, numa transação.
 */
async function finishPurge(
  owner: PrismaClient,
  tenant: { id: string; slug: string },
  operator: string,
  now: Date,
  totals: { exportId: string | null; rows: number; tables: number; vacuumed: number; resumed: boolean },
): Promise<{ rows: number; tables: number }> {
  try {
    return await inPurgeTransaction(owner, tenant.id, STEP_TIMEOUT_MS, async (tx, bound) => {
      // A trava da linha precisa do contexto da rede (o tenant_isolation de `tenants`); depois, só a eliminação.
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, true)`;
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenant.id}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT set_config('app.tenant_id', '', true)`;
      let rows = 0;
      let tables = 0;
      for (const group of PURGE_STEPS) {
        await bound();
        const ctes = group.map((t, i) => `d${i} AS (DELETE FROM ${quote(t)} WHERE tenant_id = $1::uuid RETURNING 1)`);
        const picks = group.map((_, i) => `(SELECT count(*) FROM d${i})::bigint AS c${i}`);
        const [deleted] = await tx.$queryRawUnsafe<Record<string, bigint>[]>(
          `WITH ${ctes.join(', ')} SELECT ${picks.join(', ')}`,
          tenant.id,
        );
        for (const [i] of group.entries()) {
          const n = Number(deleted?.[`c${i}`] ?? 0);
          rows += n;
          if (n > 0) tables += 1;
        }
      }
      await bound();
      const left = await countRows(tx, await catalogTenantTables(tx), tenant.id);
      if (left.length > 0) throw new Error(`sobraram linhas da rede em: ${left.map((l) => l.table).join(', ')}`);
      // A linha da rede: com o app.tenant_id, como os outros comandos (o tenant_isolation de `tenants`).
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, true)`;
      await tx.$executeRaw`UPDATE tenants SET purged_at = ${now}, updated_at = ${now} WHERE id = ${tenant.id}::uuid`;
      await tx.platformEvent.create({
        data: {
          operator,
          action: 'tenant.purged',
          tenantId: tenant.id,
          details: {
            slug: tenant.slug,
            exportId: totals.exportId,
            tables: totals.tables + tables,
            rows: totals.rows + rows,
            vacuumed: totals.vacuumed,
            resumed: totals.resumed,
          },
        },
      });
      return { rows, tables };
    });
  } catch (error) {
    throw new PurgeInterruptedError(
      `O fim da eliminação de "${tenant.slug}" ${isTimeout(error) ? 'passou do prazo' : 'falhou'} e foi desfeito ` +
        `(${(error as Error).message}). O que as etapas apagaram continua apagado. Rode o mesmo comando de novo.`,
    );
  }
}
