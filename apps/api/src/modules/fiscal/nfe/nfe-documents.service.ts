import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  NFE_PENDING_LIMIT,
  type NfeDocument,
  type NfeDocumentDetail,
  type NfeDocumentItem,
  type NfeDocumentKind,
  type NfeDocumentListQueryParsed,
  type NfeDocumentPage,
  type NfeDocumentPending,
  type NfeDocumentStored,
  type NfeItemTax,
} from '@sl/contracts';
import type { Prisma } from '../../../generated/prisma/client.js';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { APP_ENV } from '../../../core/config/config.module.js';
import type { Env } from '../../../core/config/env.js';
import { FiscalDocumentCipher } from '../../../core/crypto/fiscal-document.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../../core/pagination/cursor.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { goodsNotePayables, issueGoodsNotePayables, notePayableView } from '../../finance/note-payables.js';
import { suggestGoodsCredits } from '../credits/fiscal-credit-notes.js';
import { hasAt, unitsWith } from '../../purchases/purchase-rules.js';
import { dateColumn, dateOf, stampOf, unitOf, userNames } from '../../stock/stock-views.js';
import { FISCAL_ISSUE_SELECT, fiscalIssueView } from '../../stock/transfer-fiscal-issues.js';
import { type NfeData, NfeReadError, readNfe } from './nfe-reader.js';

/** Quem pode enviar o XML: quem recebe a mercadoria, quem a envia para outra unidade e o fiscal. */
export const NFE_UPLOAD_PERMISSIONS = ['stock.receive', 'stock.transfer', 'fiscal.write'] as const;

const DOCUMENT_SELECT = {
  id: true,
  legalEntityId: true,
  kind: true,
  accessKey: true,
  number: true,
  series: true,
  issuedOn: true,
  operation: true,
  issuerCnpj: true,
  issuerName: true,
  recipientCnpj: true,
  total: true,
  storedAt: true,
  storedBy: true,
  _count: { select: { items: true } },
} as const satisfies Prisma.NfeDocumentSelect;
type DocumentRow = Prisma.NfeDocumentGetPayload<{ select: typeof DOCUMENT_SELECT }>;
type ItemRow = Prisma.NfeDocumentItemGetPayload<object>;

const money = (value: Prisma.Decimal | null): string | null => value?.toFixed(2) ?? null;
/** "18.0000" → "18"; "1.6500" → "1.65". */
const trimmed = (value: Prisma.Decimal): string => value.toFixed();

function taxView(
  code: string | null,
  base: Prisma.Decimal | null,
  rate: Prisma.Decimal | null,
  amount: Prisma.Decimal | null,
): NfeItemTax | null {
  if (code === null && base === null && rate === null && amount === null) return null;
  return { code, base: money(base), rate: rate && trimmed(rate), amount: money(amount) };
}

const itemView = (i: ItemRow): NfeDocumentItem => ({
  itemNumber: i.itemNumber,
  supplierCode: i.supplierCode,
  gtin: i.gtin,
  description: i.description,
  anvisaCode: i.anvisaCode,
  ncm: i.ncm,
  cest: i.cest,
  cfop: i.cfop,
  unit: i.unit,
  quantity: i.quantity.toFixed(4),
  unitPrice: trimmed(i.unitPrice),
  productValue: i.productValue.toFixed(2),
  discount: i.discount.toFixed(2),
  freight: i.freight.toFixed(2),
  insurance: i.insurance.toFixed(2),
  other: i.otherExpenses.toFixed(2),
  icmsSt: money(i.icmsStAmount),
  icms: taxView(i.icmsCode, i.icmsBase, i.icmsRate, i.icmsAmount),
  ipi: taxView(i.ipiCode, i.ipiBase, i.ipiRate, i.ipiAmount),
  pis: taxView(i.pisCode, i.pisBase, i.pisRate, i.pisAmount),
  cofins: taxView(i.cofinsCode, i.cofinsBase, i.cofinsRate, i.cofinsAmount),
  ibsCbs:
    i.ibsCbsCode === null && i.taxClassCode === null && i.ibsCbsBase === null
      ? null
      : {
          cst: i.ibsCbsCode,
          classCode: i.taxClassCode,
          base: money(i.ibsCbsBase),
          ibsAmount: money(i.ibsAmount),
          cbsAmount: money(i.cbsAmount),
        },
  lots: i.lots as unknown as NfeDocumentItem['lots'],
});

/** Onde a nota foi usada: o recebimento valendo ou a transferência que não foi cancelada. */
interface NoteUse {
  readonly link: NonNullable<NfeDocument['link']>;
  /** A transferência ainda viaja e a pessoa pode fazer a contagem no destino (ADR-0024). */
  readonly blind: boolean;
}

/**
 * Notas de entrada em XML (ADR-0054). A API lê o arquivo que chega, confere que é uma NF-e autorizada de um CNPJ da rede,
 * guarda o XML cifrado e os impostos de cada item. Só inclusão: o mesmo arquivo de novo devolve a nota já guardada.
 */
@Injectable()
export class NfeDocumentsService {
  private readonly realData: boolean;

  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
    private readonly cipher: FiscalDocumentCipher,
    @Inject(APP_ENV) env: Pick<Env, 'DATA_ENVIRONMENT'>,
  ) {
    this.realData = env.DATA_ENVIRONMENT === 'real';
  }

  // ================================================================ envio

  async store(auth: RequestAuth, client: ClientInfo, unitId: string, file: unknown): Promise<NfeDocumentStored> {
    const unit = unitOf(auth, unitId);
    if (!unit || !NFE_UPLOAD_PERMISSIONS.some((code) => hasAt(auth.grants, unit.id, code))) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você pode enviar notas' }],
      });
    }
    if (!Buffer.isBuffer(file) || file.length === 0) throw new ProblemException('fiscal.nfe_file_invalid');
    const note = this.read(file);
    const sha256 = createHash('sha256').update(file).digest('hex');
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const entities = await tx.legalEntity.findMany({
        where: { cnpj: { in: [note.recipientCnpj, note.issuer.cnpj] } },
        select: { id: true, cnpj: true },
      });
      const recipient = entities.find((e) => e.cnpj === note.recipientCnpj);
      const issuer = entities.find((e) => e.cnpj === note.issuer.cnpj);
      // A nota é do CNPJ desta unidade: como destinatário ou, na transferência, como emitente.
      const ours = recipient?.id === unit.legalEntityId || issuer?.id === unit.legalEntityId;
      if (!recipient || !ours) throw new ProblemException('fiscal.nfe_other_recipient');
      if (issuer?.id === recipient.id) {
        throw new ProblemException('fiscal.nfe_file_invalid', {
          detail: 'O emitente e o destinatário da nota são o mesmo CNPJ.',
        });
      }
      // Dois envios da mesma nota ao mesmo tempo: o segundo espera e encontra a primeira.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:nfe-document:${tenantId}:${note.accessKey}`}))`;
      const existing = await tx.nfeDocument.findFirst({
        where: { accessKey: note.accessKey },
        select: { id: true, kind: true, legalEntityId: true, xmlSha256: true, xmlSealed: true },
      });
      if (existing) {
        if (existing.xmlSha256 !== sha256) this.assertSameNote(tenantId, existing, note);
        return this.storedView(existing.id, existing.kind as NfeDocumentKind, note, false);
      }
      const id = randomUUID();
      const kind: NfeDocumentKind = issuer ? 'transfer' : 'purchase';
      await tx.nfeDocument.create({
        data: {
          tenantId,
          id,
          legalEntityId: recipient.id,
          kind,
          issuerLegalEntityId: issuer?.id ?? null,
          accessKey: note.accessKey,
          number: note.number,
          series: note.series,
          issuedOn: dateColumn(note.issuedOn),
          operation: note.operation,
          issuerCnpj: note.issuer.cnpj,
          issuerName: note.issuer.name,
          issuerState: note.issuer.state,
          issuerStateRegistration: note.issuer.stateRegistration,
          issuerTaxRegime: note.issuer.taxRegime,
          recipientCnpj: note.recipientCnpj,
          authorizedAt: note.authorizedAt,
          total: note.total,
          productsTotal: note.totals.products,
          discountTotal: note.totals.discount,
          freightTotal: note.totals.freight,
          insuranceTotal: note.totals.insurance,
          otherTotal: note.totals.other,
          icmsTotal: note.totals.icms,
          icmsStTotal: note.totals.icmsSt,
          ipiTotal: note.totals.ipi,
          pisTotal: note.totals.pis,
          cofinsTotal: note.totals.cofins,
          ibsTotal: note.totals.ibs,
          cbsTotal: note.totals.cbs,
          xmlSealed: this.cipher.sealInbound({ tenantId, legalEntityId: recipient.id, documentId: id }, file),
          xmlSha256: sha256,
          unitId: unit.id,
          storedBy: auth.user.id,
        },
        select: { id: true },
      });
      await tx.nfeDocumentItem.createMany({
        data: note.items.map((i) => ({
          tenantId,
          documentId: id,
          itemNumber: i.itemNumber,
          supplierCode: i.supplierCode,
          gtin: i.gtin,
          description: i.description,
          anvisaCode: i.anvisaCode,
          ncm: i.ncm,
          cest: i.cest,
          cfop: i.cfop,
          unit: i.unit,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          productValue: i.productValue,
          discount: i.discount,
          freight: i.freight,
          insurance: i.insurance,
          otherExpenses: i.other,
          icmsCode: i.icms?.code ?? null,
          icmsBase: i.icms?.base ?? null,
          icmsRate: i.icms?.rate ?? null,
          icmsAmount: i.icms?.amount ?? null,
          icmsStAmount: i.icmsSt,
          ipiCode: i.ipi?.code ?? null,
          ipiBase: i.ipi?.base ?? null,
          ipiRate: i.ipi?.rate ?? null,
          ipiAmount: i.ipi?.amount ?? null,
          pisCode: i.pis?.code ?? null,
          pisBase: i.pis?.base ?? null,
          pisRate: i.pis?.rate ?? null,
          pisAmount: i.pis?.amount ?? null,
          cofinsCode: i.cofins?.code ?? null,
          cofinsBase: i.cofins?.base ?? null,
          cofinsRate: i.cofins?.rate ?? null,
          cofinsAmount: i.cofins?.amount ?? null,
          ibsCbsCode: i.ibsCbs?.cst ?? null,
          taxClassCode: i.ibsCbs?.classCode ?? null,
          ibsCbsBase: i.ibsCbs?.base ?? null,
          ibsAmount: i.ibsCbs?.ibsAmount ?? null,
          cbsAmount: i.ibsCbs?.cbsAmount ?? null,
          lots: i.lots.map((l) => ({ ...l })),
        })),
      });
      // ADR-0054 §14: a compra já entra com a sugestão de crédito de CBS e IBS de cada item.
      if (kind === 'purchase') {
        await suggestGoodsCredits(tx, {
          id,
          tenantId,
          legalEntityId: recipient.id,
          number: note.number,
          issuedOn: note.issuedOn,
          issuer: note.issuer,
          items: note.items,
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'fiscal.nfe_stored',
          entityType: 'nfe_document',
          entityId: id,
          entityLabel: `NF ${String(note.number)}`,
          changes: { kind, number: note.number, series: note.series, items: note.items.length },
        },
        tx,
      );
      return this.storedView(id, kind, note, true);
    });
  }

  private read(file: Buffer): NfeData {
    let note: NfeData;
    try {
      note = readNfe(file);
    } catch (error) {
      if (!(error instanceof NfeReadError)) throw error;
      throw new ProblemException(
        error.reason === 'not_authorized' ? 'fiscal.nfe_not_authorized' : 'fiscal.nfe_file_invalid',
        { detail: error.message },
      );
    }
    if (this.realData && !note.production) {
      throw new ProblemException('fiscal.nfe_file_invalid', { detail: 'A nota é de homologação, sem valor fiscal.' });
    }
    return note;
  }

  /** O mesmo XML salvo por outro programa muda espaços e quebras de linha; o conteúdo fiscal tem que ser o mesmo. */
  private assertSameNote(
    tenantId: string,
    existing: { id: string; legalEntityId: string; xmlSealed: Uint8Array },
    note: NfeData,
  ): void {
    const owner = { tenantId, legalEntityId: existing.legalEntityId, documentId: existing.id };
    const before = readNfe(this.cipher.openInbound(owner, existing.xmlSealed));
    if (JSON.stringify(before) !== JSON.stringify(note)) throw new ProblemException('fiscal.nfe_key_conflict');
  }

  private storedView(id: string, kind: NfeDocumentKind, note: NfeData, created: boolean): NfeDocumentStored {
    return {
      id,
      kind,
      accessKey: note.accessKey,
      number: note.number,
      series: note.series,
      issuedOn: note.issuedOn,
      issuerCnpj: note.issuer.cnpj,
      issuerName: note.issuer.name,
      created,
    };
  }

  // ================================================================ leituras

  async list(auth: RequestAuth, query: NfeDocumentListQueryParsed): Promise<NfeDocumentPage> {
    const entities = this.readableEntities(auth, query.unitId);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('nfe_documents', owner, query.cursor) : null;
    if (after && !/^\d{4}-\d{2}-\d{2}$/.test(after.name)) throw invalidCursor();
    return this.db.run(async (tx) => {
      const linked = query.situation ? query.situation === 'linked' : null;
      const found = await tx.$queryRaw<{ id: string; issued_on: string }[]>`
        SELECT d.id, d.issued_on::text AS issued_on
          FROM nfe_documents d
         CROSS JOIN LATERAL (SELECT (
           EXISTS (SELECT 1 FROM stock_receipts r
                    WHERE r.tenant_id = d.tenant_id AND r.invoice_key = d.access_key AND r.reversed_at IS NULL)
           OR EXISTS (SELECT 1 FROM stock_transfers t
                       WHERE t.tenant_id = d.tenant_id AND t.nfe_key = d.access_key AND t.status <> 'cancelled')
         ) AS linked) u
         WHERE (d.legal_entity_id = ANY(${entities}::uuid[]) OR d.issuer_legal_entity_id = ANY(${entities}::uuid[]))
           AND (${query.kind ?? null}::text IS NULL OR d.kind = ${query.kind ?? null}::text)
           AND (${query.number ?? null}::int IS NULL OR d.number = ${query.number ?? null}::int)
           AND (${query.from ?? null}::date IS NULL OR d.issued_on >= ${query.from ?? null}::date)
           AND (${query.to ?? null}::date IS NULL OR d.issued_on <= ${query.to ?? null}::date)
           AND (${linked}::boolean IS NULL OR u.linked = ${linked}::boolean)
           AND (${after?.id ?? null}::uuid IS NULL
                OR (d.issued_on, d.id) < (${after?.name ?? null}::date, ${after?.id ?? null}::uuid))
         ORDER BY d.issued_on DESC, d.id DESC
         LIMIT ${query.limit + 1}::int`;
      const page = pageFrom(found, query.limit, (last) =>
        this.cursors.encodeName('nfe_documents', owner, { name: last.issued_on, id: last.id }),
      );
      const rows = await tx.nfeDocument.findMany({
        where: { id: { in: page.items.map((d) => d.id) } },
        select: DOCUMENT_SELECT,
      });
      const items = page.items.map((d) => rows.find((r) => r.id === d.id)!);
      return { items: await this.views(tx, auth, items), nextCursor: page.nextCursor };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<NfeDocumentDetail> {
    return this.db.run((tx) => this.detail(tx, auth, id));
  }

  /** As contas a pagar da compra que não entrou no estoque, "a conferir" (ADR-0054 §13): uma por duplicata. */
  async createPayables(auth: RequestAuth, client: ClientInfo, id: string): Promise<NfeDocumentDetail> {
    return this.db.run(async (tx) => {
      const row = await this.visible(tx, auth, id);
      if (row.kind !== 'purchase') {
        throw new ProblemException('fiscal.note_not_payable', {
          detail: 'A transferência entre unidades não gera conta a pagar.',
        });
      }
      const note = await tx.nfeDocument.findUniqueOrThrow({
        where: { id },
        select: { tenantId: true, unitId: true, xmlSealed: true },
      });
      // A conta é da unidade que guardou a nota: é nela que a pessoa precisa poder lançar.
      if (!hasAt(auth.grants, note.unitId, 'finance.write')) throw new ProblemException('access.forbidden');
      const owner = { tenantId: note.tenantId, legalEntityId: row.legalEntityId, documentId: id };
      const read = readNfe(this.cipher.openInbound(owner, note.xmlSealed));
      const outcome = await issueGoodsNotePayables(
        tx,
        this.audit,
        {
          id,
          tenantId: note.tenantId,
          legalEntityId: row.legalEntityId,
          unitId: note.unitId,
          number: row.number,
          series: row.series,
          accessKey: row.accessKey,
          issuedOn: dateOf(row.issuedOn),
          issuer: { cnpj: row.issuerCnpj, name: row.issuerName },
          total: row.total.toFixed(2),
          installments: read.installments,
        },
        { userId: auth.user.id, actor: actorOf(auth, client) },
      );
      if (outcome === 'exists') throw new ProblemException('fiscal.note_payable_exists');
      if (outcome === 'received') {
        throw new ProblemException('fiscal.note_not_payable', {
          detail: 'Esta nota entrou no estoque sem valor a pagar, ou a conta dela foi cancelada no Financeiro.',
        });
      }
      if (outcome === 'not_payable') {
        throw new ProblemException('fiscal.note_not_payable', { detail: 'A nota está sem valor a pagar.' });
      }
      return this.detail(tx, auth, id);
    });
  }

  private async detail(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<NfeDocumentDetail> {
    const row = await this.visible(tx, auth, id);
    const view = (await this.views(tx, auth, [row]))[0]!;
    const full = await tx.nfeDocument.findUniqueOrThrow({
      where: { id },
      omit: { xmlSealed: true },
      include: { items: { orderBy: { itemNumber: 'asc' } } },
    });
    return {
      ...view,
      issuerState: full.issuerState,
      issuerStateRegistration: full.issuerStateRegistration,
      issuerTaxRegime: full.issuerTaxRegime,
      authorizedAt: full.authorizedAt?.toISOString() ?? null,
      totals: view.blind
        ? null
        : {
            products: full.productsTotal.toFixed(2),
            discount: money(full.discountTotal),
            freight: money(full.freightTotal),
            insurance: money(full.insuranceTotal),
            other: money(full.otherTotal),
            icms: money(full.icmsTotal),
            icmsSt: money(full.icmsStTotal),
            ipi: money(full.ipiTotal),
            pis: money(full.pisTotal),
            cofins: money(full.cofinsTotal),
            ibs: money(full.ibsTotal),
            cbs: money(full.cbsTotal),
          },
      items: view.blind ? [] : full.items.map(itemView),
      payables: await this.payables(tx, auth, row),
    };
  }

  /** As contas a pagar da compra, para quem tem `finance.read` em alguma unidade do CNPJ; nulo para os outros. */
  private async payables(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    note: { id: string; kind: string; accessKey: string; legalEntityId: string },
  ): Promise<NfeDocumentDetail['payables']> {
    const readable = auth.units.filter(
      (u) => u.legalEntityId === note.legalEntityId && hasAt(auth.grants, u.id, 'finance.read'),
    );
    if (readable.length === 0) return null;
    return note.kind === 'purchase' ? (await goodsNotePayables(tx, note)).map(notePayableView) : [];
  }

  async xml(auth: RequestAuth, client: ClientInfo, id: string): Promise<{ xml: Buffer; fileName: string }> {
    return this.db.run(async (tx) => {
      const row = await this.visible(tx, auth, id);
      if ((await this.uses(tx, auth, [row])).get(row.accessKey)?.blind) throw new ProblemException('fiscal.nfe_blind');
      const { xmlSealed } = await tx.nfeDocument.findUniqueOrThrow({ where: { id }, select: { xmlSealed: true } });
      const tenantId = auth.session.tenantId;
      const xml = this.cipher.openInbound({ tenantId, legalEntityId: row.legalEntityId, documentId: id }, xmlSealed);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.nfe_xml_downloaded',
          entityType: 'nfe_document',
          entityId: id,
          entityLabel: `NF ${String(row.number)}`,
          changes: { number: row.number, series: row.series },
        },
        tx,
      );
      return { xml, fileName: `nfe-${row.accessKey}.xml` };
    });
  }

  async pending(auth: RequestAuth, unitId?: string): Promise<NfeDocumentPending> {
    const units = this.readableUnits(auth, unitId).map((u) => u.id);
    return this.db.run(async (tx) => {
      const receipts = await tx.$queryRaw<
        {
          id: string;
          unit_name: string;
          supplier_name: string;
          invoice_number: number;
          invoice_key: string;
          issued_on: string;
          received_at: Date;
        }[]
      >`
        SELECT r.id, u.name AS unit_name, coalesce(s.trade_name, s.corporate_name) AS supplier_name, r.invoice_number,
               r.invoice_key, r.issued_on::text AS issued_on, r.received_at
          FROM stock_receipts r
          JOIN units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
          JOIN suppliers s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id
         WHERE r.unit_id = ANY(${units}::uuid[]) AND r.reversed_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM nfe_documents d
                            WHERE d.tenant_id = r.tenant_id AND d.access_key = r.invoice_key)
         ORDER BY r.received_at DESC, r.id DESC LIMIT ${NFE_PENDING_LIMIT + 1}::int`;
      const issues = await tx.stockTransferFiscalIssue.findMany({
        where: {
          resolvedAt: null,
          transfer: { OR: [{ fromUnitId: { in: units } }, { toUnitId: { in: units } }] },
        },
        select: {
          ...FISCAL_ISSUE_SELECT,
          transfer: { select: { id: true, number: true, fromUnitId: true, toUnitId: true } },
        },
        orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
        take: NFE_PENDING_LIMIT + 1,
      });
      const unitNames = await this.unitNames(
        tx,
        issues.flatMap((i) => [i.transfer.fromUnitId, i.transfer.toUnitId]),
      );
      const names = await userNames(
        tx,
        issues.map((i) => i.openedBy),
      );
      return {
        receiptsWithoutXml: receipts.slice(0, NFE_PENDING_LIMIT).map((r) => ({
          receiptId: r.id,
          unitName: r.unit_name,
          supplierName: r.supplier_name,
          invoiceNumber: r.invoice_number,
          accessKey: r.invoice_key,
          issuedOn: r.issued_on,
          receivedAt: r.received_at.toISOString(),
        })),
        transferIssues: issues.slice(0, NFE_PENDING_LIMIT).map((i) => ({
          transferId: i.transfer.id,
          transferNumber: i.transfer.number,
          fromUnitName: unitNames.get(i.transfer.fromUnitId) ?? '',
          toUnitName: unitNames.get(i.transfer.toUnitId) ?? '',
          issue: fiscalIssueView(i, names),
        })),
        truncated: receipts.length > NFE_PENDING_LIMIT || issues.length > NFE_PENDING_LIMIT,
      };
    });
  }

  // ================================================================ apoio

  private readableUnits(auth: RequestAuth, unitId?: string): AccessibleUnit[] {
    const readable = unitsWith(auth.grants, auth.units, 'fiscal.read');
    const units = auth.units.filter((u) => readable.includes(u.id) && (unitId === undefined || u.id === unitId));
    if (unitId !== undefined && units.length === 0) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você pode ver notas' }],
      });
    }
    return units;
  }

  /** A nota é do CNPJ: vê quem tem `fiscal.read` numa unidade dele. */
  private readableEntities(auth: RequestAuth, unitId?: string): string[] {
    return [...new Set(this.readableUnits(auth, unitId).map((u) => u.legalEntityId))];
  }

  private async visible(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<DocumentRow> {
    const entities = this.readableEntities(auth);
    const row = await tx.nfeDocument.findFirst({
      where: { id, OR: [{ legalEntityId: { in: entities } }, { issuerLegalEntityId: { in: entities } }] },
      select: DOCUMENT_SELECT,
    });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  private async unitNames(tx: TenantTransactionClient, ids: readonly string[]): Promise<Map<string, string>> {
    const units = await tx.unit.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
    return new Map(units.map((u) => [u.id, u.name]));
  }

  private async uses(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    rows: readonly { accessKey: string }[],
  ): Promise<Map<string, NoteUse>> {
    const keys = rows.map((r) => r.accessKey);
    const [receipts, transfers] = await Promise.all([
      tx.stockReceipt.findMany({
        where: { invoiceKey: { in: keys }, reversedAt: null },
        select: { id: true, invoiceKey: true, unitId: true },
      }),
      tx.stockTransfer.findMany({
        where: { nfeKey: { in: keys }, status: { not: 'cancelled' } },
        select: { id: true, nfeKey: true, toUnitId: true, status: true, dispatchedBy: true },
      }),
    ]);
    const names = await this.unitNames(tx, [...receipts.map((r) => r.unitId), ...transfers.map((t) => t.toUnitId)]);
    const uses = new Map<string, NoteUse>();
    for (const r of receipts) {
      uses.set(r.invoiceKey, {
        link: { type: 'receipt', id: r.id, unitName: names.get(r.unitId) ?? '' },
        blind: false,
      });
    }
    for (const t of transfers) {
      uses.set(t.nfeKey!, {
        link: { type: 'transfer', id: t.id, unitName: names.get(t.toUnitId) ?? '' },
        blind:
          t.status === 'in_transit' &&
          t.dispatchedBy !== auth.user.id &&
          hasAt(auth.grants, t.toUnitId, 'stock.transfer'),
      });
    }
    return uses;
  }

  private async views(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    rows: readonly DocumentRow[],
  ): Promise<NfeDocument[]> {
    if (rows.length === 0) return [];
    const uses = await this.uses(tx, auth, rows);
    const entities = await tx.legalEntity.findMany({
      where: { id: { in: rows.map((r) => r.legalEntityId) } },
      select: { id: true, corporateName: true, tradeName: true },
    });
    const names = await userNames(
      tx,
      rows.map((r) => r.storedBy),
    );
    return rows.map((r) => {
      const use = uses.get(r.accessKey);
      const recipient = entities.find((e) => e.id === r.legalEntityId);
      const blind = use?.blind ?? false;
      return {
        id: r.id,
        kind: r.kind as NfeDocumentKind,
        situation: use ? 'linked' : 'pending',
        accessKey: r.accessKey,
        number: r.number,
        series: r.series,
        issuedOn: dateOf(r.issuedOn),
        operation: r.operation,
        issuer: { cnpj: r.issuerCnpj, name: r.issuerName },
        recipient: {
          legalEntityId: r.legalEntityId,
          cnpj: r.recipientCnpj,
          name: recipient?.tradeName ?? recipient?.corporateName ?? '',
        },
        blind,
        total: blind ? null : r.total.toFixed(2),
        itemCount: blind ? null : r._count.items,
        link: use?.link ?? null,
        stored: stampOf(names, r.storedAt, r.storedBy)!,
      };
    });
  }
}
