import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  CATALOG_ALIAS_KIND_LABELS,
  CATALOG_CLINICAL_FIELDS,
  CATALOG_IMAGE_MAX_BYTES,
  CATALOG_IMAGE_MAX_SIDE,
  CATALOG_IMAGE_MIN_SIDE,
  type CatalogAliasesUpdateRequestSchema,
  type CatalogAliasKind,
  type CatalogClinicalCreateRequestSchema,
  type CatalogClinicalSheet,
  type CatalogClinicalUpdateRequestSchema,
  type CatalogImage,
  type CatalogImageRights,
  type CatalogLeaflet,
  type CatalogLeafletRequestSchema,
  clinicalSheetGaps,
  normalizeCatalogName,
  type Vaccine,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { inspectImage } from '../brand/image-inspect.js';
import { dateColumn, dateOrNull, todayIn } from '../stock/stock-views.js';
import { productImageUrl } from './catalog-facts.service.js';
import { readSheets } from './catalog-sheets.js';
import { noChanges, toVaccine, VACCINE_SELECT } from './catalog.service.js';
import { stripImageMetadata } from './image-metadata.js';

type AliasesInput = z.output<typeof CatalogAliasesUpdateRequestSchema>;
type LeafletInput = z.output<typeof CatalogLeafletRequestSchema>;
type SheetCreateInput = z.output<typeof CatalogClinicalCreateRequestSchema>;
type SheetUpdateInput = z.output<typeof CatalogClinicalUpdateRequestSchema>;
type SheetRow = Prisma.VaccineClinicalSheetGetPayload<object>;

export interface CatalogImageFile {
  readonly contentType: string;
  readonly data: Uint8Array;
  readonly sha256: string;
}

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
/** A foto e a bula não têm `version`: vale o instante do que a pessoa viu na tela (nulo = não havia nada). */
function assertSeen(current: Date | null, seen: string | null): void {
  if ((current?.toISOString() ?? null) === (seen && new Date(seen).toISOString())) return;
  throw new ProblemException('resource.version_conflict', {
    errors: [{ path: 'seen', message: 'Este cadastro foi alterado por outra pessoa. Recarregue antes de salvar.' }],
  });
}
/** Como o nome alternativo fica no histórico. */
const aliasText = (a: { alias: string; kind: string }) =>
  `${a.alias} (${CATALOG_ALIAS_KIND_LABELS[a.kind as CatalogAliasKind].toLowerCase()})`;
const sheetData = (input: Omit<SheetUpdateInput, 'version'>) => ({
  indications: input.indications,
  ageRange: input.ageRange,
  doses: input.doses,
  intervals: input.intervals,
  administration: input.administration,
  precautions: input.precautions,
  sourceTitle: input.sourceTitle,
  sourceEdition: input.sourceEdition,
  sourceDate: input.sourceDate ? dateColumn(input.sourceDate) : null,
  sourceUrl: input.sourceUrl,
});

/**
 * O que a ficha do catálogo grava (ADR-0060 §2.8 a §2.10): nomes alternativos, foto, bula e as revisões da informação
 * clínica. O CRM nunca escreve nem sugere conteúdo clínico: só guarda o que a pessoa digitou, com a fonte, e publica
 * pela mão de quem tem registro profissional.
 */
@Injectable()
export class CatalogRecordsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  /** O documento é de hoje ou de antes, pelo dia da unidade de quem grava. */
  private assertNotFuture(auth: RequestAuth, path: string, date: string | null): void {
    const unit = auth.units.find((u) => u.id === (auth.requestUnitId ?? auth.activeUnitId)) ?? auth.units[0];
    if (date && date > todayIn(unit?.timezone ?? 'America/Sao_Paulo', this.clock.now()))
      throw fieldError(path, 'A data não pode ser no futuro');
  }

  // ---------------------------------------------------------------- nomes alternativos

  async updateAliases(auth: RequestAuth, client: ClientInfo, id: string, input: AliasesInput): Promise<Vaccine> {
    return this.db.run(async (tx) => {
      const vaccine = await this.lockVaccine(tx, id);
      assertVersion(vaccine, input.version);
      const wanted = new Map<string, AliasesInput['aliases'][number]>();
      input.aliases.forEach((item, index) => {
        const key = normalizeCatalogName(item.alias);
        const path = `aliases.${index}.alias`;
        if (key === vaccine.nameKey) throw fieldError(path, 'Este já é o nome oficial da vacina');
        if (wanted.has(key)) throw fieldError(path, 'Este nome está repetido na lista');
        wanted.set(key, item);
      });
      const current = await tx.vaccineAlias.findMany({ where: { vaccineId: id }, orderBy: { aliasKey: 'asc' } });
      const same = (a: (typeof current)[number]) => {
        const next = wanted.get(a.aliasKey);
        return next !== undefined && next.alias === a.alias && next.kind === a.kind;
      };
      // Quem já estava fica com a data e o autor de antes.
      const kept = new Set(current.filter(same).map((a) => a.aliasKey));
      const removed = current.filter((a) => !kept.has(a.aliasKey));
      const added = [...wanted].filter(([key]) => !kept.has(key));
      if (!removed.length && !added.length) throw noChanges();
      await tx.vaccineAlias.deleteMany({ where: { id: { in: removed.map((a) => a.id) } } });
      const at = this.clock.now();
      await tx.vaccineAlias.createMany({
        data: added.map(([aliasKey, item]) => ({
          tenantId: auth.session.tenantId,
          vaccineId: id,
          alias: item.alias,
          aliasKey,
          kind: item.kind,
          createdAt: at,
          createdBy: auth.user.id,
        })),
      });
      const row = await tx.vaccine.update({
        where: { id },
        data: { version: { increment: 1 }, updatedBy: auth.user.id },
        select: VACCINE_SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'vaccine.aliases_updated',
          entityType: 'vaccine',
          entityId: id,
          entityLabel: row.name,
          changes: {
            before: { aliases: current.map(aliasText) },
            after: { aliases: input.aliases.map(aliasText) },
          },
        },
        tx,
      );
      return toVaccine(row);
    });
  }

  private async lockVaccine(tx: TenantTransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM vaccines WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.vaccine.findUnique({
      where: { id },
      select: { id: true, name: true, nameKey: true, version: true },
    });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  private async lockProduct(tx: TenantTransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM vaccine_products WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.vaccineProduct.findUnique({ where: { id }, select: { id: true, tradeName: true } });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  // ---------------------------------------------------------------- foto

  async image(id: string): Promise<CatalogImageFile | null> {
    const row = await this.db.run((tx) =>
      tx.vaccineProductImage.findFirst({
        where: { productId: id },
        select: { contentType: true, data: true, sha256: true },
      }),
    );
    return row;
  }

  /**
   * Troca a foto: o tipo declarado precisa bater com o dos bytes. SVG não é aceito (pode levar script). O que o celular
   * grava junto (lugar, hora, aparelho) sai antes de guardar.
   */
  async replaceImage(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    { rights, seen = null }: { rights: CatalogImageRights; seen?: string | null | undefined },
    declaredType: string | undefined,
    body: unknown,
  ): Promise<CatalogImage> {
    const sent = Buffer.isBuffer(body) && body.length > 0 && body.length <= CATALOG_IMAGE_MAX_BYTES ? body : null;
    const info = sent && inspectImage(sent);
    const bytes = info && stripImageMetadata(sent, info.type);
    const type = (declaredType ?? '').split(';')[0]!.trim().toLowerCase();
    const fits = (side: number) => side >= CATALOG_IMAGE_MIN_SIDE && side <= CATALOG_IMAGE_MAX_SIDE;
    if (!bytes || !info || info.type !== type || !fits(info.width) || !fits(info.height))
      throw new ProblemException('catalog.image_invalid');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const product = await this.lockProduct(tx, id);
      const before = await tx.vaccineProductImage.findFirst({ where: { productId: id }, select: { updatedAt: true } });
      assertSeen(before?.updatedAt ?? null, seen);
      const at = this.clock.now();
      const data = {
        contentType: info.type,
        data: new Uint8Array(bytes),
        sizeBytes: bytes.length,
        sha256,
        width: info.width,
        height: info.height,
        rights,
        updatedAt: at,
        updatedBy: auth.user.id,
      };
      await tx.vaccineProductImage.upsert({
        where: { tenantId_productId: { tenantId, productId: id } },
        create: { tenantId, productId: id, ...data },
        update: data,
        select: { productId: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'vaccine_product.image_updated',
          entityType: 'vaccine_product',
          entityId: id,
          entityLabel: product.tradeName,
          changes: { rights, sha256 },
        },
        tx,
      );
      return {
        url: productImageUrl(id, sha256),
        rights,
        updated: { at: at.toISOString(), userId: auth.user.id, name: auth.user.name },
      };
    });
  }

  async removeImage(auth: RequestAuth, client: ClientInfo, id: string, seen: string): Promise<void> {
    await this.db.run(async (tx) => {
      const product = await this.lockProduct(tx, id);
      const row = await tx.vaccineProductImage.findFirst({
        where: { productId: id },
        select: { sha256: true, updatedAt: true },
      });
      if (!row) throw new ProblemException('resource.not_found');
      assertSeen(row.updatedAt, seen);
      await tx.vaccineProductImage.deleteMany({ where: { productId: id } });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'vaccine_product.image_removed',
          entityType: 'vaccine_product',
          entityId: id,
          entityLabel: product.tradeName,
          changes: { sha256: row.sha256 },
        },
        tx,
      );
    });
  }

  // ---------------------------------------------------------------- bula

  async saveLeaflet(auth: RequestAuth, client: ClientInfo, id: string, input: LeafletInput): Promise<CatalogLeaflet> {
    this.assertNotFuture(auth, 'documentDate', input.documentDate);
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const product = await this.lockProduct(tx, id);
      const before = await tx.vaccineProductLeaflet.findFirst({ where: { productId: id } });
      assertSeen(before?.verifiedAt ?? null, input.seen);
      const at = this.clock.now();
      const data = {
        url: input.url,
        edition: input.edition,
        documentDate: input.documentDate ? dateColumn(input.documentDate) : null,
        verifiedAt: at,
        verifiedBy: auth.user.id,
      };
      await tx.vaccineProductLeaflet.upsert({
        where: { tenantId_productId: { tenantId, productId: id } },
        create: { tenantId, productId: id, ...data },
        update: data,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'vaccine_product.leaflet_updated',
          entityType: 'vaccine_product',
          entityId: id,
          entityLabel: product.tradeName,
          changes: {
            before: {
              url: before?.url ?? null,
              edition: before?.edition ?? null,
              documentDate: dateOrNull(before?.documentDate ?? null),
            },
            after: { url: input.url, edition: input.edition, documentDate: input.documentDate },
          },
        },
        tx,
      );
      return {
        url: input.url,
        edition: input.edition,
        documentDate: input.documentDate,
        verified: { at: at.toISOString(), userId: auth.user.id, name: auth.user.name },
      };
    });
  }

  async removeLeaflet(auth: RequestAuth, client: ClientInfo, id: string, seen: string): Promise<void> {
    await this.db.run(async (tx) => {
      const product = await this.lockProduct(tx, id);
      const row = await tx.vaccineProductLeaflet.findFirst({ where: { productId: id } });
      if (!row) throw new ProblemException('resource.not_found');
      assertSeen(row.verifiedAt, seen);
      await tx.vaccineProductLeaflet.deleteMany({ where: { productId: id } });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'vaccine_product.leaflet_removed',
          entityType: 'vaccine_product',
          entityId: id,
          entityLabel: product.tradeName,
          changes: { url: row.url, edition: row.edition, documentDate: dateOrNull(row.documentDate) },
        },
        tx,
      );
    });
  }

  // ---------------------------------------------------------------- ficha clínica

  async createSheet(
    auth: RequestAuth,
    client: ClientInfo,
    vaccineId: string,
    input: SheetCreateInput,
  ): Promise<CatalogClinicalSheet> {
    this.assertNotFuture(auth, 'sourceDate', input.sourceDate);
    return this.db.run(async (tx) => {
      const vaccine = await this.lockVaccine(tx, vaccineId);
      const { productId } = input;
      if (
        productId &&
        !(await tx.vaccineProduct.findFirst({ where: { id: productId, vaccineId }, select: { id: true } }))
      )
        throw fieldError('productId', 'Selecione uma apresentação desta vacina');
      const last = await tx.vaccineClinicalSheet.findFirst({
        where: { vaccineId, productId },
        orderBy: { revision: 'desc' },
        select: { revision: true },
      });
      const at = this.clock.now();
      let row: SheetRow;
      try {
        row = await tx.vaccineClinicalSheet.create({
          data: {
            tenantId: auth.session.tenantId,
            vaccineId,
            productId,
            revision: (last?.revision ?? 0) + 1,
            ...sheetData(input),
            createdAt: at,
            createdBy: auth.user.id,
            updatedAt: at,
            updatedBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('catalog.sheet_open');
        throw error;
      }
      return this.recorded(tx, auth, client, row, 'vaccine_sheet.drafted', vaccine.name);
    });
  }

  async updateSheet(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: SheetUpdateInput,
  ): Promise<CatalogClinicalSheet> {
    this.assertNotFuture(auth, 'sourceDate', input.sourceDate);
    return this.change(auth, client, id, input.version, ['draft'], async (tx, sheet, stamp) => {
      const next = sheetData(input);
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((key) =>
        key === 'sourceDate' ? dateOrNull(next.sourceDate) !== dateOrNull(sheet.sourceDate) : next[key] !== sheet[key],
      );
      if (!changed.length) throw noChanges();
      const row = await tx.vaccineClinicalSheet.update({ where: { id }, data: { ...next, ...stamp } });
      return { row, action: 'vaccine_sheet.updated', extra: { fieldsChanged: changed } };
    });
  }

  async submitSheet(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<CatalogClinicalSheet> {
    return this.change(auth, client, id, version, ['draft'], async (tx, sheet, stamp) => {
      const gaps = clinicalSheetGaps({
        content: Object.fromEntries(CATALOG_CLINICAL_FIELDS.map((f) => [f, sheet[f]])) as Record<
          (typeof CATALOG_CLINICAL_FIELDS)[number],
          string | null
        >,
        sourceTitle: sheet.sourceTitle,
        sourceDate: dateOrNull(sheet.sourceDate),
      });
      if (gaps.length)
        throw new ProblemException('catalog.sheet_incomplete', {
          errors: gaps.map((path) => ({
            path,
            message: path === 'content' ? 'Preencha ao menos um campo da ficha' : 'Informe a fonte e a data dela',
          })),
        });
      const row = await tx.vaccineClinicalSheet.update({
        where: { id },
        data: {
          ...stamp,
          status: 'in_review',
          submittedAt: stamp.updatedAt,
          submittedBy: auth.user.id,
          returnedAt: null,
          returnedBy: null,
          returnReason: null,
        },
      });
      return { row, action: 'vaccine_sheet.submitted' };
    });
  }

  async returnSheet(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: { version: number; reason: string },
  ): Promise<CatalogClinicalSheet> {
    return this.change(auth, client, id, input.version, ['in_review'], async (tx, _sheet, stamp) => {
      const row = await tx.vaccineClinicalSheet.update({
        where: { id },
        data: {
          ...stamp,
          status: 'draft',
          submittedAt: null,
          submittedBy: null,
          returnedAt: stamp.updatedAt,
          returnedBy: auth.user.id,
          returnReason: input.reason,
        },
      });
      return { row, action: 'vaccine_sheet.returned' };
    });
  }

  /** Publica com o registro profissional de quem publica. A publicada anterior da mesma ficha vira "substituída". */
  async publishSheet(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
  ): Promise<CatalogClinicalSheet> {
    return this.change(auth, client, id, version, ['in_review'], async (tx, sheet, stamp) => {
      const registry = await tx.professionalRegistry.findFirst({
        where: { userId: auth.user.id },
        select: { council: true, number: true, uf: true },
      });
      if (!registry) throw new ProblemException('catalog.registry_required');
      const previous = await tx.vaccineClinicalSheet.findFirst({
        where: { vaccineId: sheet.vaccineId, productId: sheet.productId, status: 'published' },
        select: { id: true, revision: true },
      });
      if (previous)
        await tx.vaccineClinicalSheet.update({ where: { id: previous.id }, data: { ...stamp, status: 'superseded' } });
      const row = await tx.vaccineClinicalSheet.update({
        where: { id },
        data: {
          ...stamp,
          status: 'published',
          publishedAt: stamp.updatedAt,
          publishedBy: auth.user.id,
          publishedCouncil: registry.council,
          publishedNumber: registry.number,
          publishedUf: registry.uf,
        },
      });
      return {
        row,
        action: 'vaccine_sheet.published',
        extra: {
          sourceTitle: sheet.sourceTitle,
          sourceDate: dateOrNull(sheet.sourceDate),
          council: registry.council,
          replacedRevision: previous?.revision ?? null,
        },
      };
    });
  }

  async discardSheet(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
  ): Promise<CatalogClinicalSheet> {
    return this.change(auth, client, id, version, ['draft', 'in_review'], async (tx, _sheet, stamp) => {
      const row = await tx.vaccineClinicalSheet.update({ where: { id }, data: { ...stamp, status: 'discarded' } });
      return { row, action: 'vaccine_sheet.discarded' };
    });
  }

  /** Trava a vacina (todas as fichas dela andam em fila), confere a versão e a etapa e grava o passo com a auditoria. */
  private async change(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    from: readonly string[],
    step: (
      tx: TenantTransactionClient,
      sheet: SheetRow,
      stamp: { version: { increment: 1 }; updatedAt: Date; updatedBy: string },
    ) => Promise<{ row: SheetRow; action: SheetAction; extra?: Record<string, unknown> }>,
  ): Promise<CatalogClinicalSheet> {
    return this.db.run(async (tx) => {
      const found = await tx.vaccineClinicalSheet.findUnique({ where: { id }, select: { vaccineId: true } });
      if (!found) throw new ProblemException('resource.not_found');
      const vaccine = await this.lockVaccine(tx, found.vaccineId);
      const sheet = await tx.vaccineClinicalSheet.findUniqueOrThrow({ where: { id } });
      assertVersion(sheet, version);
      if (!from.includes(sheet.status)) throw new ProblemException('catalog.sheet_transition');
      const stamp = { version: { increment: 1 }, updatedAt: this.clock.now(), updatedBy: auth.user.id } as const;
      const { row, action, extra } = await step(tx, sheet, stamp);
      return this.recorded(tx, auth, client, row, action, vaccine.name, extra);
    });
  }

  /** O texto clínico e o motivo da devolução ficam na ficha, fora da auditoria. */
  private async recorded(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: SheetRow,
    action: SheetAction,
    vaccineName: string,
    extra: Record<string, unknown> = {},
  ): Promise<CatalogClinicalSheet> {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action,
        entityType: 'vaccine_sheet',
        entityId: row.id,
        entityLabel: vaccineName,
        changes: { vaccineId: row.vaccineId, productId: row.productId, revision: row.revision, ...extra },
      },
      tx,
    );
    return (await readSheets(tx, { id: row.id }))[0]!;
  }
}

type SheetAction =
  | 'vaccine_sheet.drafted'
  | 'vaccine_sheet.updated'
  | 'vaccine_sheet.submitted'
  | 'vaccine_sheet.returned'
  | 'vaccine_sheet.published'
  | 'vaccine_sheet.discarded';

export type { AliasesInput, LeafletInput, SheetCreateInput, SheetUpdateInput };
