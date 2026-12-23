import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  type Address,
  type ClientCompany,
  type ClientCompanyCreateRequestSchema,
  type ClientCompanyListItem,
  type ClientCompanyListQueryParsed,
  type ClientCompanyPage,
  type ClientCompanyUpdateRequestSchema,
  normalizeCnpj,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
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
import { CompanyContractsService } from './company-contracts.service.js';
import { CNPJ_FRAGMENT, companyLabel } from './company-label.js';
import { groupBy } from './group-by.js';

export type ClientCompanyCreateInput = z.output<typeof ClientCompanyCreateRequestSchema>;
export type ClientCompanyUpdateInput = z.output<typeof ClientCompanyUpdateRequestSchema>;

const SELECT = {
  id: true,
  cnpj: true,
  corporateName: true,
  tradeName: true,
  stateRegistration: true,
  municipalRegistration: true,
  billingEmail: true,
  postalCode: true,
  street: true,
  number: true,
  complement: true,
  district: true,
  city: true,
  uf: true,
  contactName: true,
  contactEmail: true,
  contactPhone: true,
  status: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.ClientCompanySelect;
export type ClientCompanyRow = Prisma.ClientCompanyGetPayload<{ select: typeof SELECT }>;
type Row = ClientCompanyRow;

const CONTACT_FIELDS = ['contactName', 'contactEmail', 'contactPhone'] as const;
type ContactField = (typeof CONTACT_FIELDS)[number];
const PLAIN_FIELDS = [
  'corporateName',
  'tradeName',
  'stateRegistration',
  'municipalRegistration',
  'billingEmail',
  ...CONTACT_FIELDS,
] as const;

/** Endereço vazio quando não informado; o contrato só traz os campos conhecidos. */
type AddressInput = NonNullable<ClientCompanyCreateInput['address']>;
const addressColumns = (a: AddressInput | null) => ({
  postalCode: a?.postalCode ?? null,
  street: a?.street ?? null,
  number: a?.number ?? null,
  complement: a?.complement ?? null,
  district: a?.district ?? null,
  city: a?.city ?? null,
  uf: a?.uf ?? null,
});
export const addressOf = (row: Row): Address => ({
  postalCode: row.postalCode,
  street: row.street,
  number: row.number,
  complement: row.complement,
  district: row.district,
  city: row.city,
  uf: row.uf as Address['uf'],
});

/** Tira os valores do contato (pessoa natural) da auditoria: fica a lista dos campos alterados. */
function auditable(changes: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const contact: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    if ((CONTACT_FIELDS as readonly string[]).includes(key)) {
      if (value !== null && value !== undefined) contact.push(key);
    } else out[key] = value;
  }
  if (contact.length > 0) out.contactFieldsChanged = contact;
  return out;
}

const hasContact = (row: Row): boolean =>
  row.contactName !== null || row.contactEmail !== null || row.contactPhone !== null;

/** Contato e gestão: `companies.manage` de rede (decisão 8; o contato é dado pessoal). */
export const canManageCompanies = (auth: RequestAuth): boolean =>
  networkPermissions(auth.grants).includes('companies.manage');

/**
 * Empresas clientes (M05 2.4.9, Etapa 4b). Ler com `companies.read` (lista mínima); gerir e ver o contato
 * com `companies.manage` de rede. Sem exclusão; o CNPJ não muda.
 */
@Injectable()
export class ClientCompaniesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly contracts: CompanyContractsService,
  ) {}

  private async view(tx: TenantTransactionClient, row: Row, contactVisible: boolean): Promise<ClientCompany> {
    const activeContracts = await tx.companyContract.count({ where: { companyId: row.id, status: 'active' } });
    return {
      id: row.id,
      cnpj: row.cnpj,
      corporateName: row.corporateName,
      tradeName: row.tradeName,
      stateRegistration: row.stateRegistration,
      municipalRegistration: row.municipalRegistration,
      billingEmail: row.billingEmail,
      address: addressOf(row),
      contact:
        contactVisible && hasContact(row)
          ? { name: row.contactName, email: row.contactEmail, phone: row.contactPhone }
          : null,
      contactHidden: !contactVisible,
      activeContracts,
      status: row.status as ActiveStatus,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** Lista (`GET`) e busca por texto (`POST …/search`, decisão 32: o texto fora da URL). */
  async list(auth: RequestAuth, query: ClientCompanyListQueryParsed & { q?: string }): Promise<ClientCompanyPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('client_companies', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.ClientCompanyWhereInput[] = [];
      if (query.status) filters.push({ status: query.status });
      const visible = await this.contracts.visibleTo(tx, auth);
      if (query.unitId) {
        const served = await tx.companyContract.findMany({
          where: {
            AND: [
              visible,
              await this.contracts.servedBy(tx, auth, [query.unitId]),
              { status: { in: ['draft', 'active'] } },
            ],
          },
          select: { companyId: true },
        });
        filters.push({ id: { in: served.map((k) => k.companyId) } });
      }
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
      const rows = await tx.clientCompany.findMany({
        where: { AND: filters },
        select: { id: true, cnpj: true, corporateName: true, tradeName: true, status: true, version: true },
        orderBy: [{ corporateName: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('client_companies', owner, { name: last.corporateName, id: last.id }),
      );
      // A validade de hoje, só dos contratos que a pessoa lê.
      const today = this.contracts.today(auth, query.unitId);
      const running = await tx.companyContract.findMany({
        where: {
          AND: [visible, { companyId: { in: page.items.map((r) => r.id) }, status: 'active' }],
          OR: [{ endsOn: null }, { endsOn: { gte: new Date(`${today}T00:00:00Z`) } }],
        },
        select: { companyId: true, startsOn: true, endsOn: true },
        orderBy: { endsOn: 'asc' },
      });
      const byCompany = groupBy(running, (k) => k.companyId);
      return {
        items: page.items.map((r): ClientCompanyListItem => {
          const own = byCompany.get(r.id) ?? [];
          return {
            ...r,
            status: r.status as ActiveStatus,
            contractsInForce: own.filter((k) => k.startsOn.toISOString().slice(0, 10) <= today).length,
            nextEndsOn:
              own
                .find((k) => k.endsOn)
                ?.endsOn?.toISOString()
                .slice(0, 10) ?? null,
          };
        }),
        nextCursor: page.nextCursor,
      };
    });
  }

  /**
   * Detalhe. O contato só para `companies.manage`; com `client` (a rota `GET /client-companies/:id`) e
   * contato visível, a leitura entra na auditoria. A releitura da idempotência não passa `client`.
   */
  async get(auth: RequestAuth, id: string, client?: ClientInfo): Promise<ClientCompany> {
    const contactVisible = canManageCompanies(auth);
    return this.db.run(async (tx) => {
      const row = await tx.clientCompany.findUnique({ where: { id }, select: SELECT });
      if (!row) throw new ProblemException('resource.not_found');
      if (client && contactVisible && hasContact(row)) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'client_company.contact_viewed',
            entityType: 'client_company',
            entityId: row.id,
            entityLabel: companyLabel(row.cnpj),
          },
          tx,
        );
      }
      return this.view(tx, row, contactVisible);
    });
  }

  async create(auth: RequestAuth, client: ClientInfo, input: ClientCompanyCreateInput): Promise<ClientCompany> {
    return this.db.run(async (tx) => this.view(tx, await this.createIn(tx, auth, client, input), true));
  }

  /** Cadastra na transação de quem chama (a importação do contrato cria a empresa e o contrato juntos). */
  async createIn(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    input: ClientCompanyCreateInput,
  ): Promise<Row> {
    const { address, ...rest } = input;
    let row: Row;
    try {
      row = await tx.clientCompany.create({
        data: {
          tenantId: auth.session.tenantId,
          ...rest,
          ...addressColumns(address),
          createdBy: auth.user.id,
          updatedBy: auth.user.id,
        },
        select: SELECT,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ProblemException('company.cnpj_duplicate');
      throw error;
    }
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'client_company.created',
        entityType: 'client_company',
        entityId: row.id,
        entityLabel: companyLabel(row.cnpj),
        changes: auditable({ ...rest, address: addressColumns(address) }),
      },
      tx,
    );
    return row;
  }

  async update(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: ClientCompanyUpdateInput,
  ): Promise<ClientCompany> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, input.version);
      const row = await this.changeIn(tx, auth, client, current, input);
      if (!row) throw noChanges();
      return this.view(tx, row, true);
    });
  }

  /** Altera na transação de quem chama. Nulo quando nada muda. */
  async changeIn(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    current: Row,
    input: Omit<ClientCompanyUpdateInput, 'version'>,
  ): Promise<Row | null> {
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const data: Prisma.ClientCompanyUpdateInput = {};
    for (const key of PLAIN_FIELDS) {
      const value = input[key];
      if (value === undefined || value === current[key]) continue;
      before[key] = current[key];
      after[key] = value;
      (data as Record<string, unknown>)[key] = value;
    }
    if (input.address !== undefined) {
      const next = addressColumns(input.address);
      const prev = addressOf(current);
      if ((Object.keys(next) as (keyof typeof next)[]).some((k) => next[k] !== prev[k])) {
        before.address = prev;
        after.address = next;
        Object.assign(data, next);
      }
    }
    if (Object.keys(after).length === 0) return null;
    const row = await tx.clientCompany.update({
      where: { id: current.id },
      data: { ...data, version: { increment: 1 }, updatedBy: auth.user.id },
      select: SELECT,
    });
    // O contato: só QUE mudou (o valor anterior e o novo ficam fora da trilha).
    const contactChanged = CONTACT_FIELDS.filter((k: ContactField) => k in after);
    const strip = (o: Record<string, unknown>) => {
      const { contactName: _n, contactEmail: _e, contactPhone: _p, ...restOf } = o;
      return restOf;
    };
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'client_company.updated',
        entityType: 'client_company',
        entityId: current.id,
        entityLabel: companyLabel(row.cnpj),
        changes: {
          before: strip(before),
          after: strip(after),
          ...(contactChanged.length > 0 ? { contactFieldsChanged: contactChanged } : {}),
        },
      },
      tx,
    );
    return row;
  }

  async setStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<ClientCompany> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, version);
      if (current.status === status) {
        await this.contactViewed(tx, auth, client, current);
        return this.view(tx, current, true);
      }
      const row = await tx.clientCompany.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
        select: SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'active' ? 'client_company.reactivated' : 'client_company.deactivated',
          entityType: 'client_company',
          entityId: id,
          entityLabel: companyLabel(row.cnpj),
        },
        tx,
      );
      await this.contactViewed(tx, auth, client, row);
      return this.view(tx, row, true);
    });
  }

  /**
   * Revisão da 4b (S9): a resposta da desativação e da reativação traz o contato (pessoa natural) sem que ele
   * tenha sido digitado agora; a leitura entra na auditoria, como no detalhe.
   */
  private async contactViewed(tx: TenantTransactionClient, auth: RequestAuth, client: ClientInfo, row: Row) {
    if (!hasContact(row)) return;
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: 'client_company.contact_viewed',
        entityType: 'client_company',
        entityId: row.id,
        entityLabel: companyLabel(row.cnpj),
      },
      tx,
    );
  }

  findByCnpj(tx: TenantTransactionClient, cnpj: string): Promise<Row | null> {
    return tx.clientCompany.findFirst({ where: { cnpj }, select: SELECT });
  }

  async lock(tx: TenantTransactionClient, id: string): Promise<Row> {
    await tx.$queryRaw`SELECT id FROM client_companies WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.clientCompany.findUnique({ where: { id }, select: SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }
}
