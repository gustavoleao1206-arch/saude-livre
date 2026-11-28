import { Inject, Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  type CnpjLookupSource,
  type CreateLegalEntityRequestSchema,
  type LegalEntity,
  type LegalEntityListQueryParsed,
  type LegalEntityPage,
  normalizeCnpj,
  type UpdateLegalEntityRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { escapeLike, ilike } from '../../core/db/search.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import {
  CNPJ_LOOKUP_PROVIDER,
  type CnpjCard,
  type CnpjLookupProvider,
  CnpjLookupUnavailableError,
  CnpjNotFoundError,
} from './cnpj-lookup.provider.js';
import { ClockService } from '../../core/clock/clock.service.js';

const SELECT = {
  id: true,
  cnpj: true,
  corporateName: true,
  tradeName: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { units: true } },
  receitaStreet: true,
  receitaNumber: true,
  receitaComplement: true,
  receitaDistrict: true,
  receitaPostalCode: true,
  receitaCity: true,
  receitaUf: true,
  receitaMainCnaeCode: true,
  receitaMainCnaeDescription: true,
  receitaSecondaryCnaes: true,
  receitaStatus: true,
  receitaStatusDate: true,
  receitaOpenedOn: true,
  receitaLegalNature: true,
  receitaSize: true,
  receitaCorporateName: true,
  receitaTradeName: true,
  receitaCheckedAt: true,
  receitaSource: true,
} as const satisfies Prisma.LegalEntitySelect;

type Row = Prisma.LegalEntityGetPayload<{ select: typeof SELECT }>;
export type CreateLegalEntityInput = z.output<typeof CreateLegalEntityRequestSchema>;
export type UpdateLegalEntityInput = z.output<typeof UpdateLegalEntityRequestSchema>;

const isoDay = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);

/** O cartão CNPJ da última consulta (ADR-0022), ou nulo antes da primeira. */
const toReceita = (row: Row): LegalEntity['receita'] =>
  row.receitaCheckedAt && row.receitaSource
    ? {
        address: {
          postalCode: row.receitaPostalCode,
          street: row.receitaStreet,
          number: row.receitaNumber,
          complement: row.receitaComplement,
          district: row.receitaDistrict,
          city: row.receitaCity,
          uf: (row.receitaUf as NonNullable<LegalEntity['receita']>['address']['uf']) ?? null,
        },
        mainCnae: row.receitaMainCnaeCode
          ? { code: row.receitaMainCnaeCode, description: row.receitaMainCnaeDescription ?? '' }
          : null,
        secondaryCnaes: (row.receitaSecondaryCnaes as { code: string; description: string }[] | null) ?? [],
        status: row.receitaStatus,
        statusDate: isoDay(row.receitaStatusDate),
        openedOn: isoDay(row.receitaOpenedOn),
        legalNature: row.receitaLegalNature,
        size: row.receitaSize,
        corporateName: row.receitaCorporateName,
        tradeName: row.receitaTradeName,
        checkedAt: row.receitaCheckedAt.toISOString(),
        source: row.receitaSource as CnpjLookupSource,
      }
    : null;

/** As colunas do cartão a partir da resposta do provedor. */
const receitaColumns = (card: CnpjCard, source: CnpjLookupSource, at: Date) => ({
  receitaStreet: card.street,
  receitaNumber: card.number,
  receitaComplement: card.complement,
  receitaDistrict: card.district,
  receitaPostalCode: card.postalCode,
  receitaCity: card.city,
  receitaUf: card.uf,
  receitaMainCnaeCode: card.mainCnae?.code ?? null,
  receitaMainCnaeDescription: card.mainCnae?.description ?? null,
  receitaSecondaryCnaes: card.secondaryCnaes.map((c) => ({ code: c.code, description: c.description })),
  receitaStatus: card.status,
  receitaStatusDate: card.statusDate ? new Date(`${card.statusDate}T00:00:00Z`) : null,
  receitaOpenedOn: card.openedOn ? new Date(`${card.openedOn}T00:00:00Z`) : null,
  receitaLegalNature: card.legalNature,
  receitaSize: card.size,
  receitaCorporateName: card.corporateName,
  receitaTradeName: card.tradeName,
  receitaCheckedAt: at,
  receitaSource: source,
});

const toLegalEntity = (row: Row): LegalEntity => ({
  id: row.id,
  cnpj: row.cnpj,
  corporateName: row.corporateName,
  tradeName: row.tradeName,
  status: row.status as ActiveStatus,
  unitCount: row._count.units,
  receita: toReceita(row),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** Busca por CNPJ: só quando o texto, sem máscara, é um trecho possível de CNPJ. */
const CNPJ_FRAGMENT = /^[0-9A-Z]{2,14}$/;

/**
 * Pessoas jurídicas (CNPJs), M01 4.3 — `admin.units.manage` de rede (guard no controller).
 * Desativação lógica, sem exclusão; o CNPJ não muda depois de criado.
 */
@Injectable()
export class LegalEntitiesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    @Inject(CNPJ_LOOKUP_PROVIDER) private readonly cnpjLookup: CnpjLookupProvider,
  ) {}

  /**
   * `POST /legal-entities/:id/receita-refresh` (ADR-0022): consulta o cartão CNPJ na Receita FORA da transação e grava
   * os campos do cartão numa transação, com a trava da linha. A razão social e o nome fantasia do cadastro não mudam.
   */
  async refreshFromReceita(auth: RequestAuth, client: ClientInfo, id: string): Promise<LegalEntity> {
    const current = await this.get(id);
    const source = this.cnpjLookup.source;
    if (!source) throw new ProblemException('legal_entity.receita_unavailable');
    let card: CnpjCard;
    try {
      card = await this.cnpjLookup.lookup(current.cnpj);
    } catch (error) {
      if (error instanceof CnpjNotFoundError) throw new ProblemException('legal_entity.receita_not_found');
      if (error instanceof CnpjLookupUnavailableError) throw new ProblemException('legal_entity.receita_unavailable');
      throw error;
    }
    return this.db.run(async (tx) => {
      const before = await this.lock(tx, id);
      const data = receitaColumns(card, source, this.clock.now());
      const comparable = (value: unknown) =>
        value instanceof Date ? value.toISOString() : JSON.stringify(value ?? null);
      const changed = (Object.keys(data) as (keyof typeof data)[]).filter(
        (key) => key !== 'receitaCheckedAt' && comparable(data[key]) !== comparable(before[key]),
      );
      const row = await tx.legalEntity.update({ where: { id }, data, select: SELECT });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'legal_entity.receita_refreshed',
          entityType: 'legal_entity',
          entityId: id,
          entityLabel: row.corporateName,
          changes: { source, receitaStatus: card.status, changed },
        },
        tx,
      );
      return toLegalEntity(row);
    });
  }

  async list(auth: RequestAuth, query: LegalEntityListQueryParsed): Promise<LegalEntityPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('legal_entities', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.LegalEntityWhereInput[] = [];
      if (query.status) filters.push({ status: query.status });
      if (query.q) {
        const cnpj = normalizeCnpj(query.q);
        filters.push({
          OR: [
            { corporateName: ilike(query.q) },
            { tradeName: ilike(query.q) },
            ...(CNPJ_FRAGMENT.test(cnpj) ? [{ cnpj: { contains: escapeLike(cnpj) } }] : []),
          ],
        });
      }
      if (after) {
        filters.push({
          OR: [{ corporateName: { gt: after.name } }, { corporateName: after.name, id: { gt: after.id } }],
        });
      }
      const rows = await tx.legalEntity.findMany({
        where: { AND: filters },
        select: SELECT,
        orderBy: [{ corporateName: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('legal_entities', owner, { name: last.corporateName, id: last.id }),
      );
      return { items: page.items.map(toLegalEntity), nextCursor: page.nextCursor };
    });
  }

  async get(id: string): Promise<LegalEntity> {
    const row = await this.db.run((tx) => tx.legalEntity.findUnique({ where: { id }, select: SELECT }));
    if (!row) throw new ProblemException('resource.not_found');
    return toLegalEntity(row);
  }

  async create(auth: RequestAuth, client: ClientInfo, input: CreateLegalEntityInput): Promise<LegalEntity> {
    const data = { cnpj: input.cnpj, corporateName: input.corporateName, tradeName: input.tradeName };
    return this.db.run(async (tx) => {
      let row: Row;
      try {
        row = await tx.legalEntity.create({ data: { tenantId: auth.session.tenantId, ...data }, select: SELECT });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('organization.cnpj_duplicate');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'legal_entity.created',
          entityType: 'legal_entity',
          entityId: row.id,
          entityLabel: row.corporateName,
          changes: data,
        },
        tx,
      );
      return toLegalEntity(row);
    });
  }

  async update(auth: RequestAuth, client: ClientInfo, id: string, input: UpdateLegalEntityInput): Promise<LegalEntity> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      const diff = diffFields(
        { corporateName: current.corporateName, tradeName: current.tradeName },
        { corporateName: input.corporateName, tradeName: input.tradeName },
      );
      if (!diff) return toLegalEntity(current);
      const row = await tx.legalEntity.update({ where: { id }, data: diff.after, select: SELECT });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'legal_entity.updated',
          entityType: 'legal_entity',
          entityId: id,
          entityLabel: row.corporateName,
          changes: diff,
        },
        tx,
      );
      return toLegalEntity(row);
    });
  }

  /** Desativa/reativa (idempotente: já na situação pedida, nada é gravado). */
  async setStatus(auth: RequestAuth, client: ClientInfo, id: string, status: ActiveStatus): Promise<LegalEntity> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      if (current.status === status) return toLegalEntity(current);
      const row = await tx.legalEntity.update({ where: { id }, data: { status }, select: SELECT });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'active' ? 'legal_entity.reactivated' : 'legal_entity.deactivated',
          entityType: 'legal_entity',
          entityId: id,
          entityLabel: row.corporateName,
        },
        tx,
      );
      return toLegalEntity(row);
    });
  }

  /**
   * Lock de linha (edições simultâneas) + leitura; outro tenant ou inexistente → 404.
   * `FOR NO KEY UPDATE`: serializa as edições sem bloquear as checagens de FK de outras
   * transações (ex.: unidade criada neste CNPJ), que pedem `FOR KEY SHARE`.
   */
  private async lock(tx: TenantTransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT id FROM legal_entities WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.legalEntity.findUnique({ where: { id }, select: SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }
}
