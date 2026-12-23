import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  BOLETO_DRAFT_FILE_MAX_BYTES,
  type BoletoCandidate,
  type BoletoDraft,
  type BoletoDraftConfirmRequestSchema,
  type BoletoDraftCreateRequestSchema,
  type BoletoDraftFile,
  type BoletoDraftList,
  BoletoDraftRowInputSchema,
  type BoletoDraftTargetValues,
  type BoletoDraftUpdateRequestSchema,
  type BoletoLinkOutcome,
  type BoletoLinkPlan,
  type BoletoPlanLink,
  type BoletoPlanRow,
  type BoletoTargetSearchRequestSchema,
  centsToMoney,
  describeBoletoPlan,
  documentNumberKey,
  FINANCE_TITLE_EDITABLE_ORIGINS,
  FINANCE_TITLE_PAYMENT_ONLY_ORIGINS,
  MAX_BOLETO_DRAFT_FILES,
  MAX_BOLETO_DRAFT_ROWS,
  MAX_OPEN_BOLETO_DRAFTS,
  moneyToCents,
  NO_BOLETO_READINGS,
  obligationOpen,
  parsePaymentCode,
  planBoletoLinks,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import type { BoletoSlip } from '../../core/documents/boleto-fields.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { sql } from '../../core/tenancy/sql.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { sha256Of, sniffAttachmentType } from '../stock/stock-attachments.js';
import { stampOf, userNames } from '../stock/stock-views.js';
import { FinanceDocumentReadingService } from './finance-document-reading.service.js';
import { dateOf, loadObligations, lockObligations, type Obligation, obligationLabel } from './finance-obligations.js';
import { FinanceObligationsService, planKeyOf } from './finance-obligations.service.js';
import { assertPaymentCodesFree } from './payment-codes.js';
import { plainSql, plainText } from './plain-text.js';

export type BoletoDraftCreateInput = z.output<typeof BoletoDraftCreateRequestSchema>;
export type BoletoDraftUpdateInput = z.output<typeof BoletoDraftUpdateRequestSchema>;
export type BoletoDraftConfirmInput = z.output<typeof BoletoDraftConfirmRequestSchema>;
export type BoletoTargetSearchInput = z.output<typeof BoletoTargetSearchRequestSchema>;
type DraftRow = Prisma.FinanceBoletoDraftGetPayload<object>;

/** O que a conferência guarda: as linhas, com a leitura que a pessoa não edita, e o que ela conferiu em cada conta. */
interface Payload {
  readonly rows: readonly BoletoPlanRow[];
  readonly targets: readonly BoletoDraftTargetValues[];
}
const EMPTY: Payload = { rows: [], targets: [] };

const FILE_SELECT = {
  id: true,
  fileName: true,
  contentType: true,
  sizeBytes: true,
  sha256: true,
  pages: true,
  pagesRead: true,
} as const satisfies Prisma.FinanceBoletoDraftFileSelect;
type FileRow = Prisma.FinanceBoletoDraftFileGetPayload<{ select: typeof FILE_SELECT }>;

/** A prévia de agora, com as contas por trás dela. */
interface Preview {
  readonly plan: BoletoLinkPlan;
  readonly obligations: ReadonlyMap<string, Obligation>;
  readonly files: readonly FileRow[];
  readonly today: string;
}

const LINKABLE = [...FINANCE_TITLE_EDITABLE_ORIGINS, ...FINANCE_TITLE_PAYMENT_ONLY_ORIGINS];
/** Contas que uma prévia compara, das mais novas às mais antigas. */
const MAX_COMPARED = 300;
const MAX_FOUND = 30;
const json = (value: Payload) => value as unknown as Prisma.InputJsonValue;
const utcToday = (): string => new Date().toISOString().slice(0, 10);

/**
 * A conferência dos boletos (ADR-0071): o rascunho que se retoma, a prévia e a confirmação. Guardar não mexe em nenhuma conta.
 * A prévia é sempre refeita aqui, com o que está gravado agora, e a confirmação só vale para a prévia que a pessoa viu.
 */
@Injectable()
export class BoletoDraftsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly reading: FinanceDocumentReadingService,
    private readonly obligations: FinanceObligationsService,
  ) {}

  // ---------------------------------------------------------------- leitura

  async list(auth: RequestAuth, unitId: string): Promise<BoletoDraftList> {
    if (!unitsWith(auth.grants, auth.units, 'finance.write').includes(unitId)) throw unitError();
    return this.db.run(async (tx) => {
      const rows = await tx.financeBoletoDraft.findMany({
        where: { unitId, status: 'open' },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: MAX_OPEN_BOLETO_DRAFTS,
      });
      const [files, names, targets] = await Promise.all([
        tx.financeBoletoDraftFile.groupBy({
          by: ['draftId'],
          where: { draftId: { in: rows.map((r) => r.id) } },
          _count: { _all: true },
        }),
        userNames(
          tx,
          rows.map((r) => r.updatedBy),
        ),
        loadObligations(
          tx,
          rows.flatMap((r) => r.targetTitleId ?? []),
          utcToday(),
        ),
      ]);
      const count = new Map(files.map((f) => [f.draftId, f._count._all]));
      const unitName = auth.units.find((u) => u.id === unitId)?.name ?? '';
      return {
        items: rows.map((r) => {
          const target = targets.find((o) => o.plan.unitId === unitId && o.rows.some((t) => t.id === r.targetTitleId));
          return {
            id: r.id,
            unitId,
            unitName,
            boletos: this.payloadOf(r).rows.filter((x) => !x.excluded).length,
            files: count.get(r.id) ?? 0,
            targetId: target?.id ?? null,
            targetLabel: target ? obligationLabel(target) : null,
            updated: stampOf(names, r.updatedAt, r.updatedBy)!,
          };
        }),
      };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<BoletoDraft> {
    return this.db.run(async (tx) => this.view(tx, auth, await this.find(tx, auth, id)));
  }

  /** Busca manual da conta: pelo número, pelo fornecedor, pelo CNPJ ou pelo valor. As pagas e canceladas só aparecem. */
  async targets(auth: RequestAuth, input: BoletoTargetSearchInput): Promise<{ items: BoletoCandidate[] }> {
    const units = unitsWith(auth.grants, auth.units, 'finance.write');
    if (!units.includes(input.unitId)) throw unitError();
    const text = plainText(input.search);
    const digits = text.replace(/\D/g, '');
    const cnpj = digits.length >= 8 && /^[\d./\s-]+$/.test(text) ? digits : null;
    const money = /^(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})$/.exec(text);
    const amount = money ? `${money[1]!.replace(/\./g, '')}.${money[2]!}` : null;
    const number = documentNumberKey(text);
    return this.db.run(async (tx) => {
      const found = await tx.$queryRaw<{ id: string }[]>`
        SELECT t.id::text FROM finance_titles t LEFT JOIN suppliers s ON s.id = t.supplier_id
         WHERE t.direction = 'payable' AND t.unit_id = ANY(${units}::uuid[]) AND t.origin = ANY(${LINKABLE}::text[])
           AND (position(${text} in ${plainSql(sql`t.counterparty_name`)}) > 0
                OR position(${text} in ${plainSql(sql`t.document_number`)}) > 0
                OR position(${text} in ${plainSql(sql`t.description`)}) > 0
                OR ${documentKeySql} = ${number}::text
                OR position(${cnpj}::text in s.cnpj) > 0
                OR ${purchaseTotalSql} = ${amount}::numeric)
         ORDER BY t.unit_id = ${input.unitId}::uuid DESC, t.id DESC LIMIT ${MAX_COMPARED}`;
      const ids = found.map((r) => r.id);
      const order = (o: Obligation) => Math.min(...o.rows.map((r) => ids.indexOf(r.id)).filter((i) => i >= 0));
      const items = (await loadObligations(tx, ids, utcToday()))
        .sort((a, b) => order(a) - order(b))
        .slice(0, MAX_FOUND)
        .map((o) => ({ target: o.summary, reasons: [], selectable: obligationOpen(o.plan) > 0n }));
      return { items };
    });
  }

  async file(auth: RequestAuth, id: string, fileId: string) {
    return this.db.run(async (tx) => {
      await this.find(tx, auth, id);
      const file = await tx.financeBoletoDraftFile.findFirst({
        where: { id: fileId, draftId: id },
        select: { fileName: true, contentType: true, data: true },
      });
      if (!file) throw new ProblemException('resource.not_found');
      return { ...file, data: Buffer.from(file.data) };
    });
  }

  // ---------------------------------------------------------------- guardar

  /** Abre a conferência. A conta que já tem uma aberta volta para ela, com o que estava preenchido. */
  async create(auth: RequestAuth, client: ClientInfo, input: BoletoDraftCreateInput): Promise<BoletoDraft> {
    if (!unitsWith(auth.grants, auth.units, 'finance.write').includes(input.unitId)) throw unitError();
    return this.db.run(async (tx) => {
      // Dois cliques ao mesmo tempo abrem uma conferência só.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sl:boleto-draft:${auth.session.tenantId}:${input.unitId}`}, 0))`;
      const target = input.targetId ? await this.targetOf(tx, auth, input.targetId, input.unitId) : null;
      const open = await tx.financeBoletoDraft.findMany({ where: { unitId: input.unitId, status: 'open' } });
      const mine = target
        ? open.find((d) => target.rows.some((r) => r.id === d.targetTitleId))
        : open.find((d) => d.targetTitleId === null && d.version === 1 && d.createdBy === auth.user.id);
      if (mine) return this.view(tx, auth, mine);
      if (open.length >= MAX_OPEN_BOLETO_DRAFTS) throw new ProblemException('finance.boleto_draft_limit');
      const now = this.clock.now();
      const draft = await tx.financeBoletoDraft.create({
        data: {
          tenantId: auth.session.tenantId,
          unitId: input.unitId,
          targetTitleId: target?.id ?? null,
          payload: json(EMPTY),
          createdAt: now,
          createdBy: auth.user.id,
          updatedAt: now,
          updatedBy: auth.user.id,
        },
      });
      await this.record(tx, auth, client, draft, 'finance.boleto_draft_started', { targetId: draft.targetTitleId });
      return this.view(tx, auth, draft);
    });
  }

  /** Guarda o que a pessoa preencheu e devolve a prévia nova. A leitura do arquivo não muda por aqui. */
  async update(auth: RequestAuth, id: string, input: BoletoDraftUpdateInput): Promise<BoletoDraft> {
    return this.db.run(async (tx) => {
      const draft = await this.lock(tx, auth, id, input.version);
      const target = input.targetId ? await this.targetOf(tx, auth, input.targetId, draft.unitId) : null;
      const files = await tx.financeBoletoDraftFile.findMany({ where: { draftId: id }, select: { id: true } });
      const mine = new Set(files.map((f) => f.id));
      const before = new Map(this.payloadOf(draft).rows.map((r) => [r.id, r]));
      const rows = input.rows.map((row): BoletoPlanRow => {
        if (row.fileId !== null && !mine.has(row.fileId)) {
          throw new ProblemException('validation_failed', {
            errors: [{ path: 'rows', message: 'O arquivo do boleto não é desta conferência' }],
          });
        }
        const read = before.get(row.id)?.read ?? { ...NO_BOLETO_READINGS, pages: row.page === null ? [] : [row.page] };
        return { ...row, read };
      });
      return this.view(
        tx,
        auth,
        await this.save(
          tx,
          auth,
          draft,
          { rows: mergeScanned(rows, before), targets: input.targets },
          target?.id ?? null,
        ),
      );
    });
  }

  /** Lê o arquivo fora da transação, guarda o original e junta os boletos aos que já estão na conferência. */
  async addFile(auth: RequestAuth, id: string, fileName: string, body: unknown): Promise<BoletoDraft> {
    const data = Buffer.isBuffer(body) ? body : null;
    const contentType =
      data && data.length > 0 && data.length <= BOLETO_DRAFT_FILE_MAX_BYTES ? sniffAttachmentType(data) : null;
    if (!data || !contentType) throw new ProblemException('finance.attachment_invalid');
    const sha256 = sha256Of(data);
    const start = await this.db.run(async (tx) => {
      const draft = await this.find(tx, auth, id);
      this.assertOpen(draft);
      if (await tx.financeBoletoDraftFile.count({ where: { draftId: id, sha256 } })) return this.view(tx, auth, draft);
      const [today, companies] = await Promise.all([
        unitToday(tx, draft.unitId),
        tx.legalEntity.findMany({ select: { cnpj: true } }),
      ]);
      return { today: dateOf(today), ownCnpjs: new Set(companies.map((c) => c.cnpj)) };
    });
    // O mesmo arquivo de novo, com qualquer nome: a conferência já tem tudo dele.
    if ('id' in start) return start;
    const read = await this.reading.boletos(data, contentType, start);
    return this.db.run(async (tx) => {
      const draft = await this.lock(tx, auth, id);
      if (await tx.financeBoletoDraftFile.count({ where: { draftId: id, sha256 } })) return this.view(tx, auth, draft);
      if ((await tx.financeBoletoDraftFile.count({ where: { draftId: id } })) >= MAX_BOLETO_DRAFT_FILES) {
        throw new ProblemException('finance.boleto_draft_limit', {
          detail: `Cada conferência guarda até ${String(MAX_BOLETO_DRAFT_FILES)} arquivos.`,
        });
      }
      const file = await tx.financeBoletoDraftFile.create({
        data: {
          tenantId: auth.session.tenantId,
          draftId: id,
          fileName,
          contentType,
          sizeBytes: data.length,
          sha256,
          pages: read.pages,
          pagesRead: read.pagesRead,
          data: new Uint8Array(data),
          createdBy: auth.user.id,
        },
        select: { id: true },
      });
      const payload = this.payloadOf(draft);
      const rows = mergeSlips(payload.rows, read.slips, file.id, start.today);
      if (rows.length > MAX_BOLETO_DRAFT_ROWS) {
        throw new ProblemException('finance.boleto_draft_limit', {
          detail: `Cada conferência tem até ${String(MAX_BOLETO_DRAFT_ROWS)} boletos. Divida o arquivo.`,
        });
      }
      return this.view(tx, auth, await this.save(tx, auth, draft, { ...payload, rows }, draft.targetTitleId));
    });
  }

  /** Tira um arquivo trocado, com os boletos que vieram dele. O que a pessoa digitou fica. */
  async removeFile(auth: RequestAuth, id: string, fileId: string, version: number): Promise<BoletoDraft> {
    return this.db.run(async (tx) => {
      const draft = await this.lock(tx, auth, id, version);
      const { count } = await tx.financeBoletoDraftFile.deleteMany({ where: { id: fileId, draftId: id } });
      if (count === 0) throw new ProblemException('resource.not_found');
      const payload = this.payloadOf(draft);
      const rows = payload.rows.flatMap((r): BoletoPlanRow[] => {
        if (r.fileId !== fileId) return [r];
        return r.source === 'typed' || r.source === 'manual'
          ? [{ ...r, fileId: null, page: null, read: NO_BOLETO_READINGS }]
          : [];
      });
      return this.view(tx, auth, await this.save(tx, auth, draft, { ...payload, rows }, draft.targetTitleId));
    });
  }

  async discard(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<BoletoDraft> {
    return this.db.run(async (tx) => {
      const draft = await this.lock(tx, auth, id, version);
      const boletos = this.payloadOf(draft).rows.length;
      const closed = await this.close(tx, auth, draft, 'discarded');
      await this.record(tx, auth, client, draft, 'finance.boleto_draft_discarded', { boletos });
      return this.view(tx, auth, closed);
    });
  }

  // ---------------------------------------------------------------- confirmar

  /**
   * Vincula tudo ou nada. Trava a conferência, as contas e os códigos, refaz a prévia com o que está gravado agora e só segue
   * se ela for a que a pessoa viu. A conferência que já terminou devolve o resultado que existe.
   */
  async confirm(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: BoletoDraftConfirmInput,
  ): Promise<BoletoDraft> {
    return this.db.run(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM finance_boleto_drafts WHERE id = ${id}::uuid FOR UPDATE`;
      if (!locked) throw new ProblemException('resource.not_found');
      const draft = await this.find(tx, auth, id);
      if (draft.status === 'done') return this.view(tx, auth, draft);
      this.assertOpen(draft);
      if (draft.version !== input.version) throw stale();

      const payload = this.payloadOf(draft);
      await lockObligations(tx, input.targetIds, utcToday());
      const { plan, obligations, files } = await this.preview(tx, auth, draft);
      if (planKeyOf(plan.signature) !== input.planKey) throw new ProblemException('finance.preview_changed');
      const wanted = [...new Set(input.targetIds)];
      const groups = wanted.map((target) => plan.groups.find((g) => g.obligation.id === target));
      if (groups.some((g) => g?.state !== 'ready')) throw new ProblemException('finance.boleto_pending');

      const linked = new Set<string>();
      for (const group of groups) {
        const o = obligations.get(group!.obligation.id)!;
        const codes = group!.rows.flatMap((r) => r.digitableLine ?? []);
        await assertPaymentCodesFree(
          tx,
          auth.session.tenantId,
          codes,
          o.rows.map((r) => r.id),
        );
        const reason = payload.targets.find((t) => t.targetId === o.id)?.reason ?? null;
        await this.obligations.link(tx, auth, client, o, group!, {
          id: draft.id,
          reason,
          files: new Map(files.map((f) => [f.id, f])),
          // Um arquivo sem boleto reconhecido também fica guardado, quando só há uma conta para ele.
          loose:
            wanted.length === 1 && plan.groups.length === 1 && plan.unassigned.length === 0
              ? files.filter((f) => !payload.rows.some((r) => r.fileId === f.id)).map((f) => f.id)
              : [],
        });
        for (const r of group!.rows) linked.add(r.row.id);
      }
      const rest = payload.rows.filter((r) => !linked.has(r.id));
      const pending = plan.rows.some((r) => !linked.has(r.row.id) && (r.state === 'ready' || r.state === 'pending'));
      const after = pending
        ? await this.save(
            tx,
            auth,
            draft,
            { rows: rest, targets: payload.targets.filter((t) => !wanted.includes(t.targetId)) },
            null,
          )
        : await this.close(tx, auth, draft, 'done');
      return this.view(tx, auth, after);
    });
  }

  // ---------------------------------------------------------------- a prévia

  /** O que está gravado agora: as contas que podem ser dos boletos, onde cada código está e a distribuição. */
  private async preview(tx: TenantTransactionClient, auth: RequestAuth, draft: DraftRow): Promise<Preview> {
    const { rows, targets } = this.payloadOf(draft);
    const [day, files] = await Promise.all([
      unitToday(tx, draft.unitId),
      tx.financeBoletoDraftFile.findMany({ where: { draftId: draft.id }, select: FILE_SELECT, orderBy: { id: 'asc' } }),
    ]);
    const today = dateOf(day);
    const codes = rows.flatMap((r) => {
      const code = r.code.trim() ? parsePaymentCode(r.code, today) : null;
      return code?.ok ? [code] : [];
    });
    const [records, coded, similar] = await Promise.all([
      tx.financeBoleto.findMany({
        where: { barcode: { in: codes.map((c) => c.barcode) } },
        select: { barcode: true, titleId: true, status: true },
      }),
      tx.financeTitle.findMany({
        where: {
          direction: 'payable',
          paymentCode: { in: codes.map((c) => c.digitableLine) },
          status: { not: 'cancelled' },
        },
        select: { id: true, paymentCode: true },
      }),
      this.comparable(tx, auth, draft.unitId, rows, today),
    ]);
    const chosen = [draft.targetTitleId, ...rows.map((r) => r.targetId), ...targets.map((t) => t.targetId)];
    const active = records.filter((r) => r.status === 'active');
    const all = await loadObligations(
      tx,
      [...chosen.filter((v) => v !== null), ...similar, ...active.map((r) => r.titleId), ...coded.map((r) => r.id)],
      today,
    );
    const writable = new Set(unitsWith(auth.grants, auth.units, 'finance.write'));
    const ofTitle = new Map(all.flatMap((o) => o.rows.map((r) => [r.id, o] as const)));
    const reachable = all.filter((o) => writable.has(o.plan.unitId) && o.rows[0]!.direction === 'payable');
    const canonical = (id: string | null) => {
      const o = id ? ofTitle.get(id) : undefined;
      return o && reachable.includes(o) ? o.id : null;
    };
    const targetId = canonical(draft.targetTitleId);
    const planRows = rows.map((r) => ({ ...r, targetId: canonical(r.targetId) }));

    const links = codes.flatMap((code): BoletoPlanLink[] => {
      const holders = [
        ...active.filter((r) => r.barcode === code.barcode).map((r) => r.titleId),
        ...coded.filter((r) => r.paymentCode === code.digitableLine).map((r) => r.id),
      ];
      const owner = planRows.find((r) => {
        const own = r.code.trim() ? parsePaymentCode(r.code, today) : null;
        return own?.ok && own.barcode === code.barcode;
      });
      const wanted = owner?.targetId ?? targetId;
      // O código sem valor certo se paga mais de uma vez: só conta na própria conta escolhida.
      const titleId = code.amount !== null ? holders[0] : holders.find((id) => ofTitle.get(id)?.id === wanted);
      const o = titleId ? ofTitle.get(titleId) : undefined;
      if (!o) return [];
      const title = o.plan.titles.find((t) => t.id === titleId)!;
      const mine = reachable.includes(o);
      return [
        {
          barcode: code.barcode,
          obligationId: mine ? o.id : null,
          label: mine
            ? `${obligationLabel(o)} · parcela ${String(title.number)}`
            : 'Conta de outra unidade, que você não acessa',
          // A parcela já paga com este código não recebe o boleto de novo.
          boleto: title.boleto || title.settled > 0n,
        },
      ];
    });
    const plan = planBoletoLinks({
      rows: planRows,
      obligations: reachable.map((o) => o.plan),
      unitId: draft.unitId,
      targetId,
      targets: targets.flatMap((t) => {
        const id = canonical(t.targetId);
        return id ? [{ ...t, targetId: id }] : [];
      }),
      links,
      ended: new Set(records.flatMap((r) => (r.status !== 'active' && r.barcode ? [r.barcode] : []))),
      today,
    });
    return { plan, obligations: new Map(reachable.map((o) => [o.id, o])), files, today };
  }

  /**
   * As contas que podem ser dos boletos, em qualquer situação: pela chave da nota, pelo número com o fornecedor ou pelo CNPJ,
   * nas unidades em que a pessoa lança; pelo valor, só na unidade da conferência e só as que têm saldo.
   */
  private async comparable(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId: string,
    rows: readonly BoletoPlanRow[],
    today: string,
  ): Promise<string[]> {
    const active = rows.filter((r) => !r.excluded);
    if (active.length === 0) return [];
    const some = <T>(pick: (r: BoletoPlanRow) => T | null): T[] => [
      ...new Set(active.map(pick).filter((v): v is NonNullable<typeof v> => v !== null) as T[]),
    ];
    const roots = some((r) => r.beneficiaryCnpj?.slice(0, 8) ?? null);
    const numbers = some((r) => documentNumberKey(r.documentRef));
    const keys = some((r) => r.read.nfeKey);
    const values = active.flatMap((r) => {
      const code = r.code.trim() ? parsePaymentCode(r.code, today) : null;
      const amount = (code?.ok ? code.amount : null) ?? r.amount;
      return amount ? [moneyToCents(amount)] : [];
    });
    const total = values.reduce((sum, v) => sum + v, 0n);
    const amounts = values.length === active.length ? [...new Set([...values, total])].map(centsToMoney) : [];
    const units = unitsWith(auth.grants, auth.units, 'finance.write');
    const found = await tx.$queryRaw<{ id: string }[]>`
      SELECT t.id::text FROM finance_titles t
        LEFT JOIN suppliers s ON s.id = t.supplier_id
        LEFT JOIN stock_receipts r ON r.id = t.stock_receipt_id
        LEFT JOIN nfe_documents n ON n.id = t.nfe_document_id
        LEFT JOIN fiscal_distribution_documents d ON d.id = t.distribution_document_id
       CROSS JOIN LATERAL (SELECT r.invoice_key = ANY(${keys}::text[]) OR n.access_key = ANY(${keys}::text[]) AS key,
             left(coalesce(s.cnpj, r.issuer_cnpj, n.issuer_cnpj, d.counterparty_document), 8) = ANY(${roots}::text[]) AS payee,
             ${documentKeySql} = ANY(${numbers}::text[]) AS number) m
       WHERE t.direction = 'payable' AND t.unit_id = ANY(${units}::uuid[]) AND t.origin = ANY(${LINKABLE}::text[])
         AND (m.key OR (m.payee AND (m.number OR t.unit_id = ${unitId}::uuid))
              OR (t.unit_id = ${unitId}::uuid
                  AND (m.number OR (t.status IN ('to_review', 'open', 'approved', 'partially_settled')
                                    AND (t.amount - t.settled_amount - t.written_off_amount = ANY(${amounts}::numeric[])
                                         OR ${purchaseTotalSql} = ANY(${amounts}::numeric[]))))))
       ORDER BY coalesce(m.key, false) DESC, coalesce(m.payee AND m.number, false) DESC, t.id DESC LIMIT ${MAX_COMPARED}`;
    return found.map((r) => r.id);
  }

  // ---------------------------------------------------------------- a tela

  private async view(tx: TenantTransactionClient, auth: RequestAuth, draft: DraftRow): Promise<BoletoDraft> {
    const { plan, obligations, files, today } = await this.preview(tx, auth, draft);
    const [stored, operations] = await Promise.all([
      tx.financeTitleAttachment.findMany({
        where: { sha256: { in: files.map((f) => f.sha256) } },
        select: { sha256: true, titleId: true },
      }),
      tx.financeTitleOperation.findMany({ where: { draftId: draft.id, kind: 'link' }, orderBy: { id: 'asc' } }),
    ]);
    const others = await loadObligations(
      tx,
      [...stored.map((s) => s.titleId), ...operations.map((x) => x.titleId)],
      today,
    );
    const readable = (o: Obligation) => hasAt(auth.grants, o.plan.unitId, 'finance.read');
    const of = (titleId: string) => others.find((o) => readable(o) && o.rows.some((r) => r.id === titleId));
    const names = await userNames(tx, [draft.createdBy, draft.updatedBy]);
    const target = draft.targetTitleId
      ? [...obligations.values(), ...others].find(
          (o) => readable(o) && o.rows.some((r) => r.id === draft.targetTitleId),
        )
      : undefined;
    return {
      id: draft.id,
      unitId: draft.unitId,
      unitName: auth.units.find((u) => u.id === draft.unitId)?.name ?? '',
      status: draft.status as BoletoDraft['status'],
      version: draft.version,
      target: target?.summary ?? null,
      files: files.map((f): BoletoDraftFile => {
        const at = stored.filter((s) => s.sha256 === f.sha256).flatMap((s) => of(s.titleId) ?? [])[0];
        return {
          id: f.id,
          fileName: f.fileName,
          contentType: f.contentType as BoletoDraftFile['contentType'],
          sizeBytes: f.sizeBytes,
          pages: f.pages,
          pagesRead: f.pagesRead,
          storedIn: at ? { obligationId: at.id, label: obligationLabel(at) } : null,
        };
      }),
      ...describeBoletoPlan(plan, (id) => obligations.get(id)!.summary, files),
      targets: [...this.payloadOf(draft).targets],
      imageReading: this.reading.imageReading,
      planKey: planKeyOf(plan.signature),
      created: stampOf(names, draft.createdAt, draft.createdBy)!,
      updated: stampOf(names, draft.updatedAt, draft.updatedBy)!,
      outcomes: operations.flatMap((x): BoletoLinkOutcome[] => {
        const o = of(x.titleId);
        if (!o) return [];
        const approval = o.summary.status === 'to_review' ? 'review' : o.summary.approvalRequired ? 'pending' : 'kept';
        return [this.obligations.outcome(o, x.id, x.boletos, approval)];
      }),
    };
  }

  // ---------------------------------------------------------------- apoio

  private payloadOf(draft: DraftRow): Payload {
    return draft.payload as unknown as Payload;
  }

  /** Quem lança na unidade abre as conferências dela; para os outros, ela não existe. */
  private async find(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<DraftRow> {
    const draft = await tx.financeBoletoDraft.findUnique({ where: { id } });
    if (!draft || !unitsWith(auth.grants, auth.units, 'finance.write').includes(draft.unitId)) {
      throw new ProblemException('resource.not_found');
    }
    return draft;
  }

  private async lock(tx: TenantTransactionClient, auth: RequestAuth, id: string, version?: number): Promise<DraftRow> {
    await tx.$queryRaw`SELECT id FROM finance_boleto_drafts WHERE id = ${id}::uuid FOR UPDATE`;
    const draft = await this.find(tx, auth, id);
    this.assertOpen(draft);
    if (version !== undefined && draft.version !== version) throw stale();
    return draft;
  }

  private assertOpen(draft: DraftRow): void {
    if (draft.status !== 'open') throw new ProblemException('finance.boleto_draft_closed');
  }

  /** A conta de onde a conferência parte é sempre da unidade dela. */
  private async targetOf(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    unitId: string,
  ): Promise<Obligation> {
    const [o] = await loadObligations(tx, [id], utcToday());
    if (!o || o.rows[0]!.direction !== 'payable' || !hasAt(auth.grants, o.plan.unitId, 'finance.read')) {
      throw new ProblemException('resource.not_found');
    }
    if (!hasAt(auth.grants, o.plan.unitId, 'finance.write')) throw new ProblemException('access.forbidden');
    if (o.plan.unitId !== unitId) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'A conta é de outra unidade. Mude a unidade para vincular o boleto dela' }],
      });
    }
    return o;
  }

  private save(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    draft: DraftRow,
    payload: Payload,
    targetTitleId: string | null,
  ): Promise<DraftRow> {
    return tx.financeBoletoDraft.update({
      where: { id: draft.id },
      data: {
        payload: json(payload),
        targetTitleId,
        version: { increment: 1 },
        updatedAt: this.clock.now(),
        updatedBy: auth.user.id,
      },
    });
  }

  /** Terminada ou descartada, a conferência não guarda mais os códigos nem os arquivos (os vinculados já estão na conta). */
  private async close(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    draft: DraftRow,
    status: 'done' | 'discarded',
  ): Promise<DraftRow> {
    await tx.financeBoletoDraftFile.deleteMany({ where: { draftId: draft.id } });
    return tx.financeBoletoDraft.update({
      where: { id: draft.id },
      data: {
        payload: json(EMPTY),
        status,
        version: { increment: 1 },
        updatedAt: this.clock.now(),
        updatedBy: auth.user.id,
      },
    });
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    draft: DraftRow,
    action: 'finance.boleto_draft_started' | 'finance.boleto_draft_discarded',
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: draft.unitId,
        unitName: null,
        action,
        entityType: 'finance_boleto_draft',
        entityId: draft.id,
        entityLabel: 'Conferência de boletos',
        changes,
      },
      tx,
    );
  }
}

/** O número da nota como em `documentNumberKey`: o primeiro número, sem os pontos nem os zeros da frente. */
const documentKeySql = sql`substring(regexp_replace(t.document_number, '([0-9])[.](?=[0-9])', '\\1', 'g') from '0*([1-9][0-9]*)')`;
/** O que falta pagar na compra inteira. */
const purchaseTotalSql = sql`(SELECT sum(x.amount - x.settled_amount - x.written_off_amount) FROM finance_titles x
  WHERE x.status <> 'cancelled' AND (x.id = t.id OR x.group_id = t.group_id))`;

const unitError = () =>
  new ProblemException('validation_failed', {
    errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você lança no financeiro' }],
  });
const stale = () =>
  new ProblemException('resource.version_conflict', {
    detail: 'Esta conferência mudou em outra tela. Abra de novo para continuar do ponto mais recente.',
  });

const barcodeOf = (code: string, today: string): string | null => {
  const parsed = code.trim() ? parsePaymentCode(code, today) : null;
  return parsed?.ok ? parsed.barcode : null;
};
const union = (a: readonly number[], b: readonly number[]): number[] =>
  [...new Set([...a, ...b])].sort((x, y) => x - y);

/** Os boletos do arquivo novo: a mesma página repetida conta uma vez, e a linha que a pessoa já tinha digitado ganha o papel. */
function mergeSlips(
  rows: readonly BoletoPlanRow[],
  slips: readonly BoletoSlip[],
  fileId: string,
  today: string,
): BoletoPlanRow[] {
  const out = [...rows];
  for (const slip of slips) {
    const barcode = slip.valid ? barcodeOf(slip.code, today) : null;
    const pages = slip.page === null ? [] : [slip.page];
    const read = {
      pages,
      printedAmount: slip.printedAmount,
      printedDueOn: slip.printedDueOn,
      series: slip.series,
      nfeKey: slip.nfeKey,
    };
    const at = barcode ? out.findIndex((r) => barcodeOf(r.code, today) === barcode) : -1;
    const same = out[at];
    if (same) {
      if (same.fileId === fileId) out[at] = { ...same, read: { ...same.read, pages: union(same.read.pages, pages) } };
      else if (same.fileId === null) {
        out[at] = {
          ...same,
          fileId,
          page: slip.page,
          beneficiaryName: same.beneficiaryName ?? slip.beneficiaryName,
          beneficiaryCnpj: same.beneficiaryCnpj ?? slip.beneficiaryCnpj,
          payerCnpj: same.payerCnpj ?? slip.payerCnpj,
          documentRef: same.documentRef ?? slip.documentRef,
          parcelLabel: same.parcelLabel ?? slip.parcelLabel,
          nossoNumero: same.nossoNumero ?? slip.nossoNumero,
          read,
        };
      }
      continue;
    }
    const parsed = slip.valid ? parsePaymentCode(slip.code, today) : null;
    out.push({
      ...BoletoDraftRowInputSchema.parse({
        id: randomUUID(),
        fileId,
        page: slip.page,
        source: slip.source,
        code: slip.code.slice(0, 120),
        // O valor impresso só entra quando o código não traz o dele.
        amount: parsed?.ok && parsed.amount !== null ? null : positive(slip.printedAmount),
        beneficiaryName: slip.beneficiaryName?.slice(0, 160) ?? null,
        beneficiaryCnpj: slip.beneficiaryCnpj,
        payerCnpj: slip.payerCnpj,
        nossoNumero: slip.nossoNumero?.slice(0, 40) ?? null,
        documentRef: slip.documentRef?.slice(0, 40) ?? null,
        parcelLabel: slip.parcelLabel?.slice(0, 20) ?? null,
      }),
      read,
    });
  }
  return out;
}
const positive = (amount: string | null): string | null => (amount && moneyToCents(amount) > 0n ? amount : null);

/** O código de barras que o navegador leu em duas páginas do mesmo arquivo é um boleto só. */
function mergeScanned(rows: readonly BoletoPlanRow[], before: ReadonlyMap<string, BoletoPlanRow>): BoletoPlanRow[] {
  const today = utcToday();
  const out: BoletoPlanRow[] = [];
  for (const row of rows) {
    const barcode = row.source === 'barcode' && !before.has(row.id) ? barcodeOf(row.code, today) : null;
    const at = barcode ? out.findIndex((r) => r.fileId === row.fileId && barcodeOf(r.code, today) === barcode) : -1;
    const same = out[at];
    if (same) out[at] = { ...same, read: { ...same.read, pages: union(same.read.pages, row.read.pages) } };
    else out.push(row);
  }
  return out;
}
