import { randomBytes, randomUUID } from 'node:crypto';
import { PERMISSION_CATALOG } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createAppClient,
  createOwnerClient,
  dbError,
  resetTenantData,
  TENANT_TABLES,
  type TenantTable,
} from '../support/db.js';
import { fakeInvoiceKey, postStock } from '../support/stock.js';
import { FAKE_PASSWORD_HASH } from '../support/fixtures.js';
import { createFullTenantFixture, type FullTenantFixture as TenantFixture } from '../support/full-tenant.js';
import { entryInsert, newIntercompanyClosing, newIntercompanyEntry } from '../support/intercompany.js';
import { cnpjFrom } from '../support/admin.js';
import { criarInsumo } from '../support/consumables.js';
import { perderInsumo } from '../support/fiscal-credits.js';
import { documentInsert, itemInsert } from '../support/nfe.js';

const withApplications = createFullTenantFixture;

/**
 * Suíte de isolamento entre tenants no BANCO (ADR-0004), conectada como sl_app.
 * Cada tabela de tenant é exercitada: leitura, inserção, atualização e exclusão cruzadas.
 */
describe('RLS: isolamento entre tenants (papel sl_app)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;
  let b: TenantFixture;

  const asTenant = <T>(fixture: TenantFixture, fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: fixture.tenantId, userId: fixture.userId }, fn);

  const tenantColumn = (table: TenantTable) => (table === 'tenants' ? 'id' : 'tenant_id');

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await withApplications(app, owner, 'a');
    b = await withApplications(app, owner, 'b');
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('conecta como sl_app, sem superusuário nem BYPASSRLS, e o RLS está ativo e forçado em toda tabela de tenant', async () => {
    const [role] = await app.$queryRaw<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ rolname: 'sl_app', rolsuper: false, rolbypassrls: false });

    const rows = await app.$queryRaw<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = ANY(${[...TENANT_TABLES]})`;
    expect(rows).toHaveLength(TENANT_TABLES.length);
    for (const row of rows) {
      expect(row, row.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    }
  });

  describe('sem app.tenant_id nada é visível', () => {
    it.each(TENANT_TABLES)('%s: SELECT fora de transação de tenant devolve 0 linhas', async (table) => {
      const [row] = await app.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`);
      expect(row?.n).toBe(0);
    });

    it('na mesma conexão, depois de uma transação de tenant terminar, nada continua visível (e sem erro)', async () => {
      const single = createAppClient(1);
      try {
        const inside = await runInTenantTransaction(single, { tenantId: a.tenantId }, async (tx) => {
          const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
          return row?.n;
        });
        expect(inside).toBe(2);
        const [setting] = await single.$queryRaw<{ v: string | null }[]>`
          SELECT current_setting('app.tenant_id', true) AS v`;
        expect(setting?.v ?? '').toBe('');
        for (const table of TENANT_TABLES) {
          const [row] = await single.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`);
          expect(row?.n, table).toBe(0);
        }
      } finally {
        await single.$disconnect();
      }
    });

    it('com app.tenant_id de um tenant inexistente nada é visível', async () => {
      const [ghost] = await app.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`;
      const counts = await runInTenantTransaction(app, { tenantId: ghost!.id }, async (tx) => {
        const out: Record<string, number> = {};
        for (const table of TENANT_TABLES) {
          const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`);
          out[table] = row?.n ?? -1;
        }
        return out;
      });
      expect(Object.values(counts).every((n) => n === 0)).toBe(true);
    });

    it('o catálogo global de permissões é legível sem tenant (e só legível)', async () => {
      const [row] = await app.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM permissions`;
      expect(row?.n).toBe(PERMISSION_CATALOG.length);
    });
  });

  describe('tenant A não lê dados do tenant B', () => {
    it.each(TENANT_TABLES)('%s', async (table) => {
      const column = tenantColumn(table);
      const result = await asTenant(a, async (tx) => {
        const [ofB] = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1::uuid`,
          b.tenantId,
        );
        const [all] = await tx.$queryRawUnsafe<{ n: number; others: number }[]>(
          `SELECT count(*)::int AS n, count(*) FILTER (WHERE ${column} <> $1::uuid)::int AS others FROM ${table}`,
          a.tenantId,
        );
        return { ofB: ofB?.n, all: all?.n, others: all?.others };
      });
      expect(result.ofB).toBe(0);
      expect(result.others).toBe(0);
      expect(result.all).toBeGreaterThan(0);
    });

    it('o mesmo vale pelo client do Prisma (findMany sem filtro devolve só o tenant do contexto)', async () => {
      const seen = await asTenant(b, async (tx) => ({
        units: await tx.unit.findMany({ select: { tenantId: true } }),
        users: await tx.user.findMany({ select: { tenantId: true } }),
        sessions: await tx.session.findMany({ select: { tenantId: true } }),
        byId: await tx.user.findUnique({ where: { id: a.userId } }),
      }));
      expect(seen.byId).toBeNull();
      for (const row of [...seen.units, ...seen.users, ...seen.sessions]) expect(row.tenantId).toBe(b.tenantId);
    });
  });

  describe('tenant A não altera nem apaga dados do tenant B', () => {
    // Livros-razão e tabelas sem exclusão: o privilégio já nega a operação (testado à parte).
    const M04_LEDGERS: TenantTable[] = [
      'stock_balances',
      // ADR-0053: o custo é escrito só pelas funções do banco
      'stock_cost_positions',
      'stock_cost_adjustments',
      'stock_movements',
      // ADR-0054 §11: o saldo, o custo e o razão dos insumos (só a função do banco grava) e a linha da nota
      'consumable_balances',
      'consumable_cost_positions',
      'consumable_movements',
      'consumable_receipt_items',
      'stock_receipt_items',
      'stock_receipt_item_lots',
      'stock_receipt_refusals',
      'temperature_readings',
      // só colunas do fechamento (privilégio por coluna)
      'stock_lots',
      'stock_recalls',
      'stock_receipts',
      'stock_requests',
      'stock_blocks',
      // (0.57.0) O cadastro pendente muda só pelo razão dele (gatilho do dono); o razão é só de inclusão; a contagem
      // muda só as colunas da contagem (privilégio por coluna).
      'stock_pending_items',
      'stock_pending_movements',
      'stock_inventory_pending_counts',
    ];
    // M05/M06: só inclusão, ou UPDATE só de colunas que não são o tenant (privilégio por coluna).
    const M05_NO_UPDATE: TenantTable[] = [
      'sale_prices',
      'card_fee_rules',
      'cash_expenses',
      'cash_incomes',
      'cash_reversal_requests',
      'finance_recurring_payables',
      'finance_balances',
      'finance_movements',
      // ADR-0059: o extrato é só de inclusão; a conciliação é só das funções do banco.
      'bank_statement_imports',
      'bank_statement_lines',
      'bank_reconciliations',
      'bank_reconciliation_items',
      'sales',
      'sale_items',
      'dose_entitlements',
      'sale_requests',
      'sale_payments',
      'sale_refunds',
      'finance_transfers',
      'finance_openings',
      'finance_titles',
      // Etapa 4b: a lista de preços do rascunho é substituída (sem UPDATE).
      'company_contract_prices',
      // ADR-0067: as unidades e os preços se trocam no rascunho; o aditivo, a tabela e o documento mudam só as colunas
      // da situação (privilégio por coluna).
      'company_contract_units',
      'company_contract_amendments',
      'company_contract_documents',
      'company_contract_price_tables',
      'company_contract_price_items',
      // Etapa 4b: a baixa é só de inclusão (a linha só ganha as colunas do estorno).
      'finance_settlement_batches',
      'finance_settlements',
      // M08 (ADR-0013): triagem e respostas só de inclusão; a aplicação só ganha as colunas do estorno.
      'screening_questionnaires',
      'screening_questions',
      'vaccine_applications',
      // ADR-0055: a receita da dose aplicada, gravada só pelo banco.
      'sale_revenue_entries',
      'application_screening_answers',
      // ADR-0014: a dose de outro local só ganha as colunas da anulação.
      'external_doses',
      // ADR-0068: as regras aprovadas e as reações são só de inclusão; a previsão só muda as colunas da validação e do
      // encerramento (privilégio por coluna).
      'dose_forecasts',
      'vaccination_schedule_approvals',
      'adverse_events',
      'adverse_event_entries',
      // M13 (ADR-0015): a nota só muda as colunas da situação (privilégio por coluna).
      'fiscal_documents',
      // M13 (ADR-0020): o certificado só muda as colunas do encerramento (privilégio por coluna).
      'fiscal_certificates',
      // M13 (ADR-0049): a descrição automática muda só os modelos e os campos; a sequência da DPS só o próximo número;
      // as regras do IBS/CBS só a revogação (privilégio por coluna); o retrato e as linhas dele são só de inclusão;
      // nada se apaga.
      'fiscal_description_settings',
      'fiscal_dps_sequences',
      'fiscal_tax_rates',
      'fiscal_tax_classifications',
      'fiscal_document_snapshots',
      'fiscal_document_snapshot_items',
      // M13 (ADR-0050): a busca do Ambiente Nacional muda só as colunas dela e o documento buscado só a situação
      // (privilégio por coluna); nada se apaga.
      'fiscal_distribution_syncs',
      'fiscal_distribution_documents',
      // M13 (ADR-0054): a nota de entrada e os itens são só de inclusão.
      'nfe_documents',
      'nfe_document_items',
      // M13 (ADR-0054 §14): o crédito nasce com a sugestão e só a função do banco muda a situação e o razão; a decisão sobre
      // a perda é só de inclusão.
      'fiscal_credits',
      'fiscal_credit_entries',
      'fiscal_credit_loss_reviews',
      // ADR-0056: o fechamento e os lançamentos são das funções do banco; a conferência da perda é só de inclusão.
      'accounting_closings',
      'accounting_entries',
      'accounting_lines',
      'accounting_loss_reviews',
      // ADR-0058: a ficha do bem muda só as colunas dela (privilégio por coluna), e a mudança de unidade é só de inclusão.
      'fixed_assets',
      'fixed_asset_moves',
      'fixed_asset_undone_disposals',
      // ADR-0057: a apuração fechada é da função do banco; a retenção do contrato e os valores da Receita são só de inclusão; o
      // ajuste só ganha a anulação (privilégio por coluna).
      'fiscal_assessments',
      'fiscal_assessment_lines',
      'fiscal_assessment_entities',
      'fiscal_assessment_adjustments',
      'fiscal_assessment_references',
      'company_contract_withholdings',
      // ADR-0049 etapa 2: a integração do IBPT muda a situação e o token; a tabela só ganha o encerramento do manual.
      'fiscal_ibpt_settings',
      'fiscal_ibpt_rates',
      // M11 (ADR-0017): o contato do CRM é só de inclusão.
      'crm_contacts',
      // M09 (ADR-0016): versões e itens do pacote são só de inclusão; o termo só muda a publicação (por coluna).
      'vaccine_package_versions',
      'vaccine_package_items',
      'package_terms',
      // ADR-0065: a contratação, os dados da unidade no termo, o termo enviado e quem assina mudam só as colunas deles
      // (privilégio por coluna e gatilho); nada se apaga pela API (a contratação sai junto com o item do rascunho).
      'package_contracts',
      'package_term_settings',
      'package_term_documents',
      'package_term_signers',
      // M09 C-27b: o envio à RNDS só muda as colunas da fila (privilégio por coluna).
      'rnds_outbox',
      // ADR-0066: o acontecido e a versão só recebem inclusão; da credencial, só as colunas dela mudam.
      'rnds_events',
      'rnds_versions',
      'rnds_unit_settings',
      // M07a (ADR-0018 e ADR-0019): nenhuma tabela da agenda deixa mudar o tenant (privilégio por coluna ou só
      // inclusão); a grade troca os horários e as exceções por exclusão e inclusão.
      'unit_schedule_settings',
      'unit_opening_hours',
      'unit_schedule_exceptions',
      'appointments',
      'appointment_items',
      'appointment_reservations',
      'appointment_contacts',
      'appointment_service_transfers',
      'outbound_messages',
      'outbound_message_events',
      'service_message_opt_outs',
      // ADR-0034: o que o webhook guarda para a rede em encerramento: só inclusão e exclusão (aplicado, sai).
      'held_message_events',
      // MIG-01 (ADR-0023): o código de origem é só de inclusão.
      'patient_legacy_refs',
      'calendar_feeds',
      // M10a (ADR-0024): a transferência e a linha só mudam colunas dos passos; itens e ligações são só de inclusão.
      'stock_transfers',
      'stock_transfer_items',
      'stock_transfer_lines',
      'stock_transfer_consumables',
      'stock_transfer_fiscal_issues',
      'stock_transfer_movements',
      // M14 (ADR-0025): o "visto" é só de inclusão; a rotina só muda as colunas dela.
      'notification_seen',
      'notification_settings',
      // M15 (ADR-0027): o pedido de exportação só muda as colunas dos passos; o arquivo, o sl_app só lê e apaga.
      'tenant_exports',
      'tenant_export_chunks',
      // M15d (ADR-0029): a marca só muda as colunas dela; os endereços, o sl_app só lê.
      'tenant_brands',
      'tenant_domains',
      // M10c (ADR-0030): o razão do acerto, o par e a ligação são só de inclusão; a configuração e o fechamento só
      // mudam as colunas deles (privilégio por coluna), sem exclusão.
      'intercompany_settings',
      'intercompany_entries',
      'intercompany_closings',
      'intercompany_closing_pairs',
      'intercompany_closing_entries',
      // ADR-0035: o link de redefinição só muda as colunas do fechamento (usado, invalidado), sem exclusão (a limpeza
      // é da função do dono).
      'password_reset_tokens',
      // ADR-0037: a contagem das leituras por IA é só de inclusão (o limite do mês e o custo).
      'document_ai_reads',
      // ADR-0038: o frasco aberto muda só as colunas do uso e do fechamento (privilégio por coluna) e não se apaga.
      'stock_open_vials',
      // ADR-0045 etapa 2: o código do fornecedor muda só o vínculo (privilégio por coluna); quem gere o catálogo apaga.
      'stock_supplier_codes',
      // ADR-0054 §11: o insumo e o código dele no fornecedor mudam só as colunas deles (privilégio por coluna).
      'consumables',
      'consumable_supplier_codes',
      // ADR-0045 etapa 3: a cotação, os itens, as propostas e os parâmetros de rentabilidade mudam só as colunas deles
      // (privilégio por coluna) e não se apagam; os preços da proposta são trocados (exclusão e inclusão).
      'purchase_quotes',
      'purchase_quote_items',
      'purchase_quote_suppliers',
      'purchase_quote_prices',
      'stock_margin_settings',
      // ADR-0045 etapa 4: a avaliação, os itens afetados, as ocorrências e os arquivos são só de inclusão; o lote no
      // equipamento, o descarte e o item do descarte mudam só as colunas deles (privilégio por coluna); nada se apaga.
      'stock_block_evaluations',
      'stock_block_appointment_items',
      'cold_equipment_events',
      'stock_lot_locations',
      'stock_disposals',
      'stock_disposal_items',
      'stock_attachments',
      // ADR-0064: o arquivo da conta é só de inclusão.
      'finance_title_attachments',
      // ADR-0071: a mudança das parcelas é só de inclusão; o boleto só deixa de valer, e na conferência muda só o
      // preenchimento (privilégio por coluna). O arquivo da conferência sai quando ela termina.
      'finance_title_operations',
      'finance_boletos',
      'finance_boleto_drafts',
      'finance_boleto_draft_files',
      // ADR-0045 etapa 5: a regra do alerta e a execução da rotina mudam só as colunas delas (privilégio por coluna; a
      // execução encerrada não muda, gatilho); o relatório programado é só de inclusão; nada se apaga.
      'stock_alert_rules',
      'stock_routine_runs',
      'stock_scheduled_reports',
      // ADR-0060: o nome alternativo não muda (sai e entra de novo).
      'vaccine_aliases',
      // ADR-0061: na conferência da nota muda só o preenchimento (privilégio por coluna).
      'stock_receipt_drafts',
    ];
    // M05/M06: só a alçada de desconto, os itens do rascunho e os preços do contrato em rascunho se apagam.
    const M05_NO_DELETE: TenantTable[] = [
      ...M05_NO_UPDATE.filter(
        (t) =>
          t !== 'sale_items' &&
          t !== 'company_contract_prices' &&
          t !== 'company_contract_units' &&
          t !== 'company_contract_price_tables' &&
          t !== 'company_contract_price_items' &&
          // ADR-0045 etapa 2: o vínculo do código do fornecedor se desfaz (DELETE auditado).
          t !== 'stock_supplier_codes' &&
          // ADR-0045 etapa 3: registrar a proposta de novo troca os preços dela.
          t !== 'purchase_quote_prices' &&
          // M07a: os horários e as exceções da grade se apagam (a grade é trocada inteira; a exceção é removida).
          t !== 'unit_opening_hours' &&
          t !== 'unit_schedule_exceptions' &&
          // ADR-0034: o guardado sai quando é aplicado.
          t !== 'held_message_events' &&
          // ADR-0060: trocar a lista de nomes tira os que saíram.
          t !== 'vaccine_aliases' &&
          // ADR-0071: o arquivo da conferência de boletos sai quando ela termina ou é descartada.
          t !== 'finance_boleto_draft_files' &&
          // ADR-0061: a conferência sai quando a nota entra ou é descartada.
          t !== 'stock_receipt_drafts',
      ),
      // ADR-0060: a ficha clínica não se apaga (descarta-se).
      'vaccine_clinical_sheets',
      // M13 (ADR-0015): a configuração fiscal não se apaga (desliga-se).
      'fiscal_settings',
      // ADR-0056: o início não se apaga; a conta e o centro de custo se desativam; a dispensa só se revoga.
      'accounting_settings',
      'accounting_accounts',
      'accounting_cost_centers',
      'accounting_document_waivers',
      'client_companies',
      'company_contracts',
      'company_contract_terms',
      'company_contract_imports',
      'sale_services',
      // M09 (ADR-0016): o pacote se desativa.
      'vaccine_packages',
      'cash_sessions',
      'finance_accounts',
      'finance_unit_settings',
      'finance_categories',
      'card_acquirers',
      'patient_legacy_refs',
      // M15 (ADR-0027): o pedido de exportação fica (o arquivo, os pedaços, se apaga na entrega).
      'tenant_exports',
      // M15d (ADR-0029): a marca troca de valores (não some); os endereços são da plataforma.
      'tenant_brands',
      'tenant_domains',
      'calendar_feeds',
    ];
    const NO_UPDATE = new Set<TenantTable>([
      // M15e (ADR-0031): a rede só muda as colunas das configurações de segurança (privilégio por coluna, testado à
      // parte); `UPDATE tenants SET id = id` já é recusado pelo privilégio.
      'tenants',
      'audit_events',
      'consent_events',
      'consent_terms',
      ...M04_LEDGERS,
      ...M05_NO_UPDATE,
    ]);
    const NO_DELETE = new Set<TenantTable>([
      'audit_events',
      'consent_events',
      'consent_terms',
      'patients',
      'patient_guardians',
      ...M04_LEDGERS,
      'vaccines',
      'vaccine_products',
      'suppliers',
      'purchase_orders',
      'stock_inventories',
      'stock_inventory_counts',
      'cold_equipments',
      ...M05_NO_DELETE,
    ]);
    const updatable = TENANT_TABLES.filter((t) => !NO_UPDATE.has(t));
    const deletable = TENANT_TABLES.filter((t) => !NO_DELETE.has(t));

    it.each(updatable)('%s: UPDATE de linhas do B atinge 0 linhas', async (table) => {
      const column = tenantColumn(table);
      const affected = await asTenant(a, (tx) =>
        tx.$executeRawUnsafe(`UPDATE ${table} SET ${column} = ${column} WHERE ${column} = $1::uuid`, b.tenantId),
      );
      expect(affected).toBe(0);
    });

    it.each(deletable)('%s: DELETE de linhas do B atinge 0 linhas', async (table) => {
      const column = tenantColumn(table);
      const affected = await asTenant(a, (tx) =>
        tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE ${column} = $1::uuid`, b.tenantId),
      );
      expect(affected).toBe(0);
    });

    it('as linhas do B continuam intactas', async () => {
      const total = await asTenant(b, async (tx) => {
        const out: Record<string, number> = {};
        for (const table of TENANT_TABLES) {
          const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`);
          out[table] = row?.n ?? 0;
        }
        return out;
      });
      expect(total).toMatchObject({
        tenants: 1,
        // o da rede de teste e o segundo CNPJ (M10c)
        legal_entities: 2,
        // a da rede de teste, o destino da transferência (M10a) e a unidade do segundo CNPJ (M10c)
        units: 3,
        users: 2,
        roles: 2,
        role_permissions: 2,
        memberships: 2,
        sessions: 1,
        trusted_devices: 1,
        mfa_totp: 1,
        mfa_recovery_codes: 1,
        audit_events: 1,
        idempotency_keys: 1,
        patients: 2,
        patient_guardians: 1,
        consent_terms: 1,
        consent_events: 1,
        patient_recent_views: 1,
        usage_counters: 1,
        usage_subjects: 1,
        vaccines: 1,
        vaccine_products: 1,
        vaccine_aliases: 1,
        vaccine_product_images: 1,
        vaccine_product_leaflets: 1,
        vaccine_clinical_sheets: 1,
        suppliers: 1,
        purchase_approval_limits: 1,
        purchase_orders: 1,
        purchase_order_items: 1,
        // o lote da rede de teste, o do M08 e o do M10a
        stock_lots: 3,
        stock_recalls: 1,
        stock_receipts: 1,
        stock_receipt_drafts: 1,
        stock_receipt_items: 1,
        stock_receipt_item_lots: 1,
        stock_receipt_refusals: 1,
        stock_supplier_codes: 1,
        // ADR-0045 etapa 3: a cotação com a proposta e a cotação vazia; os parâmetros de rentabilidade do CNPJ
        purchase_quotes: 2,
        purchase_quote_items: 1,
        purchase_quote_suppliers: 1,
        purchase_quote_prices: 1,
        stock_margin_settings: 1,
        // ADR-0045 etapa 4
        stock_block_evaluations: 1,
        stock_block_appointment_items: 1,
        cold_equipment_events: 1,
        stock_lot_locations: 1,
        stock_disposals: 1,
        stock_disposal_items: 1,
        stock_attachments: 1,
        // ADR-0045 etapa 5
        stock_alert_rules: 1,
        stock_routine_runs: 1,
        stock_scheduled_reports: 1,
        // (0.57.0) o cadastro pendente, o lançamento do saldo inicial dele e a contagem no inventário
        stock_pending_items: 1,
        stock_pending_movements: 1,
        stock_inventory_pending_counts: 1,
        stock_requests: 1,
        stock_blocks: 1,
        // mais o do lote do M10a na unidade do segundo CNPJ (M10c)
        stock_balances: 4,
        // ADR-0053: um por CNPJ (o segundo é o do M10c); o custo informado
        stock_cost_positions: 2,
        stock_cost_adjustments: 1,
        // entrada, saldo inicial e bloqueio; o saldo inicial e o consumo do lote do M08; o saldo inicial e a reserva
        // do M07a; o saldo inicial e a saída da transferência do M10a; a saída e a entrada da transferência do M10c;
        // a liberação da avaliação técnica (ADR-0045 etapa 4)
        stock_movements: 12,
        consumables: 1,
        consumable_receipt_items: 1,
        consumable_supplier_codes: 1,
        consumable_balances: 1,
        consumable_cost_positions: 1,
        // a entrada pela nota, a saída pela transferência e a perda que estornou o crédito
        consumable_movements: 3,
        stock_inventories: 1,
        stock_inventory_counts: 1,
        stock_minimums: 1,
        cold_equipments: 1,
        temperature_readings: 1,
        sale_services: 1,
        sale_prices: 1,
        sale_discount_limits: 1,
        // a venda do fixture e o orçamento do pacote (ADR-0065), com dois itens
        sales: 2,
        sale_items: 3,
        // a aplicada (M08) e a pendente de reserva
        dose_entitlements: 2,
        sale_requests: 1,
        sale_payments: 2,
        sale_refunds: 1,
        cash_sessions: 1,
        cash_expenses: 1,
        cash_incomes: 1,
        cash_reversal_requests: 1,
        finance_recurring_payables: 1,
        // banco, caixa, cofre e a conta de trânsito criada pela sangria
        finance_accounts: 4,
        // caixa, cofre, trânsito e o banco (da baixa)
        finance_balances: 4,
        // saldo inicial, pagamento, despesa, receita extra, os dois lados da sangria e a baixa
        finance_movements: 7,
        // ADR-0059: o lançamento do banco e o movimento da baixa, conciliados
        bank_statement_imports: 1,
        bank_statement_lines: 1,
        bank_reconciliations: 1,
        bank_reconciliation_items: 2,
        finance_transfers: 1,
        finance_openings: 1,
        finance_unit_settings: 1,
        // despesa e receita (0.16.0)
        finance_categories: 2,
        card_acquirers: 1,
        card_fee_rules: 1,
        // recebível do cartão (baixado em parte), o lançamento manual e a conta a pagar do boleto
        finance_titles: 5,
        finance_title_attachments: 1,
        // ADR-0071: a conferência aberta, o vínculo e o boleto trocado
        finance_boleto_drafts: 1,
        finance_boleto_draft_files: 1,
        finance_title_operations: 1,
        finance_boletos: 1,
        client_companies: 1,
        // o rascunho da base e o ativo, com aditivo (ADR-0067)
        company_contracts: 2,
        company_contract_prices: 1,
        company_contract_units: 1,
        company_contract_terms: 1,
        company_contract_imports: 1,
        company_contract_amendments: 1,
        company_contract_documents: 1,
        company_contract_price_tables: 2,
        company_contract_price_items: 1,
        finance_settlement_batches: 1,
        finance_settlements: 1,
        professional_registries: 1,
        screening_questionnaires: 1,
        screening_questions: 2,
        vaccine_applications: 1,
        sale_revenue_entries: 1,
        application_screening_answers: 1,
        external_doses: 1,
        dose_forecasts: 1,
        vaccination_schedule_approvals: 1,
        adverse_events: 1,
        adverse_event_entries: 1,
        fiscal_settings: 1,
        // a nota cancelada do M13 e a nota com o retrato (ADR-0049), também cancelada
        fiscal_documents: 2,
        fiscal_certificates: 1,
        fiscal_description_settings: 1,
        fiscal_dps_sequences: 1,
        fiscal_tax_rates: 1,
        fiscal_tax_classifications: 1,
        fiscal_document_snapshots: 1,
        fiscal_document_snapshot_items: 1,
        // a nota recebida e o evento dela (ADR-0050)
        fiscal_distribution_syncs: 1,
        fiscal_distribution_documents: 2,
        nfe_documents: 1,
        nfe_document_items: 1,
        fiscal_credits: 1,
        // a confirmação e o estorno pela perda
        fiscal_credit_entries: 2,
        fiscal_credit_loss_reviews: 1,
        accounting_settings: 1,
        accounting_cost_centers: 1,
        accounting_mappings: 1,
        accounting_closings: 1,
        accounting_entries: 1,
        accounting_lines: 2,
        accounting_document_waivers: 1,
        accounting_loss_reviews: 1,
        // ADR-0058
        fixed_assets: 1,
        fixed_asset_moves: 1,
        fixed_asset_undone_disposals: 1,
        // ADR-0057
        fiscal_assessments: 1,
        fiscal_assessment_lines: 2,
        fiscal_assessment_entities: 1,
        fiscal_assessment_adjustments: 1,
        fiscal_assessment_references: 1,
        company_contract_withholdings: 1,
        fiscal_ibpt_settings: 1,
        fiscal_ibpt_rates: 1,
        crm_contacts: 1,
        vaccine_packages: 1,
        vaccine_package_versions: 1,
        vaccine_package_items: 1,
        // Um rascunho e o publicado da contratação de pacote (ADR-0065).
        package_terms: 2,
        package_contracts: 1,
        package_term_settings: 1,
        package_term_documents: 1,
        package_term_signers: 1,
        rnds_outbox: 1,
        rnds_events: 1,
        rnds_versions: 1,
        rnds_unit_settings: 1,
        unit_schedule_settings: 1,
        unit_opening_hours: 1,
        unit_schedule_exceptions: 1,
        // o horário da agenda e o atendimento em andamento (ADR-0074)
        appointments: 2,
        appointment_items: 2,
        appointment_reservations: 1,
        appointment_contacts: 1,
        appointment_service_transfers: 1,
        outbound_messages: 1,
        outbound_message_events: 2,
        held_message_events: 1,
        service_message_opt_outs: 1,
        patient_legacy_refs: 1,
        calendar_feeds: 1,
        // a transferência em trânsito, o pedido e a transferência entre CNPJs (M10c)
        stock_transfers: 3,
        stock_transfer_items: 1,
        stock_transfer_lines: 2,
        stock_transfer_consumables: 1,
        stock_transfer_fiscal_issues: 1,
        // a saída do M10a; a saída e a entrada no destino do M10c
        stock_transfer_movements: 3,
        notification_seen: 1,
        notification_settings: 1,
        tenant_exports: 1,
        tenant_export_chunks: 1,
        tenant_brands: 1,
        tenant_domains: 1,
        intercompany_settings: 1,
        intercompany_entries: 1,
        intercompany_closings: 1,
        intercompany_closing_pairs: 1,
        intercompany_closing_entries: 1,
        password_reset_tokens: 1,
        document_ai_reads: 1,
        stock_open_vials: 1,
      });
    });

    it('mover uma linha do A para o B é recusado (WITH CHECK)', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) => tx.$executeRaw`UPDATE units SET tenant_id = ${b.tenantId}::uuid WHERE id = ${a.unitId}::uuid`,
        ),
      );
      expect(error).toMatch(/row-level security/);
    });
  });

  describe('tenant A não insere linhas no tenant B', () => {
    const hash = () => randomBytes(32);
    // Saldo, razão e custo: o sl_app não insere em nenhum tenant (só a stock_post, ADR-0010 e ADR-0053, e a
    // finance_post, ADR-0011).
    // M15 (ADR-0027): o arquivo da exportação também (só o comando da plataforma grava, com o papel de migração).
    // M15d (ADR-0029): os endereços da rede também (só o comando da plataforma grava).
    type LedgerTable =
      | 'stock_balances'
      | 'stock_cost_positions'
      | 'stock_cost_adjustments'
      | 'stock_movements'
      | 'consumable_balances'
      | 'consumable_cost_positions'
      | 'consumable_movements'
      | 'fiscal_credit_entries'
      | 'accounting_settings'
      | 'accounting_closings'
      | 'accounting_entries'
      | 'accounting_lines'
      | 'fiscal_assessments'
      | 'fiscal_assessment_lines'
      | 'fiscal_assessment_entities'
      | 'sale_revenue_entries'
      | 'finance_balances'
      | 'finance_movements'
      | 'bank_reconciliations'
      | 'bank_reconciliation_items'
      | 'tenant_export_chunks'
      | 'tenant_domains';
    const LEDGER_INSERTS: Record<LedgerTable, (t: TenantFixture) => [string, ...unknown[]]> = {
      stock_balances: (t) => [
        `INSERT INTO stock_balances (tenant_id, unit_id, lot_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.lotId,
      ],
      stock_cost_positions: (t) => [
        `INSERT INTO stock_cost_positions (tenant_id, legal_entity_id, product_id, doses, value)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 1)`,
        t.tenantId,
        t.legalEntityId,
        t.productId,
      ],
      stock_cost_adjustments: (t) => [
        `INSERT INTO stock_cost_adjustments (tenant_id, legal_entity_id, product_id, unit_id, lot_id, kind, doses,
           unit_cost, total_cost, cost_seq)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'opening', 1, 1, 1, 1)`,
        t.tenantId,
        t.legalEntityId,
        t.productId,
        t.unitId,
        t.lotId,
      ],
      consumable_balances: (t) => [
        `INSERT INTO consumable_balances (tenant_id, unit_id, consumable_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.consumableId,
      ],
      consumable_cost_positions: (t) => [
        `INSERT INTO consumable_cost_positions (tenant_id, legal_entity_id, consumable_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.legalEntityId,
        t.consumableId,
      ],
      consumable_movements: (t) => [
        `INSERT INTO consumable_movements (tenant_id, unit_id, legal_entity_id, consumable_id, kind, quantity, unit_cost,
           total_cost, cost_seq, recorded_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'consumption', -1, 1, 1, 99, $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.legalEntityId,
        t.consumableId,
        t.userId,
      ],
      fiscal_credit_entries: (t) => [
        `INSERT INTO fiscal_credit_entries (tenant_id, credit_id, kind, cbs_amount, recorded_by)
         VALUES ($1::uuid, $2::uuid, 'confirmation', 0.90, $3::uuid)`,
        t.tenantId,
        t.fiscalCreditId,
        t.userId,
      ],
      // ADR-0056: o início nasce com a accounting_seed; o fechamento e os lançamentos, com a accounting_close.
      accounting_settings: (t) => [
        `INSERT INTO accounting_settings (tenant_id, starts_on) VALUES ($1::uuid, '2026-12-01')`,
        t.tenantId,
      ],
      accounting_closings: (t) => [
        `INSERT INTO accounting_closings (tenant_id, month, closed_by, entries)
         VALUES ($1::uuid, '2030-01-01', $2::uuid, 0)`,
        t.tenantId,
        t.userId,
      ],
      accounting_entries: (t) => [
        `INSERT INTO accounting_entries (tenant_id, closing_id, legal_entity_id, number, kind, source_id, posted_on,
           description)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 9, 'title', $4::uuid, '2030-01-01', 'Intruso')`,
        t.tenantId,
        t.accountingClosingId,
        t.legalEntityId,
        t.financeTitleId,
      ],
      accounting_lines: (t) => [
        `INSERT INTO accounting_lines (tenant_id, entry_id, position, account_id, rule, amount, deductible)
         VALUES ($1::uuid, $2::uuid, 9, $3::uuid, 'expense', 1, true)`,
        t.tenantId,
        t.accountingEntryId,
        t.accountingAccountId,
      ],
      // ADR-0057: a apuração fechada nasce só com a fiscal_assessment_close.
      fiscal_assessments: (t) => [
        `INSERT INTO fiscal_assessments (tenant_id, company_root, month, head_legal_entity_id, closed_by)
         VALUES ($1::uuid, $2, '2030-01-01', $3::uuid, $4::uuid)`,
        t.tenantId,
        t.companyRoot,
        t.legalEntityId,
        t.userId,
      ],
      fiscal_assessment_lines: (t) => [
        `INSERT INTO fiscal_assessment_lines (tenant_id, assessment_id, tax, carried_in, debits, credits, adjustments, payable,
           carried_out, due_on)
         VALUES ($1::uuid, $2::uuid, 'cbs', 0, 0, 0, 0, 0, 0, '2030-02-28')`,
        t.tenantId,
        t.fiscalAssessmentId,
      ],
      fiscal_assessment_entities: (t) => [
        `INSERT INTO fiscal_assessment_entities (tenant_id, assessment_id, tax, legal_entity_id, debits, credits)
         VALUES ($1::uuid, $2::uuid, 'ibs', $3::uuid, 1, 0)`,
        t.tenantId,
        t.fiscalAssessmentId,
        t.legalEntityId,
      ],
      stock_movements: (t) => [
        `INSERT INTO stock_movements (tenant_id, unit_id, lot_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.lotId,
      ],
      sale_revenue_entries: (t) => [
        `INSERT INTO sale_revenue_entries (tenant_id, sale_id, sale_item_id, unit_id, legal_entity_id, kind, doses,
           amount, recognized_on, origin_on)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'service_sold', 0, 1, '2026-12-01', '2026-12-01')`,
        t.tenantId,
        t.saleId,
        t.saleItemId,
        t.unitId,
        t.legalEntityId,
      ],
      finance_balances: (t) => [
        `INSERT INTO finance_balances (tenant_id, account_id, non_negative) VALUES ($1::uuid, $2::uuid, false)`,
        t.tenantId,
        t.bankAccountId,
      ],
      finance_movements: (t) => [
        `INSERT INTO finance_movements (tenant_id, account_id, kind, amount, business_date)
         VALUES ($1::uuid, $2::uuid, 'transfer_in', 1, current_date)`,
        t.tenantId,
        t.bankAccountId,
      ],
      // ADR-0059: conciliar e desfazer são das funções do banco.
      bank_reconciliations: (t) => [
        `INSERT INTO bank_reconciliations (tenant_id, account_id, kind, created_by)
         VALUES ($1::uuid, $2::uuid, 'match', $3::uuid)`,
        t.tenantId,
        t.bankAccountId,
        t.userId,
      ],
      bank_reconciliation_items: (t) => [
        `INSERT INTO bank_reconciliation_items (tenant_id, reconciliation_id, line_id, amount, active)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, false)`,
        t.tenantId,
        t.bankReconciliationId,
        t.bankLineId,
      ],
      tenant_export_chunks: (t) => [
        `INSERT INTO tenant_export_chunks (tenant_id, export_id, seq, data) VALUES ($1::uuid, $2::uuid, 1, '\\x01')`,
        t.tenantId,
        t.exportId,
      ],
      tenant_domains: (t) => [
        `INSERT INTO tenant_domains (tenant_id, hostname) VALUES ($1::uuid, 'intrusa.exemplo.test')`,
        t.tenantId,
      ],
    };
    const LEDGER_POST_ONLY = new Set<TenantTable>(Object.keys(LEDGER_INSERTS) as LedgerTable[]);
    const inserts: Record<Exclude<TenantTable, LedgerTable>, (t: TenantFixture) => [string, ...unknown[]]> = {
      tenants: () => [`INSERT INTO tenants (id, name, slug) VALUES (uuidv7(), 'Rede intrusa', 'rede-intrusa')`],
      legal_entities: (t) => [
        `INSERT INTO legal_entities (tenant_id, cnpj, corporate_name) VALUES ($1::uuid, '11444777000161', 'Intrusa Ltda')`,
        t.tenantId,
      ],
      units: (t) => [
        `INSERT INTO units (tenant_id, legal_entity_id, name, code, city, uf, timezone)
         VALUES ($1::uuid, $2::uuid, 'Intrusa', 'INT-01', 'Recife', 'PE', 'America/Recife')`,
        t.tenantId,
        t.legalEntityId,
      ],
      users: (t) => [
        `INSERT INTO users (tenant_id, email, name, password_hash, temporary_password_expires_at)
         VALUES ($1::uuid, 'intruso@exemplo.test', 'Intruso', $2, now() + interval '1 hour')`,
        t.tenantId,
        FAKE_PASSWORD_HASH,
      ],
      roles: (t) => [
        `INSERT INTO roles (tenant_id, name, scope) VALUES ($1::uuid, 'Papel intruso', 'network')`,
        t.tenantId,
      ],
      role_permissions: (t) => [
        `INSERT INTO role_permissions (tenant_id, role_id, permission_code) VALUES ($1::uuid, $2::uuid, 'reports.read')`,
        t.tenantId,
        t.networkRoleId,
      ],
      memberships: (t) => [
        `INSERT INTO memberships (tenant_id, user_id, role_id, unit_id) VALUES ($1::uuid, $2::uuid, $3::uuid, NULL)`,
        t.tenantId,
        t.user2Id,
        t.networkRoleId,
      ],
      sessions: (t) => [
        `INSERT INTO sessions (tenant_id, user_id, token_hash, idle_expires_at, expires_at)
         VALUES ($1::uuid, $2::uuid, $3, now() + interval '30 minutes', now() + interval '12 hours')`,
        t.tenantId,
        t.userId,
        hash(),
      ],
      trusted_devices: (t) => [
        `INSERT INTO trusted_devices (tenant_id, user_id, token_hash, expires_at)
         VALUES ($1::uuid, $2::uuid, $3, now() + interval '1 day')`,
        t.tenantId,
        t.userId,
        hash(),
      ],
      mfa_totp: (t) => [
        `INSERT INTO mfa_totp (tenant_id, user_id, secret_ciphertext) VALUES ($1::uuid, $2::uuid, $3)`,
        t.tenantId,
        t.user2Id,
        randomBytes(48),
      ],
      mfa_recovery_codes: (t) => [
        `INSERT INTO mfa_recovery_codes (tenant_id, user_id, code_hash) VALUES ($1::uuid, $2::uuid, $3)`,
        t.tenantId,
        t.userId,
        hash(),
      ],
      audit_events: (t) => [
        `INSERT INTO audit_events (tenant_id, action, outcome) VALUES ($1::uuid, 'user.created', 'success')`,
        t.tenantId,
      ],
      idempotency_keys: (t) => [
        `INSERT INTO idempotency_keys (tenant_id, user_id, key, method, path, request_hash, expires_at)
         VALUES ($1::uuid, $2::uuid, 'idem-intrusa-0001', 'POST', '/api/v1/users', $3, now() + interval '1 day')`,
        t.tenantId,
        t.userId,
        hash(),
      ],
      patients: (t) => [
        `INSERT INTO patients (tenant_id, id, full_name, name_key, search_name, registered_unit_id)
         VALUES ($1::uuid, uuidv7(), 'Pessoa Intrusa', 'pessoa intrusa', 'pessoa intrusa', $2::uuid)`,
        t.tenantId,
        t.unitId,
      ],
      patient_guardians: (t) => [
        `INSERT INTO patient_guardians (tenant_id, patient_id, guardian_id, relationship, is_legal, is_financial)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'other', false, true)`,
        t.tenantId,
        t.guardianPatientId,
        t.patientId,
      ],
      consent_terms: (t) => [
        `INSERT INTO consent_terms (tenant_id, purpose, version, body)
         VALUES ($1::uuid, 'promotions', 99, 'Texto intruso de termo de teste')`,
        t.tenantId,
      ],
      consent_events: (t) => [
        `INSERT INTO consent_events (tenant_id, patient_id, purpose, channels, given_by, method)
         VALUES ($1::uuid, $2::uuid, 'promotions', '{}', 'self', 'digital')`,
        t.tenantId,
        t.patientId,
      ],
      patient_recent_views: (t) => [
        `INSERT INTO patient_recent_views (tenant_id, user_id, patient_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.user2Id,
        t.patientId,
      ],
      usage_counters: (t) => [
        `INSERT INTO usage_counters (tenant_id, user_id, bucket, window_start, count)
         VALUES ($1::uuid, $2::uuid, 'patient_search', date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', 1)`,
        t.tenantId,
        t.user2Id,
      ],
      usage_subjects: (t) => [
        `INSERT INTO usage_subjects (tenant_id, user_id, bucket, subject_id) VALUES ($1::uuid, $2::uuid, 'patient_view', $3::uuid)`,
        t.tenantId,
        t.user2Id,
        t.patientId,
      ],
      // M03/M04. Onde a fixture já ocupa a chave única, um CTE cria o registro pai antes.
      vaccines: (t) => [
        `INSERT INTO vaccines (tenant_id, name, name_key, route) VALUES ($1::uuid, 'Vacina intrusa', 'vacina intrusa', 'oral')`,
        t.tenantId,
      ],
      vaccine_products: (t) => [
        `INSERT INTO vaccine_products (tenant_id, vaccine_id, manufacturer, trade_name, anvisa_registration, doses_per_vial, vials_per_pack)
         VALUES ($1::uuid, $2::uuid, 'Fabricante intruso', 'Produto intruso', '1234567890123', 1, 1)`,
        t.tenantId,
        t.vaccineId,
      ],
      suppliers: (t) => [
        `INSERT INTO suppliers (tenant_id, cnpj, corporate_name) VALUES ($1::uuid, '11222333000181', 'Intrusa Ltda')`,
        t.tenantId,
      ],
      purchase_approval_limits: (t) => [
        `INSERT INTO purchase_approval_limits (tenant_id, role_id, max_total) VALUES ($1::uuid, $2::uuid, 10)`,
        t.tenantId,
        t.unitRoleId,
      ],
      purchase_orders: (t) => [
        `INSERT INTO purchase_orders (tenant_id, number, unit_id, legal_entity_id, supplier_id, created_by)
         VALUES ($1::uuid, 2, $2::uuid, $3::uuid, $4::uuid, $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.legalEntityId,
        t.supplierId,
        t.userId,
      ],
      purchase_order_items: (t) => [
        `WITH p AS (
           INSERT INTO vaccine_products (tenant_id, vaccine_id, manufacturer, trade_name, anvisa_registration, doses_per_vial, vials_per_pack)
           VALUES ($1::uuid, $2::uuid, 'Fabricante intruso', 'Produto intruso', '1234567890123', 1, 1) RETURNING id)
         INSERT INTO purchase_order_items (tenant_id, order_id, product_id, packs, pack_price, doses_per_pack, doses, line_total)
         SELECT $1::uuid, $3::uuid, p.id, 1, 1, 1, 1, 1 FROM p`,
        t.tenantId,
        t.vaccineId,
        t.purchaseOrderId,
      ],
      stock_lots: (t) => [
        `INSERT INTO stock_lots (tenant_id, product_id, lot_number, expires_on) VALUES ($1::uuid, $2::uuid, 'INTRUSO1', '2099-01-31')`,
        t.tenantId,
        t.productId,
      ],
      stock_recalls: (t) => [
        `INSERT INTO stock_recalls (tenant_id, manufacturer, lot_number, reason) VALUES ($1::uuid, 'Fabricante X', 'INTRUSO1', 'Teste')`,
        t.tenantId,
      ],
      stock_receipts: (t) => [
        `INSERT INTO stock_receipts (tenant_id, unit_id, supplier_id, invoice_key, invoice_number, invoice_series, issued_on,
           issuer_cnpj, recipient_cnpj, invoice_total, arrival_temperature_c, arrival_out_of_range, received_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 2, 1, '2026-11-10', '11444777000161', '11222333000181', 0, 5, false, $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.supplierId,
        fakeInvoiceKey(2),
        t.userId,
      ],
      stock_receipt_drafts: (t) => [
        `INSERT INTO stock_receipt_drafts (tenant_id, unit_id, item_count, pending_count, from_xml, form, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, 0, 0, false, '{}', $3::uuid, $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.userId,
      ],
      stock_receipt_items: (t) => [
        `INSERT INTO stock_receipt_items (tenant_id, receipt_id, product_id, commercial_unit, quantity, doses_per_unit, doses,
           is_bonus, product_value, acquisition_cost, unit_cost_per_dose)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'dose', 1, 1, 1, true, 0, 0, 0)`,
        t.tenantId,
        t.receiptId,
        t.productId,
      ],
      stock_receipt_item_lots: (t) => [
        `WITH i AS (
           INSERT INTO stock_receipt_items (tenant_id, receipt_id, product_id, commercial_unit, quantity, doses_per_unit, doses,
             is_bonus, product_value, acquisition_cost, unit_cost_per_dose)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'dose', 1, 1, 1, true, 0, 0, 0) RETURNING id)
         INSERT INTO stock_receipt_item_lots (tenant_id, receipt_item_id, lot_id, doses) SELECT $1::uuid, i.id, $4::uuid, 1 FROM i`,
        t.tenantId,
        t.receiptId,
        t.productId,
        t.lotId,
      ],
      stock_receipt_refusals: (t) => [
        `INSERT INTO stock_receipt_refusals (tenant_id, receipt_id, product_id, commercial_unit, quantity, reason)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'vial', 1, 'other')`,
        t.tenantId,
        t.receiptId,
        t.productId,
      ],
      vaccine_aliases: (t) => [
        `INSERT INTO vaccine_aliases (tenant_id, vaccine_id, alias, alias_key, kind, created_by)
         VALUES ($1::uuid, $2::uuid, 'Intruso', 'intruso', 'popular', $3::uuid)`,
        t.tenantId,
        t.vaccineId,
        t.userId,
      ],
      vaccine_product_images: (t) => [
        `INSERT INTO vaccine_product_images (tenant_id, product_id, content_type, data, size_bytes, sha256, width, height,
           rights, updated_by)
         VALUES ($1::uuid, $2::uuid, 'image/png', '\\x01', 1, repeat('b', 64), 64, 64, 'own', $3::uuid)`,
        t.tenantId,
        t.productId,
        t.userId,
      ],
      vaccine_product_leaflets: (t) => [
        `INSERT INTO vaccine_product_leaflets (tenant_id, product_id, url, verified_by)
         VALUES ($1::uuid, $2::uuid, 'https://intruso.exemplo.test', $3::uuid)`,
        t.tenantId,
        t.productId,
        t.userId,
      ],
      // A ficha da apresentação (a da vacina, do fixture, já tem um rascunho aberto).
      vaccine_clinical_sheets: (t) => [
        `INSERT INTO vaccine_clinical_sheets (tenant_id, vaccine_id, product_id, revision, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, $4::uuid, $4::uuid)`,
        t.tenantId,
        t.vaccineId,
        t.productId,
        t.userId,
      ],
      consumables: (t) => [
        `INSERT INTO consumables (tenant_id, name, name_key, category, unit)
         VALUES ($1::uuid, 'Intruso', 'intruso', 'other', 'unit')`,
        t.tenantId,
      ],
      consumable_receipt_items: (t) => [
        `INSERT INTO consumable_receipt_items (tenant_id, receipt_id, consumable_id, quantity, units_per_package,
           accepted, product_value, acquisition_cost)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 1, 1, 1, 1)`,
        t.tenantId,
        t.receiptId,
        t.consumableId,
      ],
      consumable_supplier_codes: (t) => [
        `INSERT INTO consumable_supplier_codes (tenant_id, supplier_id, code, consumable_id, units_per_package,
           confirmed_by, last_receipt_id)
         VALUES ($1::uuid, $2::uuid, 'INTRUSO', $3::uuid, 1, $4::uuid, $5::uuid)`,
        t.tenantId,
        t.supplierId,
        t.consumableId,
        t.userId,
        t.receiptId,
      ],
      stock_supplier_codes: (t) => [
        `INSERT INTO stock_supplier_codes (tenant_id, supplier_id, code, product_id, commercial_unit, confirmed_by)
         VALUES ($1::uuid, $2::uuid, 'INTRUSO', $3::uuid, 'dose', $4::uuid)`,
        t.tenantId,
        t.supplierId,
        t.productId,
        t.userId,
      ],
      purchase_quotes: (t) => [
        `INSERT INTO purchase_quotes (tenant_id, number, unit_id, legal_entity_id, created_by)
         VALUES ($1::uuid, 3, $2::uuid, $3::uuid, $4::uuid)`,
        t.tenantId,
        t.unitId,
        t.legalEntityId,
        t.userId,
      ],
      purchase_quote_items: (t) => [
        `INSERT INTO purchase_quote_items (tenant_id, quote_id, position, product_id, packs, doses_per_pack)
         VALUES ($1::uuid, $2::uuid, 1, $3::uuid, 1, 1)`,
        t.tenantId,
        t.emptyQuoteId,
        t.productId,
      ],
      purchase_quote_suppliers: (t) => [
        `INSERT INTO purchase_quote_suppliers (tenant_id, quote_id, supplier_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.emptyQuoteId,
        t.supplierId,
      ],
      // O controle cria antes o item e a proposta na cotação vazia (desfeitos com o resto).
      purchase_quote_prices: (t) => [
        `INSERT INTO purchase_quote_prices (tenant_id, quote_id, supplier_id, item_id, pack_price)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 10)`,
        t.tenantId,
        t.emptyQuoteId,
        t.supplierId,
        t.quoteItemId,
      ],
      stock_margin_settings: (t) => [
        `INSERT INTO stock_margin_settings (tenant_id, legal_entity_id, tax_pct, updated_by)
         VALUES ($1::uuid, $2::uuid, 10, $3::uuid)`,
        t.tenantId,
        t.legalEntityId,
        t.userId,
      ],
      // ADR-0045 etapa 4.
      stock_block_evaluations: (t) => [
        `INSERT INTO stock_block_evaluations (tenant_id, block_id, unit_id, decision, doses, justification, evidence,
           movement_id, evaluated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'release', 1, 'Justificativa de teste', 'Laudo 1', $4::uuid, $5::uuid)`,
        t.tenantId,
        t.stockBlockId,
        t.unitId,
        t.consumeMovementId,
        t.userId,
      ],
      stock_block_appointment_items: (t) => [
        `INSERT INTO stock_block_appointment_items (tenant_id, block_id, item_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.stockBlockId,
        t.spareAppointmentItemId,
      ],
      cold_equipment_events: (t) => [
        `INSERT INTO cold_equipment_events (tenant_id, equipment_id, unit_id, kind, started_at, description, recorded_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'door_opening', now(), 'Teste', $4::uuid)`,
        t.tenantId,
        t.coldEquipmentId,
        t.unitId,
        t.userId,
      ],
      stock_lot_locations: (t) => [
        `INSERT INTO stock_lot_locations (tenant_id, unit_id, lot_id, equipment_id, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.applicationLotId,
        t.coldEquipmentId,
        t.userId,
      ],
      stock_disposals: (t) => [
        `INSERT INTO stock_disposals (tenant_id, unit_id, destination, disposed_on, created_by)
         VALUES ($1::uuid, $2::uuid, 'return_to_manufacturer', current_date, $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.userId,
      ],
      // O controle aponta uma perda nova (cada perda entra em um descarte ativo só).
      stock_disposal_items: (t) => [
        `INSERT INTO stock_disposal_items (tenant_id, disposal_id, movement_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.disposalId,
        t.consumeMovementId,
      ],
      stock_attachments: (t) => [
        `INSERT INTO stock_attachments (tenant_id, unit_id, owner_type, owner_id, file_name, content_type, size_bytes,
           sha256, data, created_by)
         VALUES ($1::uuid, $2::uuid, 'disposal', $3::uuid, 'teste.pdf', 'application/pdf', 4, repeat('0', 64),
           '\\x25504446', $4::uuid)`,
        t.tenantId,
        t.unitId,
        t.disposalId,
        t.userId,
      ],
      finance_title_attachments: (t) => [
        `INSERT INTO finance_title_attachments (tenant_id, title_id, unit_id, file_name, content_type, size_bytes, sha256,
           data, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'outro.pdf', 'application/pdf', 4, repeat('1', 64), '\\x25504446',
           $4::uuid)`,
        t.tenantId,
        t.financeTitleId,
        t.unitId,
        t.userId,
      ],
      // ADR-0071
      finance_boleto_drafts: (t) => [
        `INSERT INTO finance_boleto_drafts (tenant_id, unit_id, payload, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, '{}', $3::uuid, $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.userId,
      ],
      finance_boleto_draft_files: (t) => [
        `INSERT INTO finance_boleto_draft_files (tenant_id, draft_id, file_name, content_type, size_bytes, sha256, pages,
           pages_read, data, created_by)
         VALUES ($1::uuid, $2::uuid, 'outro.pdf', 'application/pdf', 4, repeat('1', 64), 1, 0, '\\x25504446', $3::uuid)`,
        t.tenantId,
        t.boletoDraftId,
        t.userId,
      ],
      finance_title_operations: (t) => [
        `INSERT INTO finance_title_operations (tenant_id, unit_id, title_id, kind, before, after, amount_before,
           amount_after, open_before, open_after, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'schedule', '[]', '[]', 40, 40, 40, 40, $4::uuid)`,
        t.tenantId,
        t.unitId,
        t.payableTitleId,
        t.userId,
      ],
      // O boleto do fixture já foi trocado: o novo entra na mesma conta.
      finance_boletos: (t) => [
        `INSERT INTO finance_boletos (tenant_id, unit_id, title_id, operation_id, open_amount, amount, principal, due_on,
           source, identification, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, false, 40, 40, current_date, 'manual', 'person', $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.payableTitleId,
        t.titleOperationId,
        t.userId,
      ],
      // ADR-0045 etapa 5: outro tipo de alerta, outro período e outro relatório (os do fixture já existem).
      stock_alert_rules: (t) => [
        `INSERT INTO stock_alert_rules (tenant_id, kind, enabled, updated_by) VALUES ($1::uuid, 'below_minimum', false, $2::uuid)`,
        t.tenantId,
        t.userId,
      ],
      stock_routine_runs: (t) => [
        `INSERT INTO stock_routine_runs (tenant_id, routine, period_key, period_from, period_to, attempt)
         VALUES ($1::uuid, 'daily_expiry', '2026-12-01', '2026-12-01', '2026-12-01', 1)`,
        t.tenantId,
      ],
      stock_scheduled_reports: (t) => [
        `INSERT INTO stock_scheduled_reports (tenant_id, kind, period_key, period_from, period_to, run_id, row_count,
           columns, rows)
         VALUES ($1::uuid, 'monthly_losses', '2026-11', '2026-11-01', '2026-11-30', $2::uuid, 0, '[]', '[]')`,
        t.tenantId,
        t.routineRunId,
      ],
      // (0.57.0) Outro cadastro pendente; o lançamento e a contagem apontam o do fixture (no controle, a contagem vai
      // para um registro novo: uma por registro no inventário).
      stock_pending_items: (t) => [
        `INSERT INTO stock_pending_items (tenant_id, unit_id, vaccine_id, source_description, doses_initial,
           opening_request_id, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'Outro pendente', 1, $4::uuid, $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.vaccineId,
        t.stockRequestId,
        t.userId,
      ],
      stock_pending_movements: (t) => [
        `INSERT INTO stock_pending_movements (tenant_id, pending_item_id, unit_id, kind, doses_delta, request_id,
           recorded_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'opening', 1, $4::uuid, $5::uuid)`,
        t.tenantId,
        t.pendingItemId,
        t.unitId,
        t.stockRequestId,
        t.userId,
      ],
      stock_inventory_pending_counts: (t) => [
        `INSERT INTO stock_inventory_pending_counts (tenant_id, inventory_id, pending_item_id, counted_doses,
           expected_doses, counted_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 1, $4::uuid)`,
        t.tenantId,
        t.inventoryId,
        t.pendingItemId,
        t.userId,
      ],
      stock_requests: (t) => [
        `INSERT INTO stock_requests (tenant_id, kind, unit_id, reason, requested_by) VALUES ($1::uuid, 'opening', $2::uuid, 'Teste', $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.userId,
      ],
      stock_blocks: (t) => [
        `INSERT INTO stock_blocks (tenant_id, scope, unit_id, lot_id, origin, reason, doses_initial)
         VALUES ($1::uuid, 'unit', $2::uuid, $3::uuid, 'manual', 'Teste', 1)`,
        t.tenantId,
        t.unitId,
        t.lotId,
      ],
      stock_inventories: (t) => [
        `WITH u AS (
           INSERT INTO units (tenant_id, legal_entity_id, name, code, city, uf, timezone)
           VALUES ($1::uuid, $2::uuid, 'Intrusa', 'INT-02', 'Recife', 'PE', 'America/Recife') RETURNING id)
         INSERT INTO stock_inventories (tenant_id, unit_id, opened_by) SELECT $1::uuid, u.id, $3::uuid FROM u`,
        t.tenantId,
        t.legalEntityId,
        t.userId,
      ],
      stock_inventory_counts: (t) => [
        `WITH l AS (
           INSERT INTO stock_lots (tenant_id, product_id, lot_number, expires_on) VALUES ($1::uuid, $2::uuid, 'INTRUSO2', '2099-01-31') RETURNING id)
         INSERT INTO stock_inventory_counts (tenant_id, inventory_id, lot_id, counted_doses, expected_doses, counted_by)
         SELECT $1::uuid, $3::uuid, l.id, 1, 0, $4::uuid FROM l`,
        t.tenantId,
        t.productId,
        t.inventoryId,
        t.userId,
      ],
      stock_minimums: (t) => [
        `WITH v AS (
           INSERT INTO vaccines (tenant_id, name, name_key, route) VALUES ($1::uuid, 'Vacina intrusa', 'vacina intrusa', 'oral') RETURNING id)
         INSERT INTO stock_minimums (tenant_id, unit_id, vaccine_id, min_doses) SELECT $1::uuid, $2::uuid, v.id, 1 FROM v`,
        t.tenantId,
        t.unitId,
      ],
      cold_equipments: (t) => [
        `INSERT INTO cold_equipments (tenant_id, unit_id, name, kind, min_c, max_c) VALUES ($1::uuid, $2::uuid, 'Intrusa', 'other', 2, 8)`,
        t.tenantId,
        t.unitId,
      ],
      temperature_readings: (t) => [
        `INSERT INTO temperature_readings (tenant_id, equipment_id, unit_id, current_c, range_min_c, range_max_c, out_of_range,
           measured_at, recorded_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 5, 2, 8, false, now() - interval '1 hour', $4::uuid)`,
        t.tenantId,
        t.coldEquipmentId,
        t.unitId,
        t.userId,
      ],
      // M05/M06 (Etapa 4a). Onde a fixture já ocupa a chave única, um CTE cria o registro pai antes.
      sale_services: (t) => [
        `INSERT INTO sale_services (tenant_id, name, name_key) VALUES ($1::uuid, 'Serviço intruso', 'servico intruso')`,
        t.tenantId,
      ],
      sale_prices: (t) => [
        `INSERT INTO sale_prices (tenant_id, item_kind, vaccine_id, price, valid_from, created_by)
         VALUES ($1::uuid, 'vaccine', $2::uuid, 10, now() + interval '1 day', $3::uuid)`,
        t.tenantId,
        t.vaccineId,
        t.userId,
      ],
      sale_discount_limits: (t) => [
        `INSERT INTO sale_discount_limits (tenant_id, role_id, max_percent) VALUES ($1::uuid, $2::uuid, 5)`,
        t.tenantId,
        t.networkRoleId,
      ],
      sales: (t) => [
        `INSERT INTO sales (tenant_id, unit_id, legal_entity_id, payer_person_id, author_ids, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, ARRAY[$5::uuid], $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.legalEntityId,
        t.patientId,
        t.userId,
      ],
      sale_items: (t) => [
        `INSERT INTO sale_items (tenant_id, sale_id, position, item_kind, vaccine_id, beneficiary_person_id, quantity,
           intent, list_price, total)
         VALUES ($1::uuid, $2::uuid, 99, 'vaccine', $3::uuid, $4::uuid, 1, 'immediate', 0, 0)`,
        t.tenantId,
        t.saleId,
        t.vaccineId,
        t.patientId,
      ],
      dose_entitlements: (t) => [
        `INSERT INTO dose_entitlements (tenant_id, sale_id, sale_item_id, vaccine_id, beneficiary_person_id, dose_index,
           intent, sold_unit_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 99, 'immediate', $6::uuid)`,
        t.tenantId,
        t.saleId,
        t.saleItemId,
        t.vaccineId,
        t.patientId,
        t.unitId,
      ],
      sale_requests: (t) => [
        `INSERT INTO sale_requests (tenant_id, sale_id, unit_id, kind, status, sale_version, requested_by, decided_at, decided_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'discount', 'withdrawn', 1, $4::uuid, now(), $4::uuid)`,
        t.tenantId,
        t.saleId,
        t.unitId,
        t.userId,
      ],
      sale_payments: (t) => [
        `INSERT INTO sale_payments (tenant_id, sale_id, unit_id, session_id, business_date, method, amount, pix_e2e_id,
           receipt_number, received_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $5::uuid, current_date, 'pix', 1, 'E00000000000000000000000INTRUSO1', 99, $4::uuid)`,
        t.tenantId,
        t.saleId,
        t.unitId,
        t.userId,
        t.cashSessionId,
      ],
      sale_refunds: (t) => [
        `INSERT INTO sale_refunds (tenant_id, sale_id, unit_id, payment_id, request_id, method, amount, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'card_reversal', 1, $6::uuid)`,
        t.tenantId,
        t.saleId,
        t.unitId,
        t.cardPaymentId,
        t.saleRequestId,
        t.userId,
      ],
      cash_sessions: (t) => [
        `WITH a AS (
           INSERT INTO finance_accounts (tenant_id, legal_entity_id, unit_id, kind, name, name_key)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'cash_register', 'Caixa intruso', 'caixa intruso') RETURNING id)
         INSERT INTO cash_sessions (tenant_id, account_id, unit_id, operator_id, business_date, status, opening_counted,
           opening_expected)
         SELECT $1::uuid, a.id, $3::uuid, $4::uuid, current_date, 'open', 0, 0 FROM a`,
        t.tenantId,
        t.legalEntityId,
        t.unitId,
        t.user2Id,
      ],
      cash_expenses: (t) => [
        `INSERT INTO cash_expenses (tenant_id, session_id, unit_id, amount, category_id, description, document_number, recorded_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, $4::uuid, 'Despesa intrusa', '9', $5::uuid)`,
        t.tenantId,
        t.cashSessionId,
        t.unitId,
        t.expenseCategoryId,
        t.userId,
      ],
      cash_incomes: (t) => [
        `INSERT INTO cash_incomes (tenant_id, session_id, unit_id, amount, category_id, description, document_number, recorded_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, $4::uuid, 'Receita intrusa', '9', $5::uuid)`,
        t.tenantId,
        t.cashSessionId,
        t.unitId,
        t.incomeCategoryId,
        t.userId,
      ],
      finance_recurring_payables: (t) => [
        `INSERT INTO finance_recurring_payables (tenant_id, unit_id, legal_entity_id, counterparty_kind, counterparty_name,
           category_id, description, amount, first_due_on, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'other', 'Intrusa', $4::uuid, 'Despesa intrusa', 1, DATE '2026-12-10', $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.legalEntityId,
        t.expenseCategoryId,
        t.userId,
      ],
      cash_reversal_requests: (t) => [
        `INSERT INTO cash_reversal_requests (tenant_id, session_id, unit_id, target, income_id, reason, requested_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'income', $4::uuid, 'Estorno intruso', $5::uuid)`,
        t.tenantId,
        t.cashSessionId,
        t.unitId,
        t.cashIncomeId,
        t.userId,
      ],
      finance_accounts: (t) => [
        `INSERT INTO finance_accounts (tenant_id, legal_entity_id, unit_id, kind, name, name_key)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'cash_register', 'Caixa intruso 2', 'caixa intruso 2')`,
        t.tenantId,
        t.legalEntityId,
        t.unitId,
      ],
      finance_transfers: (t) => [
        `INSERT INTO finance_transfers (tenant_id, kind, from_account_id, to_account_id, unit_id, amount, status, recorded_by)
         VALUES ($1::uuid, 'transfer', $2::uuid, $3::uuid, $4::uuid, 1, 'done', $5::uuid)`,
        t.tenantId,
        t.bankAccountId,
        t.safeAccountId,
        t.unitId,
        t.userId,
      ],
      bank_statement_imports: (t) => [
        `INSERT INTO bank_statement_imports (tenant_id, account_id, file_hash, period_start, period_end, line_count,
           added_count, imported_by)
         VALUES ($1::uuid, $2::uuid, repeat('b', 64), '2026-01-01', '2026-01-31', 0, 0, $3::uuid)`,
        t.tenantId,
        t.bankAccountId,
        t.userId,
      ],
      bank_statement_lines: (t) => [
        `INSERT INTO bank_statement_lines (tenant_id, import_id, account_id, position, posted_on, amount, fit_id, type, memo)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, '2026-01-02', 1, '2', 'CREDIT', 'LANCAMENTO INTRUSO')`,
        t.tenantId,
        t.bankImportId,
        t.bankAccountId,
      ],
      finance_openings: (t) => [
        `INSERT INTO finance_openings (tenant_id, account_id, amount, requested_by) VALUES ($1::uuid, $2::uuid, 1, $3::uuid)`,
        t.tenantId,
        t.bankAccountId,
        t.userId,
      ],
      finance_unit_settings: (t) => [
        `WITH u AS (
           INSERT INTO units (tenant_id, legal_entity_id, name, code, city, uf, timezone)
           VALUES ($1::uuid, $2::uuid, 'Intrusa', 'INT-03', 'Recife', 'PE', 'America/Recife') RETURNING id)
         INSERT INTO finance_unit_settings (tenant_id, unit_id) SELECT $1::uuid, u.id FROM u`,
        t.tenantId,
        t.legalEntityId,
      ],
      finance_categories: (t) => [
        `INSERT INTO finance_categories (tenant_id, direction, name, name_key)
         VALUES ($1::uuid, 'income', 'Categoria intrusa', 'categoria intrusa')`,
        t.tenantId,
      ],
      card_acquirers: (t) => [
        `INSERT INTO card_acquirers (tenant_id, name, name_key, settlement_account_id)
         VALUES ($1::uuid, 'Adquirente intrusa', 'adquirente intrusa', $2::uuid)`,
        t.tenantId,
        t.bankAccountId,
      ],
      card_fee_rules: (t) => [
        `INSERT INTO card_fee_rules (tenant_id, acquirer_id, mode, installments_from, installments_to, fee_percent,
           first_settlement_days, interval_days, valid_from, created_by)
         VALUES ($1::uuid, $2::uuid, 'debit', 1, 1, 1, 1, 0, now() + interval '1 day', $3::uuid)`,
        t.tenantId,
        t.acquirerId,
        t.userId,
      ],
      finance_titles: (t) => [
        `INSERT INTO finance_titles (tenant_id, direction, unit_id, legal_entity_id, origin, counterparty_kind,
           counterparty_name, description, issued_on, amount, status)
         VALUES ($1::uuid, 'payable', $2::uuid, $3::uuid, 'manual', 'other', 'Intrusa', 'Teste', current_date, 1, 'open')`,
        t.tenantId,
        t.unitId,
        t.legalEntityId,
      ],
      client_companies: (t) => [
        `INSERT INTO client_companies (tenant_id, cnpj, corporate_name) VALUES ($1::uuid, '45723174000110', 'Intrusa Ltda')`,
        t.tenantId,
      ],
      company_contracts: (t) => [
        `INSERT INTO company_contracts (tenant_id, number, company_id, unit_id, starts_on, payment_term_days)
         VALUES ($1::uuid, 99, $2::uuid, $3::uuid, current_date, 30)`,
        t.tenantId,
        t.companyId,
        t.unitId,
      ],
      // O contrato da fixture está em rascunho: o gatilho aceita a inclusão no próprio tenant.
      finance_settlement_batches: (t) => [
        `INSERT INTO finance_settlement_batches (tenant_id, direction, account_id, legal_entity_id, settled_on, amount, recorded_by)
         VALUES ($1::uuid, 'receivable', $2::uuid, $3::uuid, current_date, 1, $4::uuid)`,
        t.tenantId,
        t.bankAccountId,
        t.legalEntityId,
        t.userId,
      ],
      // O título manual da fixture está em aberto. O controle troca o lote por um novo, ainda não lançado.
      finance_settlements: (t) => [
        `INSERT INTO finance_settlements (tenant_id, batch_id, title_id, principal, amount, recorded_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 1, $4::uuid)`,
        t.tenantId,
        t.settlementBatchId,
        t.manualTitleId,
        t.userId,
      ],
      company_contract_prices: (t) => [
        `INSERT INTO company_contract_prices (tenant_id, contract_id, item_kind, service_id, price)
         VALUES ($1::uuid, $2::uuid, 'service', $3::uuid, 1)`,
        t.tenantId,
        t.contractId,
        t.saleServiceId,
      ],
      // ADR-0067
      company_contract_units: (t) => [
        `INSERT INTO company_contract_units (tenant_id, contract_id, unit_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.contractId,
        t.unitId,
      ],
      company_contract_terms: (t) => [
        `INSERT INTO company_contract_terms (tenant_id, contract_id, payer) VALUES ($1::uuid, $2::uuid, 'beneficiary')`,
        t.tenantId,
        t.contractId,
      ],
      company_contract_imports: (t) => [
        `INSERT INTO company_contract_imports (tenant_id, created_by) VALUES ($1::uuid, $2::uuid)`,
        t.tenantId,
        t.userId,
      ],
      company_contract_amendments: (t) => [
        `INSERT INTO company_contract_amendments (tenant_id, contract_id, sequence, effective_on, changes, created_by)
         VALUES ($1::uuid, $2::uuid, 2, current_date, '{}', $3::uuid)`,
        t.tenantId,
        t.amendedContractId,
        t.userId,
      ],
      company_contract_documents: (t) => [
        `INSERT INTO company_contract_documents (tenant_id, import_id, file_name, size_bytes, sha256, data, created_by)
         VALUES ($1::uuid, $2::uuid, 'controle.pdf', 1, repeat('c', 64), '\\x01', $3::uuid)`,
        t.tenantId,
        t.contractImportId,
        t.userId,
      ],
      company_contract_price_tables: (t) => [
        `INSERT INTO company_contract_price_tables (tenant_id, contract_id, sequence, valid_from)
         VALUES ($1::uuid, $2::uuid, 9, current_date)`,
        t.tenantId,
        t.contractId,
      ],
      company_contract_price_items: (t) => [
        `INSERT INTO company_contract_price_items (tenant_id, table_id, position, item_kind, service_id, price)
         VALUES ($1::uuid, $2::uuid, 1, 'service', $3::uuid, 1)`,
        t.tenantId,
        t.draftPriceTableId,
        t.saleServiceId,
      ],
      // M08 (ADR-0013)
      professional_registries: (t) => [
        `INSERT INTO professional_registries (tenant_id, user_id, council, number, uf)
         VALUES ($1::uuid, $2::uuid, 'COREN', '654321', 'AL')`,
        t.tenantId,
        t.user2Id,
      ],
      screening_questionnaires: (t) => [
        `INSERT INTO screening_questionnaires (tenant_id, version) VALUES ($1::uuid, 2)`,
        t.tenantId,
      ],
      screening_questions: (t) => [
        `INSERT INTO screening_questions (tenant_id, version, position, text, risk_answer, blocking)
         VALUES ($1::uuid, 1, 3, 'Pergunta de controle', 'yes', false)`,
        t.tenantId,
      ],
      vaccine_applications: (t) => [
        `INSERT INTO vaccine_applications (tenant_id, unit_id, patient_person_id, entitlement_id, vaccine_id, product_id,
           lot_id, dose, route, site, applied_by, vaccinator_council, vaccinator_number, vaccinator_uf,
           screening_version, stock_movement_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, 'D2', 'intramuscular',
           'right_deltoid', $8::uuid, 'COREN', '123456', 'AL', 1, $9::uuid)`,
        t.tenantId,
        t.unitId,
        t.patientId,
        t.spareEntitlementId,
        t.vaccineId,
        t.productId,
        t.applicationLotId,
        t.userId,
        t.consumeMovementId,
      ],
      application_screening_answers: (t) => [
        `INSERT INTO application_screening_answers (tenant_id, application_id, question_id, answer)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'no')`,
        t.tenantId,
        t.applicationId,
        t.spareQuestionId,
      ],
      fiscal_settings: (t) => [
        `INSERT INTO fiscal_settings (tenant_id, legal_entity_id, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.legalEntityId,
        t.userId,
      ],
      fiscal_certificates: (t) => [
        `INSERT INTO fiscal_certificates (tenant_id, legal_entity_id, cnpj, subject_name, issuer_name, serial_number,
           fingerprint_sha256, not_before, not_after, pfx_sealed, password_sealed, uploaded_by)
         VALUES ($1::uuid, $2::uuid, '11222333000181', 'Controle', 'AC de controle', '02', repeat('b', 64),
           now() - interval '1 day', now() + interval '1 year', decode(repeat('00', 40), 'hex'),
           decode(repeat('00', 40), 'hex'), $3::uuid)`,
        t.tenantId,
        t.legalEntityId,
        t.userId,
      ],
      fiscal_documents: (t) => [
        `INSERT INTO fiscal_documents (tenant_id, sale_id, unit_id, legal_entity_id, taker_kind, taker_person_id,
           taker_name, amount, iss_rate, iss_amount, cbs_rate, cbs_amount, ibs_rate, ibs_amount, service_code)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'person', $5::uuid, 'Controle', 10.00, 2.00, 0.20, 0.90,
           0.09, 0.10, 0.01, '040301')`,
        t.tenantId,
        t.saleId,
        t.unitId,
        t.legalEntityId,
        t.patientId,
      ],
      // ADR-0049
      fiscal_description_settings: (t) => [
        `INSERT INTO fiscal_description_settings (tenant_id, legal_entity_id, note_template, item_template, fields,
           updated_by)
         VALUES ($1::uuid, $2::uuid, '{{descricao_servico}}', '{{nome_vacina}}', ARRAY['vaccine_name']::text[], $3::uuid)`,
        t.tenantId,
        t.legalEntityId,
        t.userId,
      ],
      fiscal_dps_sequences: (t) => [
        `INSERT INTO fiscal_dps_sequences (tenant_id, legal_entity_id, environment, series)
         VALUES ($1::uuid, $2::uuid, 'homologation', '2')`,
        t.tenantId,
        t.legalEntityId,
      ],
      fiscal_ibpt_settings: (t) => [
        `INSERT INTO fiscal_ibpt_settings (tenant_id, legal_entity_id, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.legalEntityId,
        t.userId,
      ],
      fiscal_ibpt_rates: (t) => [
        `INSERT INTO fiscal_ibpt_rates (tenant_id, legal_entity_id, source, service_code, uf, federal_rate, state_rate,
           municipal_rate, valid_from, valid_to, table_version, created_by)
         VALUES ($1::uuid, $2::uuid, 'csv', '123019900', 'AL', 11.11, 0.00, 2.22, DATE '2030-01-01', DATE '2030-01-31',
           'TESTE.2', $3::uuid)`,
        t.tenantId,
        t.legalEntityId,
        t.userId,
      ],
      fiscal_tax_rates: (t) => [
        `INSERT INTO fiscal_tax_rates (tenant_id, valid_from, valid_to, cbs_rate, ibs_state_rate, ibs_municipal_rate,
           legal_basis, created_by)
         VALUES ($1::uuid, DATE '2030-01-01', DATE '2030-12-31', 0.90, 0.10, 0.00, 'Controle do teste', $2::uuid)`,
        t.tenantId,
        t.userId,
      ],
      fiscal_tax_classifications: (t) => [
        `INSERT INTO fiscal_tax_classifications (tenant_id, cst, class_code, description, cbs_reduction,
           ibs_state_reduction, ibs_municipal_reduction, valid_from, legal_basis, created_by)
         VALUES ($1::uuid, '200', '200028', 'Controle', 60.00, 60.00, 60.00, DATE '2030-01-01', 'Controle do teste',
           $2::uuid)`,
        t.tenantId,
        t.userId,
      ],
      fiscal_document_snapshots: (t) => [
        `INSERT INTO fiscal_document_snapshots (tenant_id, document_id, legal_entity_id, competence, description, mode,
           gross_amount, discount_amount, total_amount, taxes)
         VALUES ($1::uuid, $2::uuid, $3::uuid, DATE '2026-01-10', 'Controle', 'full', 10.00, 0.00, 10.00, '{}'::jsonb)`,
        t.tenantId,
        t.fiscalSnapshotDocumentId,
        t.legalEntityId,
      ],
      fiscal_document_snapshot_items: (t) => [
        `INSERT INTO fiscal_document_snapshot_items (tenant_id, snapshot_id, position, kind, sale_item_id, name, applied,
           quantity, unit_price, discount, total)
         VALUES ($1::uuid, $2::uuid, 2, 'service', $3::uuid, 'Controle', false, 1, 10.00, 0.00, 10.00)`,
        t.tenantId,
        t.fiscalSnapshotId,
        t.saleItemId,
      ],
      fiscal_distribution_syncs: (t) => [
        `INSERT INTO fiscal_distribution_syncs (tenant_id, legal_entity_id, environment, updated_by)
         VALUES ($1::uuid, $2::uuid, 'production', $3::uuid)`,
        t.tenantId,
        t.legalEntityId,
        t.userId,
      ],
      fiscal_distribution_documents: (t) => [
        `INSERT INTO fiscal_distribution_documents (tenant_id, legal_entity_id, environment, nsu, kind, occurred_at,
           xml_sealed)
         VALUES ($1::uuid, $2::uuid, 'homologation', 99, 'unreadable', now(), '\\x00'::bytea)`,
        t.tenantId,
        t.legalEntityId,
      ],
      nfe_documents: (t) => documentInsert(t, 502),
      nfe_document_items: (t) => itemInsert(t.tenantId, t.nfeDocumentId),
      // ADR-0054 §14: o crédito da NFS-e recebida do fixture.
      fiscal_credits: (t) => [
        `INSERT INTO fiscal_credits (tenant_id, legal_entity_id, distribution_document_id, note_number, reference_on,
           description, suggestion, rule, rule_from, status)
         VALUES ($1::uuid, $2::uuid, $3::uuid, '1', '2026-12-01', 'Serviço tomado', 'ineligible', 'test_year',
           '2026-01-01', 'ineligible')`,
        t.tenantId,
        t.legalEntityId,
        t.fiscalDistributionNoteId,
      ],
      fiscal_credit_loss_reviews: (t) => [
        `INSERT INTO fiscal_credit_loss_reviews (tenant_id, movement_id, outcome, note, reviewed_by)
         VALUES ($1::uuid, $2::uuid, 'kept', 'Sem crédito a estornar', $3::uuid)`,
        t.tenantId,
        randomUUID(),
        t.userId,
      ],
      // ADR-0056: cadastros e conferências do Contábil.
      accounting_accounts: (t) => [
        `INSERT INTO accounting_accounts (tenant_id, parent_id, code, name, section, postable, created_by)
         VALUES ($1::uuid, $2::uuid, '9.9.99', 'Conta intrusa', 'expense', true, $3::uuid)`,
        t.tenantId,
        t.accountingGroupId,
        t.userId,
      ],
      accounting_cost_centers: (t) => [
        `INSERT INTO accounting_cost_centers (tenant_id, name, created_by) VALUES ($1::uuid, 'Centro intruso', $2::uuid)`,
        t.tenantId,
        t.userId,
      ],
      accounting_mappings: (t) => [
        `INSERT INTO accounting_mappings (tenant_id, category_id, account_id, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid)`,
        t.tenantId,
        t.incomeCategoryId,
        t.accountingAccountId,
        t.userId,
      ],
      accounting_document_waivers: (t) => [
        `INSERT INTO accounting_document_waivers (tenant_id, title_id, reason, waived_by)
         VALUES ($1::uuid, $2::uuid, 'Dispensa intrusa', $3::uuid)`,
        t.tenantId,
        t.financeTitleId,
        t.userId,
      ],
      accounting_loss_reviews: (t) => [
        `INSERT INTO accounting_loss_reviews (tenant_id, disposal_id, decision, note, reviewed_by)
         VALUES ($1::uuid, $2::uuid, 'nondeductible', 'Conferência intrusa', $3::uuid)`,
        t.tenantId,
        t.disposalId,
        t.userId,
      ],
      // ADR-0058: outro bem, e a volta do bem do fixture para a primeira unidade.
      fixed_assets: (t) => [
        `INSERT INTO fixed_assets (tenant_id, number, source, unit_id, legal_entity_id, name, kind, use, cost, acquired_on,
           life_months, created_by)
         VALUES ($1::uuid, 99, 'prior', $2::uuid, $3::uuid, 'Bem intruso', 'other', 'administrative', 1, '2026-01-01', 12, $4::uuid)`,
        t.tenantId,
        t.unitId,
        t.legalEntityId,
        t.userId,
      ],
      fixed_asset_moves: (t) => [
        `INSERT INTO fixed_asset_moves (tenant_id, asset_id, from_unit_id, from_legal_entity_id, unit_id, legal_entity_id,
           moved_on, reason, recorded_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $4::uuid, '2026-03-01', 'Mudança intrusa', $6::uuid)`,
        t.tenantId,
        t.fixedAssetId,
        t.transferUnitId,
        t.legalEntityId,
        t.unitId,
        t.userId,
      ],
      fixed_asset_undone_disposals: (t) => [
        `INSERT INTO fixed_asset_undone_disposals (tenant_id, asset_id, kind, disposed_on, reason, disposed_at, disposed_by,
           undo_reason, undone_by)
         VALUES ($1::uuid, $2::uuid, 'lost', '2026-03-01', 'Baixa intrusa', now(), $3::uuid, 'Volta intrusa', $3::uuid)`,
        t.tenantId,
        t.fixedAssetId,
        t.userId,
      ],
      // ADR-0057: janeiro de 2027 está fechado no fixture; o ajuste de controle entra em fevereiro.
      fiscal_assessment_adjustments: (t) => [
        `INSERT INTO fiscal_assessment_adjustments (tenant_id, company_root, month, tax, amount, reason, recorded_by)
         VALUES ($1::uuid, $2, '2027-02-01', 'ibs', -1, 'Ajuste intruso', $3::uuid)`,
        t.tenantId,
        t.companyRoot,
        t.userId,
      ],
      fiscal_assessment_references: (t) => [
        `INSERT INTO fiscal_assessment_references (tenant_id, company_root, month, cbs_debits, cbs_credits, cbs_balance,
           ibs_debits, ibs_credits, ibs_balance, recorded_by)
         VALUES ($1::uuid, $2, '2027-02-01', 0, 0, 0, 0, 0, 0, $3::uuid)`,
        t.tenantId,
        t.companyRoot,
        t.userId,
      ],
      company_contract_withholdings: (t) => [
        `INSERT INTO company_contract_withholdings (tenant_id, contract_id, sphere, on_site, recorded_by)
         VALUES ($1::uuid, $2::uuid, 'federal', false, $3::uuid)`,
        t.tenantId,
        t.contractId,
        t.userId,
      ],
      crm_contacts: (t) => [
        `INSERT INTO crm_contacts (tenant_id, unit_id, patient_id, contacted_person_id, list, channel, outcome,
           card_groups, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $3::uuid, 'purchased', 'whatsapp', 'will_come', ARRAY['hpv'],
           $4::uuid)`,
        t.tenantId,
        t.unitId,
        t.patientId,
        t.userId,
      ],
      vaccine_packages: (t) => [
        `INSERT INTO vaccine_packages (tenant_id, name, name_key, created_by, updated_by)
         VALUES ($1::uuid, 'Pacote de controle', 'pacote de controle', $2::uuid, $2::uuid)`,
        t.tenantId,
        t.userId,
      ],
      // A versão 2 é a seguinte da versão 1 do fixture (o gatilho confere a sequência).
      vaccine_package_versions: (t) => [
        `INSERT INTO vaccine_package_versions (tenant_id, package_id, number, created_by)
         VALUES ($1::uuid, $2::uuid, 2, $3::uuid)`,
        t.tenantId,
        t.packageId,
        t.userId,
      ],
      // O item entra só junto com uma versão da mesma transação: o controle cria a versão antes (abaixo).
      vaccine_package_items: (t) => [
        `INSERT INTO vaccine_package_items (tenant_id, version_id, position, vaccine_id, doses)
         VALUES ($1::uuid, $2::uuid, 1, $3::uuid, 1)`,
        t.tenantId,
        t.packageVersionId,
        t.vaccineId,
      ],
      package_terms: (t) => [
        `INSERT INTO package_terms (tenant_id, version, body, created_by)
         VALUES ($1::uuid, 3, 'Termo de controle da matriz de RLS.', $2::uuid)`,
        t.tenantId,
        t.userId,
      ],
      // ADR-0065: a contratação e o termo enviado são um por item (o item livre do fixture).
      package_contracts: (t) => [
        `INSERT INTO package_contracts (tenant_id, sale_item_id, contractor_person_id, decided_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid)`,
        t.tenantId,
        t.sparePackageItemId,
        t.patientId,
        t.userId,
      ],
      package_term_settings: (t) => [
        `INSERT INTO package_term_settings (tenant_id, unit_id, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.userId,
      ],
      package_term_documents: (t) => [
        `INSERT INTO package_term_documents (tenant_id, sale_item_id, unit_id, provider, content_sealed, content_sha256,
           review, sent_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'simulated', '\\x01', repeat('b', 64), '{}', $4::uuid)`,
        t.tenantId,
        t.sparePackageItemId,
        t.unitId,
        t.userId,
      ],
      package_term_signers: (t) => [
        `INSERT INTO package_term_signers (tenant_id, document_id, role, user_id, channel, destination_hint)
         VALUES ($1::uuid, $2::uuid, 'clinic', $3::uuid, 'email', 'c•••@exemplo.test')`,
        t.tenantId,
        t.packageTermDocumentId,
        t.userId,
      ],
      // A aplicação é a do fixture (ataque); no controle, uma aplicação nova da mesma transação (uma por aplicação).
      rnds_outbox: (t) => [
        `INSERT INTO rnds_outbox (tenant_id, application_id, unit_id, kind) VALUES ($1::uuid, $2::uuid, $3::uuid, 'register')`,
        t.tenantId,
        t.applicationId,
        t.unitId,
      ],
      rnds_events: (t) => [
        `INSERT INTO rnds_events (tenant_id, application_id, outbox_id, kind)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'resumed')`,
        t.tenantId,
        t.applicationId,
        t.rndsOutboxId,
      ],
      // Uma versão por envio: no controle, o envio é de uma aplicação nova.
      rnds_versions: (t) => [
        `INSERT INTO rnds_versions (tenant_id, application_id, outbox_id, number, environment, external_id, confirmed_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 'simulated', 'SIM-CONTROLE', now())`,
        t.tenantId,
        t.applicationId,
        t.rndsOutboxId,
      ],
      rnds_unit_settings: (t) => [
        `INSERT INTO rnds_unit_settings (tenant_id, unit_id, environment, requester_id, authorized_cnes, updated_by)
         VALUES ($1::uuid, $2::uuid, 'production', 'SOLICITANTE-1', '1234567', $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.userId,
      ],
      unit_schedule_settings: (t) => [
        `INSERT INTO unit_schedule_settings (tenant_id, unit_id, slot_minutes, capacity_per_slot, updated_by)
         VALUES ($1::uuid, $2::uuid, 15, 1, $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.userId,
      ],
      unit_opening_hours: (t) => [
        `INSERT INTO unit_opening_hours (tenant_id, unit_id, weekday, start_minute, end_minute)
         VALUES ($1::uuid, $2::uuid, 2, 600, 660)`,
        t.tenantId,
        t.unitId,
      ],
      unit_schedule_exceptions: (t) => [
        `INSERT INTO unit_schedule_exceptions (tenant_id, unit_id, date, kind, reason, created_by)
         VALUES ($1::uuid, $2::uuid, DATE '2099-12-31', 'closed', 'Controle', $3::uuid)`,
        t.tenantId,
        t.unitId,
        t.userId,
      ],
      appointments: (t) => [
        `INSERT INTO appointments (tenant_id, unit_id, patient_id, starts_at, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, TIMESTAMPTZ '2099-02-02 12:00:00Z', $4::uuid)`,
        t.tenantId,
        t.unitId,
        t.patientId,
        t.userId,
      ],
      appointment_items: (t) => [
        `INSERT INTO appointment_items (tenant_id, appointment_id, position, vaccine_id)
         VALUES ($1::uuid, $2::uuid, 3, $3::uuid)`,
        t.tenantId,
        t.appointmentId,
        t.vaccineId,
      ],
      appointment_service_transfers: (t) => [
        `INSERT INTO appointment_service_transfers (tenant_id, appointment_id, seq, from_user_id, to_user_id, reason)
         VALUES ($1::uuid, $2::uuid, 2, $3::uuid, $4::uuid, 'support')`,
        t.tenantId,
        t.attendanceId,
        t.user2Id,
        t.userId,
      ],
      appointment_reservations: (t) => [
        `INSERT INTO appointment_reservations (tenant_id, item_id, unit_id, lot_id, reserve_movement_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid)`,
        t.tenantId,
        t.spareAppointmentItemId,
        t.unitId,
        t.applicationLotId,
        t.consumeMovementId,
      ],
      stock_transfers: (t) => [
        `INSERT INTO stock_transfers (tenant_id, number, from_unit_id, to_unit_id, from_legal_entity_id,
           to_legal_entity_id, status, requested_at, requested_by)
         VALUES ($1::uuid, 99, $2::uuid, $3::uuid, $4::uuid, $4::uuid, 'requested', now(), $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.transferUnitId,
        t.legalEntityId,
        t.userId,
      ],
      stock_transfer_items: (t) => [
        `INSERT INTO stock_transfer_items (tenant_id, transfer_id, product_id, doses) VALUES ($1::uuid, $2::uuid, $3::uuid, 1)`,
        t.tenantId,
        t.requestedTransferId,
        t.productId,
      ],
      stock_transfer_lines: (t) => [
        `INSERT INTO stock_transfer_lines (tenant_id, transfer_id, lot_id, doses_sent) VALUES ($1::uuid, $2::uuid, $3::uuid, 1)`,
        t.tenantId,
        t.transferId,
        t.lotId,
      ],
      stock_transfer_consumables: (t) => [
        `INSERT INTO stock_transfer_consumables (tenant_id, transfer_id, consumable_id, quantity_sent)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1)`,
        t.tenantId,
        t.transferId,
        t.consumableId,
      ],
      stock_transfer_fiscal_issues: (t) => [
        `INSERT INTO stock_transfer_fiscal_issues (tenant_id, transfer_id, kind, doses, opened_by)
         VALUES ($1::uuid, $2::uuid, 'returned', 1, $3::uuid)`,
        t.tenantId,
        t.crossTransferId,
        t.userId,
      ],
      stock_transfer_movements: (t) => [
        `INSERT INTO stock_transfer_movements (tenant_id, movement_id, line_id, role) VALUES ($1::uuid, $2::uuid, $3::uuid, 'dispatch')`,
        t.tenantId,
        t.transferMovementId,
        t.transferLineId,
      ],
      // Uma linha por rede: no controle do próprio B, a inclusão vira a troca do nome (as colunas da marca).
      tenant_brands: (t) => [
        `INSERT INTO tenant_brands (tenant_id, display_name, updated_by) VALUES ($1::uuid, 'Marca Intrusa', $2::uuid)
         ON CONFLICT (tenant_id) DO UPDATE SET display_name = EXCLUDED.display_name`,
        t.tenantId,
        t.userId,
      ],
      tenant_exports: (t) => [
        `INSERT INTO tenant_exports (tenant_id, requested_by, expires_at) VALUES ($1::uuid, $2::uuid, now())`,
        t.tenantId,
        t.userId,
      ],
      notification_seen: (t) => [
        `INSERT INTO notification_seen (tenant_id, user_id, notification_key) VALUES ($1::uuid, $2::uuid, $3)`,
        t.tenantId,
        t.userId,
        `stock:recall_active:${t.recallId}`,
      ],
      notification_settings: (t) => [
        `INSERT INTO notification_settings (tenant_id, routine, enabled, days, updated_by)
         VALUES ($1::uuid, 'lot_expiring', true, 15, $2::uuid)`,
        t.tenantId,
        t.userId,
      ],
      // M10c (ADR-0030). A configuração é uma por rede: o controle do próprio B não repete a linha (ON CONFLICT).
      intercompany_settings: (t) => [
        `INSERT INTO intercompany_settings (tenant_id, cross_entity_enabled, updated_by) VALUES ($1::uuid, true, $2::uuid)
         ON CONFLICT (tenant_id) DO NOTHING`,
        t.tenantId,
        t.userId,
      ],
      intercompany_entries: (t) => entryInsert(t),
      intercompany_closings: (t) => [
        `INSERT INTO intercompany_closings (tenant_id, number, competence, status, due_on, closed_at, closed_by)
         VALUES ($1::uuid, 99, '2000-01-01', 'closed', current_date, now(), $2::uuid)`,
        t.tenantId,
        t.userId,
      ],
      password_reset_tokens: (t) => [
        `INSERT INTO password_reset_tokens (tenant_id, user_id, token_hash, expires_at)
         VALUES ($1::uuid, $2::uuid, $3, now() + interval '30 minutes')`,
        t.tenantId,
        t.userId,
        hash(),
      ],
      stock_open_vials: (t) => [
        `INSERT INTO stock_open_vials (tenant_id, unit_id, lot_id, product_id, doses_per_vial, open_vial_hours,
           doses_used, opened_by, opened_at, expires_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 10, 6, 1, $5::uuid, now(), now() + interval '6 hours')`,
        t.tenantId,
        t.unitId,
        t.lotId,
        t.productId,
        t.userId,
      ],
      document_ai_reads: (t) => [
        `INSERT INTO document_ai_reads (tenant_id, user_id, unit_id, screen, model, input_tokens, output_tokens,
           cost_micro_usd)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'finance_title', 'simulated', 1, 1, 1)`,
        t.tenantId,
        t.userId,
        t.unitId,
      ],
      intercompany_closing_entries: (t) => [
        `INSERT INTO intercompany_closing_entries (tenant_id, closing_id, entry_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
        t.tenantId,
        t.intercompanyClosingId,
        t.intercompanyEntryId,
      ],
      intercompany_closing_pairs: (t) => [
        `INSERT INTO intercompany_closing_pairs (tenant_id, closing_id, creditor_legal_entity_id, debtor_legal_entity_id,
           creditor_unit_id, debtor_unit_id, credit_amount, debit_amount, net_amount, entries)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, 0, 0, 0, 1)`,
        t.tenantId,
        t.intercompanyClosingId,
        t.legalEntityId,
        t.otherLegalEntityId,
        t.unitId,
        t.otherUnitId,
      ],
      appointment_contacts: (t) => [
        `INSERT INTO appointment_contacts (tenant_id, appointment_id, unit_id, patient_id, contacted_person_id, channel,
           outcome, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $4::uuid, 'phone_call', 'confirmed', $5::uuid)`,
        t.tenantId,
        t.appointmentId,
        t.unitId,
        t.patientId,
        t.userId,
      ],
      outbound_messages: (t) => [
        `INSERT INTO outbound_messages (tenant_id, unit_id, appointment_id, patient_id, recipient_person_id, template,
           not_before, expires_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $4::uuid, 'appointment_cancelled',
           TIMESTAMPTZ '2099-01-04 11:00:00Z', TIMESTAMPTZ '2099-01-05 12:00:00Z')`,
        t.tenantId,
        t.unitId,
        t.appointmentId,
        t.patientId,
      ],
      outbound_message_events: (t) => [
        `INSERT INTO outbound_message_events (tenant_id, message_id, kind) VALUES ($1::uuid, $2::uuid, 'delivered')`,
        t.tenantId,
        t.outboundMessageId,
      ],
      held_message_events: (t) => [
        `INSERT INTO held_message_events (tenant_id, message_id, kind) VALUES ($1::uuid, $2::uuid, 'read')`,
        t.tenantId,
        t.outboundMessageId,
      ],
      service_message_opt_outs: (t) => [
        `INSERT INTO service_message_opt_outs (tenant_id, person_id, origin, created_by)
         VALUES ($1::uuid, $2::uuid, 'reception', $3::uuid)`,
        t.tenantId,
        t.guardianPatientId,
        t.userId,
      ],
      calendar_feeds: (t) => [
        `INSERT INTO calendar_feeds (tenant_id, user_id, unit_id, token_hash, expires_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, sha256(random()::text::bytea), now() + interval '90 days')`,
        t.tenantId,
        t.userId,
        t.unitId,
      ],
      patient_legacy_refs: (t) => [
        `INSERT INTO patient_legacy_refs (tenant_id, source, source_unit_id, legacy_code, patient_id, created_by)
         VALUES ($1::uuid, 'suaerpweb', $2::uuid, 'RLS-2', $3::uuid, $4::uuid)`,
        t.tenantId,
        t.unitId,
        t.guardianPatientId,
        t.userId,
      ],
      external_doses: (t) => [
        `INSERT INTO external_doses (tenant_id, patient_person_id, vaccine_name, card_group, dose, applied_on, place,
           source, recorded_unit_id, recorded_by)
         VALUES ($1::uuid, $2::uuid, 'Febre amarela', 'yellow_fever', 'D1', DATE '2019-05-01', 'public_network',
           'vaccination_card', $3::uuid, $4::uuid)`,
        t.tenantId,
        t.patientId,
        t.unitId,
        t.userId,
      ],
      // ADR-0068: a previsão da dose contratada livre do fixture (a sem contrato já existe: uma por pessoa e vacina).
      dose_forecasts: (t) => [
        `INSERT INTO dose_forecasts (tenant_id, unit_id, patient_person_id, vaccine_id, entitlement_id, basis, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'package', $6::uuid)`,
        t.tenantId,
        t.unitId,
        t.patientId,
        t.vaccineId,
        t.spareEntitlementId,
        t.userId,
      ],
      vaccination_schedule_approvals: (t) => [
        `INSERT INTO vaccination_schedule_approvals (tenant_id, version, decision, note, decided_by, council, number, uf)
         VALUES ($1::uuid, 'Regras de teste v1', 'revoked', 'Revisão anual', $2::uuid, 'COREN', '123456', 'AL')`,
        t.tenantId,
        t.userId,
      ],
      adverse_events: (t) => [
        `INSERT INTO adverse_events (tenant_id, unit_id, application_id, patient_person_id, created_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid)`,
        t.tenantId,
        t.unitId,
        t.applicationId,
        t.patientId,
        t.userId,
      ],
      adverse_event_entries: (t) => [
        `INSERT INTO adverse_event_entries (tenant_id, event_id, patient_person_id, seq, kind, onset_at, severity, status,
           notification, description, recorded_by, council, number, uf)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 2, 'follow_up', now(), 'not_serious', 'open', 'pending', '\\x01', $4::uuid,
           'COREN', '123456', 'AL')`,
        t.tenantId,
        t.adverseEventId,
        t.patientId,
        t.userId,
      ],
    };
    const insertable = TENANT_TABLES.filter((t): t is Exclude<TenantTable, LedgerTable> => !LEDGER_POST_ONLY.has(t));

    it.each([...LEDGER_POST_ONLY] as LedgerTable[])(
      '%s: o sl_app não insere nem no próprio tenant (só a função de lançamento)',
      async (table) => {
        const [sql, ...params] = LEDGER_INSERTS[table](b);
        const error = await dbError(asTenant(b, (tx) => tx.$executeRawUnsafe(sql, ...params)));
        expect(error).toMatch(/permission denied/);
      },
    );

    it.each(insertable)('%s: INSERT com tenant do B (no contexto do A) é recusado pelo RLS', async (table) => {
      const [sql, ...params] = inserts[table](b);
      const error = await dbError(asTenant(a, (tx) => tx.$executeRawUnsafe(sql, ...params)));
      expect(error).toMatch(/row-level security/);
    });

    it.each(insertable.filter((t) => t !== 'tenants'))(
      '%s: o mesmo INSERT no contexto do próprio B é aceito (controle do teste)',
      async (table) => {
        const [sql, ...params] = inserts[table](b);
        // Executa e desfaz: o objetivo é só provar que a linha seria válida para o B.
        const rollback = new Error('rollback');
        const error = await dbError(
          asTenant(b, async (tx) => {
            // A linha de baixa entra só num lote ainda não lançado (revisão da 4b, D2): o controle cria o lote.
            // A aplicação aponta um consumo novo (cada consumo é de uma aplicação, ADR-0013).
            if (table === 'vaccine_applications') {
              params[8] = await postStock(tx, {
                unitId: b.unitId,
                lotId: b.applicationLotId,
                kind: 'consume',
                onHand: -1,
                recordedBy: b.userId,
              });
            }
            // M09 C-27b: o envio é de uma aplicação nova (a do fixture já tem o seu).
            if (table === 'rnds_outbox' || table === 'rnds_versions') {
              const [appSql, ...appParams] = inserts.vaccine_applications(b);
              appParams[8] = await postStock(tx, {
                unitId: b.unitId,
                lotId: b.applicationLotId,
                kind: 'consume',
                onHand: -1,
                recordedBy: b.userId,
              });
              const [created] = await tx.$queryRawUnsafe<{ id: string }[]>(`${appSql} RETURNING id`, ...appParams);
              params[1] = created!.id;
              if (table === 'rnds_versions') {
                const [outboxSql, ...outboxParams] = inserts.rnds_outbox(b);
                outboxParams[1] = created!.id;
                const [outbox] = await tx.$queryRawUnsafe<{ id: string }[]>(
                  `${outboxSql} RETURNING id`,
                  ...outboxParams,
                );
                params[2] = outbox!.id;
              }
            }
            // M09: o item do pacote entra só junto com uma versão nova da mesma transação (a 2, seguinte à do fixture).
            if (table === 'vaccine_package_items') {
              const [version] = await tx.$queryRawUnsafe<{ id: string }[]>(
                `INSERT INTO vaccine_package_versions (tenant_id, package_id, number, created_by)
                 VALUES ($1::uuid, $2::uuid, 2, $3::uuid) RETURNING id`,
                b.tenantId,
                b.packageId,
                b.userId,
              );
              params[1] = version!.id;
            }
            // ADR-0045 etapa 3: o preço precisa do item e da proposta na mesma cotação (a vazia do fixture).
            if (table === 'purchase_quote_prices') {
              const [item] = await tx.$queryRawUnsafe<{ id: string }[]>(
                `INSERT INTO purchase_quote_items (tenant_id, quote_id, position, product_id, packs, doses_per_pack)
                 VALUES ($1::uuid, $2::uuid, 1, $3::uuid, 1, 1) RETURNING id`,
                b.tenantId,
                b.emptyQuoteId,
                b.productId,
              );
              await tx.$executeRawUnsafe(
                `INSERT INTO purchase_quote_suppliers (tenant_id, quote_id, supplier_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
                b.tenantId,
                b.emptyQuoteId,
                b.supplierId,
              );
              params[3] = item!.id;
            }
            // A configuração fiscal e os parâmetros de rentabilidade são um por CNPJ: o controle usa um CNPJ novo
            // (desfeito com o resto).
            if (
              table === 'fiscal_settings' ||
              table === 'stock_margin_settings' ||
              table === 'fiscal_description_settings' ||
              table === 'fiscal_ibpt_settings'
            ) {
              const [entity] = await tx.$queryRawUnsafe<{ id: string }[]>(
                `INSERT INTO legal_entities (tenant_id, cnpj, corporate_name) VALUES ($1::uuid, $2, 'CNPJ de controle')
                 RETURNING id`,
                b.tenantId,
                cnpjFrom('CONTROLEFISC'),
              );
              params[1] = entity!.id;
            }
            // ADR-0049: o retrato entra só na nota em processamento e ainda sem retrato (o controle leva uma nota nova
            // da fila ao processamento).
            if (table === 'fiscal_document_snapshots') {
              const [docSql, ...docParams] = inserts.fiscal_documents(b);
              const [doc] = await tx.$queryRawUnsafe<{ id: string }[]>(`${docSql} RETURNING id`, ...docParams);
              await tx.$executeRawUnsafe(
                `UPDATE fiscal_documents SET status = 'processing' WHERE id = $1::uuid`,
                doc!.id,
              );
              params[1] = doc!.id;
            }
            // ADR-0065: quem assina entra na mesma transação do envio (o controle envia um termo novo).
            if (table === 'package_term_signers') {
              const [sent, ...sentParams] = inserts.package_term_documents(b);
              const [document] = await tx.$queryRawUnsafe<{ id: string }[]>(`${sent} RETURNING id`, ...sentParams);
              params[1] = document!.id;
            }
            // A grade e os dados do termo são um por unidade: o controle cria a unidade (desfeita com o resto).
            if (table === 'unit_schedule_settings' || table === 'package_term_settings') {
              const [unit] = await tx.$queryRawUnsafe<{ id: string }[]>(
                `INSERT INTO units (tenant_id, legal_entity_id, name, code, city, uf, timezone)
                 VALUES ($1::uuid, $2::uuid, 'Controle', 'CTL-01', 'Recife', 'PE', 'America/Recife') RETURNING id`,
                b.tenantId,
                b.legalEntityId,
              );
              params[1] = unit!.id;
            }
            // (0.57.0) Uma contagem por cadastro pendente no inventário: o controle conta um registro novo.
            if (table === 'stock_inventory_pending_counts') {
              const [item] = await tx.$queryRawUnsafe<{ id: string }[]>(
                `INSERT INTO stock_pending_items (tenant_id, unit_id, vaccine_id, source_description, doses_initial,
                   opening_request_id, created_by)
                 VALUES ($1::uuid, $2::uuid, $3::uuid, 'Pendente de controle', 1, $4::uuid, $5::uuid) RETURNING id`,
                b.tenantId,
                b.unitId,
                b.vaccineId,
                b.stockRequestId,
                b.userId,
              );
              params[2] = item!.id;
            }
            // ADR-0045 etapa 4: cada perda entra em um descarte ativo só (o controle lança um movimento novo).
            if (table === 'stock_disposal_items') {
              params[2] = await postStock(tx, {
                unitId: b.unitId,
                lotId: b.applicationLotId,
                kind: 'opening',
                onHand: 1,
                requestId: b.stockRequestId,
                recordedBy: b.userId,
              });
            }
            // A reserva aponta uma dose reservada agora no lote (cada reserva, o seu movimento).
            if (table === 'appointment_reservations') {
              await postStock(tx, {
                unitId: b.unitId,
                lotId: b.applicationLotId,
                kind: 'opening',
                onHand: 1,
                requestId: b.stockRequestId,
                recordedBy: b.userId,
              });
              params[4] = await postStock(tx, {
                unitId: b.unitId,
                lotId: b.applicationLotId,
                kind: 'reserve',
                reserved: 1,
                recordedBy: b.userId,
              });
            }
            // ADR-0054: os itens entram na mesma transação da nota deles.
            if (table === 'nfe_document_items') {
              const [noteSql, ...noteParams] = documentInsert(b, 503);
              const [note] = await tx.$queryRawUnsafe<{ id: string }[]>(`${noteSql} RETURNING id`, ...noteParams);
              params[1] = note!.id;
            }
            // ADR-0054 §14: a decisão é sobre uma perda que ainda não tem outra.
            if (table === 'fiscal_credit_loss_reviews') params[1] = await perderInsumo(tx, b);
            // ADR-0060: a foto e a bula são uma por apresentação; o controle usa uma apresentação nova.
            if (table === 'vaccine_product_images' || table === 'vaccine_product_leaflets') {
              const [productSql, ...productParams] = inserts.vaccine_products(b);
              const [product] = await tx.$queryRawUnsafe<{ id: string }[]>(
                `${productSql} RETURNING id`,
                ...productParams,
              );
              params[1] = product!.id;
            }
            // ADR-0054 §12: o envio do fixture já tem o insumo dele; aqui vai outro.
            if (table === 'stock_transfer_consumables') {
              params[2] = await criarInsumo(tx, b, 'Agulha de teste');
            }
            // M10a: o item entra num pedido novo (o do fixture já tem a apresentação); a ligação aponta uma saída nova.
            if (table === 'stock_transfer_items') {
              const [requestSql, ...requestParams] = inserts.stock_transfers(b);
              const [created] = await tx.$queryRawUnsafe<{ id: string }[]>(
                `${requestSql} RETURNING id`,
                ...requestParams,
              );
              params[1] = created!.id;
            }
            if (table === 'stock_transfer_movements') {
              params[1] = await postStock(tx, {
                unitId: b.unitId,
                lotId: b.transferLotId,
                kind: 'transfer_out',
                onHand: -1,
                reason: 'transfer',
                recordedBy: b.userId,
              });
            }
            // M10c: cada linha do acerto é de um movimento (o controle cria uma entrada nova no destino); a ligação e o
            // par entram num fechamento novo, com uma linha nova ligada (o do fixture já tem a dele).
            if (table === 'intercompany_entries') {
              params[6] = await postStock(tx, {
                unitId: b.otherUnitId,
                lotId: b.transferLotId,
                kind: 'transfer_in',
                onHand: 1,
                reason: 'transfer',
                recordedBy: b.userId,
              });
              await tx.stockTransferMovement.create({
                data: { tenantId: b.tenantId, movementId: params[6] as string, lineId: b.crossLineId, role: 'found' },
              });
            }
            if (table === 'intercompany_closing_entries' || table === 'intercompany_closing_pairs') {
              const entryId = await newIntercompanyEntry(tx, b);
              const closingId = await newIntercompanyClosing(tx, b, 98, '2099-12-01');
              params[1] = closingId;
              if (table === 'intercompany_closing_entries') params[2] = entryId;
              else {
                await tx.intercompanyClosingEntry.create({ data: { tenantId: b.tenantId, closingId, entryId } });
              }
            }
            if (table === 'finance_settlements') {
              const [batchSql, ...batchParams] = inserts.finance_settlement_batches(b);
              const [created] = await tx.$queryRawUnsafe<{ id: string }[]>(`${batchSql} RETURNING id`, ...batchParams);
              params[1] = created!.id;
            }
            await tx.$executeRawUnsafe(sql, ...params);
            throw rollback;
          }),
        );
        expect(error).toContain('rollback');
      },
    );
  });

  describe('FKs compostas impedem vínculo entre tenants', () => {
    it('unidade do A não aponta para CNPJ do B', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          tx.unit.create({
            data: {
              tenantId: a.tenantId,
              legalEntityId: b.legalEntityId,
              name: 'Cruzada',
              code: 'CRZ-01',
              city: 'Natal',
              uf: 'RN',
              timezone: 'America/Fortaleza',
            },
          }),
        ),
      );
      expect(error).toMatch(/units_tenant_id_legal_entity_id_fkey|foreign key/i);
    });

    it('vínculo do A não usa papel do B', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) =>
            tx.$executeRaw`INSERT INTO memberships (tenant_id, user_id, role_id, unit_id)
                         VALUES (${a.tenantId}::uuid, ${a.user2Id}::uuid, ${b.networkRoleId}::uuid, NULL)`,
        ),
      );
      expect(error).toMatch(/memberships_tenant_id_role_id_fkey|foreign key/i);
    });

    it('vínculo do A não usa unidade do B', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) =>
            tx.$executeRaw`INSERT INTO memberships (tenant_id, user_id, role_id, unit_id)
                         VALUES (${a.tenantId}::uuid, ${a.user2Id}::uuid, ${a.unitRoleId}::uuid, ${b.unitId}::uuid)`,
        ),
      );
      expect(error).toMatch(/memberships_tenant_id_unit_id_fkey|foreign key/i);
    });

    it('sessão do A não tem unidade ativa do B', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) =>
            tx.$executeRaw`UPDATE sessions SET active_unit_id = ${b.unitId}::uuid WHERE id = ${a.sessionId}::uuid`,
        ),
      );
      expect(error).toMatch(/sessions_tenant_id_active_unit_id_fkey|foreign key/i);
    });

    it('evento de auditoria do A não referencia unidade do B', async () => {
      const error = await dbError(
        asTenant(
          a,
          (tx) =>
            tx.$executeRaw`INSERT INTO audit_events (tenant_id, action, outcome, unit_id, unit_name)
                         VALUES (${a.tenantId}::uuid, 'unit.updated', 'success', ${b.unitId}::uuid, 'X')`,
        ),
      );
      expect(error).toMatch(/audit_events_tenant_id_unit_id_fkey|foreign key/i);
    });
  });

  describe('regras do banco', () => {
    it('papel de unidade não recebe permissão só de rede (gatilho)', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          tx.rolePermission.create({
            data: { tenantId: a.tenantId, roleId: a.unitRoleId, permissionCode: 'admin.audit.read' },
          }),
        ),
      );
      expect(error).toMatch(/só de rede/);
    });

    it('vínculo coerente com o escopo do papel (gatilho)', async () => {
      const networkWithUnit = await dbError(
        asTenant(a, (tx) =>
          tx.membership.create({
            data: { tenantId: a.tenantId, userId: a.user2Id, roleId: a.networkRoleId, unitId: a.unitId },
          }),
        ),
      );
      expect(networkWithUnit).toMatch(/papel de rede não pode ser vinculado/);
      const unitWithoutUnit = await dbError(
        asTenant(a, (tx) =>
          tx.membership.create({
            data: { tenantId: a.tenantId, userId: a.user2Id, roleId: a.unitRoleId, unitId: null },
          }),
        ),
      );
      expect(unitWithoutUnit).toMatch(/exige uma unidade/);
    });

    it('vínculo de rede repetido é recusado (UNIQUE NULLS NOT DISTINCT)', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          tx.membership.create({
            data: { tenantId: a.tenantId, userId: a.userId, roleId: a.networkRoleId, unitId: null },
          }),
        ),
      );
      expect(error).toMatch(/memberships_tenant_id_user_id_role_id_unit_id_key|unique/i);
    });

    it('escopo do papel não muda depois de criado (gatilho)', async () => {
      const error = await dbError(
        asTenant(a, (tx) => tx.role.update({ where: { id: a.unitRoleId }, data: { scope: 'network' } })),
      );
      expect(error).toMatch(/escopo de um papel não pode ser alterado/);
    });

    it('nome de papel é único por tenant sem diferenciar maiúsculas, e em NFC', async () => {
      const duplicated = await dbError(
        asTenant(a, (tx) => tx.role.create({ data: { tenantId: a.tenantId, name: 'REDE A', scope: 'network' } })),
      );
      expect(duplicated).toMatch(/roles_tenant_id_name_key|unique/i);

      const otherTenant = await asTenant(b, (tx) =>
        tx.role.create({ data: { tenantId: b.tenantId, name: 'REDE A', scope: 'network' }, select: { id: true } }),
      );
      expect(otherTenant.id).toBeTruthy();

      const decomposed = await dbError(
        asTenant(a, (tx) => tx.role.create({ data: { tenantId: a.tenantId, name: 'Geréncia', scope: 'unit' } })),
      );
      expect(decomposed).toMatch(/roles_name_nfc_check|check/i);
    });

    it('M15b: e-mail único por rede (sem diferenciar maiúsculas); outra rede pode ter o mesmo', async () => {
      const create = (fixture: TenantFixture, email: string) =>
        asTenant(fixture, (tx) =>
          tx.user.create({
            data: {
              tenantId: fixture.tenantId,
              email,
              name: 'Mesmo E-mail',
              passwordHash: FAKE_PASSWORD_HASH,
              mustChangePassword: false,
            },
            select: { id: true },
          }),
        );
      const error = await dbError(create(a, a.email.toUpperCase()));
      expect(error).toMatch(/users_tenant_id_email_key|unique/i);
      // O e-mail de um usuário do B entra no A (cada rede com a própria conta) e some no fim do teste.
      const created = await create(a, b.email.toUpperCase());
      await runInTenantTransaction(
        owner,
        { tenantId: a.tenantId },
        (tx) => tx.$executeRaw`DELETE FROM users WHERE id = ${created.id}::uuid`,
      );
    });

    it('CNPJ: dígitos verificadores conferidos no banco; alfanumérico válido é aceito', async () => {
      const invalid = await dbError(
        asTenant(a, (tx) =>
          tx.legalEntity.create({ data: { tenantId: a.tenantId, cnpj: '11222333000182', corporateName: 'DV errado' } }),
        ),
      );
      expect(invalid).toMatch(/legal_entities_cnpj_check|check/i);
      const alnum = await asTenant(a, (tx) =>
        tx.legalEntity.create({
          data: { tenantId: a.tenantId, cnpj: '12ABC34501DE35', corporateName: 'Alfanumérica Ltda' },
          select: { cnpj: true },
        }),
      );
      expect(alnum.cnpj).toBe('12ABC34501DE35');
    });

    it('usuário com senha provisória precisa de validade', async () => {
      const error = await dbError(
        asTenant(a, (tx) =>
          tx.user.create({
            data: {
              tenantId: a.tenantId,
              email: 'sem.validade@exemplo.test',
              name: 'Sem validade',
              passwordHash: FAKE_PASSWORD_HASH,
              mustChangePassword: true,
            },
          }),
        ),
      );
      expect(error).toMatch(/users_temporary_password_check|check/i);
    });
  });

  describe('privilégios do papel da aplicação', () => {
    it('catálogo de permissões: sl_app não insere, altera nem apaga', async () => {
      for (const sql of [
        `INSERT INTO permissions (code, module, description, sensitive, network_only) VALUES ('x.read', 'x', 'X', false, false)`,
        `UPDATE permissions SET description = description`,
        `DELETE FROM permissions WHERE code = 'crm.read'`,
      ]) {
        expect(await dbError(app.$executeRawUnsafe(sql))).toMatch(/permission denied/);
      }
    });

    it('auditoria: sl_app só insere e lê; UPDATE/DELETE negados por privilégio', async () => {
      const update = await dbError(
        asTenant(
          a,
          (tx) => tx.$executeRaw`UPDATE audit_events SET outcome = 'failure' WHERE id = ${a.auditEventId}::uuid`,
        ),
      );
      expect(update).toMatch(/permission denied/);
      const remove = await dbError(
        asTenant(a, (tx) => tx.$executeRaw`DELETE FROM audit_events WHERE id = ${a.auditEventId}::uuid`),
      );
      expect(remove).toMatch(/permission denied/);
    });

    it('auditoria: nem o dono altera ou apaga eventos (gatilho append-only)', async () => {
      const asOwner = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
        runInTenantTransaction(owner, { tenantId: a.tenantId }, fn);
      const update = await dbError(
        asOwner((tx) => tx.$executeRaw`UPDATE audit_events SET outcome = 'failure' WHERE id = ${a.auditEventId}::uuid`),
      );
      expect(update).toMatch(/somente inserção/);
      const remove = await dbError(
        asOwner((tx) => tx.$executeRaw`DELETE FROM audit_events WHERE id = ${a.auditEventId}::uuid`),
      );
      expect(remove).toMatch(/somente inserção/);
      const kept = await asTenant(a, (tx) => tx.auditEvent.findUnique({ where: { id: a.auditEventId } }));
      expect(kept?.outcome).toBe('success');
    });

    it('sl_app não acessa a tabela de controle do Prisma', async () => {
      expect(await dbError(app.$queryRawUnsafe('SELECT count(*) FROM _prisma_migrations'))).toMatch(
        /permission denied/,
      );
    });
  });
});
