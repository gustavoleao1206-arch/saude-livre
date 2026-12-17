import { Injectable } from '@nestjs/common';
import type {
  ActiveStatus,
  BrTimezone,
  CreateUnitRequestSchema,
  Uf,
  Unit,
  UnitListQueryParsed,
  UnitPage,
  UpdateUnitRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { ilike } from '../../core/db/search.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { assertUnitCapacity } from '../../core/limits/tenant-limits.js';

const SELECT = {
  id: true,
  legalEntityId: true,
  name: true,
  code: true,
  city: true,
  uf: true,
  timezone: true,
  cnes: true,
  rndsOffline: true,
  street: true,
  number: true,
  complement: true,
  district: true,
  postalCode: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  legalEntity: { select: { corporateName: true, tradeName: true } },
} as const satisfies Prisma.UnitSelect;

type Row = Prisma.UnitGetPayload<{ select: typeof SELECT }>;
export type CreateUnitInput = z.output<typeof CreateUnitRequestSchema>;
export type UpdateUnitInput = z.output<typeof UpdateUnitRequestSchema>;

const toUnit = (row: Row): Unit => ({
  id: row.id,
  legalEntityId: row.legalEntityId,
  // Mesmo rótulo do SessionContext: nome fantasia, ou a razão social.
  legalEntityName: row.legalEntity.tradeName ?? row.legalEntity.corporateName,
  name: row.name,
  code: row.code,
  city: row.city,
  uf: row.uf as Uf,
  timezone: row.timezone as BrTimezone,
  cnes: row.cnes,
  rndsOffline: row.rndsOffline,
  address: {
    postalCode: row.postalCode,
    street: row.street,
    number: row.number,
    complement: row.complement,
    district: row.district,
  },
  status: row.status as ActiveStatus,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** Campos da unidade na auditoria (`code` sozinho é tratado como código de verificação). */
const auditFields = (
  u: Pick<
    Row,
    | 'name'
    | 'code'
    | 'city'
    | 'uf'
    | 'timezone'
    | 'cnes'
    | 'rndsOffline'
    | 'street'
    | 'number'
    | 'complement'
    | 'district'
    | 'postalCode'
  >,
) => ({
  name: u.name,
  unitCode: u.code,
  city: u.city,
  uf: u.uf,
  timezone: u.timezone,
  cnes: u.cnes,
  rndsOffline: u.rndsOffline,
  // (ADR-0022) O endereço da unidade (dado da empresa, não de pessoa).
  street: u.street,
  number: u.number,
  complement: u.complement,
  district: u.district,
  postalCode: u.postalCode,
});

/**
 * Unidades, M01 4.3 — `admin.units.manage` de rede (guard no controller). A unidade pertence a
 * um CNPJ do mesmo tenant (FK composta) que não muda depois de criada; desativação lógica.
 */
@Injectable()
export class UnitsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
  ) {}

  async list(auth: RequestAuth, query: UnitListQueryParsed): Promise<UnitPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('units', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.UnitWhereInput[] = [];
      if (query.status) filters.push({ status: query.status });
      if (query.legalEntityId) filters.push({ legalEntityId: query.legalEntityId });
      if (query.q) filters.push({ OR: [{ name: ilike(query.q) }, { code: ilike(query.q) }, { city: ilike(query.q) }] });
      if (after) filters.push({ OR: [{ name: { gt: after.name } }, { name: after.name, id: { gt: after.id } }] });
      const rows = await tx.unit.findMany({
        where: { AND: filters },
        select: SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('units', owner, { name: last.name, id: last.id }),
      );
      return { items: page.items.map(toUnit), nextCursor: page.nextCursor };
    });
  }

  async get(id: string): Promise<Unit> {
    const row = await this.db.run((tx) => tx.unit.findUnique({ where: { id }, select: SELECT }));
    if (!row) throw new ProblemException('resource.not_found');
    return toUnit(row);
  }

  async create(auth: RequestAuth, client: ClientInfo, input: CreateUnitInput): Promise<Unit> {
    return this.db.run(async (tx) => {
      const legalEntity = await this.lockLegalEntity(tx, input.legalEntityId);
      if (!legalEntity) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'legalEntityId', message: 'Selecione um CNPJ cadastrado' }],
        });
      }
      if (legalEntity.status !== 'active') throw new ProblemException('organization.legal_entity_inactive');
      // M15e (ADR-0031): o limite de unidades ativas da rede, com a linha da rede travada.
      await assertUnitCapacity(tx, auth.session.tenantId);
      let row: Row;
      try {
        row = await tx.unit.create({ data: { tenantId: auth.session.tenantId, ...input }, select: SELECT });
      } catch (error) {
        throw uniqueProblemOf(error);
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'unit.created',
          // O evento pertence à própria unidade.
          unitId: row.id,
          unitName: row.name,
          entityType: 'unit',
          entityId: row.id,
          entityLabel: row.code,
          changes: { legalEntityId: row.legalEntityId, ...auditFields(row) },
        },
        tx,
      );
      return toUnit(row);
    });
  }

  async update(auth: RequestAuth, client: ClientInfo, id: string, input: UpdateUnitInput): Promise<Unit> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      const legalEntity = await this.lockLegalEntity(tx, current.legalEntityId);
      if (legalEntity?.status !== 'active') throw new ProblemException('organization.legal_entity_inactive');
      const diff = diffFields(
        {
          name: current.name,
          code: current.code,
          city: current.city,
          uf: current.uf,
          timezone: current.timezone,
          cnes: current.cnes,
          rndsOffline: current.rndsOffline,
          street: current.street,
          number: current.number,
          complement: current.complement,
          district: current.district,
          postalCode: current.postalCode,
        },
        input,
      );
      if (!diff) return toUnit(current);
      let row: Row;
      try {
        row = await tx.unit.update({ where: { id }, data: diff.after, select: SELECT });
      } catch (error) {
        throw uniqueProblemOf(error);
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'unit.updated',
          unitId: row.id,
          unitName: row.name,
          entityType: 'unit',
          entityId: row.id,
          entityLabel: row.code,
          changes: { before: renameCode(diff.before), after: renameCode(diff.after) },
        },
        tx,
      );
      return toUnit(row);
    });
  }

  /**
   * Desativa/reativa (idempotente). Reativar exige o CNPJ ativo. A última unidade ativa da rede
   * não é desativada: sem nenhuma, ninguém teria contexto de trabalho (nem para reativá-la).
   */
  async setStatus(auth: RequestAuth, client: ClientInfo, id: string, status: ActiveStatus): Promise<Unit> {
    return this.db.run(async (tx) => {
      // Trava do tenant: duas desativações simultâneas não deixam a rede sem unidade ativa.
      // `NO KEY UPDATE`: não bloqueia as FKs (tenant_id) das demais gravações do tenant.
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${auth.session.tenantId}::uuid FOR NO KEY UPDATE`;
      const current = await this.lock(tx, id);
      if (current.status === status) return toUnit(current);
      if (status === 'active') {
        const legalEntity = await this.lockLegalEntity(tx, current.legalEntityId);
        if (legalEntity?.status !== 'active') throw new ProblemException('organization.legal_entity_inactive');
        await assertUnitCapacity(tx, auth.session.tenantId);
      } else if ((await tx.unit.count({ where: { status: 'active', id: { not: id } } })) === 0) {
        throw new ProblemException('validation_failed', {
          detail: 'A rede precisa de ao menos uma unidade ativa. Cadastre ou reative outra antes de desativar esta.',
        });
      }
      let row: Row;
      try {
        row = await tx.unit.update({ where: { id }, data: { status }, select: SELECT });
      } catch (error) {
        // Reativar com o CNES já em uso numa unidade ativa (0.22.1).
        throw uniqueProblemOf(error);
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'active' ? 'unit.reactivated' : 'unit.deactivated',
          unitId: row.id,
          unitName: row.name,
          entityType: 'unit',
          entityId: row.id,
          entityLabel: row.code,
        },
        tx,
      );
      return toUnit(row);
    });
  }

  private async lock(tx: TenantTransactionClient, id: string): Promise<Row> {
    // `FOR NO KEY UPDATE`: não bloqueia as FKs que apontam para a unidade (auditoria, sessões).
    await tx.$queryRaw`SELECT id FROM units WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.unit.findUnique({ where: { id }, select: SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  /** CNPJ da unidade sob lock compartilhado: não é desativado no meio da operação. */
  private async lockLegalEntity(
    tx: TenantTransactionClient,
    legalEntityId: string,
  ): Promise<{ status: string } | undefined> {
    const rows = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM legal_entities WHERE id = ${legalEntityId}::uuid FOR SHARE`;
    return rows[0];
  }
}

/** `code` → `unitCode` nos registros de auditoria. */
function renameCode<T extends { code?: unknown }>(fields: T): Omit<T, 'code'> & { unitCode?: unknown } {
  const { code, ...rest } = fields;
  return code === undefined ? rest : { ...rest, unitCode: code };
}

/**
 * Unicidade na gravação da unidade: o código (sempre) e, desde a 0.22.1 (envio à RNDS), o CNES entre as unidades
 * ATIVAS da rede (índice parcial `units_tenant_id_cnes_active_key`). Outro erro segue como veio.
 */
function uniqueProblemOf(error: unknown): unknown {
  if (isUniqueViolation(error, 'units_tenant_id_cnes_active_key')) {
    return new ProblemException('organization.unit_cnes_duplicate');
  }
  if (isUniqueViolation(error)) return new ProblemException('organization.unit_code_duplicate');
  return error;
}
