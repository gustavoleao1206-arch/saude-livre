import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  FINANCE_TITLE_EDITABLE_ORIGINS,
  FINANCE_TITLE_FILE_MAX_BYTES,
  FINANCE_TITLE_FILES_PER_TITLE,
  FINANCE_TITLE_OPEN_STATUSES,
  FINANCE_TITLE_PAYMENT_ONLY_ORIGINS,
  type FinanceDocumentMatch,
  type FinanceDocumentMatchAction,
  type FinanceDocumentMatchLevel,
  type FinanceDocumentMatchList,
  type FinanceDocumentMatchReason,
  type FinanceDocumentMatchRequestSchema,
  type FinanceTitleAttachment,
  type FinanceTitleAttachmentList,
  type FinanceTitleFileType,
  type FinanceTitleLinkDocumentRequestSchema,
  type FinanceTitleList,
  moneyToCents,
  withholdingsCents,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { sniffAttachmentType } from '../stock/stock-attachments.js';
import { stampOf, userNames } from '../stock/stock-views.js';
import { FinanceTitlesService, titleLabel } from './finance-titles.service.js';
import { assertPaymentCodesFree } from './payment-codes.js';
import { withholdingItems } from './withholdings.js';

export type DocumentMatchInput = z.output<typeof FinanceDocumentMatchRequestSchema>;
export type LinkDocumentInput = z.output<typeof FinanceTitleLinkDocumentRequestSchema>;
type TitleRow = Prisma.FinanceTitleGetPayload<object>;
type LinkParcel = LinkDocumentInput['titles'][number]['parcels'][number];

/** Contas do mesmo fornecedor olhadas na busca, das mais novas às mais antigas. */
const MAX_CANDIDATES = 500;
const MAX_MATCHES = 20;

const EDITABLE = new Set<string>(FINANCE_TITLE_EDITABLE_ORIGINS);
const PAYMENT_ONLY = new Set<string>(FINANCE_TITLE_PAYMENT_ONLY_ORIGINS);
const OPEN = new Set<string>(FINANCE_TITLE_OPEN_STATUSES);
const LEVELS: Record<FinanceDocumentMatchLevel, number> = { duplicate: 0, exact: 1, possible: 2 };

const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(v.toFixed(2));
const dateOf = (d: Date): string => d.toISOString().slice(0, 10);
const dateColumn = (v: string): Date => new Date(`${v}T00:00:00Z`);

/** O número da nota sem zeros à esquerda, pontos nem a parcela: "000.004.521", "NF 4521" e "4521/1" são o 4521. */
export function documentNumberKey(value: string | null): string | null {
  const digits = /\d+/.exec((value ?? '').replace(/(?<=\d)\.(?=\d)/g, ''))?.[0]?.replace(/^0+/, '');
  return digits ? digits : null;
}

/** O líquido da conta: o boleto de uma nota com retenção vem sem o que a CCA recolhe. */
const netCents = (row: TitleRow): bigint => cents(row.amount) - withholdingsCents(withholdingItems(row.withholdings));

/** A conta aceita o vencimento e o código do documento: a pagar, do Financeiro, sem baixa e valendo. */
const linkable = (row: TitleRow): boolean =>
  row.direction === 'payable' &&
  (EDITABLE.has(row.origin) || PAYMENT_ONLY.has(row.origin)) &&
  OPEN.has(row.status) &&
  cents(row.settledAmount) === 0n;

/** A conta pode se dividir nas parcelas do documento: única, a conferir, sem retenção e fora das despesas fixas. */
const splittable = (row: TitleRow): boolean =>
  linkable(row) &&
  EDITABLE.has(row.origin) &&
  row.status === 'to_review' &&
  row.installmentCount === 1 &&
  row.groupId === null &&
  row.recurringId === null &&
  withholdingItems(row.withholdings).length === 0;

/** O XML da nota: texto que começa por uma marca, sem DTD. O conteúdo só é devolvido para baixar. */
function isXml(data: Buffer): boolean {
  const head = data
    .subarray(0, 2048)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  return /^<(?:\?xml|[A-Za-z][\w:.-]*[\s>])/.test(head) && !/<!DOCTYPE/i.test(head);
}

function fileTypeOf(data: Buffer): FinanceTitleFileType | null {
  if (data.length < 1 || data.length > FINANCE_TITLE_FILE_MAX_BYTES) return null;
  return sniffAttachmentType(data) ?? (isXml(data) ? 'application/xml' : null);
}

const ATTACHMENT_SELECT = {
  id: true,
  titleId: true,
  fileName: true,
  contentType: true,
  sizeBytes: true,
  createdAt: true,
  createdBy: true,
} as const;
type AttachmentRow = Prisma.FinanceTitleAttachmentGetPayload<{ select: typeof ATTACHMENT_SELECT }>;

/**
 * O documento da conta a pagar (ADR-0064): acha a conta que já existe, liga o boleto a ela (sem lançar de novo e sem mudar
 * o valor total) e guarda o arquivo original. Os gatilhos `finance_titles_guard`, `finance_titles_payment_code_guard` e
 * `finance_titles_split_guard` conferem as mesmas regras no banco.
 */
@Injectable()
export class FinanceTitleDocumentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly titles: FinanceTitlesService,
  ) {}

  // ---------------------------------------------------------------- busca

  /** As contas que podem ser a do documento, nas unidades em que a pessoa lança. Só leitura. */
  async matches(auth: RequestAuth, input: DocumentMatchInput): Promise<FinanceDocumentMatchList> {
    const writable = unitsWith(auth.grants, auth.units, 'finance.write');
    if (!writable.includes(input.unitId)) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você lança no financeiro' }],
      });
    }
    const parcels = input.parcels.length
      ? input.parcels
      : input.amount
        ? [{ dueOn: null, amount: input.amount, paymentCode: null }]
        : [];
    const codes = parcels.flatMap((p) => p.paymentCode ?? []);
    const number = documentNumberKey(input.documentNumber);
    return this.db.run(async (tx) => {
      const supplier = input.supplierId
        ? await tx.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true, cnpj: true } })
        : input.cnpj
          ? await tx.supplier.findFirst({ where: { cnpj: input.cnpj }, select: { id: true, cnpj: true } })
          : null;
      const cnpj = supplier?.cnpj ?? input.cnpj;
      // A nota de quem não está no cadastro: a conta traz só o nome, e o CNPJ fica na própria nota.
      const [serviceNotes, goodsNotes, files] = await Promise.all([
        cnpj
          ? tx.fiscalDistributionDocument.findMany({
              where: { kind: 'note', role: 'received', counterpartyKind: 'company', counterpartyDocument: cnpj },
              select: { id: true },
              orderBy: { id: 'desc' },
              take: MAX_CANDIDATES,
            })
          : [],
        cnpj
          ? tx.nfeDocument.findMany({
              where: { issuerCnpj: cnpj },
              select: { id: true },
              take: MAX_CANDIDATES,
              orderBy: { id: 'desc' },
            })
          : [],
        input.sha256
          ? tx.financeTitleAttachment.findMany({ where: { sha256: input.sha256 }, select: { titleId: true } })
          : [],
      ]);
      const withFile = new Set(files.map((f) => f.titleId));
      const sameIssuer: Prisma.FinanceTitleWhereInput[] = [
        ...(supplier ? [{ supplierId: supplier.id }] : []),
        ...(serviceNotes.length ? [{ distributionDocumentId: { in: serviceNotes.map((n) => n.id) } }] : []),
        ...(goodsNotes.length ? [{ nfeDocumentId: { in: goodsNotes.map((n) => n.id) } }] : []),
      ];
      const amounts = [...new Set(parcels.flatMap((p) => p.amount ?? []))];
      const unnamed = cnpj === null && number === null && amounts.length > 0;
      const either: Prisma.FinanceTitleWhereInput[] = [
        ...(codes.length ? [{ paymentCode: { in: codes } }] : []),
        ...(withFile.size ? [{ id: { in: [...withFile] } }] : []),
        ...sameIssuer,
        // Sem saber de quem é, o número da nota ainda acha a conta.
        ...(number && sameIssuer.length === 0 ? [{ documentNumber: { contains: number } }] : []),
        // Da foto sai só o código de barras, sem o nome de ninguém: a conta da unidade à espera do vencimento, com o
        // mesmo valor, entra como dúvida.
        ...(unnamed ? [{ unitId: input.unitId, dueOn: null, amount: { in: amounts } }] : []),
      ];
      if (either.length === 0) return { items: [] };
      const rows = await tx.financeTitle.findMany({
        where: {
          direction: 'payable',
          unitId: { in: writable },
          status: { not: 'cancelled' },
          origin: { in: [...EDITABLE, ...PAYMENT_ONLY] },
          OR: either,
        },
        orderBy: { id: 'desc' },
        take: MAX_CANDIDATES,
      });
      const known = new Set<string>([...serviceNotes, ...goodsNotes].map((n) => n.id));
      const isSameIssuer = (r: TitleRow) =>
        (supplier !== null && r.supplierId === supplier.id) ||
        (r.distributionDocumentId !== null && known.has(r.distributionDocumentId)) ||
        (r.nfeDocumentId !== null && known.has(r.nfeDocumentId));
      const found = this.rank(rows, {
        parcels,
        number,
        documentTotal: input.documentTotal,
        withFile,
        isSameIssuer,
        unnamed,
      });
      const items = await this.titles.items(
        tx,
        found.map((f) => f.row),
      );
      const byId = new Map(items.map((t) => [t.id, t]));
      return { items: found.map(({ row, ...rest }) => ({ title: byId.get(row.id)!, ...rest })) };
    });
  }

  private rank(
    rows: readonly TitleRow[],
    doc: {
      readonly parcels: readonly { dueOn: string | null; amount: string | null; paymentCode: string | null }[];
      readonly number: string | null;
      readonly documentTotal: string | null;
      readonly withFile: ReadonlySet<string>;
      readonly isSameIssuer: (row: TitleRow) => boolean;
      /** O documento não diz de quem é (só o código de barras foi lido). */
      readonly unnamed: boolean;
    },
  ): (Omit<FinanceDocumentMatch, 'title'> & { row: TitleRow })[] {
    const amounts = doc.parcels.map((p) => (p.amount ? moneyToCents(p.amount) : null));
    const complete = amounts.length > 0 && amounts.every((a) => a !== null);
    const sum = complete ? amounts.reduce<bigint>((total, a) => total + a, 0n) : null;
    const taken = new Set<number>();
    /** A parcela do documento que combina com a conta; cada parcela serve a uma conta só. */
    const parcelOf = (row: TitleRow): number | null => {
      const fits = (i: number) => amounts[i] === cents(row.amount) || amounts[i] === netCents(row);
      const due = row.dueOn ? dateOf(row.dueOn) : null;
      const tests: ((i: number) => boolean)[] = [
        (i) => doc.parcels[i]!.paymentCode !== null && doc.parcels[i]!.paymentCode === row.paymentCode,
        (i) => fits(i) && due !== null && doc.parcels[i]!.dueOn === due,
        (i) => fits(i) && due === null,
        (i) => fits(i),
      ];
      for (const test of tests) {
        const i = doc.parcels.findIndex((_, at) => !taken.has(at) && test(at));
        if (i >= 0) return i;
      }
      return null;
    };
    const out: (Omit<FinanceDocumentMatch, 'title'> & { row: TitleRow })[] = [];
    // As contas da mesma nota primeiro, na ordem das parcelas: elas escolhem a parcela antes das outras.
    const ordered = [...rows].sort((a, b) => {
      const weight = (r: TitleRow) =>
        (doc.number !== null && documentNumberKey(r.documentNumber) === doc.number ? 0 : 2) + (r.dueOn ? 1 : 0);
      return weight(a) - weight(b) || a.installmentNumber - b.installmentNumber || (a.id < b.id ? -1 : 1);
    });
    for (const row of ordered) {
      const reasons = new Set<FinanceDocumentMatchReason>();
      const issuer = doc.isSameIssuer(row);
      const rowNumber = documentNumberKey(row.documentNumber);
      const sameNumber = doc.number !== null && rowNumber === doc.number;
      const otherNumber = doc.number !== null && rowNumber !== null && !sameNumber;
      const parcel = parcelOf(row);
      const picked = parcel === null ? null : doc.parcels[parcel]!;
      const gross = cents(row.amount);
      const sameCode = row.paymentCode !== null && doc.parcels.some((p) => p.paymentCode === row.paymentCode);
      const sameFile = doc.withFile.has(row.id);
      const sameTotal =
        parcel === null &&
        ((doc.parcels.length > 1 && sum === gross) ||
          (doc.parcels.length <= 1 && doc.documentTotal !== null && moneyToCents(doc.documentTotal) === gross));
      const partial =
        parcel === null && !sameTotal && sum !== null && sum < gross && row.dueOn === null && splittable(row);
      const sameMonth =
        row.recurringId !== null &&
        row.dueOn !== null &&
        doc.parcels.some((p) => p.dueOn?.slice(0, 7) === dateOf(row.dueOn!).slice(0, 7));

      if (sameCode) reasons.add('same_payment_code');
      if (sameFile) reasons.add('same_file');
      if (sameNumber) reasons.add('same_document_number');
      if (issuer) reasons.add('same_supplier');
      if (parcel !== null && (amounts[parcel] === gross || amounts[parcel] === netCents(row)))
        reasons.add('same_amount');
      if (sameTotal) reasons.add('amount_is_total');
      if (partial) reasons.add('amount_is_part');
      if (picked?.dueOn && row.dueOn && picked.dueOn === dateOf(row.dueOn)) reasons.add('same_due_date');
      if (row.dueOn === null) reasons.add('no_due_date');
      if (issuer && sameMonth) reasons.add('recurring');

      const fits = reasons.has('same_amount') || sameTotal;
      let level: FinanceDocumentMatchLevel;
      if (sameCode || sameFile) level = 'duplicate';
      else if (issuer && sameNumber && fits) level = 'exact';
      else if (!linkable(row)) continue;
      else if (sameNumber && (issuer || fits)) level = 'possible';
      // Mesmo fornecedor e mesmo valor não provam nada: só entram como dúvida, e nunca quando o número é de outra nota.
      else if (issuer && sameMonth) level = 'possible';
      else if (issuer && (fits || partial) && (row.dueOn === null || (!otherNumber && row.paymentCode === null)))
        level = 'possible';
      else if (doc.unnamed && reasons.has('same_amount') && row.dueOn === null) level = 'possible';
      else continue;

      let action: FinanceDocumentMatchAction = 'none';
      if (linkable(row)) {
        if (reasons.has('same_amount')) action = 'link';
        else if (doc.parcels.length === 0) action = 'link';
        else if (splittable(row) && sum !== null && sum <= gross && (doc.parcels.length > 1 || sum < gross))
          action = 'split';
        // O valor do boleto é outro (juros, tarifa ou erro): dá para completar o vencimento, com a confirmação da pessoa.
        else if (doc.parcels.length === 1 && row.dueOn === null) action = 'link';
      }
      if (parcel !== null && (sameCode || level !== 'possible' || row.dueOn === null)) taken.add(parcel);
      out.push({
        row,
        level,
        reasons: [...reasons],
        action,
        replacesPaymentCode: row.paymentCode !== null && !sameCode && codesOf(doc.parcels).length > 0,
        parcel,
      });
    }
    return out
      .sort(
        (a, b) =>
          LEVELS[a.level] - LEVELS[b.level] ||
          Number(a.action === 'none') - Number(b.action === 'none') ||
          Number(a.row.dueOn !== null) - Number(b.row.dueOn !== null) ||
          a.row.installmentNumber - b.row.installmentNumber ||
          (a.row.id < b.row.id ? 1 : -1),
      )
      .slice(0, MAX_MATCHES);
  }

  // ---------------------------------------------------------------- vínculo

  /**
   * Liga o documento às contas escolhidas. Com uma parcela, completa o vencimento, o código e o número que faltava; com
   * mais de uma, divide a conta a conferir em parcelas da mesma origem. O total nunca muda, e o documento que já está na
   * conta não muda nada.
   */
  async link(auth: RequestAuth, client: ClientInfo, input: LinkDocumentInput): Promise<FinanceTitleList> {
    return this.db.run(async (tx) => {
      const rows = new Map<string, TitleRow>();
      // Sempre na mesma ordem, para dois vínculos ao mesmo tempo não se travarem.
      for (const id of input.titles.map((t) => t.titleId).sort()) {
        rows.set(id, await this.titles.lock(tx, auth, id, 'finance.write'));
      }
      await assertPaymentCodesFree(
        tx,
        auth.session.tenantId,
        input.titles.flatMap((t) => t.parcels.map((p) => p.paymentCode)),
        // A conta que fica com o código que já tem não o cede a outra do mesmo pedido.
        input.titles.flatMap((t) => {
          const current = rows.get(t.titleId)!.paymentCode;
          const replaced = t.parcels.length > 1 || !!t.parcels[0]!.paymentCode;
          return replaced || t.parcels.some((p) => p.paymentCode === current) ? [t.titleId] : [];
        }),
      );
      const ids: string[] = [];
      for (const [i, item] of input.titles.entries()) {
        const row = rows.get(item.titleId)!;
        assertVersion(row, item.version);
        if (!linkable(row)) {
          throw new ProblemException('finance.invalid_transition', {
            detail:
              'Esta conta já tem baixa, foi cancelada ou muda pela origem: o documento não pode ser ligado a ela.',
          });
        }
        ids.push(
          ...(item.parcels.length === 1
            ? [await this.complete(tx, auth, client, row, item.parcels[0]!, input.documentNumber, i)]
            : await this.split(tx, auth, client, row, item.parcels, input.documentNumber, i)),
        );
      }
      const done = await tx.financeTitle.findMany({ where: { id: { in: ids } } });
      const order = new Map(ids.map((id, at) => [id, at]));
      return {
        items: await this.titles.views(
          tx,
          done.sort((a, b) => order.get(a.id)! - order.get(b.id)!),
        ),
      };
    });
  }

  /** A releitura do vínculo repetido (a mesma chave de idempotência): as contas e as parcelas em que se dividiram. */
  async reload(auth: RequestAuth, titleIds: readonly string[]): Promise<FinanceTitleList> {
    const lists: FinanceTitleList[] = [];
    for (const id of titleIds) lists.push(await this.titles.getGroup(auth, id));
    const seen = new Map(lists.flatMap((l) => l.items).map((t) => [t.id, t]));
    return { items: [...seen.values()] };
  }

  private async complete(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: TitleRow,
    parcel: LinkParcel,
    documentNumber: string | null,
    index: number,
  ): Promise<string> {
    const value = moneyToCents(parcel.amount);
    if (value !== cents(row.amount) && value !== netCents(row)) {
      throw new ProblemException('finance.installments_mismatch', {
        detail: 'O valor da parcela precisa ser o da conta. Para pagar só uma parte, divida a conta em parcelas.',
        errors: [{ path: `titles.${String(index)}.parcels.0.amount`, message: 'Diferente do valor da conta' }],
      });
    }
    const dueOn = row.dueOn ? dateOf(row.dueOn) : null;
    const newDue = parcel.dueOn && parcel.dueOn !== dueOn ? parcel.dueOn : null;
    const newCode = parcel.paymentCode && parcel.paymentCode !== row.paymentCode ? parcel.paymentCode : null;
    const newNumber = documentNumber && row.documentNumber === null ? documentNumber : null;
    // O mesmo documento outra vez: nada muda, nem a versão.
    if (!newDue && !newCode && !newNumber) return row.id;
    await this.titles.write(tx, row.id, {
      ...(newDue ? { dueOn: dateColumn(newDue) } : {}),
      ...(newCode ? { paymentCode: newCode } : {}),
      ...(newNumber ? { documentNumber: newNumber } : {}),
      version: { increment: 1 },
    });
    await this.record(tx, auth, client, row, {
      before: { dueOn, documentNumber: row.documentNumber },
      after: { dueOn: newDue ?? dueOn, documentNumber: newNumber ?? row.documentNumber },
      ...(newCode ? { paymentCode: row.paymentCode ? 'replaced' : 'set' } : {}),
      installments: 1,
      titleIds: [row.id],
    });
    return row.id;
  }

  private async split(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: TitleRow,
    parcels: readonly LinkParcel[],
    documentNumber: string | null,
    index: number,
  ): Promise<string[]> {
    if (!splittable(row)) {
      throw new ProblemException('finance.invalid_transition', {
        detail: 'Só a conta única, a conferir e sem retenção se divide em parcelas.',
      });
    }
    const sum = parcels.reduce((total, p) => total + moneyToCents(p.amount), 0n);
    if (sum !== cents(row.amount)) {
      throw new ProblemException('finance.installments_mismatch', {
        detail: `As parcelas somam R$ ${centsToMoney(sum).replace('.', ',')} e a conta é de R$ ${row.amount.toFixed(2).replace('.', ',')}.`,
        errors: [{ path: `titles.${String(index)}.parcels`, message: 'A soma é diferente do valor da conta' }],
      });
    }
    const groupId = randomUUID();
    const count = parcels.length;
    const number = row.documentNumber ?? documentNumber;
    const description = (i: number) => {
      const suffix = ` · parcela ${String(i + 1)}/${String(count)}`;
      return `${row.description.slice(0, 300 - suffix.length)}${suffix}`;
    };
    // Quem lançou, quem mudou o valor e quem dividiu não aprovam nenhuma parcela (decisão 12; `approve` olha o grupo inteiro).
    // A dispensa da aprovação cai em todas.
    const flags = row.flags.filter((f) => f !== 'approval_waived');
    const first = parcels[0]!;
    await this.titles.write(tx, row.id, {
      amount: first.amount,
      dueOn: first.dueOn ? dateColumn(first.dueOn) : row.dueOn,
      // O código antigo era do valor inteiro: numa parcela menor, a pessoa pagaria a mais.
      paymentCode: first.paymentCode,
      ...(row.documentNumber === null && documentNumber ? { documentNumber } : {}),
      description: description(0),
      groupId,
      installmentNumber: 1,
      installmentCount: count,
      amountChangedBy: auth.user.id,
      flags,
      version: { increment: 1 },
    });
    const ids = [row.id];
    for (const [i, parcel] of parcels.entries()) {
      if (i === 0) continue;
      const created = await tx.financeTitle.create({
        data: {
          tenantId: row.tenantId,
          direction: row.direction,
          unitId: row.unitId,
          legalEntityId: row.legalEntityId,
          origin: row.origin,
          stockReceiptId: row.stockReceiptId,
          distributionDocumentId: row.distributionDocumentId,
          nfeDocumentId: row.nfeDocumentId,
          counterpartyKind: row.counterpartyKind,
          supplierId: row.supplierId,
          companyId: row.companyId,
          counterpartyName: row.counterpartyName,
          documentNumber: number,
          description: description(i),
          categoryId: row.categoryId,
          expectedAccountId: row.expectedAccountId,
          paymentCode: parcel.paymentCode,
          issuedOn: row.issuedOn,
          competenceOn: row.competenceOn,
          dueOn: parcel.dueOn ? dateColumn(parcel.dueOn) : null,
          amount: parcel.amount,
          installmentNumber: i + 1,
          installmentCount: count,
          groupId,
          flags,
          status: 'to_review',
          createdBy: row.createdBy,
        },
        select: { id: true },
      });
      // Quem tinha mudado o valor antes da divisão continua registrado: a primeira parcela guarda quem dividiu.
      if (row.amountChangedBy) {
        await this.titles.write(tx, created.id, {
          amountChangedBy: row.amountChangedBy,
          version: { increment: 1 },
        });
      }
      ids.push(created.id);
    }
    await this.record(tx, auth, client, row, {
      before: {
        dueOn: row.dueOn ? dateOf(row.dueOn) : null,
        documentNumber: row.documentNumber,
        amount: row.amount.toFixed(2),
      },
      after: { dueOn: first.dueOn, documentNumber: number, amount: first.amount },
      ...(row.paymentCode || parcels.some((p) => p.paymentCode)
        ? { paymentCode: !row.paymentCode ? 'set' : parcels.some((p) => p.paymentCode) ? 'replaced' : 'removed' }
        : {}),
      installments: count,
      titleIds: ids,
    });
    return ids;
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: TitleRow,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: row.unitId,
        unitName: null,
        action: 'finance.title_document_linked',
        entityType: 'finance_title',
        entityId: row.id,
        entityLabel: titleLabel(row),
        // Só se veio o código de pagamento, nunca o código.
        changes,
      },
      tx,
    );
  }

  // ---------------------------------------------------------------- arquivo

  /** Guarda o arquivo original na conta. O mesmo arquivo outra vez devolve o que já estava. */
  async addAttachment(
    auth: RequestAuth,
    client: ClientInfo,
    titleId: string,
    fileName: string,
    contentType: string | undefined,
    body: unknown,
  ): Promise<FinanceTitleAttachment> {
    const data = Buffer.isBuffer(body) ? body : null;
    const type = data ? fileTypeOf(data) : null;
    const declared = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
    if (!data || !type || declared !== type) throw new ProblemException('finance.attachment_invalid');
    const sha256 = createHash('sha256').update(data).digest('hex');
    return this.db.run(async (tx) => {
      // A trava da conta também faz dois envios ao mesmo tempo esperarem um pelo outro.
      const row = await this.titles.lock(tx, auth, titleId, 'finance.write');
      const same = await tx.financeTitleAttachment.findFirst({
        where: { titleId, sha256 },
        select: ATTACHMENT_SELECT,
      });
      if (same) return (await this.attachmentViews(tx, [same]))[0]!;
      if (row.status === 'cancelled') {
        throw new ProblemException('finance.invalid_transition', { detail: 'Esta conta foi cancelada.' });
      }
      const count = await tx.financeTitleAttachment.count({ where: { titleId } });
      if (count >= FINANCE_TITLE_FILES_PER_TITLE) throw new ProblemException('finance.attachment_limit');
      const created = await tx.financeTitleAttachment.create({
        data: {
          tenantId: auth.session.tenantId,
          titleId,
          unitId: row.unitId,
          fileName,
          contentType: type,
          sizeBytes: data.length,
          sha256,
          data: new Uint8Array(data),
          createdBy: auth.user.id,
        },
        select: ATTACHMENT_SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unitId,
          unitName: null,
          action: 'finance.title_attachment_added',
          entityType: 'finance_title',
          entityId: titleId,
          entityLabel: titleLabel(row),
          // O nome do arquivo pode trazer o de uma pessoa: fica só no registro do arquivo.
          changes: { attachmentId: created.id, contentType: type, sizeBytes: data.length, sha256 },
        },
        tx,
      );
      return (await this.attachmentViews(tx, [created]))[0]!;
    });
  }

  /** Os arquivos da conta e os das outras parcelas do mesmo lançamento. */
  async attachments(auth: RequestAuth, titleId: string): Promise<FinanceTitleAttachmentList> {
    return this.db.run(async (tx) => {
      const title = await tx.financeTitle.findUnique({
        where: { id: titleId },
        select: { id: true, unitId: true, groupId: true },
      });
      if (!title || !hasAt(auth.grants, title.unitId, 'finance.read')) throw new ProblemException('resource.not_found');
      const ids = title.groupId
        ? (await tx.financeTitle.findMany({ where: { groupId: title.groupId }, select: { id: true } })).map((t) => t.id)
        : [title.id];
      const rows = await tx.financeTitleAttachment.findMany({
        where: { titleId: { in: ids }, unitId: title.unitId },
        select: ATTACHMENT_SELECT,
        orderBy: { id: 'asc' },
      });
      return { items: await this.attachmentViews(tx, rows) };
    });
  }

  /** O conteúdo do arquivo (`finance.read` na unidade da conta; sem isso, como se não existisse). */
  async download(
    auth: RequestAuth,
    id: string,
  ): Promise<{ fileName: string; contentType: string; data: Buffer; sha256: string }> {
    return this.db.run(async (tx) => {
      const row = await tx.financeTitleAttachment.findUnique({
        where: { id },
        select: { unitId: true, fileName: true, contentType: true, data: true, sha256: true },
      });
      if (!row || !hasAt(auth.grants, row.unitId, 'finance.read')) throw new ProblemException('resource.not_found');
      return { fileName: row.fileName, contentType: row.contentType, data: Buffer.from(row.data), sha256: row.sha256 };
    });
  }

  private async attachmentViews(
    tx: TenantTransactionClient,
    rows: readonly AttachmentRow[],
  ): Promise<FinanceTitleAttachment[]> {
    const names = await userNames(
      tx,
      rows.map((r) => r.createdBy),
    );
    return rows.map((r) => ({
      id: r.id,
      titleId: r.titleId,
      fileName: r.fileName,
      contentType: r.contentType as FinanceTitleFileType,
      sizeBytes: r.sizeBytes,
      created: stampOf(names, r.createdAt, r.createdBy)!,
    }));
  }
}

const codesOf = (parcels: readonly { paymentCode: string | null }[]): string[] =>
  parcels.flatMap((p) => p.paymentCode ?? []);
