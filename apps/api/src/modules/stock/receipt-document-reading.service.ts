import { Injectable } from '@nestjs/common';
import {
  type DocumentKind,
  type DocumentReadingStatus,
  type DocumentReadingWarning,
  findDocumentCodes,
  isValidCnpj,
  isValidGtin,
  LOT_NUMBER_PATTERN,
  type NfeDraft,
  type NfeDraftItem,
  type NfeKeyOk,
  normalizeCnpj,
  normalizeLotNumber,
  readNfeAccessKey,
  type StockReceiptDocumentDraft,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { readBarcodeDigits } from '../../core/documents/barcode.js';
import { type DocumentAiOutcome, DocumentAiService } from '../../core/documents/document-ai.service.js';
import type {
  StockInvoiceExtraction,
  StockInvoiceItemExtraction,
} from '../../core/documents/document-reader.provider.js';
import {
  acceptedDocument,
  cleanLine,
  normalizeAmount,
  normalizeDecimal,
  normalizeLooseDate,
  normalizeMoneyOrZero,
} from '../../core/documents/document-values.js';
import { extractPdfText } from '../../core/documents/pdf-text.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import { requireUnit } from './stock-reads.service.js';

/** Até onde o rascunho vai: notas de vacina têm poucos itens; o resto a pessoa digita. */
const MAX_ITEMS = 60;
const MAX_LOTS_PER_ITEM = 20;
const MAX_INSTALLMENTS = 60;

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
const digitsOf = (value: string | null | undefined): string => (value ?? '').replace(/\D/g, '');

/** Texto para comparar nomes: sem acento, minúsculo, só letras e números separados por um espaço. */
const comparable = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Quantidade × preço unitário, arredondada ao centavo (metade para cima), em texto com 2 casas. */
function productTotal(quantity: string, unitPrice: string): string | null {
  const scaled = (v: string) => {
    const [int = '0', dec = ''] = v.split('.');
    return { n: BigInt(`${int}${dec}`), places: dec.length };
  };
  const q = scaled(quantity);
  const p = scaled(unitPrice);
  const places = q.places + p.places;
  const raw = q.n * p.n;
  let cents: bigint;
  if (places >= 2) {
    const divisor = 10n ** BigInt(places - 2);
    cents = (raw + divisor / 2n) / divisor;
  } else {
    cents = raw * 10n ** BigInt(2 - places);
  }
  if (cents <= 0n) return null;
  const text = cents.toString().padStart(3, '0');
  return `${text.slice(0, -2)}.${text.slice(-2)}`;
}

interface LocalReading {
  /** A chave da NF-e lida no texto (conferida pelos dígitos), de um emitente de fora da rede. */
  readonly nfeKey: NfeKeyOk | null;
  /** CNPJs da própria rede no texto (o destinatário). */
  readonly ownCnpjs: readonly string[];
  /** CNPJs de fora da rede no texto (o emitente). */
  readonly otherCnpjs: readonly string[];
}

interface ProductRow {
  readonly id: string;
  readonly tradeName: string;
  readonly anvisaRegistration: string;
  readonly gtin: string | null;
}

/**
 * Leitura da DANFE no recebimento de estoque (ADR-0037, etapa 2): a foto ou o PDF → o rascunho do recebimento, o
 * mesmo `NfeDraft` da leitura do XML. A chave vem de graça do texto do PDF (conferida pelos dígitos); os itens, os
 * lotes e as validades, da IA, dentro dos limites. Tudo o que volta é conferido aqui (chave, CNPJ, lote, datas,
 * valores). Nada é gravado além do registro da leitura por IA (custo) e da auditoria: o recebimento continua pela rota
 * de sempre, conferido pela pessoa. O arquivo fica só nesta requisição.
 */
@Injectable()
export class ReceiptDocumentReadingService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly ai: DocumentAiService,
  ) {}

  status(auth: RequestAuth): Promise<DocumentReadingStatus> {
    return this.db.run((tx) => this.ai.status(tx, auth));
  }

  async read(
    auth: RequestAuth,
    client: ClientInfo,
    contentType: string | undefined,
    body: unknown,
  ): Promise<StockReceiptDocumentDraft> {
    const unit = requireUnit(auth, auth.requestUnitId ?? auth.activeUnitId ?? '', 'stock.receive', 'receber vacinas');
    const mediaType = acceptedDocument(contentType, body);
    const bytes = body as Buffer;
    const warnings = new Set<DocumentReadingWarning>();

    // 1. A leitura grátis: a chave e os CNPJs no texto do PDF, ou o código de barras da foto da DANFE (ADR-0064), que
    //    traz a chave de acesso — dela saem o emitente, o número e a série, mesmo sem a IA.
    let texts: readonly string[] = [];
    let encrypted = false;
    if (mediaType === 'application/pdf') {
      const pdf = extractPdfText(bytes);
      if (pdf.ok) texts = pdf.texts;
      else if (pdf.reason === 'encrypted') encrypted = true;
    } else {
      texts = await readBarcodeDigits(bytes, mediaType);
    }
    const { today, ownCnpjs, aiGate } = await this.db.run(async (tx) => {
      const day = isoDay(await unitToday(tx, unit.id));
      const own = await tx.legalEntity.findMany({ select: { cnpj: true } });
      return { today: day, ownCnpjs: new Set(own.map((e) => e.cnpj)), aiGate: await this.ai.peekGate(tx, auth) };
    });
    const local = this.readLocal(texts, today, ownCnpjs);

    // 2. A IA, sempre que puder: os itens, os lotes e as validades só ela lê.
    let ai: DocumentAiOutcome<StockInvoiceExtraction> = { data: null, usage: null };
    if (encrypted) {
      warnings.add('pdf_unreadable');
    } else if (aiGate !== null) {
      warnings.add(aiGate);
    } else {
      const consumed = await this.db.run((tx) => this.ai.consume(tx, auth));
      if (consumed !== null) warnings.add(consumed);
      else ai = await this.ai.call(() => this.ai.reader.readStockInvoice(bytes, mediaType), warnings);
    }

    // 3. As regras locais sobre o que a IA trouxe, o fornecedor e a sugestão do produto de cada item.
    return this.db.run(async (tx) => {
      if (ai.usage) await this.ai.record(tx, auth, unit.id, 'stock_receipt', ai.usage);
      const draft = await this.buildDraft(tx, unit.legalEntityCnpj, ownCnpjs, local, ai.data, warnings);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          action: 'document.read',
          entityType: 'document',
          changes: {
            screen: 'stock_receipt',
            fileType: mediaType,
            bytes: bytes.length,
            source: draft.reading.source,
            kind: draft.reading.kind,
            warnings: draft.reading.warnings,
            keyRead: draft.nfe.accessKey !== '',
            items: draft.nfe.items.length,
            lots: draft.nfe.items.reduce((n, i) => n + i.lots.length, 0),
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
    const keys = new Map<string, NfeKeyOk>();
    const own = new Set<string>();
    const other = new Set<string>();
    for (const text of texts) {
      const found = findDocumentCodes(text, today);
      for (const key of found.nfeKeys) if (!keys.has(key.key)) keys.set(key.key, key);
      for (const cnpj of found.cnpjs) (ownCnpjs.has(cnpj) ? own : other).add(cnpj);
    }
    const nfeKey = [...keys.values()].find((k) => k.model === '55' && !ownCnpjs.has(k.issuerCnpj)) ?? null;
    return { nfeKey, ownCnpjs: [...own], otherCnpjs: [...other] };
  }

  // ---------------------------------------------------------------- o rascunho

  private async buildDraft(
    tx: TenantTransactionClient,
    unitCnpj: string,
    ownCnpjs: ReadonlySet<string>,
    local: LocalReading,
    ai: StockInvoiceExtraction | null,
    warnings: Set<DocumentReadingWarning>,
  ): Promise<StockReceiptDocumentDraft> {
    const notes: string[] = [];

    // A chave: a do texto vale mais; a da IA só se passar nos dígitos verificadores e não for da própria rede.
    let key = local.nfeKey;
    if (!key && ai?.accessKey) {
      const parsed = readNfeAccessKey(ai.accessKey);
      if (parsed.ok && parsed.model === '55' && !ownCnpjs.has(parsed.issuerCnpj)) key = parsed;
    }

    // Número, série e emitente: os da chave valem mais que os lidos.
    const aiNumber = ai?.number ? Number(digitsOf(ai.number) || NaN) : NaN;
    const aiSeries = ai?.series ? Number(digitsOf(ai.series) || NaN) : NaN;
    const readNumber = Number.isInteger(aiNumber) && aiNumber >= 1 && aiNumber <= 999_999_999 ? aiNumber : null;
    const readSeries = Number.isInteger(aiSeries) && aiSeries >= 0 && aiSeries <= 999 ? aiSeries : null;
    const aiIssuer = ai?.issuerCnpj && isValidCnpj(ai.issuerCnpj) ? normalizeCnpj(ai.issuerCnpj) : null;
    let number: number;
    let series: number;
    let issuerCnpj: string;
    if (key) {
      number = Number(key.number);
      series = Number(key.series);
      issuerCnpj = key.issuerCnpj;
      if (
        (readNumber !== null && readNumber !== number) ||
        (readSeries !== null && readSeries !== series) ||
        (aiIssuer !== null && aiIssuer !== issuerCnpj)
      ) {
        warnings.add('nfe_fields_from_key');
      }
    } else {
      warnings.add('nfe_key_missing');
      number = readNumber ?? 0;
      series = readSeries ?? 0;
      issuerCnpj =
        aiIssuer && !ownCnpjs.has(aiIssuer) ? aiIssuer : local.otherCnpjs.length === 1 ? local.otherCnpjs[0]! : '';
    }

    // O destinatário: o da rede lido (no texto ou pela IA); senão o da unidade que recebe.
    const aiRecipient = ai?.recipientCnpj && isValidCnpj(ai.recipientCnpj) ? normalizeCnpj(ai.recipientCnpj) : null;
    const recipientCnpj =
      aiRecipient && ownCnpjs.has(aiRecipient)
        ? aiRecipient
        : local.ownCnpjs.length === 1
          ? local.ownCnpjs[0]!
          : unitCnpj;

    // A emissão: só se cair no mês da chave.
    let issuedOn = normalizeLooseDate(ai?.issuedOn, 'first') ?? '';
    if (issuedOn && key && issuedOn.slice(0, 7) !== key.yearMonth) {
      issuedOn = '';
      notes.push('A data de emissão lida não confere com a chave de acesso: digite-a.');
    } else if (!issuedOn) {
      notes.push('Data de emissão não encontrada.');
    }

    // O fornecedor cadastrado dá o nome quando a IA não leu.
    const supplier = issuerCnpj
      ? await tx.supplier.findFirst({
          where: { cnpj: issuerCnpj },
          select: { corporateName: true, tradeName: true },
        })
      : null;
    if (issuerCnpj && !supplier) warnings.add('supplier_not_registered');
    const issuerName = cleanLine(ai?.issuerName, 2, 120) ?? supplier?.corporateName ?? supplier?.tradeName ?? '';

    const total = normalizeAmount(ai?.total);
    if (ai && !total) notes.push('O valor total da nota não foi lido.');

    const items = (ai?.items ?? []).slice(0, MAX_ITEMS).map((item, index) => this.item(item, index + 1, notes));
    if (ai && (ai.items.length > MAX_ITEMS || ai.items.some((i) => i.lots.length > MAX_LOTS_PER_ITEM))) {
      notes.push(`A nota tem mais itens ou lotes do que o rascunho mostra: confira e complete.`);
    }
    if (
      items.some((i) => i.lots.length === 0 || i.lots.some((l) => !l.lotNumber || !l.expiresOn || l.quantity === '0'))
    ) {
      warnings.add('nfe_lots_incomplete');
    }
    if (items.length === 0) warnings.add('nfe_items_missing');

    const installments: NfeDraft['installments'] = [];
    for (const [index, i] of (ai?.installments ?? []).slice(0, MAX_INSTALLMENTS).entries()) {
      const dueOn = normalizeLooseDate(i.dueOn);
      const amount = normalizeAmount(i.amount);
      if (!dueOn || !amount) {
        notes.push('Alguma duplicata não foi lida por inteiro: confira as parcelas na nota.');
        continue;
      }
      installments.push({ number: cleanLine(i.number, 1, 60) ?? String(index + 1).padStart(3, '0'), dueOn, amount });
    }

    const kind: DocumentKind = key ? 'nfe' : (ai?.kind ?? 'other');
    if (!key && kind !== 'nfe' && items.length === 0) warnings.add('not_an_invoice');
    if (!key && items.length === 0 && !issuerCnpj && !warnings.has('pdf_unreadable')) warnings.add('nothing_found');

    const nfe: NfeDraft = {
      accessKey: key?.key ?? '',
      number,
      series,
      issuedOn,
      issuerCnpj,
      issuerName,
      recipientCnpj,
      total: total ?? '0.00',
      items,
      installments,
      warnings: [...new Set(notes)],
    };
    return {
      reading: { source: ai ? 'ai' : 'local', kind, warnings: [...warnings] },
      nfe,
      productSuggestions: await this.suggestProducts(tx, items),
    };
  }

  /** Um item lido, conferido campo a campo; o que não confere volta vazio e vira aviso. */
  private item(item: StockInvoiceItemExtraction, itemNumber: number, notes: string[]): NfeDraftItem {
    const gtinDigits = digitsOf(item.gtin);
    const anvisaDigits = digitsOf(item.anvisaCode);
    const quantity = normalizeDecimal(item.quantity, 4);
    const unitPrice = normalizeDecimal(item.unitPrice, 10);
    const validQuantity = quantity !== null && Number(quantity) > 0 ? quantity : null;
    if (!validQuantity) notes.push(`Item ${String(itemNumber)}: a quantidade não foi lida.`);
    // Bonificação vem com valor zero: o zero lido vale; o valor ausente sai da quantidade × preço.
    let productValue = item.productValue?.trim() ? normalizeMoneyOrZero(item.productValue) : null;
    if (!productValue && validQuantity && unitPrice) productValue = productTotal(validQuantity, unitPrice);
    if (!productValue) notes.push(`Item ${String(itemNumber)}: o valor do produto não foi lido.`);
    const discount = normalizeMoneyOrZero(item.discount);
    const ipi = normalizeMoneyOrZero(item.ipi);
    if (discount === null || ipi === null) notes.push(`Item ${String(itemNumber)}: o desconto ou o IPI não foi lido.`);

    const lots = item.lots.slice(0, MAX_LOTS_PER_ITEM).map((lot) => {
      const lotNumber = lot.lotNumber ? normalizeLotNumber(lot.lotNumber) : '';
      const expiresOn = normalizeLooseDate(lot.expiresOn, 'last') ?? '';
      const lotQuantity = normalizeDecimal(lot.quantity, 4);
      return {
        lotNumber: LOT_NUMBER_PATTERN.test(lotNumber) ? lotNumber : '',
        quantity:
          lotQuantity !== null && Number(lotQuantity) > 0
            ? lotQuantity
            : item.lots.length === 1 && validQuantity
              ? validQuantity
              : '0',
        manufacturedOn: normalizeLooseDate(lot.manufacturedOn, 'first'),
        expiresOn,
      };
    });
    if (lots.some((l) => !l.lotNumber || !l.expiresOn) || lots.length === 0) {
      notes.push(`Item ${String(itemNumber)}: confira o lote e a validade.`);
    }

    return {
      itemNumber,
      gtin: isValidGtin(gtinDigits) ? gtinDigits : null,
      description: cleanLine(item.description, 1, 120) ?? '',
      anvisaCode: anvisaDigits.length === 13 ? anvisaDigits : null,
      commercialUnitText: cleanLine(item.commercialUnit, 1, 10)?.toUpperCase() ?? '',
      quantity: validQuantity ?? '0',
      unitPrice: unitPrice ?? '0',
      productValue: productValue ?? '0.00',
      discount: discount ?? '0.00',
      freight: '0.00',
      insurance: '0.00',
      other: '0.00',
      ipi: ipi ?? '0.00',
      icmsSt: '0.00',
      lots,
    };
  }

  /**
   * O produto do catálogo de cada item: pelo GTIN; senão pelo registro na ANVISA; senão pelo nome comercial que aparece
   * na descrição, quando só um produto ativo bate. A pessoa confere (é só a sugestão).
   */
  private async suggestProducts(
    tx: TenantTransactionClient,
    items: readonly NfeDraftItem[],
  ): Promise<StockReceiptDocumentDraft['productSuggestions']> {
    if (items.length === 0) return [];
    const products: ProductRow[] = await tx.vaccineProduct.findMany({
      where: { status: 'active' },
      select: { id: true, tradeName: true, anvisaRegistration: true, gtin: true },
    });
    const names = products.map((p) => ({ id: p.id, name: comparable(p.tradeName) })).filter((p) => p.name.length >= 4);
    return items.map((item) => {
      const byGtin = item.gtin ? products.filter((p) => p.gtin === item.gtin) : [];
      const byAnvisa = item.anvisaCode ? products.filter((p) => p.anvisaRegistration === item.anvisaCode) : [];
      let productId = byGtin.length === 1 ? byGtin[0]!.id : byAnvisa.length === 1 ? byAnvisa[0]!.id : null;
      if (!productId && item.description) {
        const description = ` ${comparable(item.description)} `;
        const hits = names.filter((p) => description.includes(` ${p.name} `));
        // "Vacina X" e "Vacina X Tetra" batem juntas: fica a mais longa, se só uma.
        const longest = hits.filter((p) => !hits.some((o) => o !== p && o.name.includes(p.name)));
        if (longest.length === 1) productId = longest[0]!.id;
      }
      return { itemNumber: item.itemNumber, productId };
    });
  }
}
