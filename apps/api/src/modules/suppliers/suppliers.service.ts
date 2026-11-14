import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  normalizeCnpj,
  type Supplier,
  type SupplierCreateRequestSchema,
  SUPPLIER_LICENSE_EXPIRING_DAYS,
  type SupplierListQueryParsed,
  type SupplierPage,
  supplierLicenseStatus,
  type SupplierUpdateRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { escapeLike, ilike } from '../../core/db/search.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { noChanges } from '../catalog/catalog.service.js';

export type SupplierCreateInput = z.output<typeof SupplierCreateRequestSchema>;
export type SupplierUpdateInput = z.output<typeof SupplierUpdateRequestSchema>;

const SELECT = {
  id: true,
  cnpj: true,
  corporateName: true,
  tradeName: true,
  contactName: true,
  contactEmail: true,
  contactPhone: true,
  afeNumber: true,
  licenseNumber: true,
  licenseValidUntil: true,
  status: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.SupplierSelect;
type Row = Prisma.SupplierGetPayload<{ select: typeof SELECT }>;

const DAY_MS = 86_400_000;
const dateOf = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);
const dateColumn = (value: string | null): Date | null => (value ? new Date(`${value}T00:00:00Z`) : null);
/** Busca por CNPJ: só quando o texto, sem máscara, é um trecho possível de CNPJ. */
const CNPJ_FRAGMENT = /^[0-9A-Z]{2,14}$/;
/** Campos do contato (pessoa natural): a auditoria registra só QUE mudaram, nunca o valor. */
const CONTACT_FIELDS = ['contactName', 'contactEmail', 'contactPhone'] as const;

/** "Hoje" para a licença: fuso da unidade da requisição. */
function todayFor(auth: RequestAuth, now: Date): string {
  const unitId = auth.requestUnitId ?? auth.activeUnitId;
  const timezone = auth.units.find((u) => u.id === unitId)?.timezone ?? auth.units[0]?.timezone ?? 'America/Sao_Paulo';
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now)
    .slice(0, 10);
}

/** Tira os valores do contato do diff da auditoria (LGPD): fica a lista dos campos alterados. */
function auditable<T extends Record<string, unknown>>(changes: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const contact: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    if ((CONTACT_FIELDS as readonly string[]).includes(key)) contact.push(key);
    else out[key] = value;
  }
  if (contact.length > 0) out.contactFieldsChanged = contact;
  return out;
}

/**
 * Fornecedores da rede (M03 2.4.3). Ler com `suppliers.read`; gerir com `suppliers.manage` de rede
 * (guards no controller). Sem exclusão; o CNPJ não muda. A licença sanitária decide a quarentena do
 * recebimento e a recusa de pedido novo (decisão 5).
 */
@Injectable()
export class SuppliersService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  private toSupplier(row: Row, today: string): Supplier {
    const licenseValidUntil = dateOf(row.licenseValidUntil);
    return {
      id: row.id,
      cnpj: row.cnpj,
      corporateName: row.corporateName,
      tradeName: row.tradeName,
      contactName: row.contactName,
      contactEmail: row.contactEmail,
      contactPhone: row.contactPhone,
      afeNumber: row.afeNumber,
      licenseNumber: row.licenseNumber,
      licenseValidUntil,
      licenseStatus: supplierLicenseStatus(licenseValidUntil, today),
      status: row.status as ActiveStatus,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async list(auth: RequestAuth, query: SupplierListQueryParsed): Promise<SupplierPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('suppliers', owner, query.cursor) : null;
    const today = todayFor(auth, this.clock.now());
    const todayDate = dateColumn(today) as Date;
    const limitDate = new Date(todayDate.getTime() + SUPPLIER_LICENSE_EXPIRING_DAYS * DAY_MS);
    return this.db.run(async (tx) => {
      const filters: Prisma.SupplierWhereInput[] = [];
      if (query.status) filters.push({ status: query.status });
      if (query.licenseStatus === 'missing') filters.push({ licenseValidUntil: null });
      if (query.licenseStatus === 'expired') filters.push({ licenseValidUntil: { lt: todayDate } });
      if (query.licenseStatus === 'expiring') filters.push({ licenseValidUntil: { gte: todayDate, lte: limitDate } });
      if (query.licenseStatus === 'valid') filters.push({ licenseValidUntil: { gt: limitDate } });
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
      const rows = await tx.supplier.findMany({
        where: { AND: filters },
        select: SELECT,
        orderBy: [{ corporateName: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('suppliers', owner, { name: last.corporateName, id: last.id }),
      );
      // Lista sem o contato (0.4.2, LGPD): só o detalhe o traz.
      return {
        items: page.items.map((row) => {
          const { contactName: _n, contactEmail: _e, contactPhone: _p, ...item } = this.toSupplier(row, today);
          return item;
        }),
        nextCursor: page.nextCursor,
      };
    });
  }

  /**
   * Detalhe do fornecedor. Com `client` (a leitura pela rota `GET /suppliers/:id`), quando há contato
   * (pessoa natural), a leitura entra na auditoria (decisão 19, como "quem abriu" no paciente). A
   * releitura da idempotência não passa `client` e não é registrada.
   */
  async get(auth: RequestAuth, id: string, client?: ClientInfo): Promise<Supplier> {
    return this.db.run(async (tx) => {
      const row = await tx.supplier.findUnique({ where: { id }, select: SELECT });
      if (!row) throw new ProblemException('resource.not_found');
      if (client && (row.contactName !== null || row.contactEmail !== null || row.contactPhone !== null)) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'supplier.contact_viewed',
            entityType: 'supplier',
            entityId: row.id,
            entityLabel: row.tradeName ?? row.corporateName,
          },
          tx,
        );
      }
      return this.toSupplier(row, todayFor(auth, this.clock.now()));
    });
  }

  async create(auth: RequestAuth, client: ClientInfo, input: SupplierCreateInput): Promise<Supplier> {
    const { licenseValidUntil, ...rest } = input;
    return this.db.run(async (tx) => {
      let row: Row;
      try {
        row = await tx.supplier.create({
          data: {
            tenantId: auth.session.tenantId,
            ...rest,
            licenseValidUntil: dateColumn(licenseValidUntil),
            createdBy: auth.user.id,
            updatedBy: auth.user.id,
          },
          select: SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('supplier.cnpj_duplicate');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'supplier.created',
          entityType: 'supplier',
          entityId: row.id,
          entityLabel: row.corporateName,
          changes: auditable(input),
        },
        tx,
      );
      return this.toSupplier(row, todayFor(auth, this.clock.now()));
    });
  }

  async update(auth: RequestAuth, client: ClientInfo, id: string, input: SupplierUpdateInput): Promise<Supplier> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, input.version);
      const { version: _version, ...changes } = input;
      const diff = diffFields(
        {
          corporateName: current.corporateName,
          tradeName: current.tradeName,
          contactName: current.contactName,
          contactEmail: current.contactEmail,
          contactPhone: current.contactPhone,
          afeNumber: current.afeNumber,
          licenseNumber: current.licenseNumber,
          licenseValidUntil: dateOf(current.licenseValidUntil),
        },
        changes,
      );
      if (!diff) throw noChanges();
      const { licenseValidUntil, ...data } = diff.after;
      const row = await tx.supplier.update({
        where: { id },
        data: {
          ...data,
          ...(licenseValidUntil === undefined ? {} : { licenseValidUntil: dateColumn(licenseValidUntil) }),
          version: { increment: 1 },
          updatedBy: auth.user.id,
        },
        select: SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'supplier.updated',
          entityType: 'supplier',
          entityId: id,
          entityLabel: row.corporateName,
          changes: { before: auditable(diff.before), after: auditable(diff.after) },
        },
        tx,
      );
      return this.toSupplier(row, todayFor(auth, this.clock.now()));
    });
  }

  async setStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<Supplier> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, version);
      const today = todayFor(auth, this.clock.now());
      if (current.status === status) return this.toSupplier(current, today);
      const row = await tx.supplier.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
        select: SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'active' ? 'supplier.reactivated' : 'supplier.deactivated',
          entityType: 'supplier',
          entityId: id,
          entityLabel: row.corporateName,
        },
        tx,
      );
      return this.toSupplier(row, today);
    });
  }

  private async lock(tx: TenantTransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT id FROM suppliers WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.supplier.findUnique({ where: { id }, select: SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }
}
