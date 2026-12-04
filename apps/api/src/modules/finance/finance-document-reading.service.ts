import { Inject, Injectable } from '@nestjs/common';
import {
  centsToMoney,
  DOCUMENT_AI_READS_PER_USER_HOUR,
  DOCUMENT_READING_MAX_BYTES,
  type DocumentKind,
  type DocumentReadingStatus,
  type DocumentReadingWarning,
  type FinanceDraftField,
  type FinanceTitleDocumentDraft,
  findDocumentCodes,
  isValidCnpj,
  IsoDateSchema,
  moneyToCents,
  type NfeKeyOk,
  normalizeCnpj,
  parsePaymentCode,
  type PaymentCodeOk,
  readNfeAccessKey,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import {
  AI_DOCUMENT_MEDIA_TYPES,
  type AiDocumentMediaType,
  DOCUMENT_READER,
  type DocumentAiUsage,
  type DocumentReader,
  DocumentReaderUnavailableError,
  type FinanceDocumentExtraction,
} from '../../core/documents/document-reader.provider.js';
import { extractPdfText } from '../../core/documents/pdf-text.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { UsageService } from '../../core/usage/usage.service.js';
import { unitToday } from '../cash/cash.service.js';
import { unitsWith } from '../purchases/purchase-rules.js';

/** O mês do limite e do uso: o calendário de Brasília (o país tem um fuso de negócio; o limite é da rede). */
const MONTH_TIME_ZONE = 'America/Sao_Paulo';
/** Títulos do modelo de despesa fixa que ainda aceitam a troca do valor, do vencimento e do código. */
const RECURRING_OPEN_STATUSES = ['to_review', 'open', 'approved'];

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

/** Os primeiros bytes de cada tipo: o `Content-Type` sozinho não basta. */
function magicMatches(type: AiDocumentMediaType, bytes: Buffer): boolean {
  switch (type) {
    case 'application/pdf':
      return bytes.subarray(0, 1024).includes('%PDF-');
    case 'image/jpeg':
      return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/webp':
      return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
  }
}

/** Texto curto de uma linha, sem controles; nulo se ficar curto demais. */
function cleanLine(value: string | null | undefined, min: number, max: number): string | null {
  if (!value) return null;
  const text = value
    // eslint-disable-next-line no-control-regex -- tira os caracteres de controle do texto lido
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
  return text.length >= min ? text : null;
}

/** "1234.56", "1.234,56" ou "1234,56" → "1234.56"; nulo se não for um valor positivo de até 12 dígitos. */
export function normalizeAmount(value: string | null | undefined): string | null {
  if (!value) return null;
  let text = value.replace(/^R\$\s*/i, '').trim();
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(text)) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,12},\d{1,2}$/.test(text)) text = text.replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+\.\d{1,2}$/.test(text)) text = text.replace(/,/g, '');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) return null;
  const cents = moneyToCents(text);
  return cents > 0n ? centsToMoney(cents) : null;
}

/** Data real entre 2000 e 2100, `AAAA-MM-DD`. */
export function normalizeDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = IsoDateSchema.safeParse(value.trim());
  if (!parsed.success) return null;
  const year = Number(parsed.data.slice(0, 4));
  return year >= 2000 && year <= 2100 ? parsed.data : null;
}

interface LocalReading {
  readonly paymentCode: PaymentCodeOk | null;
  readonly nfeKey: NfeKeyOk | null;
  /** CNPJs válidos soltos no texto, sem os da própria rede. */
  readonly cnpjs: readonly string[];
}

interface AiOutcome {
  readonly data: FinanceDocumentExtraction | null;
  readonly usage: DocumentAiUsage | null;
}

/**
 * Leitura de conta a pagar (ADR-0037): o PDF ou a foto → rascunho do lançamento manual. Primeiro a leitura grátis (o
 * texto do PDF, com os códigos conferidos pelos dígitos verificadores); quando falta o valor, o vencimento ou quem
 * recebe, a IA, dentro dos limites. Nada é gravado além do registro da leitura por IA (custo) e da auditoria; o arquivo
 * fica só nesta requisição.
 */
@Injectable()
export class FinanceDocumentReadingService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly usage: UsageService,
    @Inject(DOCUMENT_READER) private readonly reader: DocumentReader,
  ) {}

  /** O uso da IA no mês (a tela avisa antes; o administrador vê o custo). */
  async status(auth: RequestAuth): Promise<DocumentReadingStatus> {
    return this.db.run(async (tx) => {
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: auth.session.tenantId },
        select: { documentAiReadsPerMonth: true },
      });
      const used = await this.monthUsage(tx);
      return {
        aiEnabled: this.reader.enabled && tenant.documentAiReadsPerMonth > 0,
        monthlyLimit: tenant.documentAiReadsPerMonth,
        usedThisMonth: used.count,
        estimatedCostUsd: (Number(used.costMicroUsd) / 1_000_000).toFixed(2),
      };
    });
  }

  async read(
    auth: RequestAuth,
    client: ClientInfo,
    contentType: string | undefined,
    body: unknown,
  ): Promise<FinanceTitleDocumentDraft> {
    const unitId = auth.requestUnitId ?? auth.activeUnitId;
    if (!unitId || !unitsWith(auth.grants, auth.units, 'finance.write').includes(unitId)) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Escolha, no topo da tela, uma unidade em que você lança no financeiro' }],
      });
    }
    const mediaType = (contentType ?? '').split(';', 1)[0]!.trim().toLowerCase() as AiDocumentMediaType;
    if (
      !AI_DOCUMENT_MEDIA_TYPES.includes(mediaType) ||
      !Buffer.isBuffer(body) ||
      body.length === 0 ||
      body.length > DOCUMENT_READING_MAX_BYTES ||
      !magicMatches(mediaType, body)
    ) {
      throw new ProblemException('document.file_invalid');
    }
    const warnings = new Set<DocumentReadingWarning>();

    // 1. A leitura grátis: o texto do PDF (as fotos são lidas na tela, pelo leitor de código de barras do navegador).
    let texts: readonly string[] = [];
    let encrypted = false;
    if (mediaType === 'application/pdf') {
      const pdf = extractPdfText(body);
      if (pdf.ok) texts = pdf.texts;
      else if (pdf.reason === 'encrypted') encrypted = true;
    }
    const { today, ownCnpjs, aiGate } = await this.db.run(async (tx) => {
      const day = isoDay(await unitToday(tx, unitId));
      const own = await tx.legalEntity.findMany({ select: { cnpj: true } });
      return { today: day, ownCnpjs: new Set(own.map((e) => e.cnpj)), aiGate: await this.peekAiGate(tx, auth) };
    });
    const local = this.readLocal(texts, today, ownCnpjs);

    // 2. A IA, quando a leitura grátis não basta.
    let ai: AiOutcome = { data: null, usage: null };
    const localSupplierKnown = local.nfeKey !== null || local.cnpjs.length === 1;
    const localEnough = !!local.paymentCode?.amount && !!local.paymentCode.dueOn && localSupplierKnown;
    if (encrypted) {
      warnings.add('pdf_unreadable');
    } else if (!localEnough) {
      if (aiGate !== null) {
        warnings.add(aiGate);
      } else {
        const consumed = await this.db.run((tx) => this.consumeAi(tx, auth));
        if (consumed !== null) warnings.add(consumed);
        else ai = await this.callAi(body, mediaType, warnings);
      }
    }

    // 3. As regras locais sobre o que a IA trouxe, o fornecedor, a categoria e a despesa fixa.
    return this.db.run(async (tx) => {
      if (ai.usage) await this.recordAiRead(tx, auth, unitId, ai.usage);
      const draft = await this.buildDraft(tx, unitId, today, ownCnpjs, local, ai.data, warnings);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId,
          action: 'document.read',
          entityType: 'document',
          changes: {
            screen: 'finance_title',
            fileType: mediaType,
            bytes: body.length,
            source: draft.reading.source,
            kind: draft.reading.kind,
            warnings: draft.reading.warnings,
            filled: draft.filled,
            ...(ai.usage
              ? {
                  model: ai.usage.model,
                  inputTokens: ai.usage.inputTokens,
                  outputTokens: ai.usage.outputTokens,
                  costMicroUsd: ai.usage.costMicroUsd,
                }
              : {}),
          },
        },
        tx,
      );
      return draft;
    });
  }

  // ---------------------------------------------------------------- leitura grátis

  private readLocal(texts: readonly string[], today: string, ownCnpjs: ReadonlySet<string>): LocalReading {
    const codes = new Map<string, PaymentCodeOk>();
    const keys = new Map<string, NfeKeyOk>();
    const cnpjs = new Set<string>();
    for (const text of texts) {
      const found = findDocumentCodes(text, today);
      for (const code of found.paymentCodes) if (!codes.has(code.barcode)) codes.set(code.barcode, code);
      for (const key of found.nfeKeys) if (!keys.has(key.key)) keys.set(key.key, key);
      for (const cnpj of found.cnpjs) if (!ownCnpjs.has(cnpj)) cnpjs.add(cnpj);
    }
    const nfeKey = [...keys.values()].find((k) => !ownCnpjs.has(k.issuerCnpj)) ?? null;
    return { paymentCode: [...codes.values()][0] ?? null, nfeKey, cnpjs: [...cnpjs] };
  }

  // ---------------------------------------------------------------- IA: limites, chamada e custo

  /** O motivo de a IA não poder ser usada agora (sem contar nada), ou nulo. */
  private async peekAiGate(tx: TenantTransactionClient, auth: RequestAuth): Promise<DocumentReadingWarning | null> {
    if (!this.reader.enabled) return 'ai_disabled';
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: auth.session.tenantId },
      select: { documentAiReadsPerMonth: true },
    });
    if (tenant.documentAiReadsPerMonth === 0) return 'ai_disabled';
    const used = await this.monthUsage(tx);
    return used.count >= tenant.documentAiReadsPerMonth ? 'ai_network_limit' : null;
  }

  /**
   * Conta a leitura no limite da pessoa (30 por hora), sob a trava dos contadores de uso. O do mês é conferido antes:
   * duas leituras ao mesmo tempo na última vaga do mês podem passar o limite em uma (o limite é de custo, não de
   * segurança).
   */
  private async consumeAi(tx: TenantTransactionClient, auth: RequestAuth): Promise<DocumentReadingWarning | null> {
    const check = await this.usage.consume(
      tx,
      { tenantId: auth.session.tenantId, userId: auth.user.id },
      'document_ai_read',
      [{ windowHours: 1, max: DOCUMENT_AI_READS_PER_USER_HOUR }],
    );
    return check.allowed ? null : 'ai_user_limit';
  }

  private async callAi(body: Buffer, mediaType: AiDocumentMediaType, warnings: Set<DocumentReadingWarning>) {
    try {
      const result = await this.reader.readFinanceDocument(body, mediaType);
      if (result.status === 'refused') {
        warnings.add('ai_refused');
        return { data: null, usage: result.usage };
      }
      return { data: result.data, usage: result.usage };
    } catch (error) {
      if (!(error instanceof DocumentReaderUnavailableError)) throw error;
      warnings.add('ai_unavailable');
      return { data: null, usage: error.usage };
    }
  }

  private async monthUsage(tx: TenantTransactionClient): Promise<{ count: number; costMicroUsd: bigint }> {
    const [row] = await tx.$queryRaw<{ n: bigint; cost: bigint | null }[]>`
      SELECT count(*) AS n, sum(cost_micro_usd)::bigint AS cost FROM document_ai_reads
      WHERE read_at >= (date_trunc('month', now() AT TIME ZONE ${MONTH_TIME_ZONE}) AT TIME ZONE ${MONTH_TIME_ZONE})`;
    return { count: Number(row?.n ?? 0n), costMicroUsd: row?.cost ?? 0n };
  }

  private async recordAiRead(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId: string,
    usage: DocumentAiUsage,
  ): Promise<void> {
    await tx.documentAiRead.create({
      data: {
        tenantId: auth.session.tenantId,
        userId: auth.user.id,
        unitId,
        screen: 'finance_title',
        model: usage.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costMicroUsd: BigInt(usage.costMicroUsd),
      },
      select: { id: true },
    });
  }

  // ---------------------------------------------------------------- o rascunho

  private async buildDraft(
    tx: TenantTransactionClient,
    unitId: string,
    today: string,
    ownCnpjs: ReadonlySet<string>,
    local: LocalReading,
    ai: FinanceDocumentExtraction | null,
    warnings: Set<DocumentReadingWarning>,
  ): Promise<FinanceTitleDocumentDraft> {
    // O código: o lido no texto vale mais; o da IA só se passar nos dígitos verificadores.
    let code = local.paymentCode;
    if (!code && ai?.paymentCode) {
      const parsed = parsePaymentCode(ai.paymentCode, today);
      if (parsed.ok) code = parsed;
      else warnings.add('code_invalid');
    }
    let nfeKey = local.nfeKey;
    if (!nfeKey && ai?.nfeKey) {
      const parsed = readNfeAccessKey(ai.nfeKey);
      if (parsed.ok && !ownCnpjs.has(parsed.issuerCnpj)) nfeKey = parsed;
    }

    // O valor e o vencimento do código valem mais que os lidos.
    const aiAmount = normalizeAmount(ai?.amount);
    const aiDue = normalizeDate(ai?.dueOn);
    let amount = aiAmount;
    if (code?.amount) {
      if (aiAmount && aiAmount !== code.amount) warnings.add('amount_from_code');
      amount = code.amount;
    }
    let dueOn = aiDue;
    if (code?.dueOn) {
      if (aiDue && aiDue !== code.dueOn) warnings.add('due_date_from_code');
      dueOn = code.dueOn;
    }

    // Quem recebe: o emitente da nota; senão o CNPJ do texto que é fornecedor; senão o da IA; senão o único do texto.
    const aiCnpj = ai?.issuerCnpj && isValidCnpj(ai.issuerCnpj) ? normalizeCnpj(ai.issuerCnpj) : null;
    const candidates = [...new Set([...local.cnpjs, ...(aiCnpj && !ownCnpjs.has(aiCnpj) ? [aiCnpj] : [])])];
    const suppliers = await tx.supplier.findMany({
      where: { cnpj: { in: [...candidates, ...(nfeKey ? [nfeKey.issuerCnpj] : [])] } },
      select: { id: true, cnpj: true, corporateName: true, tradeName: true, status: true },
    });
    const registered = (cnpj: string) => suppliers.find((s) => s.cnpj === cnpj) ?? null;
    let cnpj: string | null = null;
    if (nfeKey) cnpj = nfeKey.issuerCnpj;
    else {
      const matches = candidates.filter((c) => registered(c));
      if (matches.length === 1) cnpj = matches[0]!;
      else if (aiCnpj && !ownCnpjs.has(aiCnpj)) cnpj = aiCnpj;
      else if (local.cnpjs.length === 1) cnpj = local.cnpjs[0]!;
    }
    const supplierRow = cnpj ? registered(cnpj) : null;
    const supplierId = supplierRow?.status === 'active' ? supplierRow.id : null;
    const supplierName = supplierRow
      ? (supplierRow.tradeName ?? supplierRow.corporateName)
      : cleanLine(ai?.issuerName, 2, 120);
    if (cnpj && !supplierRow) warnings.add('supplier_not_registered');
    const supplier = cnpj || supplierName ? { supplierId, name: supplierName, cnpj } : null;

    const installments =
      ai?.installments && ai.installments > 1 && ai.installments <= 60 ? Math.trunc(ai.installments) : null;
    if (installments) warnings.add('several_installments');
    const documentNumber = cleanLine(ai?.documentNumber, 1, 60) ?? (nfeKey ? nfeKey.number : null);
    const description =
      cleanLine(ai?.description, 3, 300) ??
      (code?.segment ? code.segment.label : null) ??
      (nfeKey ? `Nota fiscal ${nfeKey.number}${supplierName ? ` - ${supplierName}` : ''}`.slice(0, 300) : null);

    const kind: DocumentKind = code
      ? code.kind === 'boleto'
        ? 'boleto'
        : 'utility_bill'
      : nfeKey
        ? 'nfe'
        : (ai?.kind ?? 'other');

    const categoryId = supplierId ? await this.lastCategory(tx, unitId, supplierId) : null;
    const recurringMatch = supplierId ? await this.recurringMatch(tx, unitId, supplierId, dueOn ?? today) : null;

    const values: Record<FinanceDraftField, unknown> = {
      supplier: cnpj ?? supplierId,
      documentNumber,
      description,
      dueOn,
      amount,
      paymentCode: code?.digitableLine ?? null,
      categoryId,
    };
    const filled = (Object.keys(values) as FinanceDraftField[]).filter((k) => values[k] !== null && values[k] !== '');
    if (filled.length === 0 && !warnings.has('pdf_unreadable')) warnings.add('nothing_found');
    return {
      reading: { source: ai ? 'ai' : 'local', kind, warnings: [...warnings] },
      filled,
      supplier,
      documentNumber,
      description,
      dueOn,
      amount,
      paymentCode: code?.digitableLine ?? null,
      categoryId,
      installments,
      recurringMatch,
    };
  }

  /** A categoria da última conta a pagar do fornecedor (a desta unidade primeiro). */
  private async lastCategory(tx: TenantTransactionClient, unitId: string, supplierId: string): Promise<string | null> {
    const rows = await tx.financeTitle.findMany({
      where: { direction: 'payable', supplierId, categoryId: { not: null }, status: { not: 'cancelled' } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { unitId: true, categoryId: true },
    });
    return (rows.find((r) => r.unitId === unitId) ?? rows[0])?.categoryId ?? null;
  }

  /** O modelo de despesa fixa ativo do fornecedor na unidade e o título dele com o vencimento mais perto do lido. */
  private async recurringMatch(
    tx: TenantTransactionClient,
    unitId: string,
    supplierId: string,
    dueOn: string,
  ): Promise<FinanceTitleDocumentDraft['recurringMatch']> {
    const model = await tx.financeRecurringPayable.findFirst({
      where: { unitId, supplierId, counterpartyKind: 'supplier', status: 'active' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, description: true },
    });
    if (!model) return null;
    const titles = await tx.financeTitle.findMany({
      where: { recurringId: model.id, status: { in: RECURRING_OPEN_STATUSES }, settledAmount: 0 },
      select: { id: true, dueOn: true, amount: true, version: true },
    });
    const target = new Date(`${dueOn}T00:00:00Z`).getTime();
    const nearest = titles
      .filter((t) => t.dueOn !== null)
      .sort((a, b) => Math.abs(a.dueOn!.getTime() - target) - Math.abs(b.dueOn!.getTime() - target))[0];
    return {
      recurringPayableId: model.id,
      description: model.description,
      title: nearest
        ? {
            id: nearest.id,
            dueOn: isoDay(nearest.dueOn!),
            amount: centsToMoney(moneyToCents(nearest.amount.toFixed(2))),
            version: nearest.version,
          }
        : null,
    };
  }
}
