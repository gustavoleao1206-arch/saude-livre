import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  type Consumable,
  type ConsumableCategory,
  type ConsumableCreateRequestSchema,
  type ConsumableListQueryParsed,
  type ConsumablePage,
  type ConsumableUnit,
  type ConsumableUpdateRequestSchema,
  gtin14,
  type ItemNoteHint,
  normalizeCatalogName,
  onlyDigits,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { escapeLike } from '../../core/db/search.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { noChanges } from './catalog.service.js';

export type ConsumableCreateInput = z.output<typeof ConsumableCreateRequestSchema>;
export type ConsumableUpdateInput = z.output<typeof ConsumableUpdateRequestSchema>;

const SELECT = {
  id: true,
  name: true,
  nameKey: true,
  category: true,
  unit: true,
  gtin: true,
  ncm: true,
  cest: true,
  taxClassCode: true,
  firstUsedAt: true,
  status: true,
  version: true,
} as const satisfies Prisma.ConsumableSelect;
type Row = Prisma.ConsumableGetPayload<{ select: typeof SELECT }>;

const fieldsOf = (row: Row) => ({
  name: row.name,
  category: row.category as ConsumableCategory,
  unit: row.unit as ConsumableUnit,
  gtin: row.gtin,
  ncm: row.ncm,
  cest: row.cest,
  taxClassCode: row.taxClassCode,
});

const toConsumable = (row: Row): Consumable => ({
  id: row.id,
  ...fieldsOf(row),
  status: row.status as ActiveStatus,
  locked: row.firstUsedAt !== null,
  version: row.version,
});

const duplicateOf = (error: unknown): unknown => {
  if (isUniqueViolation(error, 'consumables_gtin_key')) return new ProblemException('consumable.gtin_duplicate');
  if (isUniqueViolation(error)) return new ProblemException('consumable.name_duplicate');
  return error;
};

/**
 * (ADR-0054 §11) Insumos da rede: o que a clínica compra e gasta e não é vacina. Ler com `stock.read`; gerir com
 * `stock.catalog.manage` de rede (guards no controller). Sem exclusão (desativação). A unidade de controle trava no
 * primeiro movimento, porque o saldo e o custo já estão nela.
 */
@Injectable()
export class ConsumablesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
  ) {}

  async list(auth: RequestAuth, query: ConsumableListQueryParsed): Promise<ConsumablePage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('consumables', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.ConsumableWhereInput[] = [];
      if (query.status) filters.push({ status: query.status });
      if (query.category) filters.push({ category: query.category });
      if (query.q) {
        // Termo que normaliza para vazio (só pontuação) não vira "contém ''" (que acharia tudo).
        const key = normalizeCatalogName(query.q);
        const digits = onlyDigits(query.q);
        filters.push({
          OR: [
            ...(key ? [{ nameKey: { contains: escapeLike(key) } }] : []),
            ...(digits.length >= 4 ? [{ gtin: { contains: digits } }] : []),
          ],
        });
      }
      if (after) filters.push({ OR: [{ nameKey: { gt: after.name } }, { nameKey: after.name, id: { gt: after.id } }] });
      const rows = await tx.consumable.findMany({
        where: { AND: filters },
        select: SELECT,
        orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('consumables', owner, { name: last.nameKey, id: last.id }),
      );
      return { items: page.items.map(toConsumable), nextCursor: page.nextCursor };
    });
  }

  async get(id: string): Promise<Consumable> {
    const row = await this.db.run((tx) => tx.consumable.findUnique({ where: { id }, select: SELECT }));
    if (!row) throw new ProblemException('resource.not_found');
    return toConsumable(row);
  }

  /** O que a última nota em XML diz do insumo: a nota com o mesmo GTIN ou a que entrou por um recebimento dele. */
  async noteHint(id: string): Promise<ItemNoteHint> {
    return this.db.run(async (tx) => {
      const consumable = await tx.consumable.findUnique({ where: { id }, select: { gtin: true } });
      if (!consumable) throw new ProblemException('resource.not_found');
      const [found] = await tx.$queryRaw<
        {
          number: number;
          issued_on: string;
          issuer_name: string;
          ncm: string;
          cest: string | null;
          tax_class_code: string | null;
        }[]
      >`
        SELECT d.number, d.issued_on::text AS issued_on, d.issuer_name, i.ncm, i.cest, i.tax_class_code
          FROM nfe_document_items i
          JOIN nfe_documents d ON d.tenant_id = i.tenant_id AND d.id = i.document_id
         WHERE i.ncm IS NOT NULL
           AND (lpad(i.gtin, 14, '0') = ${gtin14(consumable.gtin)}::text
                OR EXISTS (SELECT 1 FROM stock_receipts r
                             JOIN consumable_receipt_items x ON x.tenant_id = r.tenant_id AND x.receipt_id = r.id
                            WHERE r.tenant_id = d.tenant_id AND r.invoice_key = d.access_key AND r.reversed_at IS NULL
                              AND x.consumable_id = ${id}::uuid AND x.invoice_item_number = i.item_number))
         ORDER BY d.issued_on DESC, d.id DESC, i.item_number LIMIT 1`;
      return {
        hint: found
          ? {
              noteNumber: found.number,
              issuedOn: found.issued_on,
              issuerName: found.issuer_name,
              ncm: found.ncm,
              cest: found.cest,
              taxClassCode: found.tax_class_code,
            }
          : null,
      };
    });
  }

  async create(auth: RequestAuth, client: ClientInfo, input: ConsumableCreateInput): Promise<Consumable> {
    return this.db.run(async (tx) => {
      let row: Row;
      try {
        row = await tx.consumable.create({
          data: {
            tenantId: auth.session.tenantId,
            ...input,
            nameKey: normalizeCatalogName(input.name),
            createdBy: auth.user.id,
            updatedBy: auth.user.id,
          },
          select: SELECT,
        });
      } catch (error) {
        throw duplicateOf(error);
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'consumable.created',
          entityType: 'consumable',
          entityId: row.id,
          entityLabel: row.name,
          changes: { ...input },
        },
        tx,
      );
      return toConsumable(row);
    });
  }

  async update(auth: RequestAuth, client: ClientInfo, id: string, input: ConsumableUpdateInput): Promise<Consumable> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, input.version);
      const { version: _version, ...changes } = input;
      const diff = diffFields(fieldsOf(current), changes);
      if (!diff) throw noChanges();
      if (current.firstUsedAt !== null && 'unit' in diff.after) throw new ProblemException('consumable.unit_locked');
      let row: Row;
      try {
        row = await tx.consumable.update({
          where: { id },
          data: {
            ...diff.after,
            ...(diff.after.name ? { nameKey: normalizeCatalogName(diff.after.name) } : {}),
            version: { increment: 1 },
            updatedBy: auth.user.id,
          },
          select: SELECT,
        });
      } catch (error) {
        throw duplicateOf(error);
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'consumable.updated',
          entityType: 'consumable',
          entityId: id,
          entityLabel: row.name,
          changes: diff,
        },
        tx,
      );
      return toConsumable(row);
    });
  }

  async setStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<Consumable> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, version);
      if (current.status === status) return toConsumable(current);
      const row = await tx.consumable.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
        select: SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'active' ? 'consumable.reactivated' : 'consumable.deactivated',
          entityType: 'consumable',
          entityId: id,
          entityLabel: row.name,
        },
        tx,
      );
      return toConsumable(row);
    });
  }

  private async lock(tx: TenantTransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT id FROM consumables WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.consumable.findUnique({ where: { id }, select: SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }
}
