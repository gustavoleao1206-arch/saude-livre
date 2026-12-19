import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  normalizeCnpj,
  type Supplier,
  type SupplierCreateRequestSchema,
  type SupplierListQueryParsed,
  type SupplierNoteHint,
  type SupplierPage,
  type SupplierTaxRegime,
  type SupplierUpdateRequestSchema,
  type Uf,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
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
  uf: true,
  stateRegistration: true,
  taxRegime: true,
  status: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.SupplierSelect;
type Row = Prisma.SupplierGetPayload<{ select: typeof SELECT }>;

/** Busca por CNPJ: só quando o texto, sem máscara, é um trecho possível de CNPJ. */
const CNPJ_FRAGMENT = /^[0-9A-Z]{2,14}$/;
/** Campos do contato (pessoa natural): a auditoria registra só QUE mudaram, nunca o valor. */
const CONTACT_FIELDS = ['contactName', 'contactEmail', 'contactPhone'] as const;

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
 * (guards no controller). Sem exclusão; o CNPJ não muda. Sem AFE nem licença sanitária desde a 0.13.1
 * (proprietário, 23/11/2026; a decisão 5 foi revogada).
 */
@Injectable()
export class SuppliersService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
  ) {}

  private toSupplier(row: Row): Supplier {
    return {
      id: row.id,
      cnpj: row.cnpj,
      corporateName: row.corporateName,
      tradeName: row.tradeName,
      contactName: row.contactName,
      contactEmail: row.contactEmail,
      contactPhone: row.contactPhone,
      uf: row.uf as Uf | null,
      stateRegistration: row.stateRegistration,
      taxRegime: row.taxRegime as SupplierTaxRegime | null,
      status: row.status as ActiveStatus,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async list(auth: RequestAuth, query: SupplierListQueryParsed): Promise<SupplierPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('suppliers', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.SupplierWhereInput[] = [];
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
          const { contactName: _n, contactEmail: _e, contactPhone: _p, ...item } = this.toSupplier(row);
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
      return this.toSupplier(row);
    });
  }

  /** (0.69.0, ADR-0054) O que a última nota em XML diz do fornecedor. */
  async noteHint(id: string): Promise<SupplierNoteHint> {
    return this.db.run(async (tx) => {
      const supplier = await tx.supplier.findUnique({ where: { id }, select: { cnpj: true } });
      if (!supplier) throw new ProblemException('resource.not_found');
      const note = await tx.nfeDocument.findFirst({
        where: { issuerCnpj: supplier.cnpj },
        select: {
          number: true,
          issuedOn: true,
          issuerName: true,
          issuerState: true,
          issuerStateRegistration: true,
          issuerTaxRegime: true,
        },
        orderBy: [{ issuedOn: 'desc' }, { id: 'desc' }],
      });
      return {
        hint: note && {
          noteNumber: note.number,
          issuedOn: note.issuedOn.toISOString().slice(0, 10),
          issuerName: note.issuerName,
          uf: note.issuerState,
          stateRegistration: note.issuerStateRegistration,
          taxRegime: note.issuerTaxRegime,
        },
      };
    });
  }

  async create(auth: RequestAuth, client: ClientInfo, input: SupplierCreateInput): Promise<Supplier> {
    return this.db.run(async (tx) => {
      let row: Row;
      try {
        row = await tx.supplier.create({
          data: {
            tenantId: auth.session.tenantId,
            ...input,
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
      return this.toSupplier(row);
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
          uf: current.uf as Uf | null,
          stateRegistration: current.stateRegistration,
          taxRegime: current.taxRegime as SupplierTaxRegime | null,
        },
        changes,
      );
      if (!diff) throw noChanges();
      const row = await tx.supplier.update({
        where: { id },
        data: {
          ...diff.after,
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
      return this.toSupplier(row);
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
      if (current.status === status) return this.toSupplier(current);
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
      return this.toSupplier(row);
    });
  }

  private async lock(tx: TenantTransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT id FROM suppliers WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.supplier.findUnique({ where: { id }, select: SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }
}
