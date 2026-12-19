import { Inject, Injectable } from '@nestjs/common';
import {
  FISCAL_DISTRIBUTION_EVENT_LABELS,
  type FiscalDistributionEnvironment,
  type FiscalDistributionNote,
  type FiscalDistributionNoteDetail,
  type FiscalDistributionNoteListQueryParsed,
  type FiscalDistributionNotePage,
  type FiscalDistributionNoteStatus,
  type FiscalDistributionRole,
  type FiscalDistributionSummary,
  type FiscalDistributionSummaryQuery,
  type FiscalDistributionSync,
  type FiscalDistributionSyncList,
  type FiscalDistributionSyncStatus,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { FiscalDocumentCipher } from '../../core/crypto/fiscal-document.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import {
  DISTRIBUTION_STALE_MINUTES,
  distributionEnvironment,
  FiscalDistributionSyncService,
} from './fiscal-distribution-sync.service.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { issueServiceNotePayable, notePayableView, serviceNotePayables } from '../finance/note-payables.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { brasiliaDay, serviceDescriptionOf, serviceNotePayable } from './national/adn-distribution.js';

/** Intervalo mínimo entre duas buscas pedidas na hora no mesmo CNPJ: o clique repetido não vira chamada repetida. */
const MANUAL_INTERVAL_MS = 60_000;
/** As datas da nota são as de Brasília, como no leiaute nacional. */
const dayStart = (day: string): Date => new Date(`${day}T00:00:00-03:00`);
const nextDayStart = (day: string): Date => new Date(dayStart(day).getTime() + 24 * 60 * 60 * 1000);

const NOTE_SELECT = {
  id: true,
  legalEntityId: true,
  role: true,
  status: true,
  number: true,
  accessKey: true,
  occurredAt: true,
  competence: true,
  counterpartyKind: true,
  counterpartyName: true,
  counterpartyDocument: true,
  serviceCode: true,
  amount: true,
  issAmount: true,
  issWithheld: true,
  netAmount: true,
} as const satisfies Prisma.FiscalDistributionDocumentSelect;
type NoteRow = Prisma.FiscalDistributionDocumentGetPayload<{ select: typeof NOTE_SELECT }>;
type SyncRow = Prisma.FiscalDistributionSyncGetPayload<object>;

/** A orientação de cada falha: texto nosso, porque o do ADN pode trazer CNPJ ou CPF. */
const PROBLEMS: Readonly<Record<string, string>> = {
  certificate_missing: 'Esta empresa está sem certificado A1 ativo. Envie o certificado na configuração fiscal.',
  certificate_expired: 'O certificado A1 desta empresa venceu. Envie o novo na configuração fiscal.',
  E2210: 'O Ambiente Nacional não aceitou o certificado A1. Confira se ele é o da empresa e está válido.',
  E2211: 'O Ambiente Nacional informou que o certificado A1 foi revogado. Envie um novo.',
  E2212: 'O Ambiente Nacional não reconheceu a cadeia do certificado A1. Confira com a certificadora.',
  E2213: 'O Ambiente Nacional informou que o certificado A1 venceu. Envie o novo.',
  E2214: 'O Ambiente Nacional não conseguiu conferir a situação do certificado A1. Tente mais tarde.',
  E2243: 'O certificado A1 é de outra empresa. Envie o certificado deste CNPJ ou da matriz dele.',
  E2245: 'O certificado A1 é de outra empresa, sem procuração para este CNPJ.',
  ambiente_divergente: 'O endereço configurado é de outro ambiente. Avise o suporte do sistema.',
  http_401: 'O Ambiente Nacional recusou o certificado A1. Confira se ele é o da empresa e está válido.',
  http_403: 'O Ambiente Nacional recusou o certificado A1. Confira se ele é o da empresa e está válido.',
  http_429: 'O Ambiente Nacional pediu para esperar. A busca continua sozinha.',
  sem_conexao: 'Não foi possível falar com o Ambiente Nacional. A busca tenta de novo sozinha.',
  lote_invalido: 'O Ambiente Nacional devolveu uma resposta que o sistema não reconhece. Avise o suporte do sistema.',
  lote_sem_avanco: 'O Ambiente Nacional devolveu uma resposta que o sistema não reconhece. Avise o suporte do sistema.',
};
const problemOf = (code: string | null) =>
  code === null
    ? null
    : {
        code,
        message: PROBLEMS[code] ?? 'O Ambiente Nacional não respondeu como esperado. A busca tenta de novo sozinha.',
      };

/** A soma de nenhuma linha vem nula do banco: vale zero. */
const money = (value: Prisma.Decimal | null | undefined): string => value?.toFixed(2) ?? '0.00';

function statusOf(row: SyncRow | null, now: Date): FiscalDistributionSyncStatus {
  if (!row?.enabled) return 'off';
  const fresh = row.runningSince && row.runningSince.getTime() > now.getTime() - DISTRIBUTION_STALE_MINUTES * 60_000;
  if (fresh) return 'running';
  const due = row.nextRunAt.getTime() <= now.getTime();
  if (!row.lastRunAt) return 'waiting';
  // Na hora de buscar (pedida agora ou com mais lotes a trazer): começa em até um minuto.
  if (due) return 'running';
  if (row.blocked) return 'blocked';
  if (row.failures > 0) return 'retrying';
  return 'up_to_date';
}

/** As notas buscadas no Ambiente Nacional (ADR-0050): a busca de cada CNPJ, a lista, o resumo e o XML. */
@Injectable()
export class FiscalDistributionService {
  private readonly environment: FiscalDistributionEnvironment;

  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
    private readonly cipher: FiscalDocumentCipher,
    private readonly sync: FiscalDistributionSyncService,
    @Inject(APP_ENV) env: Pick<Env, 'DATA_ENVIRONMENT'>,
  ) {
    this.environment = distributionEnvironment(env);
  }

  // ================================================================ a busca de cada CNPJ

  async list(): Promise<FiscalDistributionSyncList> {
    return this.db.run(async (tx) => ({ items: await this.views(tx) }));
  }

  async update(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    input: { enabled: boolean; version: number },
  ): Promise<FiscalDistributionSync> {
    const { environment } = this;
    const tenantId = auth.session.tenantId;
    const view = await this.db.run(async (tx) => {
      await this.entity(tx, legalEntityId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fiscal_distribution:${legalEntityId}`}))`;
      const key = { tenantId_legalEntityId_environment: { tenantId, legalEntityId, environment } };
      const current = await tx.fiscalDistributionSync.findUnique({ where: key });
      if ((current?.version ?? 0) !== input.version) throw new ProblemException('resource.version_conflict');
      const now = this.clock.now();
      if (input.enabled) {
        const certificate = await tx.fiscalCertificate.findFirst({
          where: { legalEntityId, status: 'active', notAfter: { gt: now } },
          select: { id: true },
        });
        if (!certificate) throw new ProblemException('fiscal.distribution_certificate_required');
      }
      if ((current?.enabled ?? false) !== input.enabled) {
        const stamp = { enabled: input.enabled, updatedAt: now, updatedBy: auth.user.id };
        // Ligar começa a busca já, do ponto em que parou; o que já foi recebido fica.
        const start = { nextRunAt: now, failures: 0, blocked: false, problemCode: null };
        await (current
          ? tx.fiscalDistributionSync.update({
              where: key,
              data: { ...stamp, ...(input.enabled ? start : {}), version: { increment: 1 } },
            })
          : tx.fiscalDistributionSync.create({
              data: {
                tenantId,
                legalEntityId,
                environment,
                ...stamp,
                ...start,
                // ADR-0054 §13: só a nota emitida daqui em diante vira conta a pagar sozinha.
                payablesFrom: new Date(`${brasiliaDay(now)}T00:00:00Z`),
              },
            }));
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'fiscal.distribution_updated',
            entityType: 'fiscal_distribution',
            entityId: legalEntityId,
            changes: { enabled: input.enabled, environment },
          },
          tx,
        );
      }
      return (await this.views(tx, legalEntityId))[0]!;
    });
    if (view.enabled) this.sync.wake();
    return view;
  }

  /** "Buscar agora": marca a busca para já. Um clique logo depois de outro espera completar um minuto. */
  async request(auth: RequestAuth, client: ClientInfo, legalEntityId: string): Promise<FiscalDistributionSync> {
    const { environment } = this;
    const view = await this.db.run(async (tx) => {
      await this.entity(tx, legalEntityId);
      const [row] = await tx.$queryRaw<{ enabled: boolean; lastRunAt: Date | null; nextRunAt: Date }[]>`
        SELECT enabled, last_run_at AS "lastRunAt", next_run_at AS "nextRunAt" FROM fiscal_distribution_syncs
         WHERE legal_entity_id = ${legalEntityId}::uuid AND environment = ${environment} FOR UPDATE`;
      if (!row?.enabled) throw new ProblemException('fiscal.distribution_disabled');
      const now = this.clock.now();
      const earliest = new Date(
        Math.max(now.getTime(), row.lastRunAt ? row.lastRunAt.getTime() + MANUAL_INTERVAL_MS : 0),
      );
      if (row.nextRunAt > earliest) {
        await tx.fiscalDistributionSync.update({
          where: {
            tenantId_legalEntityId_environment: { tenantId: auth.session.tenantId, legalEntityId, environment },
          },
          data: { nextRunAt: earliest, updatedAt: now },
        });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'fiscal.distribution_requested',
            entityType: 'fiscal_distribution',
            entityId: legalEntityId,
            changes: { environment },
          },
          tx,
        );
      }
      return (await this.views(tx, legalEntityId))[0]!;
    });
    this.sync.wake();
    return view;
  }

  private async entity(tx: TenantTransactionClient, legalEntityId: string): Promise<void> {
    const entity = await tx.legalEntity.findUnique({ where: { id: legalEntityId }, select: { id: true } });
    if (!entity) throw new ProblemException('resource.not_found');
  }

  private async views(tx: TenantTransactionClient, legalEntityId?: string): Promise<FiscalDistributionSync[]> {
    const { environment } = this;
    const only = legalEntityId ? { legalEntityId } : {};
    const [entities, units, syncs, certificates, counts] = await Promise.all([
      tx.legalEntity.findMany({
        where: legalEntityId ? { id: legalEntityId } : {},
        orderBy: [{ corporateName: 'asc' }, { cnpj: 'asc' }],
        select: { id: true, cnpj: true, corporateName: true, tradeName: true },
      }),
      tx.unit.findMany({ where: only, orderBy: { name: 'asc' }, select: { legalEntityId: true, name: true } }),
      tx.fiscalDistributionSync.findMany({ where: { environment, ...only } }),
      tx.fiscalCertificate.findMany({
        where: { status: 'active', ...only },
        select: { legalEntityId: true, notAfter: true },
      }),
      tx.fiscalDistributionDocument.groupBy({
        by: ['legalEntityId', 'kind', 'role'],
        where: { environment, kind: { in: ['note', 'unreadable'] }, ...only },
        _count: { _all: true },
      }),
    ]);
    const now = this.clock.now();
    return entities.map((entity) => {
      const row = syncs.find((s) => s.legalEntityId === entity.id) ?? null;
      const count = (match: (c: (typeof counts)[number]) => boolean) =>
        counts.filter((c) => c.legalEntityId === entity.id && match(c)).reduce((sum, c) => sum + c._count._all, 0);
      return {
        legalEntity: {
          ...entity,
          units: units.filter((u) => u.legalEntityId === entity.id).map((u) => u.name),
        },
        environment,
        enabled: row?.enabled ?? false,
        status: statusOf(row, now),
        certificateExpiresAt: certificates.find((c) => c.legalEntityId === entity.id)?.notAfter.toISOString() ?? null,
        lastRunAt: row?.lastRunAt?.toISOString() ?? null,
        upToDateAt: row?.upToDateAt?.toISOString() ?? null,
        nextRunAt: row?.enabled ? row.nextRunAt.toISOString() : null,
        problem: row?.enabled ? problemOf(row.problemCode) : null,
        counts: {
          issued: count((c) => c.role === 'issued'),
          received: count((c) => c.role === 'received'),
          other: count((c) => c.role === 'intermediary' || c.role === 'other'),
          unreadable: count((c) => c.kind === 'unreadable'),
        },
        payablesFrom: row?.payablesFrom.toISOString().slice(0, 10) ?? null,
        version: row?.version ?? 0,
      };
    });
  }

  // ================================================================ as notas

  async notes(auth: RequestAuth, query: FiscalDistributionNoteListQueryParsed): Promise<FiscalDistributionNotePage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('fiscal_distribution_notes', owner, query.cursor) : null;
    const afterAt = after ? new Date(after.name) : null;
    if (afterAt && Number.isNaN(afterAt.getTime())) throw invalidCursor();
    return this.db.run(async (tx) => {
      await this.entity(tx, query.legalEntityId);
      const rows = await tx.fiscalDistributionDocument.findMany({
        where: {
          AND: [
            {
              legalEntityId: query.legalEntityId,
              environment: this.environment,
              kind: 'note',
              occurredAt: this.period(query),
              ...(query.role ? { role: query.role } : {}),
              ...(query.status ? { status: query.status } : {}),
              ...(query.number ? { number: query.number.replace(/^0+(?=\d)/, '') } : {}),
            },
            query.withoutPayable === 'true'
              ? { role: 'received', status: 'active', payables: { none: { status: { not: 'cancelled' } } } }
              : {},
            after && afterAt
              ? { OR: [{ occurredAt: { lt: afterAt } }, { occurredAt: afterAt, id: { lt: after.id } }] }
              : {},
          ],
        },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        select: NOTE_SELECT,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('fiscal_distribution_notes', owner, {
          name: last.occurredAt.toISOString(),
          id: last.id,
        }),
      );
      return { items: await this.noteViews(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  async summary(query: FiscalDistributionSummaryQuery): Promise<FiscalDistributionSummary> {
    return this.db.run(async (tx) => {
      await this.entity(tx, query.legalEntityId);
      const groups = await tx.fiscalDistributionDocument.groupBy({
        by: ['role', 'status'],
        where: {
          legalEntityId: query.legalEntityId,
          environment: this.environment,
          kind: 'note',
          role: { in: ['issued', 'received'] },
          occurredAt: this.period(query),
        },
        _count: { _all: true },
        _sum: { amount: true, issAmount: true },
      });
      const side = (role: 'issued' | 'received') => {
        const active = groups.find((g) => g.role === role && g.status === 'active');
        return {
          count: active?._count._all ?? 0,
          amount: money(active?._sum.amount),
          issAmount: money(active?._sum.issAmount),
          cancelled: groups
            .filter((g) => g.role === role && g.status !== 'active')
            .reduce((sum, g) => sum + g._count._all, 0),
        };
      };
      return { issued: side('issued'), received: side('received') };
    });
  }

  async note(auth: RequestAuth, id: string): Promise<FiscalDistributionNoteDetail> {
    return this.db.run((tx) => this.detail(tx, auth, id));
  }

  /** A conta a pagar da nota recebida, "a conferir", pedida por uma pessoa (ADR-0054 §13). */
  async createPayable(auth: RequestAuth, client: ClientInfo, id: string): Promise<FiscalDistributionNoteDetail> {
    // A resposta é a nota: quem só lança no financeiro não a vê por aqui.
    if (!networkPermissions(auth.grants).includes('fiscal.read')) throw new ProblemException('access.forbidden');
    return this.db.run(async (tx) => {
      // A situação não muda enquanto a conta nasce: a busca que traz o cancelamento espera.
      await tx.$queryRaw`SELECT id FROM fiscal_distribution_documents WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await this.find(tx, id);
      if (row.role !== 'received') {
        throw new ProblemException('fiscal.note_not_payable', { detail: 'A nota não foi emitida para esta empresa.' });
      }
      if (row.status !== 'active') {
        throw new ProblemException('fiscal.note_not_payable', { detail: 'A nota foi cancelada ou substituída.' });
      }
      const outcome = await issueServiceNotePayable(
        tx,
        this.audit,
        {
          id: row.id,
          tenantId: row.tenantId,
          legalEntityId: row.legalEntityId,
          number: row.number!,
          accessKey: row.accessKey!,
          issuedOn: brasiliaDay(row.occurredAt),
          issuer: {
            cnpj: row.counterpartyKind === 'company' ? row.counterpartyDocument : null,
            name: row.counterpartyName,
          },
          payable: serviceNotePayable(this.open(row), {
            competence: row.competence!.toISOString().slice(0, 10),
            amount: money(row.amount),
            netAmount: row.netAmount ? money(row.netAmount) : null,
          }),
        },
        { userId: auth.user.id, actor: actorOf(auth, client) },
      );
      if (outcome === 'exists') throw new ProblemException('fiscal.note_payable_exists');
      if (outcome === 'not_payable') {
        throw new ProblemException('fiscal.note_not_payable', {
          detail: 'A nota está sem valor a pagar, ou a empresa está sem unidade ativa.',
        });
      }
      return this.detail(tx, auth, id);
    });
  }

  private async detail(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
  ): Promise<FiscalDistributionNoteDetail> {
    const row = await this.find(tx, id);
    const [view] = await this.noteViews(tx, [row]);
    const events = await tx.fiscalDistributionDocument.findMany({
      where: {
        legalEntityId: row.legalEntityId,
        environment: this.environment,
        kind: 'event',
        accessKey: row.accessKey,
      },
      orderBy: [{ occurredAt: 'asc' }, { nsu: 'asc' }],
      select: { eventCode: true, occurredAt: true },
    });
    // LGPD: a descrição da nota de uma pessoa pode dizer a vacina; ela só sai no XML, com auditoria.
    const hidden = row.counterpartyKind === 'person';
    return {
      ...view!,
      serviceDescription: hidden ? null : serviceDescriptionOf(this.open(row)),
      serviceDescriptionHidden: hidden,
      events: events.map((e) => ({
        code: e.eventCode,
        label: (e.eventCode && FISCAL_DISTRIBUTION_EVENT_LABELS[e.eventCode]) || 'Outro evento',
        at: e.occurredAt.toISOString(),
      })),
      receivedAt: row.receivedAt.toISOString(),
      payables: await this.payables(tx, auth, row),
    };
  }

  /** As contas da nota, para quem tem `finance.read` em alguma unidade do CNPJ; nulo para os outros. */
  private async payables(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    note: { id: string; legalEntityId: string },
  ): Promise<FiscalDistributionNoteDetail['payables']> {
    const readable = auth.units.filter(
      (u) => u.legalEntityId === note.legalEntityId && hasAt(auth.grants, u.id, 'finance.read'),
    );
    if (readable.length === 0) return null;
    return (await serviceNotePayables(tx, note.id)).map(notePayableView);
  }

  /** O XML da nota, como o Ambiente Nacional o entregou; auditado sem o conteúdo. */
  async xml(auth: RequestAuth, client: ClientInfo, id: string): Promise<{ fileName: string; xml: string }> {
    return this.db.run(async (tx) => {
      const row = await this.find(tx, id);
      const xml = this.open(row);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.distribution_xml_downloaded',
          entityType: 'fiscal_distribution_document',
          entityId: row.id,
          entityLabel: row.number,
          changes: { role: row.role, number: row.number },
        },
        tx,
      );
      return { fileName: `NFSe-${row.number ?? 'sem-numero'}.xml`, xml };
    });
  }

  private async find(tx: TenantTransactionClient, id: string) {
    const row = await tx.fiscalDistributionDocument.findFirst({
      where: { id, kind: 'note', environment: this.environment },
      select: { ...NOTE_SELECT, tenantId: true, xmlSealed: true, receivedAt: true },
    });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  private open(row: { tenantId: string; legalEntityId: string; id: string; xmlSealed: Uint8Array }): string {
    return this.cipher.openDistribution(
      { tenantId: row.tenantId, legalEntityId: row.legalEntityId, documentId: row.id },
      row.xmlSealed,
    );
  }

  private period(query: { from?: string | undefined; to?: string | undefined }): Prisma.DateTimeFilter {
    return {
      ...(query.from ? { gte: dayStart(query.from) } : {}),
      ...(query.to ? { lt: nextDayStart(query.to) } : {}),
    };
  }

  private async noteViews(tx: TenantTransactionClient, rows: readonly NoteRow[]): Promise<FiscalDistributionNote[]> {
    if (rows.length === 0) return [];
    // A nota emitida pelo CRM, pela chave de acesso, no mesmo CNPJ e ambiente.
    const own = await tx.fiscalDocument.findMany({
      where: {
        environment: this.environment,
        legalEntityId: { in: [...new Set(rows.map((r) => r.legalEntityId))] },
        accessKey: { in: rows.map((r) => r.accessKey!) },
      },
      select: { id: true, accessKey: true },
    });
    const ownByKey = new Map(own.map((d) => [d.accessKey, d.id]));
    // As colunas abaixo nunca são nulas numa nota (a restrição da tabela garante).
    return rows.map((r) => ({
      id: r.id,
      legalEntityId: r.legalEntityId,
      role: r.role as FiscalDistributionRole,
      status: r.status as FiscalDistributionNoteStatus,
      number: r.number!,
      accessKey: r.accessKey!,
      issuedAt: r.occurredAt.toISOString(),
      competence: r.competence!.toISOString().slice(0, 10),
      counterparty: {
        kind: r.counterpartyKind as FiscalDistributionNote['counterparty']['kind'],
        name: r.counterpartyName,
        document: r.counterpartyDocument,
      },
      serviceCode: r.serviceCode,
      amount: money(r.amount),
      issAmount: r.issAmount ? money(r.issAmount) : null,
      issWithheld: r.issWithheld!,
      netAmount: r.netAmount ? money(r.netAmount) : null,
      fiscalDocumentId: ownByKey.get(r.accessKey) ?? null,
    }));
  }
}
