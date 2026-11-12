import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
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

const SELECT = {
  id: true,
  cnpj: true,
  corporateName: true,
  tradeName: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { units: true } },
} as const satisfies Prisma.LegalEntitySelect;

type Row = Prisma.LegalEntityGetPayload<{ select: typeof SELECT }>;
export type CreateLegalEntityInput = z.output<typeof CreateLegalEntityRequestSchema>;
export type UpdateLegalEntityInput = z.output<typeof UpdateLegalEntityRequestSchema>;

const toLegalEntity = (row: Row): LegalEntity => ({
  id: row.id,
  cnpj: row.cnpj,
  corporateName: row.corporateName,
  tradeName: row.tradeName,
  status: row.status as ActiveStatus,
  unitCount: row._count.units,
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
  ) {}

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
