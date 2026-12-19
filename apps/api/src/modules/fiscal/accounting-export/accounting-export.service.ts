import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  FINANCE_ACCOUNT_KIND_LABELS,
  FINANCE_MOVEMENT_KIND_LABELS,
  FINANCE_TITLE_ORIGIN_LABELS,
  FINANCE_TITLE_STATUS_LABELS,
  FISCAL_EXPORT_EARLIEST_MONTH,
  FISCAL_EXPORT_MAX_DOCUMENTS,
  FISCAL_EXPORTS_PER_HOUR,
  type FinanceAccountKind,
  type FinanceMovementKind,
  type FinanceTitleOrigin,
  type FinanceTitleStatus,
  type FiscalAccountingExportQuery,
  type FiscalExportOptions,
  fiscalExportFileName,
  fiscalMonthRange,
  formatCnpj,
  formatCpf,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
  previousFiscalMonth,
  REFUND_METHOD_LABELS,
  type RefundMethod,
} from '@sl/contracts';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { FiscalDocumentCipher } from '../../../core/crypto/fiscal-document.js';
import { PiiCipher } from '../../../core/crypto/pii.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import { csvTable, negateMoney as negate } from '../../../core/export/csv.js';
import { ZipWriter } from '../../../core/export/zip-writer.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { UsageService } from '../../../core/usage/usage.service.js';
import {
  type BalanceRow,
  BALANCE_COLUMNS,
  LEDGER_COLUMNS,
  type LedgerRow,
  NOTE_COLUMNS,
  type NoteRow,
  PAYABLE_COLUMNS,
  type PayableRow,
  RECEIPT_COLUMNS,
  type ReceiptRow,
} from './accounting-export.columns.js';

/** Uma foto só para todos os arquivos (ADR-0032 §1), com teto de tempo em cada consulta. */
const STATEMENT_TIMEOUT = '30s';
const TRANSACTION_TIMEOUT_MS = 120_000;
/** XML lidos do banco por vez (o pacote guarda só a versão comprimida). */
const XML_BATCH = 200;
const FALLBACK_TIME_ZONE = 'America/Sao_Paulo';

/** Origens de título a receber cuja baixa é recebimento de cliente; as do balcão chegam ao banco pelo razão. */
const RECEIVABLE_ORIGINS: readonly FinanceTitleOrigin[] = ['sale_invoice', 'manual', 'legacy'];

const ENVIRONMENT_LABELS: Record<string, string> = {
  production: 'Produção',
  homologation: 'Produção Restrita (sem valor fiscal)',
  simulated: 'Simulada (sem valor fiscal)',
};

/** `AAAA-MM` local de um instante no fuso indicado. */
const localMonth = (at: Date, timeZone: string): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}`;
};

/** `AAAA-MM-DD hh:mm` local. */
const localDateTime = (at: Date, timeZone: string): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
};

const cents = (value: string): bigint => {
  const [int = '0', frac = ''] = value.replace('-', '').split('.');
  const abs = BigInt(int) * 100n + BigInt((frac + '00').slice(0, 2));
  return value.startsWith('-') ? -abs : abs;
};
const brl = (value: bigint): string => {
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}R$ ${String(abs / 100n)},${String(abs % 100n).padStart(2, '0')}`;
};

/** Documento formatado (CPF de 11 dígitos ou CNPJ de 14); vazio se não houver. */
const document = (value: string | null): string | null => {
  if (!value) return null;
  return value.length === 11 ? formatCpf(value) : formatCnpj(value);
};

const safeFilePart = (value: string): string => value.replace(/[^0-9A-Za-z-]/g, '-');

interface LegalEntityScope {
  readonly id: string;
  readonly cnpj: string;
  readonly corporateName: string;
  readonly units: readonly { id: string; code: string; timezone: string; status: string }[];
}

/** Linha de baixa (a receber ou a pagar) com o título, para os dois CSV. */
interface SettlementLine {
  id: string;
  settled_on: string;
  reversed_on: string | null;
  reversed: boolean;
  unit_code: string;
  sale_number: number | null;
  note_number: string | null;
  origin: FinanceTitleOrigin;
  category: string | null;
  counterparty_kind: string;
  counterparty_name: string;
  counterparty_doc: string | null;
  document_number: string | null;
  description: string;
  issued_on: string;
  due_on: string | null;
  installment_number: number;
  installment_count: number;
  title_status: FinanceTitleStatus;
  amount: string;
  interest: string;
  fine: string;
  discount: string;
}

interface Package {
  readonly notes: NoteRow[];
  readonly receipts: ReceiptRow[];
  readonly payables: PayableRow[];
  readonly ledger: LedgerRow[];
  readonly balances: BalanceRow[];
  readonly pending: number;
  readonly xml: { authorized: number; cancelled: number; missing: number };
}

/**
 * M13 — Exportação contábil mensal por CNPJ (ADR-0032, F6): o ZIP com os CSV dos lançamentos do mês e os XML das
 * notas, lidos do armazenamento cifrado. `fiscal.export` (rede, MFA), auditada sem o conteúdo e limitada por hora.
 */
@Injectable()
export class FiscalAccountingExportService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly usage: UsageService,
    private readonly pii: PiiCipher,
    private readonly xmlCipher: FiscalDocumentCipher,
  ) {}

  /** `GET /fiscal/accounting-export/options`: os CNPJs da rede com o mês mais recente aceito e o sugerido. */
  async options(): Promise<FiscalExportOptions> {
    const now = this.clock.now();
    const entities = await this.db.run((tx) =>
      tx.legalEntity.findMany({
        select: {
          id: true,
          cnpj: true,
          corporateName: true,
          tradeName: true,
          status: true,
          units: { select: { id: true, code: true, timezone: true, status: true } },
        },
        orderBy: [{ status: 'asc' }, { corporateName: 'asc' }],
      }),
    );
    return {
      legalEntities: entities.map((entity) => {
        const latestMonth = this.latestMonth(entity, now);
        return {
          id: entity.id,
          cnpj: entity.cnpj,
          corporateName: entity.corporateName,
          tradeName: entity.tradeName,
          status: entity.status === 'inactive' ? 'inactive' : 'active',
          latestMonth,
          suggestedMonth: previousFiscalMonth(latestMonth),
        };
      }),
      earliestMonth: FISCAL_EXPORT_EARLIEST_MONTH,
      exportsPerHour: FISCAL_EXPORTS_PER_HOUR,
    };
  }

  /** `GET /fiscal/accounting-export`: confere o mês, o teto e o limite; monta o ZIP; audita; devolve o arquivo. */
  async export(
    auth: RequestAuth,
    client: ClientInfo,
    query: FiscalAccountingExportQuery,
  ): Promise<{ fileName: string; zip: Buffer }> {
    const now = this.clock.now();
    const entity = await this.db.run((tx) =>
      tx.legalEntity.findUnique({
        where: { id: query.legalEntityId },
        select: {
          id: true,
          cnpj: true,
          corporateName: true,
          units: { select: { id: true, code: true, timezone: true, status: true }, orderBy: { code: 'asc' } },
        },
      }),
    );
    if (!entity) throw new ProblemException('resource.not_found');
    const latest = this.latestMonth(entity, now);
    if (query.month > latest) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'month', message: 'Este mês ainda não começou' }],
      });
    }
    const range = fiscalMonthRange(query.month);
    const documents = await this.db.run((tx) => this.countDocuments(tx, entity.id, range));
    if (documents > FISCAL_EXPORT_MAX_DOCUMENTS) {
      throw new ProblemException('fiscal.export_too_large', {
        detail: `O mês tem ${String(documents)} notas; o pacote aceita até ${String(FISCAL_EXPORT_MAX_DOCUMENTS)}.`,
      });
    }
    await this.consume(auth);

    const timeZone = entity.units.find((unit) => unit.status === 'active')?.timezone ?? FALLBACK_TIME_ZONE;
    const zip = new ZipWriter({ modifiedAt: now, timeZone });
    const pack = await this.db.run(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await tx.$executeRaw`SELECT set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`;
        return this.collect(tx, auth.session.tenantId, entity, range, zip);
      },
      { timeout: TRANSACTION_TIMEOUT_MS, isolationLevel: 'RepeatableRead' },
    );

    const rows = {
      notes: pack.notes.length,
      receipts: pack.receipts.length,
      payables: pack.payables.length,
      ledger: pack.ledger.length,
      balances: pack.balances.length,
    };
    const partial = query.month === latest;
    zip.add(
      'LEIA-ME.txt',
      this.readme({ entity, month: query.month, range, now, timeZone, by: auth.user.name, partial, pack }),
    );
    zip.add('notas-fiscais.csv', csvTable(NOTE_COLUMNS, pack.notes));
    zip.add('recebimentos.csv', csvTable(RECEIPT_COLUMNS, pack.receipts));
    zip.add('contas-a-pagar.csv', csvTable(PAYABLE_COLUMNS, pack.payables));
    zip.add('livro-razao.csv', csvTable(LEDGER_COLUMNS, pack.ledger));
    zip.add('saldos-das-contas.csv', csvTable(BALANCE_COLUMNS, pack.balances));
    const bytes = zip.finish();
    const sha256 = createHash('sha256').update(bytes).digest('hex');

    await this.audit.record({
      ...actorOf(auth, client),
      action: 'fiscal.accounting_exported',
      entityType: 'legal_entity',
      entityId: entity.id,
      entityLabel: formatCnpj(entity.cnpj),
      changes: {
        month: query.month,
        partialMonth: partial,
        rows,
        xmlFiles: { authorized: pack.xml.authorized, cancelled: pack.xml.cancelled },
        withoutXml: pack.xml.missing,
        pending: pack.pending,
        bytes: bytes.length,
        sha256,
      },
    });
    return { fileName: fiscalExportFileName(entity.cnpj, query.month), zip: bytes };
  }

  /** O mês corrente mais adiantado entre os fusos das unidades do CNPJ (sem unidade: o de Brasília). */
  private latestMonth(entity: { units: readonly { timezone: string }[] }, now: Date): string {
    const zones = entity.units.length > 0 ? entity.units.map((unit) => unit.timezone) : [FALLBACK_TIME_ZONE];
    return zones
      .map((zone) => localMonth(now, zone))
      .sort()
      .at(-1)!;
  }

  private async consume(auth: RequestAuth): Promise<void> {
    const check = await this.db.run((tx) =>
      this.usage.consume(tx, { tenantId: auth.session.tenantId, userId: auth.user.id }, 'fiscal_export', [
        { windowHours: 1, max: FISCAL_EXPORTS_PER_HOUR },
      ]),
    );
    if (!check.allowed) {
      throw new ProblemException('fiscal.export_limit_reached', { retryAfterSeconds: check.retryAfterSeconds });
    }
  }

  private async countDocuments(
    tx: TenantTransactionClient,
    legalEntityId: string,
    range: { from: string; to: string },
  ): Promise<number> {
    const [row] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n
        FROM fiscal_documents fd JOIN units u ON u.id = fd.unit_id
       WHERE fd.legal_entity_id = ${legalEntityId}::uuid AND fd.status IN ('authorized', 'cancelled')
         AND ((fd.issued_at AT TIME ZONE u.timezone)::date BETWEEN ${range.from}::date AND ${range.to}::date
           OR (fd.cancelled_at AT TIME ZONE u.timezone)::date BETWEEN ${range.from}::date AND ${range.to}::date)`;
    return row?.n ?? 0;
  }

  private async collect(
    tx: TenantTransactionClient,
    tenantId: string,
    entity: LegalEntityScope,
    range: { from: string; to: string },
    zip: ZipWriter,
  ): Promise<Package> {
    const { notes, xml } = await this.notes(tx, tenantId, entity.id, range, zip);
    const [pending] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n
        FROM fiscal_documents fd JOIN units u ON u.id = fd.unit_id
       WHERE fd.legal_entity_id = ${entity.id}::uuid AND fd.status IN ('queued', 'processing', 'rejected')
         AND (fd.created_at AT TIME ZONE u.timezone)::date BETWEEN ${range.from}::date AND ${range.to}::date`;
    const receivable = await this.settlements(tx, entity.id, range, 'receivable');
    const payable = await this.settlements(tx, entity.id, range, 'payable');
    return {
      notes,
      receipts: await this.receipts(tx, entity.id, range, receivable),
      payables: await this.payables(tx, entity.id, range, payable),
      ledger: await this.ledger(tx, entity.id, range),
      balances: await this.balances(tx, entity.id, range),
      pending: pending?.n ?? 0,
      xml,
    };
  }

  // ------------------------------------------------------------------ notas e XML (§5.1 e §5.5)

  private async notes(
    tx: TenantTransactionClient,
    tenantId: string,
    legalEntityId: string,
    range: { from: string; to: string },
    zip: ZipWriter,
  ): Promise<{ notes: NoteRow[]; xml: Package['xml'] }> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        number: string | null;
        access_key: string | null;
        environment: string | null;
        status: 'authorized' | 'cancelled';
        issued_on: string | null;
        cancelled_on: string | null;
        unit_code: string;
        sale_number: number | null;
        service_code: string;
        amount: string;
        iss_rate: string;
        iss_amount: string;
        cbs_rate: string;
        cbs_amount: string;
        ibs_rate: string;
        ibs_amount: string;
        taker_kind: string;
        taker_person_id: string | null;
        company_cnpj: string | null;
        company_name: string | null;
        has_xml: boolean;
      }[]
    >`
      SELECT fd.id, fd.number, fd.access_key, fd.environment, fd.status,
             (fd.issued_at AT TIME ZONE u.timezone)::date::text AS issued_on,
             (fd.cancelled_at AT TIME ZONE u.timezone)::date::text AS cancelled_on,
             u.code AS unit_code, s.number AS sale_number, fd.service_code,
             fd.amount::text AS amount, fd.iss_rate::text AS iss_rate, fd.iss_amount::text AS iss_amount,
             fd.cbs_rate::text AS cbs_rate, fd.cbs_amount::text AS cbs_amount,
             fd.ibs_rate::text AS ibs_rate, fd.ibs_amount::text AS ibs_amount,
             fd.taker_kind, fd.taker_person_id, cc.cnpj AS company_cnpj, cc.corporate_name AS company_name,
             fd.nfse_xml_sealed IS NOT NULL AS has_xml
        FROM fiscal_documents fd
        JOIN units u ON u.id = fd.unit_id
        JOIN sales s ON s.id = fd.sale_id
        LEFT JOIN client_companies cc ON cc.id = fd.taker_company_id AND fd.taker_kind = 'company'
       WHERE fd.legal_entity_id = ${legalEntityId}::uuid AND fd.status IN ('authorized', 'cancelled')
         AND ((fd.issued_at AT TIME ZONE u.timezone)::date BETWEEN ${range.from}::date AND ${range.to}::date
           OR (fd.cancelled_at AT TIME ZONE u.timezone)::date BETWEEN ${range.from}::date AND ${range.to}::date)
       ORDER BY fd.issued_at, fd.id`;

    // O CPF do tomador pessoa, decifrado do cadastro (ADR-0009), como o emissor nacional faz na DPS.
    const personIds = [...new Set(rows.flatMap((r) => (r.taker_person_id ? [r.taker_person_id] : [])))];
    const people = personIds.length
      ? await tx.patient.findMany({ where: { id: { in: personIds } }, select: { id: true, cpfCiphertext: true } })
      : [];
    const cpfs = new Map(
      people.flatMap((p) =>
        p.cpfCiphertext ? [[p.id, this.pii.open({ tenantId, patientId: p.id }, 'cpf', p.cpfCiphertext)] as const] : [],
      ),
    );

    const xml = { authorized: 0, cancelled: 0, missing: 0 };
    const included = new Set<string>();
    const withXml = rows.filter((r) => r.has_xml && r.number && r.access_key);
    for (let i = 0; i < withXml.length; i += XML_BATCH) {
      const batch = withXml.slice(i, i + XML_BATCH);
      const sealed = await tx.fiscalDocument.findMany({
        where: { id: { in: batch.map((r) => r.id) } },
        select: { id: true, nfseXmlSealed: true },
      });
      const byId = new Map(sealed.map((s) => [s.id, s.nfseXmlSealed]));
      for (const row of batch) {
        const blob = byId.get(row.id);
        if (!blob) continue;
        const content = this.xmlCipher.open({ tenantId, legalEntityId, documentId: row.id }, blob);
        const folder = row.status === 'cancelled' ? 'canceladas' : 'autorizadas';
        zip.add(`xml/${folder}/NFSe-${safeFilePart(row.number!)}_${safeFilePart(row.access_key!)}.xml`, content);
        xml[row.status === 'cancelled' ? 'cancelled' : 'authorized'] += 1;
        included.add(row.id);
      }
    }
    xml.missing = rows.length - xml.authorized - xml.cancelled;

    const notes = rows.map((r): NoteRow => ({
      number: r.number,
      accessKey: r.access_key,
      environment: ENVIRONMENT_LABELS[r.environment ?? ''] ?? null,
      status: r.status === 'cancelled' ? 'Cancelada' : 'Autorizada',
      issuedOn: r.issued_on,
      cancelledOn: r.cancelled_on,
      unit: r.unit_code,
      sale: r.sale_number,
      serviceCode: r.service_code,
      amount: r.amount,
      issRate: r.iss_rate,
      iss: r.iss_amount,
      cbsRate: r.cbs_rate,
      cbs: r.cbs_amount,
      ibsRate: r.ibs_rate,
      ibs: r.ibs_amount,
      takerKind: r.taker_kind === 'company' ? 'Empresa' : 'Pessoa física',
      takerDocument:
        r.taker_kind === 'company'
          ? document(r.company_cnpj)
          : document(r.taker_person_id ? (cpfs.get(r.taker_person_id) ?? null) : null),
      // O nome da pessoa (paciente ou pagador) não vai (ADR-0032 §5.1 e §8); o da empresa, sim.
      takerName: r.taker_kind === 'company' ? r.company_name : null,
      xml: included.has(r.id) ? 'Sim' : 'Não',
    }));
    return { notes, xml };
  }

  // ------------------------------------------------------------------ baixas (a receber e a pagar)

  private settlements(
    tx: TenantTransactionClient,
    legalEntityId: string,
    range: { from: string; to: string },
    direction: 'receivable' | 'payable',
  ): Promise<SettlementLine[]> {
    const receivable = direction === 'receivable';
    return tx.$queryRaw<SettlementLine[]>`
      SELECT st.id, b.settled_on::text AS settled_on,
             (st.reversed_at AT TIME ZONE u.timezone)::date::text AS reversed_on, st.reversed_at IS NOT NULL AS reversed,
             u.code AS unit_code, s.number AS sale_number,
             (SELECT string_agg(fd.number, ', ' ORDER BY fd.id) FROM fiscal_documents fd
               WHERE fd.sale_id = t.sale_id AND fd.status = 'authorized') AS note_number,
             t.origin, CASE WHEN pc.name IS NULL THEN c.name ELSE pc.name || ' / ' || c.name END AS category,
             t.counterparty_kind, t.counterparty_name, coalesce(sp.cnpj, cc.cnpj) AS counterparty_doc,
             t.document_number, t.description, t.issued_on::text AS issued_on, t.due_on::text AS due_on,
             t.installment_number, t.installment_count, t.status AS title_status,
             st.amount::text AS amount, st.interest::text AS interest, st.fine::text AS fine,
             st.discount::text AS discount
        FROM finance_settlements st
        JOIN finance_settlement_batches b ON b.id = st.batch_id
        JOIN finance_titles t ON t.id = st.title_id
        JOIN units u ON u.id = t.unit_id
        LEFT JOIN sales s ON s.id = t.sale_id
        LEFT JOIN suppliers sp ON sp.id = t.supplier_id
        LEFT JOIN client_companies cc ON cc.id = t.company_id
        LEFT JOIN finance_categories c ON c.id = t.category_id
        LEFT JOIN finance_categories pc ON pc.id = c.parent_id
       WHERE b.legal_entity_id = ${legalEntityId}::uuid AND t.direction = ${direction}
         AND ((${receivable}::boolean AND t.origin = ANY(${RECEIVABLE_ORIGINS}::text[]))
           OR (NOT ${receivable}::boolean AND t.origin <> 'refund'))
         AND (b.settled_on BETWEEN ${range.from}::date AND ${range.to}::date
           OR (st.reversed_at AT TIME ZONE u.timezone)::date BETWEEN ${range.from}::date AND ${range.to}::date)
       ORDER BY b.settled_on, st.id`;
  }

  /** Contraparte sem pessoa: a empresa e o fornecedor com o CNPJ; o adquirente e a contraparte livre pelo nome. */
  private counterparty(line: {
    counterparty_kind: string;
    counterparty_name: string;
    counterparty_doc: string | null;
  }) {
    if (line.counterparty_kind === 'person') return { name: null, doc: null };
    return { name: line.counterparty_name, doc: document(line.counterparty_doc) };
  }

  // ------------------------------------------------------------------ recebimentos (§5.2)

  private async receipts(
    tx: TenantTransactionClient,
    legalEntityId: string,
    range: { from: string; to: string },
    settlements: readonly SettlementLine[],
  ): Promise<ReceiptRow[]> {
    const out: (ReceiptRow & { sortKey: string })[] = [];
    const payments = await tx.$queryRaw<
      {
        id: string;
        day: string;
        unit_code: string;
        sale_number: number | null;
        note_number: string | null;
        method: PaymentMethod;
        acquirer: string | null;
        installments: number | null;
        receipt_number: number;
        amount: string;
        corrected: boolean;
        not_received: boolean;
        company_name: string | null;
        company_cnpj: string | null;
      }[]
    >`
      SELECT p.id, p.business_date::text AS day, u.code AS unit_code, s.number AS sale_number,
             (SELECT string_agg(fd.number, ', ' ORDER BY fd.id) FROM fiscal_documents fd
               WHERE fd.sale_id = s.id AND fd.status = 'authorized') AS note_number,
             p.method, a.name AS acquirer, p.installments, p.receipt_number, p.amount::text AS amount,
             p.corrected_at IS NOT NULL AS corrected, p.not_received_title_id IS NOT NULL AS not_received,
             cc.corporate_name AS company_name, cc.cnpj AS company_cnpj
        FROM sale_payments p
        JOIN sales s ON s.id = p.sale_id
        JOIN units u ON u.id = p.unit_id
        LEFT JOIN card_acquirers a ON a.id = p.acquirer_id
        LEFT JOIN client_companies cc ON cc.id = s.company_id AND s.customer_kind = 'company'
       WHERE s.legal_entity_id = ${legalEntityId}::uuid
         AND p.business_date BETWEEN ${range.from}::date AND ${range.to}::date`;
    for (const p of payments) {
      out.push({
        sortKey: `${p.day}|1|${p.id}`,
        date: p.day,
        type: 'Pagamento de venda',
        unit: p.unit_code,
        sale: p.sale_number,
        note: p.note_number,
        method: PAYMENT_METHOD_LABELS[p.method] ?? p.method,
        acquirer: p.acquirer,
        installments: p.installments,
        origin: null,
        category: null,
        counterparty: p.company_name,
        counterpartyDocument: document(p.company_cnpj),
        document: String(p.receipt_number),
        description: null,
        amount: p.amount,
        interest: null,
        fine: null,
        discount: null,
        status: p.not_received ? 'Não recebido' : p.corrected ? 'Corrigido' : 'Válido',
      });
    }

    const refunds = await tx.$queryRaw<
      {
        id: string;
        day: string;
        unit_code: string;
        sale_number: number | null;
        note_number: string | null;
        method: RefundMethod;
        receipt_number: number | null;
        amount: string;
      }[]
    >`
      SELECT r.id, (r.executed_at AT TIME ZONE u.timezone)::date::text AS day, u.code AS unit_code,
             s.number AS sale_number,
             (SELECT string_agg(fd.number, ', ' ORDER BY fd.id) FROM fiscal_documents fd
               WHERE fd.sale_id = s.id AND fd.status = 'authorized') AS note_number,
             r.method, r.receipt_number, r.amount::text AS amount
        FROM sale_refunds r
        JOIN sales s ON s.id = r.sale_id
        JOIN units u ON u.id = r.unit_id
       WHERE s.legal_entity_id = ${legalEntityId}::uuid AND r.status = 'done'
         AND (r.executed_at AT TIME ZONE u.timezone)::date BETWEEN ${range.from}::date AND ${range.to}::date`;
    for (const r of refunds) {
      out.push({
        sortKey: `${r.day}|2|${r.id}`,
        date: r.day,
        type: 'Devolução ao cliente',
        unit: r.unit_code,
        sale: r.sale_number,
        note: r.note_number,
        method: REFUND_METHOD_LABELS[r.method] ?? r.method,
        acquirer: null,
        installments: null,
        origin: null,
        category: null,
        counterparty: null,
        counterpartyDocument: null,
        document: r.receipt_number === null ? null : String(r.receipt_number),
        description: null,
        amount: negate(r.amount),
        interest: null,
        fine: null,
        discount: null,
        status: 'Feita',
      });
    }

    for (const line of settlements) {
      const party = this.counterparty(line);
      const base = {
        unit: line.unit_code,
        sale: line.sale_number,
        note: line.note_number,
        method: null,
        acquirer: null,
        installments: null,
        origin: FINANCE_TITLE_ORIGIN_LABELS[line.origin] ?? line.origin,
        category: line.category,
        counterparty: party.name,
        counterpartyDocument: party.doc,
        document: line.document_number,
        description: line.description,
      };
      if (inRange(line.settled_on, range)) {
        out.push({
          ...base,
          sortKey: `${line.settled_on}|3|${line.id}`,
          date: line.settled_on,
          type: 'Baixa de título a receber',
          amount: line.amount,
          interest: line.interest,
          fine: line.fine,
          discount: line.discount,
          status: line.reversed ? 'Estornada' : 'Válida',
        });
      }
      if (line.reversed_on && inRange(line.reversed_on, range)) {
        out.push({
          ...base,
          sortKey: `${line.reversed_on}|4|${line.id}`,
          date: line.reversed_on,
          type: 'Estorno de baixa',
          amount: negate(line.amount),
          interest: negate(line.interest),
          fine: negate(line.fine),
          discount: negate(line.discount),
          status: null,
        });
      }
    }

    const incomes = await tx.$queryRaw<
      {
        id: string;
        day: string;
        unit_code: string;
        category: string;
        description: string;
        document_number: string;
        amount: string;
        reversed: boolean;
      }[]
    >`
      SELECT ci.id, cs.business_date::text AS day, u.code AS unit_code,
             CASE WHEN pc.name IS NULL THEN c.name ELSE pc.name || ' / ' || c.name END AS category,
             ci.description, ci.document_number, ci.amount::text AS amount,
             EXISTS (SELECT 1 FROM cash_reversal_requests rr
                      WHERE rr.income_id = ci.id AND rr.status = 'approved') AS reversed
        FROM cash_incomes ci
        JOIN cash_sessions cs ON cs.id = ci.session_id
        JOIN units u ON u.id = ci.unit_id
        JOIN finance_categories c ON c.id = ci.category_id
        LEFT JOIN finance_categories pc ON pc.id = c.parent_id
       WHERE u.legal_entity_id = ${legalEntityId}::uuid
         AND cs.business_date BETWEEN ${range.from}::date AND ${range.to}::date`;
    for (const i of incomes) {
      out.push({
        sortKey: `${i.day}|5|${i.id}`,
        date: i.day,
        type: 'Receita extra do caixa',
        unit: i.unit_code,
        sale: null,
        note: null,
        method: PAYMENT_METHOD_LABELS.cash,
        acquirer: null,
        installments: null,
        origin: null,
        category: i.category,
        counterparty: null,
        counterpartyDocument: null,
        document: i.document_number,
        description: i.description,
        amount: i.amount,
        interest: null,
        fine: null,
        discount: null,
        status: i.reversed ? 'Estornada' : 'Válida',
      });
    }
    return sorted(out);
  }

  // ------------------------------------------------------------------ contas a pagar (§5.3)

  private async payables(
    tx: TenantTransactionClient,
    legalEntityId: string,
    range: { from: string; to: string },
    settlements: readonly SettlementLine[],
  ): Promise<PayableRow[]> {
    const out: (PayableRow & { sortKey: string })[] = [];
    const titles = await tx.$queryRaw<
      {
        id: string;
        unit_code: string;
        origin: FinanceTitleOrigin;
        category: string | null;
        counterparty_kind: string;
        counterparty_name: string;
        counterparty_doc: string | null;
        document_number: string | null;
        description: string;
        issued_on: string;
        due_on: string | null;
        installment_number: number;
        installment_count: number;
        status: FinanceTitleStatus;
        amount: string;
      }[]
    >`
      SELECT t.id, u.code AS unit_code, t.origin,
             CASE WHEN pc.name IS NULL THEN c.name ELSE pc.name || ' / ' || c.name END AS category,
             t.counterparty_kind, t.counterparty_name, coalesce(sp.cnpj, cc.cnpj) AS counterparty_doc,
             t.document_number, t.description, t.issued_on::text AS issued_on, t.due_on::text AS due_on,
             t.installment_number, t.installment_count, t.status, t.amount::text AS amount
        FROM finance_titles t
        JOIN units u ON u.id = t.unit_id
        LEFT JOIN suppliers sp ON sp.id = t.supplier_id
        LEFT JOIN client_companies cc ON cc.id = t.company_id
        LEFT JOIN finance_categories c ON c.id = t.category_id
        LEFT JOIN finance_categories pc ON pc.id = c.parent_id
       WHERE t.legal_entity_id = ${legalEntityId}::uuid AND t.direction = 'payable' AND t.origin <> 'refund'
         AND t.issued_on BETWEEN ${range.from}::date AND ${range.to}::date`;
    for (const t of titles) {
      const party = this.counterparty(t);
      out.push({
        sortKey: `${t.issued_on}|1|${t.id}`,
        date: t.issued_on,
        type: 'Lançamento',
        unit: t.unit_code,
        counterparty: party.name,
        counterpartyDocument: party.doc,
        document: t.document_number,
        description: t.description,
        category: t.category,
        origin: FINANCE_TITLE_ORIGIN_LABELS[t.origin] ?? t.origin,
        issuedOn: t.issued_on,
        dueOn: t.due_on,
        installment: `${String(t.installment_number)}/${String(t.installment_count)}`,
        amount: t.amount,
        interest: null,
        fine: null,
        discount: null,
        status: FINANCE_TITLE_STATUS_LABELS[t.status] ?? t.status,
      });
    }

    for (const line of settlements) {
      const party = this.counterparty(line);
      const base = {
        unit: line.unit_code,
        counterparty: party.name,
        counterpartyDocument: party.doc,
        document: line.document_number,
        description: line.description,
        category: line.category,
        origin: FINANCE_TITLE_ORIGIN_LABELS[line.origin] ?? line.origin,
        issuedOn: line.issued_on,
        dueOn: line.due_on,
        installment: `${String(line.installment_number)}/${String(line.installment_count)}`,
      };
      if (inRange(line.settled_on, range)) {
        out.push({
          ...base,
          sortKey: `${line.settled_on}|2|${line.id}`,
          date: line.settled_on,
          type: 'Pagamento',
          amount: line.amount,
          interest: line.interest,
          fine: line.fine,
          discount: line.discount,
          status: line.reversed ? 'Estornado' : 'Válido',
        });
      }
      if (line.reversed_on && inRange(line.reversed_on, range)) {
        out.push({
          ...base,
          sortKey: `${line.reversed_on}|3|${line.id}`,
          date: line.reversed_on,
          type: 'Estorno de pagamento',
          amount: negate(line.amount),
          interest: negate(line.interest),
          fine: negate(line.fine),
          discount: negate(line.discount),
          status: null,
        });
      }
    }

    const expenses = await tx.$queryRaw<
      {
        id: string;
        day: string;
        unit_code: string;
        category: string;
        description: string;
        document_number: string;
        amount: string;
        reversed: boolean;
      }[]
    >`
      SELECT ce.id, cs.business_date::text AS day, u.code AS unit_code,
             CASE WHEN pc.name IS NULL THEN c.name ELSE pc.name || ' / ' || c.name END AS category,
             ce.description, ce.document_number, ce.amount::text AS amount,
             EXISTS (SELECT 1 FROM cash_reversal_requests rr
                      WHERE rr.expense_id = ce.id AND rr.status = 'approved') AS reversed
        FROM cash_expenses ce
        JOIN cash_sessions cs ON cs.id = ce.session_id
        JOIN units u ON u.id = ce.unit_id
        JOIN finance_categories c ON c.id = ce.category_id
        LEFT JOIN finance_categories pc ON pc.id = c.parent_id
       WHERE u.legal_entity_id = ${legalEntityId}::uuid
         AND cs.business_date BETWEEN ${range.from}::date AND ${range.to}::date`;
    for (const e of expenses) {
      out.push({
        sortKey: `${e.day}|4|${e.id}`,
        date: e.day,
        type: 'Despesa do caixa',
        unit: e.unit_code,
        counterparty: null,
        counterpartyDocument: null,
        document: e.document_number,
        description: e.description,
        category: e.category,
        origin: 'Despesa do caixa',
        issuedOn: e.day,
        dueOn: null,
        installment: null,
        amount: e.amount,
        interest: null,
        fine: null,
        discount: null,
        status: e.reversed ? 'Estornada' : 'Válida',
      });
    }
    return sorted(out);
  }

  // ------------------------------------------------------------------ livro-razão e saldos (§5.4)

  private async ledger(
    tx: TenantTransactionClient,
    legalEntityId: string,
    range: { from: string; to: string },
  ): Promise<LedgerRow[]> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        day: string;
        account: string;
        account_kind: FinanceAccountKind;
        bank_code: string | null;
        branch: string | null;
        account_number: string | null;
        unit_code: string | null;
        kind: FinanceMovementKind;
        amount: string;
        sale_number: number | null;
      }[]
    >`
      SELECT m.id, m.business_date::text AS day, a.name AS account, a.kind AS account_kind, a.bank_code, a.branch,
             a.account_number, u.code AS unit_code, m.kind, m.amount::text AS amount, s.number AS sale_number
        FROM finance_movements m
        JOIN finance_accounts a ON a.id = m.account_id
        LEFT JOIN units u ON u.id = coalesce(m.unit_id, a.unit_id)
        LEFT JOIN finance_movements o ON o.id = m.reverses_id
        LEFT JOIN sale_payments p ON p.id = coalesce(m.payment_id, o.payment_id)
        LEFT JOIN sale_refunds r ON r.id = coalesce(m.refund_id, o.refund_id)
        LEFT JOIN sales s ON s.id = coalesce(p.sale_id, r.sale_id)
       WHERE a.legal_entity_id = ${legalEntityId}::uuid
         AND m.business_date BETWEEN ${range.from}::date AND ${range.to}::date
       ORDER BY m.business_date, m.recorded_at, m.id`;
    return rows.map((m) => ({
      date: m.day,
      account: m.account,
      accountKind: FINANCE_ACCOUNT_KIND_LABELS[m.account_kind] ?? m.account_kind,
      bank: m.bank_code,
      branch: m.branch,
      accountNumber: m.account_number,
      unit: m.unit_code,
      movement: FINANCE_MOVEMENT_KIND_LABELS[m.kind] ?? m.kind,
      amount: m.amount,
      sale: m.sale_number,
      id: m.id,
    }));
  }

  private async balances(
    tx: TenantTransactionClient,
    legalEntityId: string,
    range: { from: string; to: string },
  ): Promise<BalanceRow[]> {
    const rows = await tx.$queryRaw<
      {
        account: string;
        account_kind: FinanceAccountKind;
        bank_code: string | null;
        branch: string | null;
        account_number: string | null;
        unit_code: string | null;
        opening: string;
        inflow: string;
        outflow: string;
        closing: string;
      }[]
    >`
      SELECT a.name AS account, a.kind AS account_kind, a.bank_code, a.branch, a.account_number, u.code AS unit_code,
             coalesce(sum(m.amount) FILTER (WHERE m.business_date < ${range.from}::date), 0)::numeric(14, 2)::text
               AS opening,
             coalesce(sum(m.amount) FILTER (WHERE m.business_date BETWEEN ${range.from}::date AND ${range.to}::date
                                              AND m.amount > 0), 0)::numeric(14, 2)::text AS inflow,
             coalesce(-sum(m.amount) FILTER (WHERE m.business_date BETWEEN ${range.from}::date AND ${range.to}::date
                                               AND m.amount < 0), 0)::numeric(14, 2)::text AS outflow,
             coalesce(sum(m.amount) FILTER (WHERE m.business_date <= ${range.to}::date), 0)::numeric(14, 2)::text
               AS closing
        FROM finance_accounts a
        LEFT JOIN units u ON u.id = a.unit_id
        LEFT JOIN finance_movements m ON m.account_id = a.id
       WHERE a.legal_entity_id = ${legalEntityId}::uuid
       GROUP BY a.id, u.code
      HAVING a.status = 'active' OR count(m.id) FILTER (WHERE m.business_date <= ${range.to}::date) > 0
       ORDER BY a.kind, u.code NULLS FIRST, a.name, a.id`;
    return rows.map((b) => ({
      account: b.account,
      accountKind: FINANCE_ACCOUNT_KIND_LABELS[b.account_kind] ?? b.account_kind,
      bank: b.bank_code,
      branch: b.branch,
      accountNumber: b.account_number,
      unit: b.unit_code,
      opening: b.opening,
      inflow: b.inflow,
      outflow: b.outflow,
      closing: b.closing,
    }));
  }

  // ------------------------------------------------------------------ LEIA-ME

  private readme(input: {
    entity: LegalEntityScope;
    month: string;
    range: { from: string; to: string };
    now: Date;
    timeZone: string;
    by: string;
    partial: boolean;
    pack: Package;
  }): string {
    const { entity, pack } = input;
    const authorized = pack.notes.filter((n) => n.status === 'Autorizada');
    const issuedInMonth = authorized.filter((n) => n.issuedOn !== null && inRange(n.issuedOn, input.range));
    const total = issuedInMonth.reduce((sum, n) => sum + cents(n.amount), 0n);
    const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;
    const lines = [
      'EXPORTAÇÃO CONTÁBIL — SAÚDE LIVRE CRM',
      '',
      `CNPJ: ${formatCnpj(entity.cnpj)}`,
      `Razão social: ${entity.corporateName}`,
      `Competência: ${input.month} (de ${input.range.from} a ${input.range.to})`,
      ...(input.partial ? ['Mês em andamento: os dados vão até o momento da exportação.'] : []),
      `Gerado em: ${localDateTime(input.now, input.timeZone)} (${input.timeZone})`,
      `Gerado por: ${input.by}`,
      '',
      'ARQUIVOS',
      `- notas-fiscais.csv: ${plural(pack.notes.length, 'nota', 'notas')} (${plural(
        authorized.length,
        'autorizada',
        'autorizadas',
      )}, ${plural(pack.notes.length - authorized.length, 'cancelada', 'canceladas')})`,
      `- recebimentos.csv: ${plural(pack.receipts.length, 'lançamento', 'lançamentos')}`,
      `- contas-a-pagar.csv: ${plural(pack.payables.length, 'lançamento', 'lançamentos')}`,
      `- livro-razao.csv: ${plural(pack.ledger.length, 'movimento', 'movimentos')}`,
      `- saldos-das-contas.csv: ${plural(pack.balances.length, 'conta', 'contas')}`,
      `- xml/autorizadas: ${plural(pack.xml.authorized, 'arquivo', 'arquivos')}`,
      `- xml/canceladas: ${plural(pack.xml.cancelled, 'arquivo', 'arquivos')}`,
      '',
      'TOTAIS',
      `- Notas autorizadas emitidas no mês (sem as canceladas): ${plural(
        issuedInMonth.length,
        'nota',
        'notas',
      )}, ${brl(total)}`,
      '',
      'AVISOS',
      pack.xml.missing > 0
        ? `- ${plural(pack.xml.missing, 'nota sem XML guardado', 'notas sem XML guardado')} no sistema (simuladas, ou ` +
          'do emissor nacional ainda não baixadas). Baixe o XML pela tela da nota e exporte de novo.'
        : '- Todas as notas do CSV têm o XML no pacote.',
      pack.pending > 0
        ? `- ${plural(pack.pending, 'nota do mês ainda na fila ou rejeitada', 'notas do mês ainda na fila ou rejeitadas')}: ` +
          'não entram no pacote.'
        : '- Nenhuma nota do mês na fila nem rejeitada.',
      '- Notas da Produção Restrita e simuladas não têm valor fiscal e vêm marcadas na coluna Ambiente.',
      '- A nota cancelada vai com o XML autorizado (pasta xml/canceladas); o cancelamento e a data estão no CSV.',
      '- A exportação é uma foto do momento: uma correção posterior só aparece exportando o mês de novo.',
      '',
      'FORMATO',
      '- CSV em UTF-8 com BOM, separador ";", uma linha de cabeçalho, uma linha por lançamento.',
      '- Datas AAAA-MM-DD; valores com vírgula decimal, sem separador de milhar; saídas e estornos com "-".',
      '- Cada lançamento conta no mês pelo fuso horário da sua unidade.',
      '- A chave de acesso tem 50 dígitos: no Excel, importe a coluna como texto.',
      '- Recebimentos: cartão, PIX e transferência aparecem uma vez, no pagamento da venda; a chegada do dinheiro ao',
      '  banco está no livro-razão. O nome de paciente ou de pagador não vai nos arquivos.',
    ];
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }
}

const inRange = (day: string, range: { from: string; to: string }): boolean => day >= range.from && day <= range.to;

function sorted<T extends { sortKey: string }>(rows: T[]): Omit<T, 'sortKey'>[] {
  return rows
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0))
    .map(({ sortKey: _sortKey, ...row }) => row);
}
