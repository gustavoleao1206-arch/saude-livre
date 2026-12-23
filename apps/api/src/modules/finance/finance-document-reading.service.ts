import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  type DocumentKind,
  type DocumentReadingMethod,
  type DocumentReadingStatus,
  type DocumentReadingWarning,
  type FinanceDocumentParcel,
  type FinanceDraftField,
  type FinanceTitleDocumentDraft,
  isValidCnpj,
  moneyToCents,
  normalizeCnpj,
  parsePaymentCode,
  readNfeAccessKey,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { DocumentAiService, type DocumentAiOutcome } from '../../core/documents/document-ai.service.js';
import { type DocumentFields, parcelsTotal, readDocumentFields } from '../../core/documents/document-fields.js';
import type { BoletoSlip, NumberedPage } from '../../core/documents/boleto-fields.js';
import type { DocumentPage } from '../../core/documents/document-layout.js';
import { DocumentOcr, type OcrFailure } from '../../core/documents/document-ocr.js';
import { DocumentParser, type DocumentParsing } from '../../core/documents/document-parser.js';
import type { AiDocumentMediaType, FinanceDocumentExtraction } from '../../core/documents/document-reader.provider.js';
import { acceptedDocument, cleanLine, normalizeAmount, normalizeDate } from '../../core/documents/document-values.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import { unitsWith } from '../purchases/purchase-rules.js';

/** Títulos do modelo de despesa fixa que ainda aceitam a troca do valor, do vencimento e do código. */
const RECURRING_OPEN_STATUSES = ['to_review', 'open', 'approved'];

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

/** Palavras do nome que distinguem uma empresa (sem o tipo societário nem as preposições). */
const nameTokens = (name: string): string[] =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(
      (t) => t.length > 2 && !/^(LTDA|EIRELI|EPP|MEI|CIA|COM|DOS|DAS|SERVICOS?|COMERCIO|INDUSTRIA|BRASIL)$/.test(t),
    );

/** A foto trouxe texto de verdade: algumas palavras lidas com certeza (sombra e mesa viram letras soltas). */
const isLegible = (page: DocumentPage): boolean =>
  page.words.filter((w) => w.confidence >= 60 && w.text.length > 2).length >= 5;

/** A tela espera a resposta por 30 s: a leitura inteira termina antes disso. */
const READING_BUDGET_MS = 25_000;
/** Com a IA ligada, o reconhecimento de texto deixa tempo para ela. */
const OCR_SHARE_WITH_AI_MS = 10_000;
/** Páginas escaneadas lidas por arquivo. */
const MAX_OCR_PAGES = 6;
/** Diferença de centavos aceita entre a soma das parcelas e o total da nota (a mesma da nota de vacina). */
const TOTAL_TOLERANCE_CENTS = 5n;

interface LocalReading {
  readonly fields: DocumentFields;
  readonly method: DocumentReadingMethod;
  readonly pages: { readonly total: number; readonly read: number };
  /** O arquivo não abriu (senha ou dano): nem a IA tenta. */
  readonly unreadable: boolean;
}

type UnreadableReason = 'pdf_password' | 'file_damaged' | 'pdf_without_text';
interface OpenedPages {
  readonly total: number;
  readonly read: number;
  readonly fromText: number;
  readonly fromImage: number;
  readonly withText: number;
  readonly hasPages: boolean;
  /** As páginas do reconhecimento de texto. */
  readonly extra: readonly NumberedPage[];
}

interface OwnCompanies {
  /** CNPJ da unidade desta leitura. */
  readonly unitCnpj: string;
  readonly cnpjs: ReadonlySet<string>;
  /** As unidades em que a pessoa lança, pelo CNPJ. */
  readonly units: ReadonlyMap<string, { readonly id: string; readonly name: string }>;
}

/**
 * Leitura de conta a pagar (ADR-0037 e ADR-0064): o PDF ou a foto → rascunho do lançamento manual. Primeiro a leitura
 * grátis: o texto do PDF com a posição de cada palavra (o rótulo ligado ao valor) e, com o reconhecimento de texto ligado
 * no servidor, as fotos e as páginas escaneadas. Quando ainda falta o valor, o vencimento ou quem recebe, a IA, dentro dos
 * limites. Nada é gravado além do registro da leitura por IA (custo) e da auditoria; o arquivo fica só nesta requisição.
 */
@Injectable()
export class FinanceDocumentReadingService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly ai: DocumentAiService,
    private readonly ocr: DocumentOcr,
    private readonly parser: DocumentParser,
  ) {}

  /** O uso da IA no mês (a tela avisa antes; o administrador vê o custo). */
  status(auth: RequestAuth): Promise<DocumentReadingStatus> {
    return this.db.run((tx) => this.ai.status(tx, auth));
  }

  async read(
    auth: RequestAuth,
    client: ClientInfo,
    contentType: string | undefined,
    body: unknown,
  ): Promise<FinanceTitleDocumentDraft> {
    const deadline = Date.now() + READING_BUDGET_MS;
    const writable = unitsWith(auth.grants, auth.units, 'finance.write');
    const unitId = auth.requestUnitId ?? auth.activeUnitId;
    if (!unitId || !writable.includes(unitId)) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Mude a unidade ativa para uma em que você lança no financeiro' }],
      });
    }
    const mediaType = acceptedDocument(contentType, body);
    const bytes = body as Buffer;
    const warnings = new Set<DocumentReadingWarning>();
    const { today, own, aiGate } = await this.db.run(async (tx) => {
      const day = isoDay(await unitToday(tx, unitId));
      const [companies, units] = await Promise.all([
        tx.legalEntity.findMany({ select: { cnpj: true } }),
        tx.unit.findMany({
          where: { status: 'active' },
          orderBy: { name: 'asc' },
          select: { id: true, name: true, legalEntity: { select: { cnpj: true } } },
        }),
      ]);
      const reachable = new Map<string, { id: string; name: string }>();
      for (const u of units) {
        if (writable.includes(u.id) && !reachable.has(u.legalEntity.cnpj))
          reachable.set(u.legalEntity.cnpj, { id: u.id, name: u.name });
      }
      const company: OwnCompanies = {
        unitCnpj: units.find((u) => u.id === unitId)?.legalEntity.cnpj ?? '',
        cnpjs: new Set(companies.map((e) => e.cnpj)),
        units: reachable,
      };
      return { today: day, own: company, aiGate: await this.ai.peekGate(tx, auth) };
    });

    // 1. A leitura grátis: o texto do PDF e, com o reconhecimento ligado, as fotos e as páginas escaneadas.
    const local = await this.readLocal(
      bytes,
      mediaType,
      { today, ownCnpjs: own.cnpjs },
      aiGate === null ? Math.min(deadline, Date.now() + OCR_SHARE_WITH_AI_MS) : deadline,
      warnings,
    );

    // 2. A IA, quando a leitura grátis não basta.
    let ai: DocumentAiOutcome<FinanceDocumentExtraction> = { data: null, usage: null };
    const f = local.fields;
    const supplierKnown = f.beneficiary.cnpj !== null || f.otherCnpjs.length === 1;
    const settled = (parcel: { dueOn: string | null; amount: string | null }) => !!parcel.dueOn && !!parcel.amount;
    const localEnough = supplierKnown && (f.parcels.length > 0 ? f.parcels.every(settled) : settled(f));
    if (!local.unreadable && !localEnough) {
      if (aiGate !== null) {
        warnings.add(aiGate);
      } else {
        const consumed = await this.db.run((tx) => this.ai.consume(tx, auth));
        if (consumed !== null) warnings.add(consumed);
        else {
          ai = await this.ai.call(
            () => this.ai.reader.readFinanceDocument(bytes, mediaType, Math.max(5_000, deadline - Date.now())),
            warnings,
          );
        }
      }
    }
    // A IA leu o que a leitura grátis não alcançou: o aviso do reconhecimento desligado não ajuda mais.
    if (ai.data) for (const w of ['ocr_disabled', 'ocr_unavailable', 'illegible'] as const) warnings.delete(w);

    // 3. As regras locais sobre o que a IA trouxe, o fornecedor, a categoria e a despesa fixa.
    return this.db.run(async (tx) => {
      if (ai.usage) await this.ai.record(tx, auth, unitId, 'finance_title', ai.usage);
      const draft = await this.buildDraft(tx, unitId, today, own, local, ai.data, warnings);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId,
          action: 'document.read',
          entityType: 'document',
          changes: {
            screen: 'finance_title',
            fileType: mediaType,
            bytes: bytes.length,
            source: draft.reading.source,
            kind: draft.reading.kind,
            method: draft.method,
            pages: draft.pages.total,
            pagesRead: draft.pages.read,
            parcels: draft.parcels.length,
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

  private async readLocal(
    bytes: Buffer,
    mediaType: AiDocumentMediaType,
    options: { readonly today: string; readonly ownCnpjs: ReadonlySet<string> },
    deadline: number,
    warnings: Set<DocumentReadingWarning>,
  ): Promise<LocalReading> {
    if (mediaType !== 'application/pdf' && !this.ocr.enabled) {
      warnings.add('ocr_disabled');
      const fields = readDocumentFields([], options);
      return { fields, method: 'none', pages: { total: 1, read: 0 }, unreadable: false };
    }
    const parsing = this.parser.open(deadline);
    try {
      return await this.readWith(parsing, bytes, mediaType, options, deadline, warnings);
    } finally {
      parsing.close();
    }
  }

  private async readWith(
    parsing: DocumentParsing,
    bytes: Buffer,
    mediaType: AiDocumentMediaType,
    options: { readonly today: string; readonly ownCnpjs: ReadonlySet<string> },
    deadline: number,
    warnings: Set<DocumentReadingWarning>,
  ): Promise<LocalReading> {
    const opened = await this.openPages(parsing, bytes, mediaType, deadline, warnings);
    if (typeof opened === 'string') return this.unreadable(opened, options, warnings);
    const { total, read, fromText, fromImage, withText, hasPages, extra } = opened;
    const reading = await parsing.fields(extra, options);
    // Sem nenhuma página e sem código no texto solto: o arquivo chegou pela metade.
    if (reading === null || (!hasPages && !reading.found)) return this.unreadable('file_damaged', options, warnings);
    const method: DocumentReadingMethod =
      fromText > 0 && fromImage > 0 ? 'mixed' : fromImage > 0 ? 'ocr' : withText > 0 ? 'text' : 'none';
    return { fields: reading.fields, method, pages: { total, read }, unreadable: false };
  }

  /** Abre o arquivo e reconhece o texto das páginas escaneadas, se estiver ligado. Um texto diz por que o arquivo não abriu. */
  private async openPages(
    parsing: DocumentParsing,
    bytes: Buffer,
    mediaType: AiDocumentMediaType,
    deadline: number,
    warnings: Set<DocumentReadingWarning>,
  ): Promise<OpenedPages | UnreadableReason> {
    let total = 1;
    let fromText = 0;
    let withText = 0;
    /** As imagens a reconhecer, por página. */
    const images: { readonly number: number; readonly list: readonly Uint8Array[] }[] = [];
    let hasPages = true;
    let failure: OcrFailure | null = null;
    if (mediaType === 'application/pdf') {
      const pdf = await parsing.pdf(bytes, this.ocr.enabled);
      if (pdf === null || pdf.problem !== null) return pdf?.problem === 'encrypted' ? 'pdf_password' : 'file_damaged';
      if (pdf.pages.length === 0 && !pdf.loose) return 'file_damaged';
      // Abriu, mas nenhuma página tem texto nem imagem: o conteúdo se perdeu ou o PDF só tem desenho.
      if (pdf.pages.every((p) => !p.text && !p.scanned) && !pdf.loose) return 'pdf_without_text';
      hasPages = pdf.pages.length > 0;
      total = Math.max(1, pdf.pages.length);
      withText = pdf.pages.filter((p) => p.text).length;
      for (const [i, page] of pdf.pages.entries()) {
        if (page.scanned) images.push({ number: i + 1, list: page.images });
        else if (page.text) fromText++;
      }
      // Uma imagem que não abre (formato raro do escâner) também conta como página não lida.
    } else images.push({ number: 1, list: [bytes] });
    if (images.length > 0 && !this.ocr.enabled) failure = 'disabled';

    const extra: NumberedPage[] = [];
    let fromImage = 0;
    let weak = 0;
    for (const [i, { number, list }] of images.entries()) {
      if (i >= MAX_OCR_PAGES || list.length === 0) continue;
      const words: DocumentPage[] = [];
      for (const image of list) {
        const read = await this.ocr.read(Buffer.from(image.buffer, image.byteOffset, image.byteLength), deadline);
        if (read.ok) words.push(read.page);
        else failure ??= read.reason;
      }
      if (words.length === 0) {
        if (failure) break;
        continue;
      }
      const legible = words.filter(isLegible);
      if (legible.length > 0) {
        fromImage++;
        extra.push(...legible.map((page) => ({ ...page, number, source: 'image' as const })));
      } else weak++;
    }
    if (failure === 'disabled') warnings.add('ocr_disabled');
    else if (failure !== null) warnings.add('ocr_unavailable');
    const read = fromText + fromImage;
    if (weak > 0 && read === 0) warnings.add('illegible');
    else if (read > 0 && read < fromText + images.length) warnings.add('pages_not_read');
    return { total, read, fromText, fromImage, withText, hasPages, extra };
  }

  // ---------------------------------------------------------------- os boletos do arquivo (ADR-0071)

  /** O reconhecimento de imagens está ligado neste servidor. */
  get imageReading(): boolean {
    return this.ocr.enabled;
  }

  /**
   * Os boletos de um arquivo, um por código, só com a leitura grátis: a conferência não depende da IA. O arquivo que não abre
   * volta sem páginas, e a pessoa completa à mão.
   */
  async boletos(
    bytes: Buffer,
    mediaType: AiDocumentMediaType,
    options: { readonly today: string; readonly ownCnpjs: ReadonlySet<string> },
  ): Promise<{ readonly slips: readonly BoletoSlip[]; readonly pages: number; readonly pagesRead: number }> {
    if (mediaType !== 'application/pdf' && !this.ocr.enabled) return { slips: [], pages: 1, pagesRead: 0 };
    const deadline = Date.now() + READING_BUDGET_MS;
    const parsing = this.parser.open(deadline);
    try {
      const opened = await this.openPages(parsing, bytes, mediaType, deadline, new Set());
      if (typeof opened === 'string') return { slips: [], pages: 0, pagesRead: 0 };
      const slips = await parsing.boletos(opened.extra, options);
      return { slips: slips ?? [], pages: opened.total, pagesRead: slips ? opened.read : 0 };
    } finally {
      parsing.close();
    }
  }

  private unreadable(
    reason: UnreadableReason,
    options: { readonly today: string; readonly ownCnpjs: ReadonlySet<string> },
    warnings: Set<DocumentReadingWarning>,
  ): LocalReading {
    warnings.add(reason);
    return { fields: readDocumentFields([], options), method: 'none', pages: { total: 0, read: 0 }, unreadable: true };
  }

  // ---------------------------------------------------------------- o rascunho

  private async buildDraft(
    tx: TenantTransactionClient,
    unitId: string,
    today: string,
    own: OwnCompanies,
    local: LocalReading,
    ai: FinanceDocumentExtraction | null,
    warnings: Set<DocumentReadingWarning>,
  ): Promise<FinanceTitleDocumentDraft> {
    const f = local.fields;
    const uncertain = new Set<FinanceDraftField>(f.uncertain);
    /** O lido do documento vale; o lido com dúvida cede ao da IA. */
    const prefer = (field: FinanceDraftField, read: string | null, fromAi: string | null): string | null => {
      if (read !== null && (!uncertain.has(field) || fromAi === null)) return read;
      if (fromAi !== null) uncertain.delete(field);
      return fromAi;
    };

    // O código: o lido no texto vale mais; o da IA só se passar nos dígitos verificadores.
    let parcels: FinanceDocumentParcel[] = f.parcels.map((p) => ({
      dueOn: p.dueOn,
      amount: p.amount,
      paymentCode: p.code?.digitableLine ?? null,
    }));
    let code = f.parcels.length === 1 ? f.parcels[0]!.code : null;
    const anyCode = f.parcels.some((p) => p.code !== null);
    if (f.invalidCode) warnings.add('code_invalid');
    if (!anyCode && ai?.paymentCode) {
      const parsed = parsePaymentCode(ai.paymentCode, today);
      if (parsed.ok) {
        warnings.delete('code_invalid');
        // Um código só, numa nota de várias parcelas, não diz de qual delas é.
        if (parcels.length <= 1) {
          code = parsed;
          parcels = [];
        }
      } else warnings.add('code_invalid');
    }
    let nfeKey = f.nfeKey;
    if (!nfeKey && ai?.nfeKey) {
      const parsed = readNfeAccessKey(ai.nfeKey);
      if (parsed.ok && !own.cnpjs.has(parsed.issuerCnpj)) nfeKey = parsed;
    }

    // O valor e o vencimento do código valem mais que os lidos.
    const conflicts: FinanceTitleDocumentDraft['conflicts'] = [];
    const several = parcels.length > 1;
    let amount: string | null;
    let dueOn: string | null;
    if (several) {
      amount = parcelsTotal(f.parcels);
      dueOn = parcels[0]!.dueOn;
      uncertain.delete('amount');
      uncertain.delete('dueOn');
      warnings.add(parcels.filter((p) => p.paymentCode).length > 1 ? 'several_payment_codes' : 'several_installments');
    } else {
      const printedAmount = prefer('amount', f.amount ?? parcels[0]?.amount ?? f.total, normalizeAmount(ai?.amount));
      const printedDue = prefer('dueOn', f.dueOn ?? parcels[0]?.dueOn ?? null, normalizeDate(ai?.dueOn));
      amount = code?.amount ?? printedAmount;
      dueOn = code?.dueOn ?? printedDue;
      if (code?.amount) {
        uncertain.delete('amount');
        if (printedAmount && printedAmount !== code.amount) {
          warnings.add('amount_from_code');
          conflicts.push({ field: 'amount', printed: printedAmount });
        }
      }
      if (code?.dueOn) {
        uncertain.delete('dueOn');
        if (printedDue && printedDue !== code.dueOn) {
          warnings.add('due_date_from_code');
          conflicts.push({ field: 'dueOn', printed: printedDue });
        }
      }
    }
    const documentTotal = f.total;
    if (several && amount && documentTotal) {
      const diff = moneyToCents(amount) - moneyToCents(documentTotal);
      if (diff > TOTAL_TOLERANCE_CENTS || diff < -TOTAL_TOLERANCE_CENTS) warnings.add('parcels_total_differs');
    }
    if (f.severalSuppliers) warnings.add('several_suppliers');

    // Quem recebe: o emitente da nota; senão o CNPJ do beneficiário; senão o do texto que é fornecedor; senão o da IA.
    const aiCnpj = ai?.issuerCnpj && isValidCnpj(ai.issuerCnpj) ? normalizeCnpj(ai.issuerCnpj) : null;
    const labelled = nfeKey?.issuerCnpj ?? f.beneficiary.cnpj;
    const candidates = [
      ...new Set([
        ...(labelled ? [labelled] : []),
        ...f.otherCnpjs,
        ...(aiCnpj && !own.cnpjs.has(aiCnpj) ? [aiCnpj] : []),
      ]),
    ];
    const suppliers = await tx.supplier.findMany({
      where: { cnpj: { in: candidates } },
      select: { id: true, cnpj: true, corporateName: true, tradeName: true, status: true },
    });
    const registered = (cnpj: string) => suppliers.find((s) => s.cnpj === cnpj) ?? null;
    let cnpj = labelled;
    if (!cnpj) {
      const matches = candidates.filter((c) => registered(c));
      if (matches.length === 1) cnpj = matches[0]!;
      else if (aiCnpj && !own.cnpjs.has(aiCnpj)) cnpj = aiCnpj;
      else if (f.otherCnpjs.length === 1) cnpj = f.otherCnpjs[0]!;
    }
    const supplierRow = cnpj ? registered(cnpj) : null;
    const supplierId = supplierRow?.status === 'active' ? supplierRow.id : null;
    const supplierName = supplierRow
      ? (supplierRow.tradeName ?? supplierRow.corporateName)
      : prefer('supplier', f.beneficiary.name, cleanLine(ai?.issuerName, 2, 120));
    if (supplierRow) uncertain.delete('supplier');
    if (cnpj && !supplierRow) warnings.add('supplier_not_registered');
    const supplier =
      cnpj || supplierName ? { supplierId, name: supplierName, cnpj, cpfMasked: f.beneficiary.cpfMasked } : null;
    const supplierSuggestions = supplierRow || !supplierName ? [] : await this.similarSuppliers(tx, supplierName);

    const installments = several
      ? parcels.length
      : ai?.installments && ai.installments > 1 && ai.installments <= 60
        ? Math.trunc(ai.installments)
        : null;
    if (installments && !several) warnings.add('several_installments');
    const documentNumber =
      prefer('documentNumber', f.documentNumber, cleanLine(ai?.documentNumber, 1, 60)) ?? nfeKey?.number ?? null;
    const series = nfeKey?.series ?? f.series;
    const segment = code?.segment ?? f.parcels.find((p) => p.code?.segment)?.code?.segment ?? null;
    const described = (what: string) => `${what}${supplierName ? ` - ${supplierName}` : ''}`.slice(0, 300);
    const description =
      f.description ??
      cleanLine(ai?.description, 3, 300) ??
      (segment ? segment.label : null) ??
      (nfeKey
        ? described(`Nota fiscal ${nfeKey.number}`)
        : code?.kind === 'boleto' && (documentNumber || supplierName)
          ? described(documentNumber ? `Boleto ${documentNumber}` : 'Boleto')
          : null);

    const kind: DocumentKind = code
      ? code.kind === 'boleto'
        ? 'boleto'
        : 'utility_bill'
      : f.kind !== 'other'
        ? f.kind
        : nfeKey
          ? 'nfe'
          : (ai?.kind ?? 'other');

    const payerCnpj = f.payer.cnpj;
    const payer: FinanceTitleDocumentDraft['payer'] = payerCnpj
      ? {
          cnpj: payerCnpj,
          name: f.payer.name,
          owner: payerCnpj === own.unitCnpj ? 'active_unit' : own.cnpjs.has(payerCnpj) ? 'other_unit' : 'other',
          unitId: own.units.get(payerCnpj)?.id ?? null,
          unitName: own.units.get(payerCnpj)?.name ?? null,
        }
      : null;
    if (payer?.owner === 'other_unit') warnings.add('payer_other_unit');
    if (payer?.owner === 'other') warnings.add('payer_not_ours');

    const categoryId = supplierId ? await this.lastCategory(tx, unitId, supplierId) : null;
    const recurringMatch = supplierId ? await this.recurringMatch(tx, unitId, supplierId, dueOn ?? today) : null;

    const values: Record<FinanceDraftField, unknown> = {
      supplier: cnpj ?? supplierId ?? supplierName,
      documentNumber,
      description,
      dueOn,
      amount,
      paymentCode: code?.digitableLine ?? null,
      categoryId,
      issuedOn: f.issuedOn,
      series,
    };
    const filled = (Object.keys(values) as FinanceDraftField[]).filter((k) => values[k] !== null && values[k] !== '');
    const explained = [
      'pdf_password',
      'file_damaged',
      'pdf_without_text',
      'ocr_disabled',
      'ocr_unavailable',
      'illegible',
    ] as const;
    if (filled.length === 0 && !explained.some((w) => warnings.has(w))) warnings.add('nothing_found');
    return {
      reading: { source: ai ? 'ai' : 'local', kind, warnings: [...warnings] },
      filled,
      supplier,
      supplierSuggestions,
      documentNumber,
      series,
      description,
      issuedOn: f.issuedOn,
      dueOn,
      amount,
      documentTotal,
      paymentCode: code?.digitableLine ?? null,
      categoryId,
      installments,
      parcels: several ? parcels : [],
      uncertain: [...uncertain].filter((k) => filled.includes(k)),
      conflicts,
      payer,
      pages: local.pages,
      method: local.method,
      recurringMatch,
    };
  }

  /** Fornecedores ativos de nome parecido com o lido, quando o CNPJ não está no documento ou não está cadastrado. */
  private async similarSuppliers(
    tx: TenantTransactionClient,
    name: string,
  ): Promise<FinanceTitleDocumentDraft['supplierSuggestions']> {
    const wanted = nameTokens(name);
    if (wanted.length === 0) return [];
    const rows = await tx.supplier.findMany({
      where: { status: 'active' },
      orderBy: { corporateName: 'asc' },
      take: 1000,
      select: { id: true, cnpj: true, corporateName: true, tradeName: true },
    });
    return rows
      .map((row) => {
        const known = new Set([...nameTokens(row.corporateName), ...nameTokens(row.tradeName ?? '')]);
        return { row, score: wanted.filter((t) => known.has(t)).length / wanted.length };
      })
      .filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(({ row }) => ({ id: row.id, name: row.tradeName ?? row.corporateName, cnpj: row.cnpj }));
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
