import { packageOffers } from './package-offers.js';
import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  normalizeCatalogName,
  type PackageTerm,
  type PackageTermDraftRequestSchema,
  type PackageTermList,
  type PackageTermStatus,
  type VaccineCardGroup,
  type VaccinePackage,
  type VaccinePackageCreateRequestSchema,
  type VaccinePackageDetail,
  type VaccinePackageItemRequestSchema,
  type VaccinePackageListQuerySchema,
  type VaccinePackagePage,
  type VaccinePackageUpdateRequestSchema,
  type VaccinePackageVersion,
  type VaccinePackageVersionCreateRequestSchema,
  type VaccinePackageDuplicateRequestSchema,
  type VaccinePackagePricing,
  centsToMoney,
  effectiveDiscountPercent,
  moneyToCents,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { escapeLike } from '../../core/db/search.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { currentPrices, priceKey } from '../sales/sales-config.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

export type VaccinePackageCreateInput = z.output<typeof VaccinePackageCreateRequestSchema>;
export type VaccinePackageUpdateInput = z.output<typeof VaccinePackageUpdateRequestSchema>;
export type VaccinePackageVersionCreateInput = z.output<typeof VaccinePackageVersionCreateRequestSchema>;
export type VaccinePackageListQueryParsed = z.output<typeof VaccinePackageListQuerySchema>;
export type PackageTermDraftInput = z.output<typeof PackageTermDraftRequestSchema>;
type ItemInput = z.output<typeof VaccinePackageItemRequestSchema>;
/** (C-25, Q1 e Q2) Condições comerciais gravadas na versão. */
interface Conditions {
  readonly usageMonths: number | null;
  readonly unitIds: readonly string[];
}
export type VaccinePackageDuplicateInput = z.output<typeof VaccinePackageDuplicateRequestSchema>;

type PackageRow = Prisma.VaccinePackageGetPayload<object>;
type VersionRow = Prisma.VaccinePackageVersionGetPayload<object>;
type ItemRow = Prisma.VaccinePackageItemGetPayload<object>;
type TermRow = Prisma.PackageTermGetPayload<object>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

/** Composição gravada na auditoria (sem dado pessoal). */
const auditItems = (items: readonly ItemInput[], names: ReadonlyMap<string, string>) =>
  items.map((i) => ({
    vaccineId: i.vaccineId,
    vaccineName: names.get(i.vaccineId) ?? '',
    doses: i.doses,
    intervalDays: i.intervalDays,
  }));

const sameComposition = (current: readonly ItemRow[], next: readonly ItemInput[]): boolean =>
  current.length === next.length &&
  current
    .slice()
    .sort((a, b) => a.position - b.position)
    .every((c, i) => {
      const n = next[i]!;
      return c.vaccineId === n.vaccineId && c.doses === n.doses && c.intervalDays === n.intervalDays;
    });

/**
 * M09 Pacotes, C-18 (ADR-0016): catálogo da rede com a composição versionada e o termo do pacote.
 * A venda do pacote (preço, rateio e direitos de dose) chega na C-19.
 */
@Injectable()
export class PackagesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- catálogo

  async list(auth: RequestAuth, query: VaccinePackageListQueryParsed): Promise<VaccinePackagePage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('vaccine_packages', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.VaccinePackageWhereInput[] = [];
      if (query.status) filters.push({ status: query.status });
      if (query.q) {
        const key = normalizeCatalogName(query.q);
        if (key) filters.push({ nameKey: { contains: escapeLike(key) } });
      }
      if (after) filters.push({ OR: [{ nameKey: { gt: after.name } }, { nameKey: after.name, id: { gt: after.id } }] });
      const rows = await tx.vaccinePackage.findMany({
        where: { AND: filters },
        orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('vaccine_packages', owner, { name: last.nameKey, id: last.id }),
      );
      const versions = await this.versionsOf(
        tx,
        page.items.map((p) => p.id),
        true,
      );
      return {
        items: page.items.map((p) => toPackage(p, versions.get(p.id)![0]!)),
        nextCursor: page.nextCursor,
      };
    });
  }

  async get(id: string): Promise<VaccinePackageDetail> {
    return this.db.run((tx) => this.detail(tx, id));
  }

  async create(auth: RequestAuth, client: ClientInfo, input: VaccinePackageCreateInput): Promise<VaccinePackageDetail> {
    return this.db.run(async (tx) => {
      const names = await this.assertVaccines(tx, input.items);
      const now = this.clock.now();
      let row: PackageRow;
      try {
        row = await tx.vaccinePackage.create({
          data: {
            tenantId: auth.session.tenantId,
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            description: input.description,
            ageFromMonths: input.ageFromMonths,
            ageToMonths: input.ageToMonths,
            createdAt: now,
            createdBy: auth.user.id,
            updatedAt: now,
            updatedBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('package.name_duplicate');
        throw error;
      }
      await this.assertUnits(tx, input.unitIds);
      await this.insertVersion(tx, auth, row.id, 1, input.items, input, now);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'package.created',
          entityType: 'vaccine_package',
          entityId: row.id,
          entityLabel: row.name,
          changes: {
            name: row.name,
            ageFromMonths: row.ageFromMonths,
            ageToMonths: row.ageToMonths,
            items: auditItems(input.items, names),
            usageMonths: input.usageMonths,
            unitIds: input.unitIds,
          },
        },
        tx,
      );
      return this.detail(tx, row.id);
    });
  }

  async update(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: VaccinePackageUpdateInput,
  ): Promise<VaccinePackageDetail> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, input.version);
      let row: PackageRow;
      try {
        row = await tx.vaccinePackage.update({
          where: { id },
          data: {
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            description: input.description,
            ageFromMonths: input.ageFromMonths,
            ageToMonths: input.ageToMonths,
            version: { increment: 1 },
            updatedAt: this.clock.now(),
            updatedBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('package.name_duplicate');
        throw error;
      }
      const fields = (r: PackageRow) => ({
        name: r.name,
        description: r.description,
        ageFromMonths: r.ageFromMonths,
        ageToMonths: r.ageToMonths,
      });
      const changes = diffFields(fields(current), fields(row));
      if (changes) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'package.updated',
            entityType: 'vaccine_package',
            entityId: row.id,
            entityLabel: row.name,
            changes,
          },
          tx,
        );
      }
      return this.detail(tx, id);
    });
  }

  async setStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<VaccinePackageDetail> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, version);
      const row = await tx.vaccinePackage.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedAt: this.clock.now(), updatedBy: auth.user.id },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'inactive' ? 'package.deactivated' : 'package.reactivated',
          entityType: 'vaccine_package',
          entityId: row.id,
          entityLabel: row.name,
        },
        tx,
      );
      return this.detail(tx, id);
    });
  }

  /** Composição nova: a próxima versão. As vendas já feitas continuam com a versão delas (C-19). */
  async createVersion(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: VaccinePackageVersionCreateInput,
  ): Promise<VaccinePackageDetail> {
    return this.db.run(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, input.version);
      const last = await tx.vaccinePackageVersion.findFirstOrThrow({
        where: { packageId: id },
        orderBy: { number: 'desc' },
      });
      const lastItems = await tx.vaccinePackageItem.findMany({ where: { versionId: last.id } });
      const sameConditions =
        last.usageMonths === input.usageMonths && [...last.unitIds].sort().join() === [...input.unitIds].sort().join();
      if (sameComposition(lastItems, input.items) && sameConditions) {
        throw fieldError('items', 'A composição e as condições são iguais às da versão atual');
      }
      await this.assertUnits(tx, input.unitIds);
      const names = await this.assertVaccines(tx, input.items);
      const now = this.clock.now();
      const number = last.number + 1;
      await this.insertVersion(tx, auth, id, number, input.items, input, now);
      const row = await tx.vaccinePackage.update({
        where: { id },
        data: { version: { increment: 1 }, updatedAt: now, updatedBy: auth.user.id },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'package.version_created',
          entityType: 'vaccine_package',
          entityId: row.id,
          entityLabel: row.name,
          changes: {
            number,
            items: auditItems(input.items, names),
            usageMonths: input.usageMonths,
            unitIds: input.unitIds,
          },
        },
        tx,
      );
      return this.detail(tx, id);
    });
  }

  // ---------------------------------------------------------------- termo do pacote (P9)

  /** Publicados; rascunhos só para quem tem `packages.manage` (rede). Versão decrescente. */
  async listTerms(auth: RequestAuth): Promise<PackageTermList> {
    const withDrafts = networkPermissions(auth.grants).includes('packages.manage');
    return this.db.run(async (tx) => {
      const rows = await tx.packageTerm.findMany({
        where: withDrafts ? {} : { status: 'published' },
        orderBy: { version: 'desc' },
      });
      return { items: await this.toTerms(tx, rows) };
    });
  }

  async draftTerm(auth: RequestAuth, client: ClientInfo, input: PackageTermDraftInput): Promise<PackageTerm> {
    return this.db.run(async (tx) => {
      // Uma versão por vez na rede (a constraint única é a última barreira).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('package_terms', 0))`;
      const last = await tx.packageTerm.aggregate({ _max: { version: true } });
      const version = (last._max.version ?? 0) + 1;
      const row = await tx.packageTerm.create({
        data: {
          tenantId: auth.session.tenantId,
          version,
          status: 'draft',
          body: input.body,
          createdAt: this.clock.now(),
          createdBy: auth.user.id,
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'package_term.drafted',
          entityType: 'package_term',
          entityId: row.id,
          entityLabel: `v${version}`,
          changes: { version },
        },
        tx,
      );
      return (await this.toTerms(tx, [row]))[0]!;
    });
  }

  /** Rascunho → publicado. Publicar de novo devolve o termo como está. */
  async publishTerm(auth: RequestAuth, client: ClientInfo, id: string): Promise<PackageTerm> {
    return this.db.run(async (tx) => {
      const locked = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM package_terms WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) throw new ProblemException('resource.not_found');
      const term = await tx.packageTerm.findUniqueOrThrow({ where: { id } });
      if (term.status === 'published') return (await this.toTerms(tx, [term]))[0]!;
      const now = this.clock.now();
      const row = await tx.packageTerm.update({
        where: { id },
        data: {
          status: 'published',
          publishedAt: now < term.createdAt ? term.createdAt : now,
          publishedBy: auth.user.id,
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'package_term.published',
          entityType: 'package_term',
          entityId: id,
          entityLabel: `v${term.version}`,
          changes: { version: term.version },
        },
        tx,
      );
      return (await this.toTerms(tx, [row]))[0]!;
    });
  }

  // ---------------------------------------------------------------- auxiliares

  /** (Q1) Unidades autorizadas: unidades ativas da rede (o mesmo CNPJ da venda é conferido no uso). */
  private async assertUnits(tx: TenantTransactionClient, unitIds: readonly string[]): Promise<void> {
    if (unitIds.length === 0) return;
    const found = await tx.unit.findMany({
      where: { id: { in: [...unitIds] }, status: 'active' },
      select: { id: true },
    });
    const ok = new Set(found.map((u) => u.id));
    unitIds.forEach((uid, i) => {
      if (!ok.has(uid)) throw fieldError(`unitIds.${String(i)}`, 'Selecione uma unidade ativa da rede');
    });
  }

  /** Pacote novo a partir da versão atual de outro: a mesma composição e as mesmas condições, com outro nome. */
  async duplicate(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: VaccinePackageDuplicateInput,
  ): Promise<VaccinePackageDetail> {
    return this.db.run(async (tx) => {
      const source = await tx.vaccinePackage.findUnique({ where: { id } });
      if (!source) throw new ProblemException('resource.not_found');
      const last = await tx.vaccinePackageVersion.findFirstOrThrow({
        where: { packageId: id },
        orderBy: { number: 'desc' },
      });
      const items = await tx.vaccinePackageItem.findMany({
        where: { versionId: last.id },
        orderBy: { position: 'asc' },
      });
      const names = await this.assertVaccines(
        tx,
        items.map((i) => ({ vaccineId: i.vaccineId, doses: i.doses, intervalDays: i.intervalDays })),
      );
      const now = this.clock.now();
      let row: PackageRow;
      try {
        row = await tx.vaccinePackage.create({
          data: {
            tenantId: auth.session.tenantId,
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            description: source.description,
            ageFromMonths: source.ageFromMonths,
            ageToMonths: source.ageToMonths,
            createdAt: now,
            createdBy: auth.user.id,
            updatedAt: now,
            updatedBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('package.name_duplicate');
        throw error;
      }
      const itemInputs = items.map((i) => ({ vaccineId: i.vaccineId, doses: i.doses, intervalDays: i.intervalDays }));
      await this.insertVersion(
        tx,
        auth,
        row.id,
        1,
        itemInputs,
        { usageMonths: last.usageMonths, unitIds: last.unitIds },
        now,
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'package.created',
          entityType: 'vaccine_package',
          entityId: row.id,
          entityLabel: row.name,
          changes: {
            name: row.name,
            ageFromMonths: row.ageFromMonths,
            ageToMonths: row.ageToMonths,
            items: auditItems(itemInputs, names),
            usageMonths: last.usageMonths,
            unitIds: last.unitIds,
            duplicatedFromId: id,
          },
        },
        tx,
      );
      return this.detail(tx, row.id);
    });
  }

  /** Resumo comercial na unidade, pela versão atual: avulso × doses, a soma, o preço do pacote e o desconto. */
  async offers(auth: RequestAuth, unitId: string) {
    return this.db.run((tx) => packageOffers(tx, auth, unitId, this.clock.now()));
  }
  async pricing(auth: RequestAuth, id: string, unitId: string): Promise<VaccinePackagePricing> {
    if (!auth.units.some((u) => u.id === unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade a que você tem acesso');
    }
    return this.db.run(async (tx) => {
      const pkg = await tx.vaccinePackage.findUnique({ where: { id }, select: { id: true } });
      if (!pkg) throw new ProblemException('resource.not_found');
      const version = (await this.versionsOf(tx, [id], true)).get(id)![0]!;
      const prices = await currentPrices(tx, unitId, this.clock.now());
      const items = version.items.map((i) => {
        const unit = prices.get(priceKey('vaccine', i.vaccineId))?.price ?? null;
        return {
          position: i.position,
          vaccineId: i.vaccineId,
          vaccineName: i.vaccineName,
          doses: i.doses,
          unitPrice: unit,
          subtotal: unit === null ? null : centsToMoney(moneyToCents(unit) * BigInt(i.doses)),
        };
      });
      const packagePrice = prices.get(priceKey('package', id))?.price ?? null;
      const complete = items.every((i) => i.subtotal !== null);
      const listCents = complete ? items.reduce((sum, i) => sum + moneyToCents(i.subtotal!), 0n) : null;
      // Desconto do pacote sobre o avulso; um pacote mais caro que o avulso mostra desconto zero.
      const raw = listCents !== null && packagePrice !== null ? listCents - moneyToCents(packagePrice) : null;
      const discountCents = raw === null ? null : raw > 0n ? raw : 0n;
      return {
        packageId: id,
        unitId,
        versionNumber: version.number,
        items,
        listTotal: listCents === null ? null : centsToMoney(listCents),
        packagePrice,
        discount: discountCents === null ? null : centsToMoney(discountCents),
        discountPercent:
          discountCents === null || listCents === null ? null : effectiveDiscountPercent(discountCents, listCents),
      };
    });
  }

  private async lock(tx: TenantTransactionClient, id: string): Promise<PackageRow> {
    // Trava antes de conferir a versão: duas edições da mesma versão não passam juntas.
    await tx.$queryRaw`SELECT id FROM vaccine_packages WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.vaccinePackage.findUnique({ where: { id } });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  /** Vacinas ativas e com linha do cartão (a troca da C-19 é pela linha, P6). Devolve os nomes. */
  private async assertVaccines(tx: TenantTransactionClient, items: readonly ItemInput[]): Promise<Map<string, string>> {
    const vaccines = await tx.vaccine.findMany({
      where: { id: { in: items.map((i) => i.vaccineId) } },
      select: { id: true, name: true, status: true, cardGroup: true },
    });
    const byId = new Map(vaccines.map((v) => [v.id, v]));
    items.forEach((item, i) => {
      const v = byId.get(item.vaccineId);
      if (!v || v.status !== 'active') throw fieldError(`items.${i}.vaccineId`, 'Selecione uma vacina ativa');
      if (!v.cardGroup) {
        throw fieldError(`items.${i}.vaccineId`, 'Esta vacina ainda não tem linha do cartão; defina-a no catálogo');
      }
    });
    return new Map(vaccines.map((v) => [v.id, v.name]));
  }

  private async insertVersion(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    packageId: string,
    number: number,
    items: readonly ItemInput[],
    conditions: Conditions,
    now: Date,
  ): Promise<void> {
    const version = await tx.vaccinePackageVersion.create({
      data: {
        tenantId: auth.session.tenantId,
        packageId,
        number,
        usageMonths: conditions.usageMonths,
        unitIds: [...conditions.unitIds],
        createdAt: now,
        createdBy: auth.user.id,
      },
      select: { id: true },
    });
    await tx.vaccinePackageItem.createMany({
      data: items.map((item, i) => ({
        tenantId: auth.session.tenantId,
        versionId: version.id,
        position: i + 1,
        vaccineId: item.vaccineId,
        doses: item.doses,
        intervalDays: item.intervalDays,
      })),
    });
  }

  private async detail(tx: TenantTransactionClient, id: string): Promise<VaccinePackageDetail> {
    const row = await tx.vaccinePackage.findUnique({ where: { id } });
    if (!row) throw new ProblemException('resource.not_found');
    const versions = (await this.versionsOf(tx, [id], false)).get(id)!;
    return { ...toPackage(row, versions[0]!), versions };
  }

  /** Versões de cada pacote, da mais nova para a mais antiga (`onlyCurrent`: só a mais nova). */
  private async versionsOf(
    tx: TenantTransactionClient,
    packageIds: readonly string[],
    onlyCurrent: boolean,
  ): Promise<Map<string, VaccinePackageVersion[]>> {
    const out = new Map<string, VaccinePackageVersion[]>();
    if (packageIds.length === 0) return out;
    let versions: VersionRow[] = await tx.vaccinePackageVersion.findMany({
      where: { packageId: { in: [...packageIds] } },
      orderBy: [{ packageId: 'asc' }, { number: 'desc' }],
    });
    if (onlyCurrent) {
      const seen = new Set<string>();
      versions = versions.filter((v) => !seen.has(v.packageId) && !!seen.add(v.packageId));
    }
    const items = await tx.vaccinePackageItem.findMany({
      where: { versionId: { in: versions.map((v) => v.id) } },
      orderBy: [{ versionId: 'asc' }, { position: 'asc' }],
    });
    const [vaccines, users, units] = await Promise.all([
      tx.vaccine.findMany({
        where: { id: { in: [...new Set(items.map((i) => i.vaccineId))] } },
        select: { id: true, name: true, cardGroup: true },
      }),
      tx.user.findMany({
        where: { id: { in: [...new Set(versions.map((v) => v.createdBy))] } },
        select: { id: true, name: true },
      }),
      tx.unit.findMany({
        where: { id: { in: [...new Set(versions.flatMap((v) => v.unitIds))] } },
        select: { id: true, name: true },
      }),
    ]);
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    const vaccine = new Map(vaccines.map((v) => [v.id, v]));
    const user = new Map(users.map((u) => [u.id, u.name]));
    const itemsOf = new Map<string, ItemRow[]>();
    for (const item of items) itemsOf.set(item.versionId, [...(itemsOf.get(item.versionId) ?? []), item]);
    for (const v of versions) {
      const own = itemsOf.get(v.id) ?? [];
      const view: VaccinePackageVersion = {
        id: v.id,
        number: v.number,
        items: own.map((i) => ({
          position: i.position,
          vaccineId: i.vaccineId,
          vaccineName: vaccine.get(i.vaccineId)?.name ?? '',
          cardGroup: (vaccine.get(i.vaccineId)?.cardGroup ?? null) as VaccineCardGroup | null,
          doses: i.doses,
          intervalDays: i.intervalDays,
        })),
        totalDoses: own.reduce((sum, i) => sum + i.doses, 0),
        usageMonths: v.usageMonths,
        units: v.unitIds.map((uid) => ({ id: uid, name: unitName.get(uid) ?? '' })),
        created: { at: v.createdAt.toISOString(), userId: v.createdBy, name: user.get(v.createdBy) ?? '' },
      };
      out.set(v.packageId, [...(out.get(v.packageId) ?? []), view]);
    }
    return out;
  }

  private async toTerms(tx: TenantTransactionClient, rows: readonly TermRow[]): Promise<PackageTerm[]> {
    const [latest, users] = await Promise.all([
      tx.packageTerm.aggregate({ where: { status: 'published' }, _max: { version: true } }),
      tx.user.findMany({
        where: { id: { in: [...new Set(rows.flatMap((r) => [r.createdBy, r.publishedBy ?? r.createdBy]))] } },
        select: { id: true, name: true },
      }),
    ]);
    const user = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((r) => ({
      id: r.id,
      version: r.version,
      status: r.status as PackageTermStatus,
      body: r.body,
      current: r.status === 'published' && latest._max.version === r.version,
      created: { at: r.createdAt.toISOString(), userId: r.createdBy, name: user.get(r.createdBy) ?? '' },
      published:
        r.publishedAt && r.publishedBy
          ? { at: r.publishedAt.toISOString(), userId: r.publishedBy, name: user.get(r.publishedBy) ?? '' }
          : null,
    }));
  }
}

const toPackage = (row: PackageRow, current: VaccinePackageVersion): VaccinePackage => ({
  id: row.id,
  name: row.name,
  description: row.description,
  ageFromMonths: row.ageFromMonths,
  ageToMonths: row.ageToMonths,
  status: row.status as ActiveStatus,
  version: row.version,
  current,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
