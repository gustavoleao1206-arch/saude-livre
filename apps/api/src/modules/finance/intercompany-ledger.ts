import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/*
 * Razão do acerto entre CNPJs (M10c, ADR-0030). API pública do módulo para a aplicação (o repasse da dose aplicada em
 * outro CNPJ e o estorno dele) e para a transferência (o custo da entrada no destino entre CNPJs). Tudo na transação de
 * quem chama, que já tem a trava de linha e a `Idempotency-Key`; o banco confere de novo (`intercompany_entries_guard`).
 */

export interface IntercompanyConfig {
  readonly enabled: boolean;
  /** Taxa por dose em reais, com 2 casas. */
  readonly feePerDose: string;
  /** 0 sem configuração gravada. */
  readonly version: number;
  readonly updatedAt: Date | null;
  readonly updatedBy: string | null;
}

const DEFAULT_CONFIG: IntercompanyConfig = {
  enabled: false,
  feePerDose: '0.00',
  version: 0,
  updatedAt: null,
  updatedBy: null,
};

/**
 * A configuração da rede. `share` trava a linha para a taxa não mudar no meio do lançamento; `update`, para gravar.
 * Sem linha, a chave está desligada e a taxa é zero.
 */
export async function intercompanyConfig(
  tx: TenantTransactionClient,
  lock: 'share' | 'update' | null = null,
): Promise<IntercompanyConfig> {
  const rows =
    lock === 'update'
      ? await tx.$queryRaw<Row[]>`
          SELECT cross_entity_enabled, fee_per_dose::text AS fee, version, updated_at, updated_by
            FROM intercompany_settings FOR UPDATE`
      : lock === 'share'
        ? await tx.$queryRaw<Row[]>`
          SELECT cross_entity_enabled, fee_per_dose::text AS fee, version, updated_at, updated_by
            FROM intercompany_settings FOR SHARE`
        : await tx.$queryRaw<Row[]>`
          SELECT cross_entity_enabled, fee_per_dose::text AS fee, version, updated_at, updated_by
            FROM intercompany_settings`;
  const row = rows[0];
  if (!row) return DEFAULT_CONFIG;
  return {
    enabled: row.cross_entity_enabled,
    feePerDose: row.fee,
    version: row.version,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}
interface Row {
  cross_entity_enabled: boolean;
  fee: string;
  version: number;
  updated_at: Date;
  updated_by: string;
}

/** A transferência entre CNPJs só sai com a chave da rede ligada (pergunta Q4 do ADR-0030). */
export async function assertCrossEntityAllowed(tx: TenantTransactionClient): Promise<void> {
  if (!(await intercompanyConfig(tx, 'share')).enabled) throw new ProblemException('stock.transfer_other_entity');
}

/** Primeiro dia do mês do instante no fuso ("AAAA-MM-01"). */
export function competenceDate(timezone: string, at: Date): string {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
  return `${day.slice(0, 7)}-01`;
}

/**
 * Custo por dose do lote: a média ponderada pelos recebimentos (a mesma do painel e dos relatórios). Lote sem custo de
 * entrada (saldo inicial ou bonificação) dá zero. Texto com 4 casas.
 */
async function lotUnitCost(tx: TenantTransactionClient, lotId: string): Promise<string> {
  const [row] = await tx.$queryRaw<{ cost: string }[]>`
    SELECT coalesce(round(sum(ril.doses * ri.unit_cost_per_dose) / NULLIF(sum(ril.doses), 0), 4), 0)::numeric(14, 4)::text
           AS cost
      FROM stock_receipt_item_lots ril
      JOIN stock_receipt_items ri ON ri.tenant_id = ril.tenant_id AND ri.id = ril.receipt_item_id
     WHERE ril.lot_id = ${lotId}::uuid`;
  return row?.cost ?? '0.0000';
}

interface EntryInput {
  readonly tenantId: string;
  readonly kind: 'dose' | 'transfer';
  readonly reversesEntryId: string | null;
  readonly creditorLegalEntityId: string;
  readonly debtorLegalEntityId: string;
  readonly creditorUnitId: string;
  readonly debtorUnitId: string;
  readonly applicationId: string | null;
  readonly transferLineId: string | null;
  readonly stockMovementId: string;
  readonly lotId: string;
  readonly doses: number;
  readonly unitCost: string;
  readonly feePerDose: string;
  readonly competence: string;
  readonly occurredAt: Date;
  readonly recordedBy: string;
}

/** Grava a linha com o valor calculado no banco (a mesma conta do CHECK: `round(doses × custo, 2) + doses × taxa`). */
async function insertEntry(tx: TenantTransactionClient, e: EntryInput): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO intercompany_entries (
      tenant_id, kind, reverses_entry_id, creditor_legal_entity_id, debtor_legal_entity_id, creditor_unit_id,
      debtor_unit_id, application_id, transfer_line_id, stock_movement_id, lot_id, doses, unit_cost, fee_per_dose,
      amount, competence, occurred_at, recorded_by)
    VALUES (
      ${e.tenantId}::uuid, ${e.kind}, ${e.reversesEntryId}::uuid, ${e.creditorLegalEntityId}::uuid,
      ${e.debtorLegalEntityId}::uuid, ${e.creditorUnitId}::uuid, ${e.debtorUnitId}::uuid, ${e.applicationId}::uuid,
      ${e.transferLineId}::uuid, ${e.stockMovementId}::uuid, ${e.lotId}::uuid, ${e.doses}::int,
      ${e.unitCost}::numeric(14, 4), ${e.feePerDose}::numeric(14, 2),
      round(${e.doses}::int * ${e.unitCost}::numeric(14, 4), 2) + ${e.doses}::int * ${e.feePerDose}::numeric(14, 2),
      ${e.competence}::date, ${e.occurredAt}, ${e.recordedBy}::uuid)
    RETURNING id`;
  return row!.id;
}

interface ApplicationParties {
  lot_id: string;
  stock_movement_id: string;
  reversal_movement_id: string | null;
  unit_id: string;
  unit_entity: string;
  timezone: string;
  sale_unit_id: string;
  sale_entity: string;
  same_company: boolean;
}

/** ADR-0054: entre Matriz e Filial, que são a mesma empresa, não há acerto. */
async function sameCompany(tx: TenantTransactionClient, tenantId: string, a: string, b: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ same: boolean }[]>`
    SELECT same_company(${tenantId}::uuid, ${a}::uuid, ${b}::uuid) AS same`;
  return row!.same;
}

async function applicationParties(tx: TenantTransactionClient, applicationId: string): Promise<ApplicationParties> {
  const [row] = await tx.$queryRaw<ApplicationParties[]>`
    SELECT a.lot_id, a.stock_movement_id, a.reversal_movement_id, a.unit_id, ua.legal_entity_id AS unit_entity,
           ua.timezone, s.unit_id AS sale_unit_id, s.legal_entity_id AS sale_entity,
           same_company(a.tenant_id, ua.legal_entity_id, s.legal_entity_id) AS same_company
      FROM vaccine_applications a
      JOIN units ua ON ua.tenant_id = a.tenant_id AND ua.id = a.unit_id
      JOIN dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
      JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
     WHERE a.id = ${applicationId}::uuid`;
  if (!row) throw new Error('aplicação não encontrada para o repasse');
  return row;
}

/**
 * Repasse da dose aplicada em outro CNPJ (M10-5): o CNPJ da venda deve ao CNPJ que aplicou o custo do lote mais a taxa
 * da rede na hora. No mesmo CNPJ ou na mesma empresa (ADR-0054), nada. Devolve o id da linha (ou nulo).
 *
 * ADR-0068: na correção do registro, a dose é a mesma. A linha nova repete a taxa do original e, no mesmo lote, o custo: as
 * três se anulam na conta. Sem linha no original, a correção também não cria.
 */
export async function postDoseRepasse(
  tx: TenantTransactionClient,
  input: { tenantId: string; applicationId: string; rectifiesId?: string; now: Date; recordedBy: string },
): Promise<string | null> {
  const p = await applicationParties(tx, input.applicationId);
  if (p.same_company) return null;
  let corrected: { lot_id: string; unit_cost: string; fee: string } | undefined;
  if (input.rectifiesId) {
    [corrected] = await tx.$queryRaw<{ lot_id: string; unit_cost: string; fee: string }[]>`
      SELECT lot_id, unit_cost::text AS unit_cost, fee_per_dose::text AS fee FROM intercompany_entries
       WHERE application_id = ${input.rectifiesId}::uuid AND reverses_entry_id IS NULL`;
    if (!corrected) return null;
  }
  const feePerDose = corrected?.fee ?? (await intercompanyConfig(tx, 'share')).feePerDose;
  return insertEntry(tx, {
    tenantId: input.tenantId,
    kind: 'dose',
    reversesEntryId: null,
    creditorLegalEntityId: p.unit_entity,
    debtorLegalEntityId: p.sale_entity,
    creditorUnitId: p.unit_id,
    debtorUnitId: p.sale_unit_id,
    applicationId: input.applicationId,
    transferLineId: null,
    stockMovementId: p.stock_movement_id,
    lotId: p.lot_id,
    doses: 1,
    unitCost: corrected?.lot_id === p.lot_id ? corrected.unit_cost : await lotUnitCost(tx, p.lot_id),
    feePerDose,
    competence: competenceDate(p.timezone, input.now),
    occurredAt: input.now,
    recordedBy: input.recordedBy,
  });
}

/**
 * Estorno do repasse junto com o estorno da aplicação: a linha contrária (doses e valor negativos, o mesmo custo e a
 * mesma taxa), no mês do estorno. Sem repasse original (mesmo CNPJ), nada.
 */
export async function reverseDoseRepasse(
  tx: TenantTransactionClient,
  input: { tenantId: string; applicationId: string; now: Date; recordedBy: string },
): Promise<string | null> {
  const [original] = await tx.$queryRaw<
    {
      id: string;
      creditor_legal_entity_id: string;
      debtor_legal_entity_id: string;
      creditor_unit_id: string;
      debtor_unit_id: string;
      lot_id: string;
      doses: number;
      unit_cost: string;
      fee: string;
    }[]
  >`
    SELECT id, creditor_legal_entity_id, debtor_legal_entity_id, creditor_unit_id, debtor_unit_id, lot_id, doses,
           unit_cost::text AS unit_cost, fee_per_dose::text AS fee
      FROM intercompany_entries
     WHERE application_id = ${input.applicationId}::uuid AND reverses_entry_id IS NULL`;
  if (!original) return null;
  const p = await applicationParties(tx, input.applicationId);
  if (!p.reversal_movement_id) throw new Error('estorno do repasse antes do estorno da aplicação');
  return insertEntry(tx, {
    tenantId: input.tenantId,
    kind: 'dose',
    reversesEntryId: original.id,
    creditorLegalEntityId: original.creditor_legal_entity_id,
    debtorLegalEntityId: original.debtor_legal_entity_id,
    creditorUnitId: original.creditor_unit_id,
    debtorUnitId: original.debtor_unit_id,
    applicationId: input.applicationId,
    transferLineId: null,
    stockMovementId: p.reversal_movement_id,
    lotId: original.lot_id,
    doses: -original.doses,
    unitCost: original.unit_cost,
    feePerDose: original.fee,
    competence: competenceDate(p.timezone, input.now),
    occurredAt: input.now,
    recordedBy: input.recordedBy,
  });
}

/**
 * Custo da entrada no destino de uma transferência entre CNPJs (M10-6): o destino deve à origem o custo das doses que
 * entraram (recebidas ou encontradas). A perda em trânsito e o que ficou na origem não lançam nada (pergunta Q1). Entre
 * Matriz e Filial, nada (ADR-0054): o custo acompanha a dose no estoque.
 */
export async function postTransferRepasse(
  tx: TenantTransactionClient,
  input: {
    tenantId: string;
    transfer: { fromUnitId: string; toUnitId: string; fromLegalEntityId: string; toLegalEntityId: string };
    destinationTimezone: string;
    lineId: string;
    lotId: string;
    movementId: string;
    doses: number;
    now: Date;
    recordedBy: string;
  },
): Promise<string | null> {
  const t = input.transfer;
  if (input.doses <= 0 || (await sameCompany(tx, input.tenantId, t.fromLegalEntityId, t.toLegalEntityId))) return null;
  return insertEntry(tx, {
    tenantId: input.tenantId,
    kind: 'transfer',
    reversesEntryId: null,
    creditorLegalEntityId: t.fromLegalEntityId,
    debtorLegalEntityId: t.toLegalEntityId,
    creditorUnitId: t.fromUnitId,
    debtorUnitId: t.toUnitId,
    applicationId: null,
    transferLineId: input.lineId,
    stockMovementId: input.movementId,
    lotId: input.lotId,
    doses: input.doses,
    unitCost: await lotUnitCost(tx, input.lotId),
    feePerDose: '0.00',
    competence: competenceDate(input.destinationTimezone, input.now),
    occurredAt: input.now,
    recordedBy: input.recordedBy,
  });
}
