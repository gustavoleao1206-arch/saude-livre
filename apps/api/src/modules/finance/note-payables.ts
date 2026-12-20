import { randomUUID } from 'node:crypto';
import {
  centsToMoney,
  FINANCE_TITLE_ORIGIN_LABELS,
  type FinanceNotePayable,
  type FinanceTitleFlag,
  type FinanceTitleStatus,
  INVOICE_TOTAL_TOLERANCE_CENTS,
  moneyToCents,
  type Withholding,
  withholdingsCents,
} from '@sl/contracts';
import type { actorOf } from '../../core/audit/actor.js';
import type { AuditService } from '../../core/audit/audit.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { storedWithholdings } from './withholdings.js';

/*
 * ADR-0054 §13: a nota recebida vira conta a pagar "a conferir", na origem `received_note`. A NFS-e do Ambiente Nacional
 * gera uma conta sem vencimento; a NF-e de compra que não entrou no estoque, uma por duplicata. O Financeiro confere a
 * categoria, o vencimento e o valor, e outra pessoa aprova, como em toda conta a pagar.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Distância entre a emissão da nota e a conta já lançada para o mesmo valor parecer a mesma despesa. */
const DUPLICATE_DAYS = 45;
const dateColumn = (v: string): Date => new Date(`${v}T00:00:00Z`);
const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(v.toFixed(2));

/** Quem lança: a pessoa (pelo botão da nota) ou ninguém (a busca no Ambiente Nacional). */
export type NotePayableActor =
  ReturnType<typeof actorOf> | { readonly tenantId: string; readonly outcome: 'success'; readonly actorUserId: null };
const SYSTEM = (tenantId: string): NotePayableActor => ({ tenantId, outcome: 'success', actorUserId: null });

interface Issuer {
  readonly cnpj: string | null;
  readonly name: string | null;
}
interface PayablePart {
  readonly documentNumber: string;
  readonly description: string;
  readonly dueOn: Date | null;
  /** O bruto; `withholdings` é a parte dele que se retém do prestador (ADR-0057 §5). */
  readonly cents: bigint;
  readonly withholdings?: readonly Withholding[];
}
interface PayableInput {
  readonly tenantId: string;
  readonly unitId: string;
  readonly legalEntityId: string;
  readonly issuer: Issuer;
  readonly number: string;
  readonly issuedOn: Date;
  readonly parts: readonly PayablePart[];
  readonly flags: readonly FinanceTitleFlag[];
  readonly source: { readonly distributionDocumentId: string } | { readonly nfeDocumentId: string };
  readonly by: string | null;
  readonly actor: NotePayableActor;
}

/** Uma nota por vez: dois lançamentos da mesma nota, ou o lançamento e o recebimento no estoque, esperam um pelo outro. */
export async function lockNotePayables(tx: TenantTransactionClient, tenantId: string, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:note-payable:${tenantId}:${key}`}))`;
}

/**
 * Parece já lançada: no mesmo CNPJ, uma conta a pagar valendo, do mesmo fornecedor com o mesmo número ou valor, ou sem
 * fornecedor no cadastro e com o mesmo valor, em data próxima. É só um aviso para quem confere.
 */
async function looksDuplicated(
  tx: TenantTransactionClient,
  input: PayableInput,
  supplierId: string | null,
): Promise<boolean> {
  const near = {
    gte: new Date(input.issuedOn.getTime() - DUPLICATE_DAYS * DAY_MS),
    lte: new Date(input.issuedOn.getTime() + DUPLICATE_DAYS * DAY_MS),
  };
  const total = input.parts.reduce((sum, p) => sum + p.cents, 0n);
  // A conta lançada à mão pode estar pelo líquido.
  const net = input.parts.map((p) => p.cents - withholdingsCents(p.withholdings ?? []));
  const amounts = [...new Set([total, ...input.parts.map((p) => p.cents), ...net])].map(centsToMoney);
  const sameAmount = { amount: { in: amounts }, OR: [{ dueOn: near }, { dueOn: null, issuedOn: near }] };
  const found = await tx.financeTitle.findFirst({
    where: {
      legalEntityId: input.legalEntityId,
      direction: 'payable',
      status: { not: 'cancelled' },
      origin: { in: ['manual', 'stock_receipt', 'legacy', 'received_note'] },
      OR: [
        ...(supplierId
          ? [
              {
                supplierId,
                OR: [
                  { documentNumber: input.number },
                  { documentNumber: { startsWith: `${input.number}/` } },
                  { AND: [sameAmount] },
                ],
              },
            ]
          : []),
        { supplierId: null, AND: [sameAmount] },
      ],
    },
    select: { id: true },
  });
  return found !== null;
}

async function issue(tx: TenantTransactionClient, audit: AuditService, input: PayableInput): Promise<string[]> {
  const supplier = input.issuer.cnpj
    ? await tx.supplier.findFirst({
        where: { cnpj: input.issuer.cnpj },
        select: { id: true, corporateName: true },
      })
    : null;
  const flags = new Set<FinanceTitleFlag>(input.flags);
  if (await looksDuplicated(tx, input, supplier?.id ?? null)) flags.add('possible_duplicate');
  const groupId = input.parts.length > 1 ? randomUUID() : null;
  const rows = input.parts.map((part, i) => ({
    tenantId: input.tenantId,
    id: randomUUID(),
    direction: 'payable',
    unitId: input.unitId,
    legalEntityId: input.legalEntityId,
    origin: 'received_note',
    ...input.source,
    ...(supplier
      ? { counterpartyKind: 'supplier', supplierId: supplier.id, counterpartyName: supplier.corporateName }
      : { counterpartyKind: 'other', counterpartyName: input.issuer.name ?? 'Emitente não identificado' }),
    documentNumber: part.documentNumber.slice(0, 60),
    description: part.description.slice(0, 300),
    issuedOn: input.issuedOn,
    dueOn: part.dueOn,
    amount: centsToMoney(part.cents),
    withholdings: storedWithholdings(part.withholdings ?? []),
    installmentNumber: i + 1,
    installmentCount: input.parts.length,
    groupId,
    flags: [...flags],
    status: 'to_review',
    createdBy: input.by,
  }));
  await tx.financeTitle.createMany({ data: rows });
  await audit.record(
    {
      ...input.actor,
      unitId: input.unitId,
      unitName: null,
      action: 'finance.title_created',
      entityType: 'finance_title',
      entityId: rows[0]!.id,
      entityLabel: `A pagar · ${FINANCE_TITLE_ORIGIN_LABELS.received_note} · ${input.number}`,
      changes: {
        direction: 'payable',
        origin: 'received_note',
        unitId: input.unitId,
        amount: centsToMoney(input.parts.reduce((sum, p) => sum + p.cents, 0n)),
        installments: rows.length,
        titleIds: rows.map((r) => r.id),
        ...input.source,
      },
    },
    tx,
  );
  return rows.map((r) => r.id);
}

export interface ServiceNoteForPayable {
  readonly id: string;
  readonly tenantId: string;
  readonly legalEntityId: string;
  readonly number: string;
  readonly accessKey: string;
  /** `AAAA-MM-DD`, no horário de Brasília. */
  readonly issuedOn: string;
  readonly issuer: Issuer;
  /** O bruto, com as retenções que a nota traz. */
  readonly payable: { readonly amount: string; readonly withholdings: readonly Withholding[] };
}

/** A conta da NFS-e recebida (uma, sem vencimento); nulo quando ela já tem conta, o valor é zero ou falta a unidade. */
export async function issueServiceNotePayable(
  tx: TenantTransactionClient,
  audit: AuditService,
  note: ServiceNoteForPayable,
  by: { readonly userId: string; readonly actor: NotePayableActor } | null,
): Promise<'issued' | 'exists' | 'not_payable'> {
  const amount = moneyToCents(note.payable.amount);
  if (amount <= 0n) return 'not_payable';
  await lockNotePayables(tx, note.tenantId, note.accessKey);
  const existing = await tx.financeTitle.findFirst({
    where: { distributionDocumentId: note.id, status: { not: 'cancelled' } },
    select: { id: true },
  });
  if (existing) return 'exists';
  // A nota é do CNPJ, e a conta é de uma unidade: a primeira ativa do CNPJ.
  const unit = await tx.unit.findFirst({
    where: { legalEntityId: note.legalEntityId, status: 'active' },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  if (!unit) return 'not_payable';
  await issue(tx, audit, {
    tenantId: note.tenantId,
    unitId: unit.id,
    legalEntityId: note.legalEntityId,
    issuer: note.issuer,
    number: note.number,
    issuedOn: dateColumn(note.issuedOn),
    parts: [
      {
        documentNumber: note.number,
        description: `Nota de serviço nº ${note.number}`,
        dueOn: null,
        cents: amount,
        withholdings: note.payable.withholdings,
      },
    ],
    flags: [],
    source: { distributionDocumentId: note.id },
    by: by?.userId ?? null,
    actor: by?.actor ?? SYSTEM(note.tenantId),
  });
  return 'issued';
}

/**
 * A NFS-e foi cancelada ou substituída no Ambiente Nacional: a conta ainda não paga é cancelada; a já paga, inteira ou em
 * parte, ganha a marca `note_cancelled` (a nota substituta traz a conta dela).
 */
export async function cancelServiceNotePayables(
  tx: TenantTransactionClient,
  audit: AuditService,
  tenantId: string,
  notes: readonly { readonly id: string; readonly status: 'cancelled' | 'substituted' }[],
  now: Date,
): Promise<void> {
  if (notes.length === 0) return;
  const ids = notes.map((n) => n.id);
  await tx.$queryRaw`
    SELECT id FROM finance_titles WHERE distribution_document_id = ANY(${ids}::uuid[]) AND status <> 'cancelled'
     ORDER BY id FOR UPDATE`;
  const titles = await tx.financeTitle.findMany({
    where: { distributionDocumentId: { in: ids }, status: { not: 'cancelled' } },
    orderBy: { id: 'asc' },
  });
  for (const title of titles) {
    const substituted = notes.find((n) => n.id === title.distributionDocumentId)?.status === 'substituted';
    if (cents(title.settledAmount) > 0n || !['to_review', 'open', 'approved'].includes(title.status)) {
      if (title.flags.includes('note_cancelled')) continue;
      await tx.financeTitle.update({
        where: { id: title.id },
        data: { flags: [...title.flags, 'note_cancelled'], version: { increment: 1 } },
      });
      continue;
    }
    const reason = `Nota ${substituted ? 'substituída' : 'cancelada'} no Ambiente Nacional`;
    await tx.financeTitle.update({
      where: { id: title.id },
      data: {
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: null,
        cancelReason: reason,
        version: { increment: 1 },
      },
    });
    await audit.record(
      {
        ...SYSTEM(tenantId),
        unitId: title.unitId,
        unitName: null,
        action: 'finance.title_cancelled',
        entityType: 'finance_title',
        entityId: title.id,
        entityLabel: `A pagar · ${FINANCE_TITLE_ORIGIN_LABELS.received_note} · ${title.documentNumber ?? ''}`,
        changes: { reason },
      },
      tx,
    );
  }
}

export interface GoodsNoteForPayable {
  readonly id: string;
  readonly tenantId: string;
  readonly legalEntityId: string;
  readonly unitId: string;
  readonly number: number;
  readonly series: number;
  readonly accessKey: string;
  readonly issuedOn: string;
  readonly issuer: Issuer;
  readonly total: string;
  readonly installments: readonly {
    readonly number: string | null;
    readonly dueOn: string | null;
    readonly amount: string;
  }[];
}

/** As contas da NF-e de compra sem recebimento no estoque: uma por duplicata, ou uma sem vencimento pelo total da nota. */
export async function issueGoodsNotePayables(
  tx: TenantTransactionClient,
  audit: AuditService,
  note: GoodsNoteForPayable,
  by: { readonly userId: string; readonly actor: NotePayableActor },
): Promise<'issued' | 'exists' | 'received' | 'not_payable'> {
  await lockNotePayables(tx, note.tenantId, note.accessKey);
  if ((await goodsNotePayables(tx, note)).length > 0) return 'exists';
  // A que entrou no estoque teve a conta lançada lá: sem nenhuma valendo, era bonificação ou alguém a cancelou.
  const receipt = await tx.stockReceipt.findFirst({
    where: { invoiceKey: note.accessKey, reversedAt: null },
    select: { id: true },
  });
  if (receipt) return 'received';
  const total = moneyToCents(note.total);
  const installments = note.installments
    .map((d) => ({ ...d, cents: moneyToCents(d.amount) }))
    .filter((d) => d.cents > 0n);
  if (total <= 0n && installments.length === 0) return 'not_payable';
  const invoice = `Nota fiscal nº ${String(note.number)} (série ${String(note.series)})`;
  const sum = installments.reduce((acc, d) => acc + d.cents, 0n);
  const diff = sum - total;
  const mismatch =
    installments.length > 0 && (diff > INVOICE_TOTAL_TOLERANCE_CENTS || diff < -INVOICE_TOTAL_TOLERANCE_CENTS);
  await issue(tx, audit, {
    tenantId: note.tenantId,
    unitId: note.unitId,
    legalEntityId: note.legalEntityId,
    issuer: note.issuer,
    number: String(note.number),
    issuedOn: dateColumn(note.issuedOn),
    parts: installments.length
      ? installments.map((d, i) => ({
          documentNumber: d.number ? `${String(note.number)}/${d.number}` : String(note.number),
          description:
            invoice + (installments.length > 1 ? ` · duplicata ${String(i + 1)}/${String(installments.length)}` : ''),
          dueOn: d.dueOn ? dateColumn(d.dueOn) : null,
          cents: d.cents,
        }))
      : [{ documentNumber: String(note.number), description: invoice, dueOn: null, cents: total }],
    flags: mismatch ? ['duplicates_mismatch'] : [],
    source: { nfeDocumentId: note.id },
    by: by.userId,
    actor: by.actor,
  });
  return 'issued';
}

/**
 * O recebimento no estoque de uma nota que já tem conta própria não lança outra: as marcas do recebimento (recusa na
 * porta, quarentena) passam para as contas que existem. Devolve se há contas.
 */
export async function joinNotePayables(
  tx: TenantTransactionClient,
  tenantId: string,
  accessKey: string,
  flags: readonly FinanceTitleFlag[],
): Promise<boolean> {
  await lockNotePayables(tx, tenantId, accessKey);
  const note = await tx.nfeDocument.findFirst({ where: { accessKey }, select: { id: true } });
  if (!note) return false;
  await tx.$queryRaw`
    SELECT id FROM finance_titles WHERE nfe_document_id = ${note.id}::uuid AND status <> 'cancelled' ORDER BY id FOR UPDATE`;
  const titles = await tx.financeTitle.findMany({
    where: { nfeDocumentId: note.id, status: { not: 'cancelled' } },
    select: { id: true, flags: true },
  });
  for (const title of titles) {
    const missing = flags.filter((f) => !title.flags.includes(f));
    if (missing.length === 0) continue;
    await tx.financeTitle.update({
      where: { id: title.id },
      data: { flags: [...title.flags, ...missing], version: { increment: 1 } },
    });
  }
  return titles.length > 0;
}

const PAYABLE_SELECT = {
  id: true,
  unitId: true,
  status: true,
  dueOn: true,
  amount: true,
  installmentNumber: true,
  installmentCount: true,
} as const;
type PayableRow = {
  id: string;
  status: string;
  dueOn: Date | null;
  amount: { toFixed(d: number): string };
  installmentNumber: number;
  installmentCount: number;
};
export const notePayableView = (row: PayableRow): FinanceNotePayable => ({
  id: row.id,
  status: row.status as FinanceTitleStatus,
  dueOn: row.dueOn?.toISOString().slice(0, 10) ?? null,
  amount: row.amount.toFixed(2),
  installment: row.installmentNumber,
  installments: row.installmentCount,
});

/** As contas valendo da NF-e: as que nasceram dela e as do recebimento no estoque da mesma chave. */
export async function goodsNotePayables(
  tx: TenantTransactionClient,
  note: { readonly id: string; readonly accessKey: string },
) {
  const receipts = await tx.stockReceipt.findMany({ where: { invoiceKey: note.accessKey }, select: { id: true } });
  return tx.financeTitle.findMany({
    where: {
      status: { not: 'cancelled' },
      OR: [{ nfeDocumentId: note.id }, { stockReceiptId: { in: receipts.map((r) => r.id) } }],
    },
    orderBy: [{ createdAt: 'asc' }, { installmentNumber: 'asc' }],
    select: PAYABLE_SELECT,
  });
}

/** As contas valendo da NFS-e recebida. */
export async function serviceNotePayables(tx: TenantTransactionClient, noteId: string) {
  return tx.financeTitle.findMany({
    where: { distributionDocumentId: noteId, status: { not: 'cancelled' } },
    select: PAYABLE_SELECT,
  });
}
