import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  gtin14,
  type ImmunizerType,
  type ItemNoteHint,
  normalizeCatalogName,
  onlyDigits,
  type Vaccine,
  type VaccineCreateRequestSchema,
  type VaccineListQueryParsed,
  type VaccinePage,
  type VaccineProduct,
  type VaccineProductCreateRequestSchema,
  type VaccineProductListQueryParsed,
  type VaccineProductPage,
  type VaccineProductUpdateRequestSchema,
  type VaccineCardGroup,
  type VaccineRoute,
  type VaccineUpdateRequestSchema,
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

export type VaccineCreateInput = z.output<typeof VaccineCreateRequestSchema>;
export type VaccineUpdateInput = z.output<typeof VaccineUpdateRequestSchema>;
export type VaccineProductCreateInput = z.output<typeof VaccineProductCreateRequestSchema>;
export type VaccineProductUpdateInput = z.output<typeof VaccineProductUpdateRequestSchema>;

export const VACCINE_SELECT = {
  id: true,
  name: true,
  nameKey: true,
  abbreviation: true,
  route: true,
  cardGroup: true,
  alsoCovers: true,
  sipniCode: true,
  immunizerType: true,
  status: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { products: { where: { status: 'active' } } } },
} as const satisfies Prisma.VaccineSelect;
type VaccineRow = Prisma.VaccineGetPayload<{ select: typeof VACCINE_SELECT }>;

export const PRODUCT_SELECT = {
  id: true,
  vaccineId: true,
  manufacturer: true,
  tradeName: true,
  anvisaRegistration: true,
  gtin: true,
  sipniCode: true,
  rndsManufacturerCode: true,
  ncm: true,
  cest: true,
  taxClassCode: true,
  dosesPerVial: true,
  vialsPerPack: true,
  openVialHours: true,
  storageMinC: true,
  storageMaxC: true,
  volumeMl: true,
  firstUsedAt: true,
  status: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  vaccine: { select: { name: true, status: true } },
} as const satisfies Prisma.VaccineProductSelect;
type ProductRow = Prisma.VaccineProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

export const toVaccine = (row: VaccineRow): Vaccine => ({
  id: row.id,
  name: row.name,
  abbreviation: row.abbreviation,
  route: row.route as VaccineRoute,
  cardGroup: row.cardGroup as VaccineCardGroup | null,
  alsoCovers: row.alsoCovers as VaccineCardGroup[],
  sipniCode: row.sipniCode,
  immunizerType: row.immunizerType as ImmunizerType | null,
  status: row.status as ActiveStatus,
  productCount: row._count.products,
  version: row.version,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toProduct = (row: ProductRow): VaccineProduct => ({
  id: row.id,
  vaccineId: row.vaccineId,
  vaccineName: row.vaccine.name,
  manufacturer: row.manufacturer,
  tradeName: row.tradeName,
  anvisaRegistration: row.anvisaRegistration,
  gtin: row.gtin,
  sipniCode: row.sipniCode,
  rndsManufacturerCode: row.rndsManufacturerCode,
  ncm: row.ncm,
  cest: row.cest,
  taxClassCode: row.taxClassCode,
  dosesPerVial: row.dosesPerVial,
  vialsPerPack: row.vialsPerPack,
  openVialHours: row.openVialHours,
  storageMinC: Number(row.storageMinC),
  storageMaxC: Number(row.storageMaxC),
  volumeMl: row.volumeMl === null ? null : Number(row.volumeMl),
  locked: row.firstUsedAt !== null,
  status: row.status as ActiveStatus,
  version: row.version,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const VACCINE_INACTIVE = { path: 'vaccineId', message: 'Esta vacina está desativada. Reative-a antes.' };

/** Campos que travam depois do primeiro uso (2.4.2; o gatilho do banco é a segunda barreira). */
const LOCKED_FIELDS = ['dosesPerVial', 'vialsPerPack', 'openVialHours', 'storageMinC', 'storageMaxC'] as const;

const productFields = (row: ProductRow) => ({
  manufacturer: row.manufacturer,
  tradeName: row.tradeName,
  anvisaRegistration: row.anvisaRegistration,
  gtin: row.gtin,
  sipniCode: row.sipniCode,
  rndsManufacturerCode: row.rndsManufacturerCode,
  ncm: row.ncm,
  cest: row.cest,
  taxClassCode: row.taxClassCode,
  dosesPerVial: row.dosesPerVial,
  vialsPerPack: row.vialsPerPack,
  openVialHours: row.openVialHours,
  storageMinC: Number(row.storageMinC),
  storageMaxC: Number(row.storageMaxC),
  volumeMl: row.volumeMl === null ? null : Number(row.volumeMl),
});

/**
 * Catálogo de vacinas da rede (M04 2.4.2): vacinas e apresentações. Ler com `stock.read`; gerir com
 * `stock.catalog.manage` de rede (guards no controller). Sem exclusão (desativação).
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
  ) {}

  // ---------------------------------------------------------------- vacinas

  async listVaccines(auth: RequestAuth, query: VaccineListQueryParsed): Promise<VaccinePage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('vaccines', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.VaccineWhereInput[] = [];
      if (query.status) filters.push({ status: query.status });
      if (query.q) {
        // Termo que normaliza para vazio (só pontuação) não vira "contém ''" (que acharia tudo).
        const key = normalizeCatalogName(query.q);
        filters.push({
          OR: [...(key ? [{ nameKey: { contains: escapeLike(key) } }] : []), { abbreviation: ilike(query.q) }],
        });
      }
      if (after) filters.push({ OR: [{ nameKey: { gt: after.name } }, { nameKey: after.name, id: { gt: after.id } }] });
      const rows = await tx.vaccine.findMany({
        where: { AND: filters },
        select: VACCINE_SELECT,
        orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('vaccines', owner, { name: last.nameKey, id: last.id }),
      );
      return { items: page.items.map(toVaccine), nextCursor: page.nextCursor };
    });
  }

  async getVaccine(id: string): Promise<Vaccine> {
    const row = await this.db.run((tx) => tx.vaccine.findUnique({ where: { id }, select: VACCINE_SELECT }));
    if (!row) throw new ProblemException('resource.not_found');
    return toVaccine(row);
  }

  async createVaccine(auth: RequestAuth, client: ClientInfo, input: VaccineCreateInput): Promise<Vaccine> {
    const data = {
      name: input.name,
      abbreviation: input.abbreviation,
      route: input.route,
      cardGroup: input.cardGroup,
      alsoCovers: input.alsoCovers,
      sipniCode: input.sipniCode,
      immunizerType: input.immunizerType,
    };
    return this.db.run(async (tx) => {
      let row: VaccineRow;
      try {
        row = await tx.vaccine.create({
          data: {
            tenantId: auth.session.tenantId,
            ...data,
            nameKey: normalizeCatalogName(input.name),
            createdBy: auth.user.id,
            updatedBy: auth.user.id,
          },
          select: VACCINE_SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('catalog.name_duplicate');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'vaccine.created',
          entityType: 'vaccine',
          entityId: row.id,
          entityLabel: row.name,
          changes: data,
        },
        tx,
      );
      return toVaccine(row);
    });
  }

  async updateVaccine(auth: RequestAuth, client: ClientInfo, id: string, input: VaccineUpdateInput): Promise<Vaccine> {
    return this.db.run(async (tx) => {
      const current = await this.lockVaccine(tx, id);
      assertVersion(current, input.version);
      // Lista de linhas: compara como conjunto (a ordem não muda nada).
      const sameCovers =
        input.alsoCovers !== undefined &&
        input.alsoCovers.length === current.alsoCovers.length &&
        input.alsoCovers.every((g) => current.alsoCovers.includes(g));
      const diff = diffFields<{
        name: string;
        abbreviation: string | null;
        route: string;
        cardGroup: string | null;
        alsoCovers: string[];
        sipniCode: string | null;
        immunizerType: string | null;
      }>(
        {
          name: current.name,
          abbreviation: current.abbreviation,
          route: current.route,
          cardGroup: current.cardGroup,
          alsoCovers: current.alsoCovers,
          sipniCode: current.sipniCode,
          immunizerType: current.immunizerType,
        },
        {
          name: input.name,
          abbreviation: input.abbreviation,
          route: input.route,
          cardGroup: input.cardGroup,
          alsoCovers: sameCovers ? undefined : input.alsoCovers,
          sipniCode: input.sipniCode,
          immunizerType: input.immunizerType,
        },
      );
      if (!diff) throw noChanges();
      let row: VaccineRow;
      try {
        row = await tx.vaccine.update({
          where: { id },
          data: {
            ...diff.after,
            ...(diff.after.name ? { nameKey: normalizeCatalogName(diff.after.name) } : {}),
            version: { increment: 1 },
            updatedBy: auth.user.id,
          },
          select: VACCINE_SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('catalog.name_duplicate');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'vaccine.updated',
          entityType: 'vaccine',
          entityId: id,
          entityLabel: row.name,
          changes: diff,
        },
        tx,
      );
      return toVaccine(row);
    });
  }

  async setVaccineStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<Vaccine> {
    return this.db.run(async (tx) => {
      const current = await this.lockVaccine(tx, id);
      assertVersion(current, version);
      if (current.status === status) return toVaccine(current);
      const row = await tx.vaccine.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
        select: VACCINE_SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'active' ? 'vaccine.reactivated' : 'vaccine.deactivated',
          entityType: 'vaccine',
          entityId: id,
          entityLabel: row.name,
        },
        tx,
      );
      return toVaccine(row);
    });
  }

  // ---------------------------------------------------------------- apresentações

  async listProducts(auth: RequestAuth, query: VaccineProductListQueryParsed): Promise<VaccineProductPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('vaccine_products', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.VaccineProductWhereInput[] = [];
      if (query.vaccineId) filters.push({ vaccineId: query.vaccineId });
      if (query.status) filters.push({ status: query.status });
      if (query.q) {
        const digits = onlyDigits(query.q);
        filters.push({
          OR: [
            { tradeName: ilike(query.q) },
            { manufacturer: ilike(query.q) },
            ...(digits.length >= 4
              ? [{ gtin: { contains: escapeLike(digits) } }, { anvisaRegistration: { contains: escapeLike(digits) } }]
              : []),
          ],
        });
      }
      if (after) {
        filters.push({ OR: [{ tradeName: { gt: after.name } }, { tradeName: after.name, id: { gt: after.id } }] });
      }
      const rows = await tx.vaccineProduct.findMany({
        where: { AND: filters },
        select: PRODUCT_SELECT,
        orderBy: [{ tradeName: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('vaccine_products', owner, { name: last.tradeName, id: last.id }),
      );
      return { items: page.items.map(toProduct), nextCursor: page.nextCursor };
    });
  }

  async getProduct(id: string): Promise<VaccineProduct> {
    const row = await this.db.run((tx) => tx.vaccineProduct.findUnique({ where: { id }, select: PRODUCT_SELECT }));
    if (!row) throw new ProblemException('resource.not_found');
    return toProduct(row);
  }

  /**
   * (0.69.0, ADR-0054) O que a última nota em XML diz da apresentação: a nota com o mesmo GTIN ou a que entrou no estoque
   * por um recebimento dela.
   */
  async productNoteHint(id: string): Promise<ItemNoteHint> {
    return this.db.run(async (tx) => {
      const product = await tx.vaccineProduct.findUnique({ where: { id }, select: { gtin: true } });
      if (!product) throw new ProblemException('resource.not_found');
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
           AND (lpad(i.gtin, 14, '0') = ${gtin14(product.gtin)}::text
                OR EXISTS (SELECT 1 FROM stock_receipts r
                             JOIN stock_receipt_items x ON x.tenant_id = r.tenant_id AND x.receipt_id = r.id
                            WHERE r.tenant_id = d.tenant_id AND r.invoice_key = d.access_key AND r.reversed_at IS NULL
                              AND x.product_id = ${id}::uuid AND x.invoice_item_number = i.item_number))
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

  async createProduct(
    auth: RequestAuth,
    client: ClientInfo,
    input: VaccineProductCreateInput,
  ): Promise<VaccineProduct> {
    return this.db.run(async (tx) => {
      const vaccine = await tx.vaccine.findUnique({ where: { id: input.vaccineId }, select: { status: true } });
      if (!vaccine) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'vaccineId', message: 'Selecione uma vacina cadastrada' }],
        });
      }
      if (vaccine.status !== 'active')
        throw new ProblemException('catalog.product_inactive', { errors: [VACCINE_INACTIVE] });
      const { vaccineId, ...fields } = input;
      let row: ProductRow;
      try {
        row = await tx.vaccineProduct.create({
          data: {
            tenantId: auth.session.tenantId,
            vaccineId,
            ...fields,
            createdBy: auth.user.id,
            updatedBy: auth.user.id,
          },
          select: PRODUCT_SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('catalog.gtin_duplicate');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'vaccine_product.created',
          entityType: 'vaccine_product',
          entityId: row.id,
          entityLabel: row.tradeName,
          changes: { vaccineId, ...fields },
        },
        tx,
      );
      return toProduct(row);
    });
  }

  async updateProduct(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: VaccineProductUpdateInput,
  ): Promise<VaccineProduct> {
    return this.db.run(async (tx) => {
      const current = await this.lockProduct(tx, id);
      assertVersion(current, input.version);
      const { version: _version, ...changes } = input;
      const diff = diffFields(productFields(current), changes);
      if (!diff) throw noChanges();
      if (current.firstUsedAt !== null && LOCKED_FIELDS.some((field) => field in diff.after)) {
        throw new ProblemException('catalog.locked_after_use');
      }
      const merged = { ...productFields(current), ...diff.after };
      if (merged.dosesPerVial > 1 && merged.openVialHours === null) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'openVialHours', message: 'Informe a validade depois de aberto (multidose)' }],
        });
      }
      if (merged.storageMinC >= merged.storageMaxC) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'storageMaxC', message: 'A máxima deve ser maior que a mínima' }],
        });
      }
      let row: ProductRow;
      try {
        row = await tx.vaccineProduct.update({
          where: { id },
          data: { ...diff.after, version: { increment: 1 }, updatedBy: auth.user.id },
          select: PRODUCT_SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('catalog.gtin_duplicate');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'vaccine_product.updated',
          entityType: 'vaccine_product',
          entityId: id,
          entityLabel: row.tradeName,
          changes: diff,
        },
        tx,
      );
      return toProduct(row);
    });
  }

  async setProductStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<VaccineProduct> {
    return this.db.run(async (tx) => {
      const current = await this.lockProduct(tx, id);
      assertVersion(current, version);
      if (current.status === status) return toProduct(current);
      if (status === 'active' && current.vaccine.status !== 'active') {
        throw new ProblemException('catalog.product_inactive', { errors: [VACCINE_INACTIVE] });
      }
      const row = await tx.vaccineProduct.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
        select: PRODUCT_SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'active' ? 'vaccine_product.reactivated' : 'vaccine_product.deactivated',
          entityType: 'vaccine_product',
          entityId: id,
          entityLabel: row.tradeName,
        },
        tx,
      );
      return toProduct(row);
    });
  }

  // ---------------------------------------------------------------- travas

  private async lockVaccine(tx: TenantTransactionClient, id: string): Promise<VaccineRow> {
    await tx.$queryRaw`SELECT id FROM vaccines WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.vaccine.findUnique({ where: { id }, select: VACCINE_SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  private async lockProduct(tx: TenantTransactionClient, id: string): Promise<ProductRow> {
    await tx.$queryRaw`SELECT id FROM vaccine_products WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.vaccineProduct.findUnique({ where: { id }, select: PRODUCT_SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }
}

/** PATCH sem nenhuma alteração (mesma regra do M02). */
export const noChanges = (): ProblemException =>
  new ProblemException('validation_failed', { errors: [{ path: '', message: 'Nenhuma alteração para salvar' }] });
