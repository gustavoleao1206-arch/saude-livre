import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type BoletoApprovalOutcome,
  type BoletoGroupPlan,
  type BoletoIdentification,
  boletoIssueNeedsReason,
  type BoletoLinkOutcome,
  type BoletoReadSource,
  type BoletoStatus,
  boletoTitleOpen,
  centsToMoney,
  FINANCE_TITLE_EDITABLE_ORIGINS,
  FINANCE_TITLE_FILES_PER_TITLE,
  FINANCE_TITLE_PAYMENT_ONLY_ORIGINS,
  type FinanceBoleto,
  type FinanceBoletoRemovalRequestSchema,
  type FinanceBoletoReplacementRequestSchema,
  type FinanceObligation,
  type FinanceObligationSummary,
  type FinanceTitleOperation,
  type FinanceTitleScheduleRequestSchema,
  moneyToCents,
  parsePaymentCode,
  type ProblemCode,
  type TitleOperationKind,
  withholdingsCents,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { noChanges } from '../catalog/catalog.service.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { stampOf, userNames } from '../stock/stock-views.js';
import {
  type BoletoRow,
  cents,
  codeMark,
  dateColumn,
  dateOf,
  isLive,
  loadObligations,
  lockObligations,
  type Obligation,
  openOf,
  type ParcelPhoto,
  photoOf,
  photoTotals,
} from './finance-obligations.js';
import { sameDocument } from './finance-duplicates.js';
import { FinanceTitlesService, titleLabel } from './finance-titles.service.js';
import { assertPaymentCodesFree } from './payment-codes.js';
import { withholdingItems } from './withholdings.js';

export type ScheduleInput = z.output<typeof FinanceTitleScheduleRequestSchema>;
export type BoletoRemovalInput = z.output<typeof FinanceBoletoRemovalRequestSchema>;
export type BoletoReplacementInput = z.output<typeof FinanceBoletoReplacementRequestSchema>;
type OperationRow = Prisma.FinanceTitleOperationGetPayload<object>;
type TitleRow = Prisma.FinanceTitleGetPayload<object>;
/** Onde está cada boleto e a mudança que o trouxe. */
type BroughtBoleto = Pick<BoletoRow, 'titleId' | 'operationId'>;
/** Uma parcela do documento ligado pela tela anterior. */
export interface DocumentParcel {
  readonly dueOn: string | null;
  readonly amount: string;
  readonly paymentCode: string | null;
}

const EDITABLE = new Set<string>(FINANCE_TITLE_EDITABLE_ORIGINS);
const PAYMENT_ONLY = new Set<string>(FINANCE_TITLE_PAYMENT_ONLY_ORIGINS);
const MAX_SIMILAR = 10;

/** O que `finance_title_reschedule` recebe. */
type Change =
  | { readonly id: string; readonly version: number; readonly amount: string }
  | { readonly id: string; readonly version: number; readonly cancel: true }
  | { readonly id: string; readonly version: number; readonly reapprove: true }
  | { readonly from: string; readonly amount: string; readonly dueOn: string | null; readonly code: string | null };

/** O arquivo da conferência que passa para a conta. */
export interface LinkFile {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/** A conferência de onde vem o vínculo. */
export interface LinkDraft {
  readonly id: string;
  /** O motivo da divergência aceita. */
  readonly reason: string | null;
  readonly files: ReadonlyMap<string, LinkFile>;
  /** Arquivos sem boleto reconhecido, que também ficam na conta. */
  readonly loose: readonly string[];
}

const today = (): string => new Date().toISOString().slice(0, 10);
const brl = (value: bigint): string => {
  const [whole = '0', fraction = '00'] = centsToMoney(value).split('.');
  return `R$ ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fraction}`;
};
const photosOf = (value: unknown): ParcelPhoto[] => value as ParcelPhoto[];

/**
 * A compra inteira (ADR-0071): as parcelas, os boletos de cada uma e o histórico das mudanças. Tudo o que muda aqui distribui o
 * mesmo saldo. O valor e a situação das parcelas mudam só pela função `finance_title_reschedule`, que recusa qualquer diferença
 * no total ou no que falta pagar. Nada aprova, paga, lança despesa ou escreve no Contábil.
 */
@Injectable()
export class FinanceObligationsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly titles: FinanceTitlesService,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- leitura

  async get(auth: RequestAuth, titleId: string): Promise<FinanceObligation> {
    return this.db.run(async (tx) => {
      const [found] = await loadObligations(tx, [titleId], today());
      if (!found || !hasAt(auth.grants, found.plan.unitId, 'finance.read')) {
        throw new ProblemException('resource.not_found');
      }
      return this.view(tx, auth, found);
    });
  }

  /** Para a releitura da repetição: a compra da operação, ou do boleto. */
  async getByOperation(auth: RequestAuth, operationId: string): Promise<FinanceObligation> {
    const row = await this.db.run((tx) =>
      tx.financeTitleOperation.findUnique({ where: { id: operationId }, select: { titleId: true } }),
    );
    if (!row) throw new ProblemException('resource.not_found');
    return this.get(auth, row.titleId);
  }

  private async view(tx: TenantTransactionClient, auth: RequestAuth, o: Obligation): Promise<FinanceObligation> {
    const ids = o.rows.map((r) => r.id);
    const [operations, ended, drafts, items, similar] = await Promise.all([
      tx.financeTitleOperation.findMany({ where: { titleId: { in: ids } }, orderBy: { id: 'desc' } }),
      tx.financeBoleto.findMany({
        where: { titleId: { in: ids }, status: { not: 'active' } },
        orderBy: { id: 'desc' },
        take: 100,
      }),
      hasAt(auth.grants, o.plan.unitId, 'finance.write')
        ? tx.financeBoletoDraft.findMany({
            where: { targetTitleId: { in: ids }, status: 'open' },
            select: { id: true, updatedAt: true, updatedBy: true },
            orderBy: { updatedAt: 'desc' },
          })
        : [],
      this.titles.items(tx, o.rows.filter(isLive)),
      this.similar(tx, auth, o),
    ]);
    const names = await userNames(tx, [
      ...operations.map((x) => x.createdBy),
      ...[...ended, ...o.boletos.values()].flatMap((b) => [b.createdBy, b.endedBy]),
      ...drafts.map((d) => d.updatedBy),
    ]);
    const undone = new Map(operations.flatMap((x) => (x.undoesId ? [[x.undoesId, x.createdAt] as const] : [])));
    const last = operations.find((x) => x.kind !== 'undo' && !undone.has(x.id));
    const writable = hasAt(auth.grants, o.plan.unitId, 'finance.write');
    const free = o.plan.titles.filter((t) => t.status !== 'cancelled' && !t.boleto && t.barcode === null);
    const freeOpen = free.reduce((sum, t) => sum + boletoTitleOpen(t), 0n);
    const open = moneyToCents(o.summary.openAmount);
    const boletos = [...ended, ...o.boletos.values()];
    return {
      summary: o.summary,
      parcels: items.map((title) => {
        const row = o.rows.find((r) => r.id === title.id)!;
        const boleto = o.boletos.get(row.id);
        const covered = boleto !== undefined || row.paymentCode !== null;
        return {
          title,
          state: openOf(row) <= 0n ? 'paid' : covered ? 'with_boleto' : 'without_boleto',
          boleto: boleto ? this.boletoView(boleto, names) : null,
        };
      }),
      withBoleto: centsToMoney(open - freeOpen),
      withoutBoleto: centsToMoney(freeOpen),
      canSchedule: writable && freeOpen > 0n && this.scheduleLock(o) === null,
      canLink: writable && freeOpen > 0n && (EDITABLE.has(o.plan.origin) || PAYMENT_ONLY.has(o.plan.origin)),
      endedBoletos: ended.map((b) => this.boletoView(b, names)),
      operations: operations.map((x): FinanceTitleOperation => ({
        id: x.id,
        kind: x.kind as TitleOperationKind,
        recorded: stampOf(names, x.createdAt, x.createdBy)!,
        reason: x.reason,
        boletos: x.boletos,
        parcelsBefore: photosOf(x.before).length,
        parcelsAfter: photosOf(x.after).length,
        balance: x.openAfter.toFixed(2),
        undoneAt: undone.get(x.id)?.toISOString() ?? null,
        canUndo: x.id === last?.id && writable && this.undoRefusal(auth, x, o, boletos) === null,
      })),
      drafts: drafts.map((d) => ({ id: d.id, updated: stampOf(names, d.updatedAt, d.updatedBy)! })),
      similar,
    };
  }

  private boletoView(b: BoletoRow, names: ReadonlyMap<string, string>): FinanceBoleto {
    return {
      id: b.id,
      titleId: b.titleId,
      status: b.status as BoletoStatus,
      codeTail: b.paymentCode?.slice(-6) ?? null,
      bankCode: b.bankCode,
      amount: b.amount.toFixed(2),
      dueOn: dateOf(b.dueOn),
      principal: b.principal.toFixed(2),
      interest: b.interest.toFixed(2),
      fine: b.fine.toFixed(2),
      discount: b.discount.toFixed(2),
      withheld: b.withheld.toFixed(2),
      differenceReason: b.differenceReason,
      beneficiaryName: b.beneficiaryName,
      beneficiaryCnpj: b.beneficiaryCnpj,
      nossoNumero: b.nossoNumero,
      documentRef: b.documentRef,
      parcelLabel: b.parcelLabel,
      attachmentId: b.attachmentId,
      page: b.page,
      source: b.source as BoletoReadSource,
      identification: b.identification as BoletoIdentification,
      linked: stampOf(names, b.createdAt, b.createdBy)!,
      ended: b.endedAt ? { ...stampOf(names, b.endedAt, b.endedBy)!, reason: b.endReason ?? '' } : null,
    };
  }

  /** Contas que parecem a mesma compra: mesmo CNPJ comprador, mesmo fornecedor e mesmo número. Só para a pessoa revisar. */
  private async similar(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    o: Obligation,
  ): Promise<FinanceObligationSummary[]> {
    const main = o.rows.find(isLive);
    if (!main?.documentNumber) return [];
    const mine = new Set(o.rows.map((r) => r.id));
    const readable = unitsWith(auth.grants, auth.units, 'finance.read');
    const same = (await sameDocument(tx, main, main.documentNumber))
      .filter((r) => !mine.has(r.id) && readable.includes(r.unitId))
      .map((r) => r.id);
    return (await loadObligations(tx, same, today())).slice(0, MAX_SIMILAR).map((x) => x.summary);
  }

  /** Por que o saldo desta compra não se divide; nulo quando pode. */
  private scheduleLock(o: Obligation): string | null {
    if (!EDITABLE.has(o.plan.origin) || o.plan.recurring) return 'O valor desta conta vem da origem dela.';
    const live = o.rows.filter(isLive);
    if (live.some((r) => withholdingItems(r.withholdings).length > 0)) {
      return 'Esta conta tem retenção prevista. Retire a retenção antes de dividir o saldo.';
    }
    return null;
  }

  // ---------------------------------------------------------------- vínculo

  /**
   * Vincula os boletos de uma conta, com as linhas já travadas e a prévia refeita. Muda as parcelas, grava cada boleto e guarda
   * a foto de antes e depois. O total e o saldo são iguais por construção, e o banco confere de novo.
   */
  async link(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    o: Obligation,
    plan: BoletoGroupPlan,
    draft: LinkDraft | null,
  ): Promise<BoletoLinkOutcome> {
    const before = photoOf(o);
    const version = new Map(o.rows.map((r) => [r.id, r.version]));
    const rowOf = new Map(plan.rows.map((r) => [r.row.id, r]));
    // A divergência aceita com motivo volta para a aprovação de outra pessoa, mesmo sem mudar valor.
    const reasoned = [...plan.issues, ...plan.rows.flatMap((r) => r.issues)].filter(
      (i) => boletoIssueNeedsReason(i.code) && i.acknowledged,
    );
    const changes: Change[] = [];
    for (const step of plan.steps) {
      if (step.titleId === null) {
        const code = step.rowId ? rowOf.get(step.rowId)!.digitableLine : null;
        changes.push({ from: step.fromId, amount: centsToMoney(step.amount), dueOn: step.dueOn, code });
      } else if (!step.attach) {
        changes.push({ id: step.titleId, version: version.get(step.titleId)!, amount: centsToMoney(step.amount) });
      } else if (reasoned.length > 0 && cents(o.rows.find((r) => r.id === step.titleId)!.settledAmount) === 0n) {
        changes.push({ id: step.titleId, version: version.get(step.titleId)!, reapprove: true });
      }
    }
    for (const id of plan.closed) {
      const row = o.rows.find((r) => r.id === id)!;
      const paid = centsToMoney(cents(row.settledAmount) + cents(row.writtenOffAmount));
      changes.push({ id, version: version.get(id)!, amount: paid });
    }
    for (const id of plan.removed) changes.push({ id, version: version.get(id)!, cancel: true });
    const created = await this.reschedule(tx, o.id, changes, 'Saldo distribuído nas parcelas dos boletos');
    let born = 0;
    const placed = plan.steps.map((step) => ({ step, titleId: step.titleId ?? created[born++]! }));

    for (const { step, titleId } of placed) {
      if (step.titleId === null) continue;
      const row = o.rows.find((r) => r.id === titleId)!;
      const code = step.rowId ? rowOf.get(step.rowId)!.digitableLine : row.paymentCode;
      const dueOn = row.dueOn ? dateOf(row.dueOn) : null;
      if (code === row.paymentCode && step.dueOn === dueOn) continue;
      await this.titles.write(tx, titleId, {
        ...(step.dueOn !== dueOn ? { dueOn: step.dueOn ? dateColumn(step.dueOn) : null } : {}),
        ...(code !== row.paymentCode ? { paymentCode: code } : {}),
        version: { increment: 1 },
      });
    }

    const [after] = await loadObligations(tx, [o.id], today());
    const boletos = placed.filter((p) => p.step.rowId !== null);
    const operation = await this.record(tx, auth, after!, before, {
      kind: 'link',
      identification: plan.identification,
      reason: draft?.reason ?? null,
      draftId: draft?.id ?? null,
      boletos: boletos.length,
    });
    const attachments = await this.attachFiles(
      tx,
      auth,
      after!,
      [
        ...boletos.map((p) => ({ id: rowOf.get(p.step.rowId!)!.row.fileId, titleId: p.titleId })),
        ...(draft?.loose ?? []).map((id) => ({ id, titleId: boletos[0]!.titleId })),
      ].flatMap(({ id, titleId }) => {
        const file = draft?.files.get(id ?? '');
        return file ? [{ file, titleId }] : [];
      }),
      draft?.id ?? null,
    );
    for (const { step, titleId } of boletos) {
      const planned = rowOf.get(step.rowId!)!;
      const { row } = planned;
      const old = o.rows.find((r) => r.id === titleId);
      const [interest, fine, discount] = [row.interest, row.fine, row.discount].map(moneyToCents) as [
        bigint,
        bigint,
        bigint,
      ];
      await tx.financeBoleto.create({
        data: {
          tenantId: auth.session.tenantId,
          unitId: after!.plan.unitId,
          titleId,
          operationId: operation.id,
          paymentCode: planned.digitableLine,
          barcode: planned.barcode,
          openAmount: planned.barcode !== null && planned.codeAmount === null,
          amount: centsToMoney(planned.amount!),
          principal: centsToMoney(step.amount),
          interest: row.interest,
          fine: row.fine,
          discount: row.discount,
          // O boleto pelo líquido: o que a conta prevê reter entra aqui, e a parcela continua inteira.
          withheld: centsToMoney(step.amount - planned.amount! + interest + fine - discount),
          differenceReason: row.differenceReason,
          dueOn: dateColumn(planned.dueOn!),
          previousDueOn: old?.dueOn ?? null,
          bankCode: planned.bankCode,
          nossoNumero: row.nossoNumero,
          documentRef: row.documentRef,
          parcelLabel: row.parcelLabel,
          beneficiaryName: row.beneficiaryName,
          beneficiaryCnpj: row.beneficiaryCnpj,
          payerCnpj: row.payerCnpj,
          attachmentId: attachments.get(row.fileId ?? '') ?? null,
          page: row.fileId ? row.page : null,
          source: row.source,
          identification: plan.identification,
          createdBy: auth.user.id,
        },
      });
    }
    await this.log(tx, auth, client, after!, 'finance.boletos_linked', operation, before, {
      identification: plan.identification,
      boletos: boletos.length,
      divergences: [...new Set(reasoned.map((i) => i.code))],
    });
    const [done] = await loadObligations(tx, [o.id], today());
    return this.outcome(done!, operation.id, boletos.length, plan.approval);
  }

  outcome(o: Obligation, operationId: string, boletos: number, approval: BoletoApprovalOutcome): BoletoLinkOutcome {
    const free = o.plan.titles.filter((t) => t.status !== 'cancelled' && !t.boleto && t.barcode === null);
    return {
      operationId,
      target: o.summary,
      boletos,
      balance: o.summary.openAmount,
      withoutBoleto: centsToMoney(free.reduce((sum, t) => sum + boletoTitleOpen(t), 0n)),
      approval,
    };
  }

  /**
   * O documento ligado pela tela anterior (`link-document`), com a conta já travada e conferida: o mesmo valor nas parcelas
   * pedidas, pela mesma função do banco, com o boleto de cada uma e o histórico para desfazer. Devolve as parcelas, na ordem.
   */
  async linkDocument(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    row: TitleRow,
    parcels: readonly DocumentParcel[],
    documentNumber: string | null,
  ): Promise<string[]> {
    const [o] = await loadObligations(tx, [row.id], today());
    const before = photoOf(o!);
    const [first, ...rest] = parcels;
    if (rest.length > 0 || (first!.paymentCode && first!.paymentCode !== row.paymentCode)) {
      await this.titles.assertCodeChange(tx, auth, row);
    }
    let { version } = row;
    if (rest.length > 0 && o!.boletos.has(row.id)) {
      // O boleto do valor inteiro deixa de valer: a conta agora se paga pelos das parcelas (o gatilho encerra o registro).
      await this.titles.write(tx, row.id, { paymentCode: null, version: { increment: 1 } });
      version += 1;
    }
    const created =
      rest.length === 0
        ? []
        : await this.reschedule(
            tx,
            row.id,
            [
              { id: row.id, version, amount: first!.amount },
              ...rest.map((p) => ({ from: row.id, amount: p.amount, dueOn: p.dueOn, code: p.paymentCode })),
            ],
            'Conta dividida nas parcelas do documento',
          );
    const ids = [row.id, ...created];
    const dueOn = first!.dueOn ? dateColumn(first!.dueOn) : row.dueOn;
    // Dividida, a parcela não herda o código do valor inteiro: a pessoa pagaria a mais.
    const code = rest.length > 0 ? first!.paymentCode : (first!.paymentCode ?? row.paymentCode);
    const number = row.documentNumber === null ? documentNumber : null;
    for (const id of number ? ids : [row.id]) {
      await this.titles.write(tx, id, {
        ...(id === row.id ? { dueOn, paymentCode: code } : {}),
        ...(number ? { documentNumber: number } : {}),
        version: { increment: 1 },
      });
    }

    const gross = moneyToCents(rest.length > 0 ? first!.amount : row.amount.toFixed(2));
    const boletos = parcels.flatMap((p, i) => {
      const parsed =
        p.paymentCode && p.paymentCode !== (i === 0 ? row.paymentCode : null) ? this.codeOf(p.paymentCode) : null;
      const due = p.dueOn ?? parsed?.dueOn ?? (i === 0 && row.dueOn ? dateOf(row.dueOn) : null);
      if (!parsed || !due) return [];
      const principal = i === 0 ? gross : moneyToCents(p.amount);
      const amount = moneyToCents(parsed.amount ?? p.amount);
      return [{ titleId: ids[i]!, parsed, due, principal, amount, previousDueOn: i === 0 ? row.dueOn : null }];
    });
    if (boletos.length === 0 && rest.length === 0) return ids;
    const [after] = await loadObligations(tx, [row.id], today());
    const operation = await this.record(tx, auth, after!, before, {
      kind: boletos.length > 0 ? 'link' : 'schedule',
      identification: boletos.length > 0 ? 'person' : undefined,
      boletos: boletos.length,
    });
    const foreseen = rest.length === 0 ? withholdingsCents(withholdingItems(row.withholdings)) : 0n;
    for (const b of boletos) {
      // O valor lido não se ajusta: a diferença que a pessoa aceitou fica à vista, como retenção, acréscimo ou desconto.
      const over = b.amount - b.principal;
      const withheld = over === -foreseen ? foreseen : 0n;
      await tx.financeBoleto.create({
        data: {
          tenantId: auth.session.tenantId,
          unitId: after!.plan.unitId,
          titleId: b.titleId,
          operationId: operation.id,
          paymentCode: b.parsed.digitableLine,
          barcode: b.parsed.barcode,
          openAmount: b.parsed.amount === null,
          amount: centsToMoney(b.amount),
          principal: centsToMoney(b.principal),
          interest: centsToMoney(over > 0n ? over : 0n),
          discount: centsToMoney(over < 0n && withheld === 0n ? -over : 0n),
          withheld: centsToMoney(withheld),
          differenceReason:
            over !== 0n && withheld === 0n ? 'Valor do boleto diferente do da parcela, aceito ao ligar' : null,
          dueOn: dateColumn(b.due),
          previousDueOn: b.previousDueOn,
          bankCode: b.parsed.kind === 'boleto' ? b.parsed.digitableLine.slice(0, 3) : null,
          source: 'typed',
          identification: 'person',
          createdBy: auth.user.id,
        },
      });
    }
    return ids;
  }

  /** O arquivo da conferência vira arquivo da conta, uma vez só por compra. */
  private async attachFiles(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    o: Obligation,
    wanted: readonly { readonly file: LinkFile; readonly titleId: string }[],
    draftId: string | null,
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const { file, titleId } of wanted) {
      if (out.has(file.id)) continue;
      const stored = await tx.financeTitleAttachment.findMany({
        where: { titleId: { in: o.rows.map((r) => r.id) } },
        select: { id: true, titleId: true, sha256: true },
      });
      const same = stored.find((a) => a.sha256 === file.sha256);
      if (same) {
        out.set(file.id, same.id);
        continue;
      }
      const room = (id: string) => stored.filter((a) => a.titleId === id).length < FINANCE_TITLE_FILES_PER_TITLE;
      const place = [titleId, ...o.rows.filter(isLive).map((r) => r.id)].find(room);
      if (!place) throw new ProblemException('finance.attachment_limit');
      // O conteúdo vai de uma tabela à outra no banco, sem passar por aqui.
      const [created] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO finance_title_attachments (tenant_id, title_id, unit_id, file_name, content_type, size_bytes, sha256, data, created_by)
        SELECT f.tenant_id, ${place}::uuid, ${o.plan.unitId}::uuid, f.file_name, f.content_type, f.size_bytes, f.sha256, f.data,
               ${auth.user.id}::uuid
          FROM finance_boleto_draft_files f WHERE f.id = ${file.id}::uuid AND f.draft_id = ${draftId}::uuid
        RETURNING id::text`;
      out.set(file.id, created!.id);
    }
    return out;
  }

  // ---------------------------------------------------------------- parcelar

  /** Refaz o saldo sem boleto nas parcelas pedidas. O que tem boleto ou pagamento não muda. */
  async schedule(
    auth: RequestAuth,
    client: ClientInfo,
    titleId: string,
    input: ScheduleInput,
  ): Promise<FinanceObligation> {
    return this.db.run(async (tx) => {
      const o = await this.lock(tx, auth, titleId);
      this.assertSeen(o, input.versions);
      const locked = this.scheduleLock(o);
      if (locked) throw new ProblemException('finance.schedule_locked', { detail: locked });
      const free = o.plan.titles.filter(
        (t) => t.status !== 'cancelled' && !t.boleto && t.barcode === null && boletoTitleOpen(t) > 0n,
      );
      const balance = free.reduce((sum, t) => sum + boletoTitleOpen(t), 0n);
      if (balance === 0n) {
        throw new ProblemException('finance.schedule_locked', { detail: 'Esta conta não tem saldo sem boleto.' });
      }
      const total = input.parcels.reduce((sum, p) => sum + moneyToCents(p.amount), 0n);
      if (total !== balance) {
        throw new ProblemException('finance.schedule_total', {
          detail: `As parcelas somam ${brl(total)} e o saldo sem boleto é de ${brl(balance)}.`,
        });
      }
      const reusable = free.filter((t) => t.settled === 0n);
      const parcels = input.parcels.map((p) => ({ dueOn: p.dueOn, amount: moneyToCents(p.amount) }));
      const same =
        reusable.length === free.length &&
        reusable.length === parcels.length &&
        reusable.every((t, i) => t.amount === parcels[i]!.amount && t.dueOn === parcels[i]!.dueOn);
      if (same) throw noChanges();
      const before = photoOf(o);
      const changes: Change[] = [];
      const onlyDates =
        reusable.length === free.length &&
        reusable.length === parcels.length &&
        reusable.every((t, i) => t.amount === parcels[i]!.amount);
      if (!onlyDates) {
        parcels.forEach((p, i) => {
          const t = reusable[i];
          changes.push(
            t
              ? { id: t.id, version: t.version, amount: centsToMoney(p.amount) }
              : { from: (reusable[0] ?? free[0]!).id, amount: centsToMoney(p.amount), dueOn: p.dueOn, code: null },
          );
        });
        for (const t of free.filter((x) => x.settled > 0n)) {
          changes.push({ id: t.id, version: t.version, amount: centsToMoney(t.settled + t.writtenOff) });
        }
        for (const t of reusable.slice(parcels.length)) changes.push({ id: t.id, version: t.version, cancel: true });
      }
      await this.reschedule(tx, o.id, changes, 'Saldo refeito em outras parcelas');
      for (const [i, p] of parcels.entries()) {
        const t = reusable[i];
        if (!t || t.dueOn === p.dueOn) continue;
        await this.titles.write(tx, t.id, {
          dueOn: p.dueOn ? dateColumn(p.dueOn) : null,
          version: { increment: 1 },
        });
      }
      const [after] = await loadObligations(tx, [o.id], today());
      const operation = await this.record(tx, auth, after!, before, { kind: 'schedule', boletos: 0 });
      await this.log(tx, auth, client, after!, 'finance.title_scheduled', operation, before, {});
      return this.view(tx, auth, after!);
    });
  }

  // ---------------------------------------------------------------- trocar, tirar e desfazer

  private async lockBoleto(tx: TenantTransactionClient, auth: RequestAuth, boletoId: string, version: number) {
    const found = await tx.financeBoleto.findUnique({ where: { id: boletoId }, select: { titleId: true } });
    if (!found) throw new ProblemException('resource.not_found');
    const o = await this.lock(tx, auth, found.titleId);
    const boleto = o.boletos.get(found.titleId);
    if (!boleto || boleto.id !== boletoId) {
      throw new ProblemException('finance.operation_undone', { detail: 'Este boleto já foi trocado ou desvinculado.' });
    }
    const row = o.rows.find((r) => r.id === found.titleId)!;
    assertVersion(row, version);
    if (cents(row.settledAmount) > 0n) throw new ProblemException('finance.boleto_paid');
    this.assertApprover(auth, o, [row.id]);
    return { o, boleto, row };
  }

  /** Tira o boleto errado: a parcela continua com o mesmo valor, sem código, e o vencimento volta ao que era. */
  async remove(
    auth: RequestAuth,
    client: ClientInfo,
    boletoId: string,
    input: BoletoRemovalInput,
  ): Promise<FinanceObligation> {
    return this.db.run(async (tx) => {
      const { o, boleto, row } = await this.lockBoleto(tx, auth, boletoId, input.version);
      const before = photoOf(o);
      await this.end(tx, auth, boleto.id, 'undone', input.reason);
      await this.titles.write(tx, row.id, {
        paymentCode: null,
        dueOn: boleto.previousDueOn,
        version: { increment: 1 },
      });
      const [after] = await loadObligations(tx, [o.id], today());
      const operation = await this.record(tx, auth, after!, before, {
        kind: 'remove',
        reason: input.reason,
        boletos: 1,
      });
      await this.log(tx, auth, client, after!, 'finance.boleto_removed', operation, before, { reason: input.reason });
      return this.view(tx, auth, after!);
    });
  }

  /** Troca o boleto vencido ou renegociado. A parcela não muda de valor: a diferença fica explicada no boleto novo. */
  async replace(
    auth: RequestAuth,
    client: ClientInfo,
    boletoId: string,
    input: BoletoReplacementInput,
  ): Promise<FinanceObligation> {
    return this.db.run(async (tx) => {
      const { o, boleto, row } = await this.lockBoleto(tx, auth, boletoId, input.version);
      const code = input.paymentCode ? this.codeOf(input.paymentCode) : null;
      if (!code) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'paymentCode', message: 'Informe a linha digitável do boleto novo' }],
        });
      }
      if (code.barcode === boleto.barcode) throw noChanges();
      if (code.dueOn && code.dueOn !== input.dueOn && !input.dueConfirmed) {
        const [y, m, d] = code.dueOn.split('-');
        throw new ProblemException('validation_failed', {
          errors: [
            { path: 'dueOn', message: `O código diz ${d!}/${m!}/${y!}. Compare com o papel e confirme a data certa.` },
          ],
        });
      }
      const amount = code.amount ?? input.amount;
      if (amount === null) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'amount', message: 'Informe o valor do boleto' }],
        });
      }
      const [value, interest, fine, discount, withheld] = [
        amount,
        input.interest,
        input.fine,
        input.discount,
        input.withheld,
      ].map(moneyToCents) as [bigint, bigint, bigint, bigint, bigint];
      const principal = value - interest - fine + discount + withheld;
      const gap = principal - cents(row.amount);
      if (gap !== 0n) {
        throw new ProblemException('validation_failed', {
          errors: [
            {
              path: gap > 0n ? 'interest' : 'discount',
              message:
                gap > 0n
                  ? `O boleto cobra ${brl(gap)} a mais que a parcela. Informe quanto é juros ou multa.`
                  : `O boleto cobra ${brl(-gap)} a menos que a parcela. Informe o desconto ou a retenção.`,
            },
          ],
        });
      }
      await assertPaymentCodesFree(tx, auth.session.tenantId, [code.digitableLine], [row.id]);
      const before = photoOf(o);
      await this.end(tx, auth, boleto.id, 'replaced', input.reason);
      await this.titles.write(tx, row.id, {
        paymentCode: code.digitableLine,
        dueOn: dateColumn(input.dueOn),
        version: { increment: 1 },
      });
      const [after] = await loadObligations(tx, [o.id], today());
      const operation = await this.record(tx, auth, after!, before, {
        kind: 'replace',
        reason: input.reason,
        boletos: 1,
      });
      await tx.financeBoleto.create({
        data: {
          tenantId: auth.session.tenantId,
          unitId: o.plan.unitId,
          titleId: row.id,
          operationId: operation.id,
          paymentCode: code.digitableLine,
          barcode: code.barcode,
          openAmount: code.amount === null,
          amount: centsToMoney(value),
          principal: centsToMoney(principal),
          interest: input.interest,
          fine: input.fine,
          discount: input.discount,
          withheld: input.withheld,
          differenceReason: value === principal ? null : input.reason,
          dueOn: dateColumn(input.dueOn),
          previousDueOn: boleto.previousDueOn,
          bankCode: code.bankCode,
          beneficiaryName: boleto.beneficiaryName,
          beneficiaryCnpj: boleto.beneficiaryCnpj,
          documentRef: boleto.documentRef,
          parcelLabel: boleto.parcelLabel,
          payerCnpj: boleto.payerCnpj,
          source: 'typed',
          identification: boleto.identification,
          createdBy: auth.user.id,
        },
      });
      await this.log(tx, auth, client, after!, 'finance.boleto_replaced', operation, before, { reason: input.reason });
      const [done] = await loadObligations(tx, [o.id], today());
      return this.view(tx, auth, done!);
    });
  }

  /** Volta as parcelas e os boletos ao que eram antes da última mudança, sem reabrir nem apagar nada. */
  async undo(auth: RequestAuth, client: ClientInfo, operationId: string, reason: string): Promise<FinanceObligation> {
    return this.db.run(async (tx) => {
      const operation = await tx.financeTitleOperation.findUnique({ where: { id: operationId } });
      if (!operation || operation.kind === 'undo') throw new ProblemException('resource.not_found');
      const o = await this.lock(tx, auth, operation.titleId);
      const history = await tx.financeTitleOperation.findMany({
        where: { titleId: { in: o.rows.map((r) => r.id) } },
        orderBy: { id: 'desc' },
      });
      const undone = new Set(history.flatMap((x) => x.undoesId ?? []));
      if (undone.has(operation.id)) throw new ProblemException('finance.operation_undone');
      if (history.find((x) => x.kind !== 'undo' && !undone.has(x.id))?.id !== operation.id) {
        throw new ProblemException('finance.operation_not_last');
      }
      const brought = await tx.financeBoleto.findMany({
        where: { operationId: operation.id },
        select: { titleId: true, operationId: true },
      });
      const refusal = this.undoRefusal(auth, operation, o, brought);
      if (refusal) throw new ProblemException(refusal);
      const [was, became] = [photosOf(operation.before), photosOf(operation.after)];
      const left = new Map(became.map((p) => [p.id, p]));
      const touched = this.touchedBy(operation, brought);
      const before = photoOf(o);

      // 1. Os boletos que a mudança trouxe deixam de valer.
      const mine = [...o.boletos.values()].filter((b) => b.operationId === operation.id);
      for (const b of mine) await this.end(tx, auth, b.id, 'undone', reason);

      // 2. Os valores voltam: a parcela que nasceu sai, a que saiu nasce de novo com o mesmo valor e a mesma data.
      const kept = new Set(was.map((p) => p.id));
      const live = new Map(o.rows.filter(isLive).map((r) => [r.id, r]));
      const changes: Change[] = [];
      for (const p of became)
        if (!kept.has(p.id)) changes.push({ id: p.id, version: live.get(p.id)!.version, cancel: true });
      for (const p of was) {
        const row = live.get(p.id);
        if (!row) changes.push({ from: operation.titleId, amount: p.amount, dueOn: p.dueOn, code: null });
        else if (moneyToCents(p.amount) !== cents(row.amount)) {
          changes.push({ id: p.id, version: row.version, amount: p.amount });
        }
      }
      // A parcela que serve de modelo precisa valer: a original pode ter sido uma das que saíram.
      const model = [...live.keys()].find((id) => kept.has(id)) ?? [...live.keys()][0]!;
      await this.reschedule(
        tx,
        o.id,
        changes.map((c) => ('from' in c ? { ...c, from: model } : c)),
        reason,
      );

      // 3. O vencimento, o código e o boleto de antes, só nas parcelas em que esta mudança mexeu.
      for (const p of was) {
        const row = live.get(p.id);
        if (!row || !touched.has(p.id)) continue;
        // O boleto que valia antes volta como um registro novo, que continua da mudança que o trouxe.
        const old =
          p.boletoId && o.boletos.get(p.id)?.id !== p.boletoId
            ? await tx.financeBoleto.findUniqueOrThrow({ where: { id: p.boletoId } })
            : null;
        const data: { dueOn?: Date | null; paymentCode?: string | null } = {};
        if (left.get(p.id)?.dueOn !== p.dueOn) data.dueOn = p.dueOn ? dateColumn(p.dueOn) : null;
        if (old) data.paymentCode = old.paymentCode;
        // Nunca fica na conta o código de um boleto desfeito. O código que estava antes, sem boleto, a pessoa informa de novo.
        else if (codeMark(row) !== p.code) data.paymentCode = null;
        if (old?.paymentCode) {
          await assertPaymentCodesFree(tx, auth.session.tenantId, [old.paymentCode], [p.id]);
        }
        if (Object.keys(data).length > 0) await this.titles.write(tx, p.id, { ...data, version: { increment: 1 } });
        if (old) {
          const { id: _id, status: _s, endedAt: _a, endedBy: _b, endReason: _r, createdAt: _c, ...same } = old;
          await tx.financeBoleto.create({ data: { ...same, createdBy: auth.user.id } });
        }
      }
      const [after] = await loadObligations(tx, [o.id], today());
      const record = await this.record(tx, auth, after!, before, {
        kind: 'undo',
        reason,
        boletos: mine.length,
        undoesId: operation.id,
      });
      await this.log(tx, auth, client, after!, 'finance.title_operation_undone', record, before, {
        undoes: operation.kind,
        reason,
      });
      return this.view(tx, auth, after!);
    });
  }

  /** As parcelas em que a mudança mexeu: valor, vencimento, código ou boleto, e as que nasceram dela. */
  private touchedBy(operation: OperationRow, boletos: readonly BroughtBoleto[]): ReadonlySet<string> {
    const was = new Map(photosOf(operation.before).map((p) => [p.id, p]));
    const brought = new Set(boletos.filter((b) => b.operationId === operation.id).map((b) => b.titleId));
    return new Set(
      photosOf(operation.after)
        .filter((p) => {
          const old = was.get(p.id);
          return (
            !old ||
            old.amount !== p.amount ||
            old.dueOn !== p.dueOn ||
            old.code !== p.code ||
            old.boletoId !== p.boletoId ||
            brought.has(p.id)
          );
        })
        .map((p) => p.id),
    );
  }

  /** Por que esta mudança não se desfaz agora; nulo quando pode. */
  private undoRefusal(
    auth: RequestAuth,
    operation: OperationRow,
    o: Obligation,
    boletos: readonly BroughtBoleto[],
  ): ProblemCode | null {
    const became = photosOf(operation.after);
    const now = new Map(photoOf(o).map((p) => [p.id, p]));
    if (now.size !== became.length || became.some((p) => !now.has(p.id))) return 'finance.operation_not_last';
    if (became.some((p) => now.get(p.id)!.amount !== p.amount)) return 'finance.operation_not_last';
    const ids = this.touchedBy(operation, boletos);
    const touched = became.filter((p) => ids.has(p.id));
    // A parcela que já estava paga antes da mudança continua como está; o pagamento novo trava.
    if (touched.some((p) => now.get(p.id)!.settled !== p.settled)) return 'finance.boleto_paid';
    // O código ou o boleto que a pessoa pôs depois não se perde num desfazer.
    const brought = new Set(boletos.filter((b) => b.operationId === operation.id).map((b) => b.titleId));
    const replaced = (p: ParcelPhoto) =>
      now.get(p.id)!.code !== p.code || (brought.has(p.id) && o.boletos.get(p.id)?.operationId !== operation.id);
    if (touched.some(replaced)) return 'finance.operation_not_last';
    if (this.needsApprover(o, [...ids]) && !hasAt(auth.grants, o.plan.unitId, 'finance.approve')) {
      return 'access.forbidden';
    }
    return null;
  }

  // ---------------------------------------------------------------- apoio

  /** Trava a compra inteira para quem lança na unidade dela. */
  async lock(tx: TenantTransactionClient, auth: RequestAuth, titleId: string): Promise<Obligation> {
    const [o] = await lockObligations(tx, [titleId], today());
    if (!o || !hasAt(auth.grants, o.plan.unitId, 'finance.read')) throw new ProblemException('resource.not_found');
    if (!hasAt(auth.grants, o.plan.unitId, 'finance.write')) throw new ProblemException('access.forbidden');
    return o;
  }

  private assertSeen(o: Obligation, versions: ScheduleInput['versions']): void {
    const seen = new Map(versions.map((v) => [v.titleId, v.version]));
    const live = o.rows.filter(isLive);
    if (live.length !== seen.size || live.some((r) => seen.get(r.id) !== r.version)) {
      throw new ProblemException('finance.preview_changed');
    }
  }

  private needsApprover(o: Obligation, ids: readonly string[]): boolean {
    return o.rows.some((r) => ids.includes(r.id) && r.approvedAt !== null);
  }

  /** Quem lança não mexe sozinho no boleto de uma conta que outra pessoa já aprovou. */
  private assertApprover(auth: RequestAuth, o: Obligation, ids: readonly string[]): void {
    if (this.needsApprover(o, ids) && !hasAt(auth.grants, o.plan.unitId, 'finance.approve')) {
      throw new ProblemException('access.forbidden', {
        detail: 'Esta conta já foi aprovada. Peça a quem aprova contas para mudar o boleto.',
      });
    }
  }

  private codeOf(code: string) {
    const parsed = parsePaymentCode(code, today());
    return parsed.ok ? parsed : null;
  }

  private async end(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    status: 'replaced' | 'undone',
    reason: string,
  ): Promise<void> {
    await tx.financeBoleto.update({
      where: { id },
      data: { status, endedAt: this.clock.now(), endedBy: auth.user.id, endReason: reason },
    });
  }

  private async reschedule(
    tx: TenantTransactionClient,
    titleId: string,
    changes: readonly Change[],
    reason: string,
  ): Promise<string[]> {
    if (changes.length === 0) return [];
    const [row] = await this.titles.refusing(
      () =>
        tx.$queryRaw<{ ids: string[] }[]>`
          SELECT finance_title_reschedule(${titleId}::uuid, ${JSON.stringify(changes)}::jsonb, ${reason})::text[] AS ids`,
    );
    return row!.ids;
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    o: Obligation,
    before: readonly ParcelPhoto[],
    data: {
      readonly kind: TitleOperationKind;
      readonly boletos: number;
      readonly identification?: BoletoIdentification;
      readonly reason?: string | null;
      readonly draftId?: string | null;
      readonly undoesId?: string;
    },
  ): Promise<{ id: string }> {
    const after = photoOf(o);
    const [old, now] = [photoTotals(before), photoTotals(after)];
    return tx.financeTitleOperation.create({
      data: {
        tenantId: auth.session.tenantId,
        unitId: o.plan.unitId,
        titleId: o.id,
        draftId: data.draftId ?? null,
        kind: data.kind,
        identification: data.identification ?? null,
        reason: data.reason ?? null,
        boletos: data.boletos,
        before: before as unknown as Prisma.InputJsonValue,
        after: after as unknown as Prisma.InputJsonValue,
        amountBefore: old.amount,
        amountAfter: now.amount,
        openBefore: old.open,
        openAfter: now.open,
        undoesId: data.undoesId ?? null,
        createdBy: auth.user.id,
      },
      select: { id: true },
    });
  }

  /** Na auditoria vão ids, datas, valores e motivos; nunca o código, o CNPJ nem o nome do arquivo. */
  private async log(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    o: Obligation,
    action:
      | 'finance.boletos_linked'
      | 'finance.title_scheduled'
      | 'finance.boleto_replaced'
      | 'finance.boleto_removed'
      | 'finance.title_operation_undone',
    operation: { readonly id: string },
    before: readonly ParcelPhoto[],
    extra: Record<string, unknown>,
  ): Promise<void> {
    const after = photoOf(o);
    const main = o.rows.find((r) => r.id === o.id) ?? o.rows[0]!;
    const side = (photo: readonly ParcelPhoto[]) => ({
      ...photoTotals(photo),
      parcels: photo.length,
      dueDates: photo.map((p) => p.dueOn),
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: o.plan.unitId,
        unitName: null,
        action,
        entityType: 'finance_title',
        entityId: o.id,
        entityLabel: titleLabel(main),
        changes: {
          operationId: operation.id,
          ...extra,
          before: side(before),
          after: side(after),
          titleIds: after.map((p) => p.id),
        },
      },
      tx,
    );
  }
}

/** A assinatura da prévia: muda com qualquer versão, valor ou pendência. */
export const planKeyOf = (signature: string): string => createHash('sha256').update(signature).digest('hex');
