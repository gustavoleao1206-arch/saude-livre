import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type AccountingLegalEntity,
  centsToMoney,
  depreciationOf,
  depreciationYears,
  FISCAL_EXPORTS_PER_HOUR,
  type FixedAsset,
  type FixedAssetCreateRequestSchema,
  type FixedAssetDisposalRequest,
  type FixedAssetDisposalKind,
  type FixedAssetExportQuery,
  type FixedAssetKind,
  type FixedAssetMoveRequest,
  type FixedAssetOptions,
  type FixedAssetPage,
  type FixedAssetQueryParsed,
  type FixedAssetReasonRequest,
  type FixedAssetRow,
  type FixedAssetSource,
  type FixedAssetUpdateRequestSchema,
  type FixedAssetUse,
  FIXED_ASSET_EXPORT_COLUMNS,
  FIXED_ASSET_USE_LABELS,
  fixedAssetExportFileName,
  fixedAssetKindRule,
  formatCnpj,
  moneyToCents,
  type ProblemCode,
} from '@sl/contracts';
import type { z } from 'zod';
import type { FixedAsset as FixedAssetRecord } from '../../generated/prisma/client.js';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { databaseCodeOf, isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { escapeLike } from '../../core/db/search.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { csvTable } from '../../core/export/csv.js';
import { buildXlsx, XLSX_MIME } from '../../core/export/xlsx-writer.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../core/pagination/cursor.js';
import { type Sql, sql } from '../../core/tenancy/sql.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { UsageService } from '../../core/usage/usage.service.js';
import { noChanges } from '../catalog/catalog.service.js';
import { dateColumn, dateOf, dateOrNull, stampOf, todayIn, userNames } from '../stock/stock-views.js';
import {
  type AccountingScope,
  accountingPeriod,
  accountingScope,
  companyRoot,
  currentMonth,
  legalEntityView,
  lockAccounting,
  money,
  monthStart,
} from './accounting-scope.js';

type Num = { toFixed(d: number): string };
type CreateInput = z.output<typeof FixedAssetCreateRequestSchema>;
type UpdateInput = z.output<typeof FixedAssetUpdateRequestSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const numberLabel = (n: number): string => String(n).padStart(4, '0');
const labelOf = (a: { number: number; name: string }): string => `${numberLabel(a.number)} · ${a.name}`;

/** O que o banco recusa: a corrida que a conferência daqui não viu. */
const REFUSALS: Partial<Record<string, ProblemCode>> = {
  fixed_asset_purchase_exceeded: 'accounting.asset_purchase_exceeded',
  fixed_asset_transition: 'accounting.asset_invalid_transition',
  fixed_asset_move_from: 'resource.version_conflict',
};
async function refusing<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    // A chave do equipamento: o número do bem é dado com a trava do Contábil.
    if (isUniqueViolation(error)) throw new ProblemException('accounting.asset_equipment_taken');
    const code = databaseCodeOf(error);
    if (code === 'fixed_asset_move_dates') {
      throw fieldError('disposedOn', 'A data precisa ser igual ou posterior à última mudança de unidade');
    }
    const problem = code ? REFUSALS[code] : undefined;
    throw problem ? new ProblemException(problem) : error;
  }
}

/** A soma dos bens não passa do que a compra lançou no Imobilizado. */
const assertRoom = (purchase: { total: Num; registered: Num } | undefined, added: bigint): void => {
  const cents = (value: Num | undefined) => moneyToCents(money(value ?? null));
  if (cents(purchase?.registered) + added > cents(purchase?.total)) {
    throw new ProblemException('accounting.asset_purchase_exceeded');
  }
};

interface AssetLine {
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly kind: string;
  readonly use: string;
  readonly unit_id: string;
  readonly unit_name: string;
  readonly legal_entity_id: string;
  readonly acquired_on: Date;
  readonly in_service_on: Date | null;
  readonly life_months: number;
  readonly disposed_on: Date | null;
  readonly cost: Num;
  readonly before: Num;
  readonly accumulated: Num;
  readonly gone: boolean;
}
const bookValue = (a: { cost: Num; accumulated: Num; gone: boolean }): string =>
  a.gone ? '0.00' : minus(a.cost.toFixed(2), a.accumulated.toFixed(2));
const minus = (a: string, b: string): string => centsToMoney(moneyToCents(a) - moneyToCents(b));

/**
 * ADR-0058 — o imobilizado: o cadastro dos bens, a unidade em que cada um está, a baixa e o mapa do mês. A depreciação não é
 * gravada: o diário do Contábil a calcula, e o fechamento do mês grava.
 */
@Injectable()
export class AccountingFixedAssetsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
    private readonly usage: UsageService,
  ) {}

  // ================================================================ leitura

  async list(auth: RequestAuth, query: FixedAssetQueryParsed): Promise<FixedAssetPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('accounting_fixed_assets', owner, query.cursor) : null;
    if (after && !/^\d{1,9}$/.test(after.name)) throw invalidCursor();
    return this.db.run(async (tx) => {
      const scope = await accountingScope(tx, query);
      const like = query.search ? `%${escapeLike(query.search)}%` : null;
      const where = sql`(${query.kind ?? null}::text IS NULL OR b.kind = ${query.kind ?? null}::text)
        AND CASE ${query.situation ?? 'owned'}::text
          WHEN 'active' THEN NOT b.gone AND b.in_service_on < b.month_end
          WHEN 'waiting' THEN NOT b.gone AND (b.in_service_on IS NULL OR b.in_service_on >= b.month_end)
          WHEN 'disposed' THEN b.gone
          -- O baixado no próprio mês aparece: a quota dele está na DRE.
          ELSE NOT b.gone OR b.disposed_on >= ${monthStart(query.month)}::date END
        AND (${like}::text IS NULL OR b.name ILIKE ${like}::text OR b.manufacturer ILIKE ${like}::text
          OR b.model ILIKE ${like}::text OR b.serial_number ILIKE ${like}::text OR lpad(b.number::text, 4, '0') ILIKE ${like}::text)`;
      // O bem baixado já saiu do custo e da depreciação acumulada do balancete.
      const onlyDisposed = query.situation === 'disposed';
      const [total] = await tx.$queryRaw<
        { count: number; cost: Num | null; quota: Num | null; accumulated: Num | null; book: Num | null }[]
      >`
        SELECT count(*)::int AS count, sum(b.accumulated - b.before) AS quota,
               sum(b.cost) FILTER (WHERE NOT b.gone OR ${onlyDisposed}) AS cost,
               sum(b.accumulated) FILTER (WHERE NOT b.gone OR ${onlyDisposed}) AS accumulated,
               sum(b.cost - b.accumulated) FILTER (WHERE NOT b.gone) AS book
          FROM (${assetsAt(scope, query.month)}) b WHERE ${where}`;
      const rows = await tx.$queryRaw<AssetLine[]>`
        SELECT b.* FROM (${assetsAt(scope, query.month)}) b
         WHERE ${where} AND (${after?.name ?? null}::int IS NULL OR b.number > ${after?.name ?? null}::int)
         ORDER BY b.number LIMIT ${query.limit + 1}`;
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('accounting_fixed_assets', owner, { name: String(last.number), id: last.id }),
      );
      return {
        items: page.items.map((r) => rowView(r, scope.entities)),
        nextCursor: page.nextCursor,
        summary: {
          count: total!.count,
          cost: money(total!.cost),
          quota: money(total!.quota),
          accumulated: money(total!.accumulated),
          bookValue: money(total!.book),
        },
      };
    });
  }

  /** As compras de imobilizado que ainda não viraram bem, e os equipamentos da cadeia de frio sem bem. */
  options(auth: RequestAuth): Promise<FixedAssetOptions> {
    return this.db.run(async (tx) => {
      await accountingPeriod(tx, auth.session.tenantId);
      const purchases = await tx.$queryRaw<
        {
          id: string;
          description: string;
          supplier: string;
          document_number: string | null;
          issued_on: Date;
          unit_id: string;
          unit_name: string;
          legal_entity_id: string;
          total: Num;
          registered: Num;
        }[]
      >`
        SELECT t.id, t.description, t.counterparty_name AS supplier, t.document_number, t.issued_on, t.unit_id, u.name AS unit_name,
               t.legal_entity_id, p.total, p.registered
          FROM fixed_asset_purchases p
         CROSS JOIN LATERAL (
           SELECT x.* FROM finance_titles x
            WHERE x.tenant_id = p.tenant_id AND (x.id = p.purchase_id OR x.group_id = p.purchase_id) AND x.status <> 'cancelled'
            ORDER BY x.installment_number NULLS FIRST, x.id LIMIT 1) t
          JOIN units u ON u.tenant_id = t.tenant_id AND u.id = t.unit_id
         WHERE p.total > p.registered
         ORDER BY t.issued_on, t.id`;
      const equipments = await tx.$queryRaw<
        {
          id: string;
          name: string;
          unit_id: string;
          manufacturer: string | null;
          model: string | null;
          serial_number: string | null;
        }[]
      >`
        SELECT e.id, e.name, e.unit_id, e.manufacturer, e.model, e.serial_number
          FROM cold_equipments e
         WHERE e.status = 'active' AND NOT EXISTS (
           SELECT 1 FROM fixed_assets a WHERE a.tenant_id = e.tenant_id AND a.equipment_id = e.id
              AND a.cancelled_at IS NULL AND a.disposed_on IS NULL)
         ORDER BY e.name, e.id`;
      return {
        purchases: purchases.map((p) => ({
          titleId: p.id,
          description: p.description,
          supplierName: p.supplier,
          documentNumber: p.document_number,
          issuedOn: dateOf(p.issued_on),
          unit: { id: p.unit_id, name: p.unit_name },
          legalEntityId: p.legal_entity_id,
          total: money(p.total),
          registered: money(p.registered),
          missing: minus(money(p.total), money(p.registered)),
        })),
        equipments: equipments.map((e) => ({
          id: e.id,
          name: e.name,
          unitId: e.unit_id,
          manufacturer: e.manufacturer,
          model: e.model,
          serialNumber: e.serial_number,
        })),
      };
    });
  }

  detail(auth: RequestAuth, id: string): Promise<FixedAsset> {
    return this.db.run((tx) => this.read(tx, auth, id));
  }

  private async read(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<FixedAsset> {
    const a = await tx.fixedAsset.findUnique({ where: { id } });
    if (!a) throw new ProblemException('resource.not_found');
    const moves = await tx.fixedAssetMove.findMany({
      where: { assetId: id },
      orderBy: [{ movedOn: 'asc' }, { id: 'asc' }],
    });
    const undone = await tx.fixedAssetUndoneDisposal.findMany({ where: { assetId: id }, orderBy: { id: 'asc' } });
    const at = moves.at(-1) ?? a;
    const units = new Map(
      (
        await tx.unit.findMany({
          where: { id: { in: [a.unitId, ...moves.flatMap((m) => [m.fromUnitId, m.unitId])] } },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u]),
    );
    const entity = await tx.legalEntity.findUniqueOrThrow({
      where: { id: at.legalEntityId },
      select: { id: true, cnpj: true, corporateName: true, tradeName: true },
    });
    const title = a.titleId
      ? await tx.financeTitle.findUniqueOrThrow({
          where: { id: a.titleId },
          select: { id: true, groupId: true, description: true, counterpartyName: true, documentNumber: true },
        })
      : null;
    const purchase = title && (await this.purchaseTotals(tx, auth, title));
    const equipment = a.equipmentId
      ? await tx.coldEquipment.findUniqueOrThrow({ where: { id: a.equipmentId }, select: { id: true, name: true } })
      : null;
    const names = await userNames(tx, [
      a.createdBy,
      a.updatedBy,
      a.disposedBy,
      a.cancelledBy,
      ...moves.map((m) => m.recordedBy),
      ...undone.flatMap((u) => [u.disposedBy, u.undoneBy]),
    ]);
    const input = {
      cost: a.cost.toFixed(2),
      lifeMonths: a.lifeMonths,
      inServiceOn: dateOrNull(a.inServiceOn),
      disposedOn: dateOrNull(a.disposedOn),
    };
    const { before, quota, accumulated } = depreciationOf(input, currentMonth(auth.units, this.clock.now()));
    const left = centsToMoney(moneyToCents(input.cost) - accumulated);
    return {
      id: a.id,
      number: a.number,
      name: a.name,
      kind: a.kind as FixedAssetKind,
      use: a.use as FixedAssetUse,
      unit: units.get(at.unitId)!,
      legalEntity: legalEntityView(entity),
      acquiredOn: dateOf(a.acquiredOn),
      inServiceOn: input.inServiceOn,
      lifeMonths: a.lifeMonths,
      disposedOn: input.disposedOn,
      cost: input.cost,
      before: centsToMoney(before),
      quota: centsToMoney(quota),
      accumulated: centsToMoney(accumulated),
      bookValue: a.disposedOn ? '0.00' : left,
      source: a.source as FixedAssetSource,
      firstUnit: units.get(a.unitId)!,
      title: title && {
        id: title.id,
        description: title.description,
        supplierName: title.counterpartyName,
        documentNumber: title.documentNumber,
        total: money(purchase?.total ?? null),
        registered: money(purchase?.registered ?? null),
      },
      firstUsedOn: dateOrNull(a.firstUsedOn),
      manufacturer: a.manufacturer,
      model: a.model,
      serialNumber: a.serialNumber,
      equipment,
      note: a.note,
      created: stampOf(names, a.createdAt, a.createdBy)!,
      updated: stampOf(names, a.updatedAt, a.updatedBy),
      moves: moves.map((m) => ({
        id: m.id,
        from: units.get(m.fromUnitId)!,
        to: units.get(m.unitId)!,
        movedOn: dateOf(m.movedOn),
        moved: { ...stampOf(names, m.recordedAt, m.recordedBy)!, reason: m.reason },
      })),
      disposal: a.disposedOn
        ? {
            kind: a.disposalKind as FixedAssetDisposalKind,
            disposedOn: dateOf(a.disposedOn),
            writtenOff: left,
            disposed: { ...stampOf(names, a.disposedAt, a.disposedBy)!, reason: a.disposalReason! },
          }
        : null,
      undoneDisposals: undone.map((u) => ({
        id: u.id,
        kind: u.kind as FixedAssetDisposalKind,
        disposedOn: dateOf(u.disposedOn),
        disposed: { ...stampOf(names, u.disposedAt, u.disposedBy)!, reason: u.reason },
        undone: { ...stampOf(names, u.undoneAt, u.undoneBy)!, reason: u.undoReason },
      })),
      cancelled: a.cancelledAt ? { ...stampOf(names, a.cancelledAt, a.cancelledBy)!, reason: a.cancelReason! } : null,
      years: depreciationYears(input),
      version: a.version,
    };
  }

  // ================================================================ mudanças

  create(auth: RequestAuth, client: ClientInfo, input: CreateInput): Promise<FixedAsset> {
    return this.db.run(async (tx) => {
      if (input.titleId) await this.lockPurchase(tx, input.titleId);
      // Um cadastro por vez na rede: o número é sequencial, e o fechamento do mês não pega um bem pela metade.
      await lockAccounting(tx, auth.session.tenantId);
      const unit = await this.unitFor(tx, input.unitId);
      this.assertPast(unit.timezone, input, ['acquiredOn', 'inServiceOn']);
      await this.assertEquipment(tx, input.equipmentId);
      const titleId =
        input.titleId && (await this.purchaseOf(tx, auth, input.titleId, unit.legalEntityId, moneyToCents(input.cost)));
      const last = await tx.fixedAsset.aggregate({ _max: { number: true } });
      const a = await refusing(() =>
        tx.fixedAsset.create({
          data: {
            tenantId: auth.session.tenantId,
            number: (last._max.number ?? 0) + 1,
            source: input.source,
            titleId,
            unitId: unit.id,
            legalEntityId: unit.legalEntityId,
            ...columnsOf(input),
            createdAt: this.clock.now(),
            createdBy: auth.user.id,
          },
        }),
      );
      await this.record(tx, auth, client, a, unit, 'accounting.asset_created', {
        source: a.source,
        titleId,
        unitId: unit.id,
        ...auditFields(a),
      });
      return this.read(tx, auth, a.id);
    });
  }

  update(auth: RequestAuth, client: ClientInfo, id: string, input: UpdateInput): Promise<FixedAsset> {
    return this.db.run(async (tx) => {
      const origin = await tx.fixedAsset.findUnique({ where: { id }, select: { titleId: true } });
      if (origin?.titleId) await this.lockPurchase(tx, origin.titleId);
      const a = await this.owned(tx, auth, id, input.version);
      const unit = await this.placeOf(tx, a);
      this.assertPast(unit.timezone, input, ['acquiredOn', 'inServiceOn']);
      // Diminuir o custo é sempre possível: é a correção de quando a compra encolheu.
      const raise = moneyToCents(input.cost) - moneyToCents(a.cost.toFixed(2));
      if (a.titleId && raise > 0n) {
        const title = await tx.financeTitle.findUniqueOrThrow({
          where: { id: a.titleId },
          select: { id: true, groupId: true },
        });
        assertRoom(await this.purchaseTotals(tx, auth, title), raise);
      }
      if (input.equipmentId !== a.equipmentId) await this.assertEquipment(tx, input.equipmentId);
      const first = await tx.fixedAssetMove.findFirst({ where: { assetId: id }, orderBy: [{ movedOn: 'asc' }] });
      if (first && input.acquiredOn > dateOf(first.movedOn)) {
        throw fieldError('acquiredOn', 'Este bem já tinha mudado de unidade nessa data');
      }
      const { version: _version, ...fields } = input;
      const before = { ...detailsOf(a) };
      const diff = diffFields<Record<string, unknown>>(before, { ...fields, cost: cents2(fields.cost) });
      if (!diff) throw noChanges();
      const row = await refusing(() =>
        tx.fixedAsset.update({
          where: { id },
          data: {
            ...columnsOf(input),
            version: a.version + 1,
            updatedAt: this.clock.now(),
            updatedBy: auth.user.id,
          },
        }),
      );
      await this.record(tx, auth, client, row, unit, 'accounting.asset_updated', diff);
      return this.read(tx, auth, id);
    });
  }

  /** Mudança de unidade. Entre CNPJs da mesma empresa, o Contábil passa o custo e a depreciação de um para o outro. */
  move(auth: RequestAuth, client: ClientInfo, id: string, input: FixedAssetMoveRequest): Promise<FixedAsset> {
    return this.db.run(async (tx) => {
      const a = await this.owned(tx, auth, id, input.version);
      const from = await this.placeOf(tx, a);
      const to = await this.unitFor(tx, input.unitId);
      if (to.id === from.id) throw fieldError('unitId', 'O bem já está nesta unidade');
      if (companyRoot(to.legalEntity.cnpj) !== companyRoot(from.legalEntity.cnpj)) {
        throw fieldError('unitId', 'Esta unidade é de outra empresa: registre a venda do bem');
      }
      this.assertPast(to.timezone, input, ['movedOn']);
      if (input.movedOn < dateOf(a.acquiredOn)) throw fieldError('movedOn', 'A mudança vem depois da compra');
      const last = await tx.fixedAssetMove.findFirst({
        where: { assetId: id },
        orderBy: [{ movedOn: 'desc' }, { id: 'desc' }],
      });
      if (last && input.movedOn < dateOf(last.movedOn)) {
        throw fieldError('movedOn', 'A data precisa ser igual ou posterior à última mudança');
      }
      await refusing(() =>
        tx.fixedAssetMove.create({
          data: {
            tenantId: auth.session.tenantId,
            assetId: id,
            fromUnitId: from.id,
            fromLegalEntityId: from.legalEntityId,
            unitId: to.id,
            legalEntityId: to.legalEntityId,
            movedOn: dateColumn(input.movedOn),
            reason: input.reason,
            recordedAt: this.clock.now(),
            recordedBy: auth.user.id,
          },
        }),
      );
      // A versão sobe para a tela aberta por outra pessoa recarregar.
      await this.bump(tx, auth, a, {});
      await this.record(tx, auth, client, a, to, 'accounting.asset_moved', {
        fromUnitId: from.id,
        unitId: to.id,
        movedOn: input.movedOn,
      });
      return this.read(tx, auth, id);
    });
  }

  dispose(auth: RequestAuth, client: ClientInfo, id: string, input: FixedAssetDisposalRequest): Promise<FixedAsset> {
    return this.db.run(async (tx) => {
      const a = await this.owned(tx, auth, id, input.version);
      const unit = await this.placeOf(tx, a);
      this.assertPast(unit.timezone, input, ['disposedOn']);
      const since = dateOf(a.inServiceOn ?? a.acquiredOn);
      if (input.disposedOn < since) {
        throw fieldError(
          'disposedOn',
          a.inServiceOn ? 'A baixa vem depois do início do uso' : 'A baixa vem depois da compra',
        );
      }
      await refusing(() =>
        this.bump(tx, auth, a, {
          disposalKind: input.kind,
          disposedOn: dateColumn(input.disposedOn),
          disposalReason: input.reason,
          disposedAt: this.clock.now(),
          disposedBy: auth.user.id,
        }),
      );
      await this.record(tx, auth, client, a, unit, 'accounting.asset_disposed', {
        kind: input.kind,
        disposedOn: input.disposedOn,
      });
      return this.read(tx, auth, id);
    });
  }

  undoDisposal(auth: RequestAuth, client: ClientInfo, id: string, input: FixedAssetReasonRequest): Promise<FixedAsset> {
    return this.db.run(async (tx) => {
      const a = await this.lock(tx, auth, id, input.version);
      if (!a.disposedOn) throw new ProblemException('accounting.asset_invalid_transition');
      await tx.fixedAssetUndoneDisposal.create({
        data: {
          tenantId: auth.session.tenantId,
          assetId: id,
          kind: a.disposalKind!,
          disposedOn: a.disposedOn,
          reason: a.disposalReason!,
          disposedAt: a.disposedAt!,
          disposedBy: a.disposedBy!,
          undoReason: input.reason,
          undoneAt: this.clock.now(),
          undoneBy: auth.user.id,
        },
      });
      await refusing(() =>
        this.bump(tx, auth, a, {
          disposalKind: null,
          disposedOn: null,
          disposalReason: null,
          disposedAt: null,
          disposedBy: null,
        }),
      );
      await this.record(tx, auth, client, a, await this.placeOf(tx, a), 'accounting.asset_disposal_undone', {
        kind: a.disposalKind,
        disposedOn: dateOf(a.disposedOn),
        reason: input.reason,
      });
      return this.read(tx, auth, id);
    });
  }

  /** O cadastro errado sai das contas e continua no histórico. */
  cancel(auth: RequestAuth, client: ClientInfo, id: string, input: FixedAssetReasonRequest): Promise<FixedAsset> {
    return this.db.run(async (tx) => {
      const a = await this.owned(tx, auth, id, input.version);
      await this.bump(tx, auth, a, {
        cancelledAt: this.clock.now(),
        cancelledBy: auth.user.id,
        cancelReason: input.reason,
      });
      await this.record(tx, auth, client, a, await this.placeOf(tx, a), 'accounting.asset_cancelled', {
        cost: a.cost.toFixed(2),
        titleId: a.titleId,
        reason: input.reason,
      });
      return this.read(tx, auth, id);
    });
  }

  // ================================================================ arquivo

  /** O mapa do mês: um bem por linha, com a depreciação anterior, a do mês e a acumulada. Os baixados no mês também saem. */
  async export(
    auth: RequestAuth,
    client: ClientInfo,
    query: FixedAssetExportQuery,
  ): Promise<{ fileName: string; contentType: string; data: Buffer }> {
    const scope = await this.db.run((tx) => accountingScope(tx, query));
    const check = await this.db.run((tx) =>
      this.usage.consume(tx, { tenantId: auth.session.tenantId, userId: auth.user.id }, 'fiscal_export', [
        { windowHours: 1, max: FISCAL_EXPORTS_PER_HOUR },
      ]),
    );
    if (!check.allowed) {
      throw new ProblemException('fiscal.export_limit_reached', { retryAfterSeconds: check.retryAfterSeconds });
    }
    const rows = await this.db.run(
      (tx) => tx.$queryRaw<AssetLine[]>`
        SELECT b.* FROM (${assetsAt(scope, query.month)}) b
         WHERE NOT b.gone OR b.disposed_on >= ${monthStart(query.month)}::date
         ORDER BY b.number`,
    );
    const cells = rows.map((r) => cellsOf(rowView(r, scope.entities)));
    const typeOf = (header: string) =>
      header.startsWith('Data') || header === 'Início do uso'
        ? ('date' as const)
        : MONEY_COLUMNS.has(header)
          ? ('money' as const)
          : ('text' as const);
    const data =
      query.format === 'csv'
        ? Buffer.from(
            csvTable(
              FIXED_ASSET_EXPORT_COLUMNS.map((label, i) => ({
                label,
                kind: typeOf(label) === 'money' ? ('money' as const) : ('text' as const),
                value: (r: (string | null)[]) =>
                  typeOf(label) === 'date' ? (r[i]?.split('-').reverse().join('/') ?? null) : r[i]!,
              })),
              cells,
            ),
            'utf8',
          )
        : buildXlsx(
            [
              {
                name: 'Imobilizado',
                columns: FIXED_ASSET_EXPORT_COLUMNS.map((header, i) => ({
                  header,
                  width: EXPORT_WIDTHS[i]!,
                  type: typeOf(header),
                })),
                rows: cells,
              },
            ],
            { modifiedAt: this.clock.now(), timeZone: auth.units[0]?.timezone ?? 'America/Maceio' },
          );
    const head = scope.entities.find((e) => e.branch === 'matriz') ?? scope.entities[0]!;
    await this.audit.record({
      ...actorOf(auth, client),
      action: 'accounting.assets_exported',
      entityType: 'legal_entity',
      entityId: head.id,
      entityLabel: formatCnpj(head.cnpj),
      changes: {
        month: query.month,
        format: query.format,
        consolidated: query.company !== undefined,
        rows: rows.length,
        bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      },
    });
    return {
      fileName: fixedAssetExportFileName(scope.owner, query.month, query.format),
      contentType: query.format === 'csv' ? 'text/csv; charset=utf-8' : XLSX_MIME,
      data,
    };
  }

  // ================================================================ peças

  /** Trava na mesma ordem do fechamento: primeiro o Contábil da rede, depois o bem. */
  private async lock(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    version: number,
  ): Promise<FixedAssetRecord> {
    await lockAccounting(tx, auth.session.tenantId);
    await tx.$queryRaw`SELECT 1 AS one FROM fixed_assets WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.fixedAsset.findUnique({ where: { id } });
    if (!a) throw new ProblemException('resource.not_found');
    assertVersion(a, version);
    if (a.cancelledAt) throw new ProblemException('accounting.asset_invalid_transition');
    return a;
  }

  /** O bem que ainda é da empresa: o baixado só aceita desfazer a baixa. */
  private async owned(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    version: number,
  ): Promise<FixedAssetRecord> {
    const a = await this.lock(tx, auth, id, version);
    if (a.disposedOn) throw new ProblemException('accounting.asset_invalid_transition');
    return a;
  }

  private bump(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    a: FixedAssetRecord,
    data: Partial<FixedAssetRecord>,
  ): Promise<FixedAssetRecord> {
    return tx.fixedAsset.update({
      where: { id: a.id },
      data: { ...data, version: a.version + 1, updatedAt: this.clock.now(), updatedBy: auth.user.id },
    });
  }

  private async unitFor(tx: TenantTransactionClient, id: string): Promise<AssetUnit> {
    const unit = await tx.unit.findUnique({ where: { id }, select: UNIT_SELECT });
    if (unit?.status !== 'active') throw fieldError('unitId', 'Selecione uma unidade ativa');
    return unit;
  }

  private async placeOf(tx: TenantTransactionClient, a: FixedAssetRecord): Promise<AssetUnit> {
    const last = await tx.fixedAssetMove.findFirst({
      where: { assetId: a.id },
      orderBy: [{ movedOn: 'desc' }, { id: 'desc' }],
      select: { unitId: true },
    });
    return tx.unit.findUniqueOrThrow({ where: { id: last?.unitId ?? a.unitId }, select: UNIT_SELECT });
  }

  /** O que ainda não aconteceu não se registra: a depreciação começaria sozinha no futuro. */
  private assertPast<K extends string>(timezone: string, input: Record<K, string | null>, fields: readonly K[]): void {
    const today = todayIn(timezone, this.clock.now());
    for (const field of fields) {
      const value = input[field];
      if (value !== null && value > today) throw fieldError(field, 'Esta data ainda não chegou');
    }
  }

  private async assertEquipment(tx: TenantTransactionClient, id: string | null): Promise<void> {
    if (id === null) return;
    const equipment = await tx.coldEquipment.findUnique({ where: { id }, select: { status: true } });
    if (equipment?.status !== 'active')
      throw fieldError('equipmentId', 'Selecione um equipamento ativo da cadeia de frio');
  }

  /**
   * As parcelas da compra, antes da trava do Contábil: a mudança de competência da conta trava nesta ordem, e o contrário
   * deixaria as duas esperando uma pela outra.
   */
  private async lockPurchase(tx: TenantTransactionClient, titleId: string): Promise<void> {
    await tx.$queryRaw`
      SELECT t.id FROM finance_titles t
        JOIN finance_titles x ON x.tenant_id = t.tenant_id AND x.id = ${titleId}::uuid
       WHERE coalesce(t.group_id, t.id) = coalesce(x.group_id, x.id) ORDER BY t.id FOR UPDATE OF t`;
  }

  /** O que a compra lançou no Imobilizado, pela conta que está no diário, e o que já virou bem. */
  private async purchaseTotals(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    title: { id: string; groupId: string | null },
  ): Promise<{ total: Num; registered: Num } | undefined> {
    await accountingPeriod(tx, auth.session.tenantId);
    const [purchase] = await tx.$queryRaw<{ total: Num; registered: Num }[]>`
      SELECT p.total, p.registered FROM fixed_asset_purchases p WHERE p.purchase_id = ${title.groupId ?? title.id}::uuid`;
    return purchase;
  }

  /** A compra: uma conta a pagar do mesmo CNPJ que já entrou no Imobilizado, com valor ainda sem bem para o custo que entra. */
  private async purchaseOf(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    titleId: string,
    legalEntityId: string,
    added: bigint,
  ): Promise<string> {
    const title = await tx.financeTitle.findUnique({
      where: { id: titleId },
      select: { id: true, groupId: true, legalEntityId: true, direction: true, status: true },
    });
    if (title?.direction !== 'payable' || title.status === 'cancelled') {
      throw fieldError('titleId', 'Selecione uma conta a pagar que esteja valendo');
    }
    if (title.legalEntityId !== legalEntityId) {
      throw fieldError(
        'unitId',
        'A compra é de outro CNPJ. Cadastre na unidade que comprou e depois registre a mudança',
      );
    }
    const purchase = await this.purchaseTotals(tx, auth, title);
    if (!purchase || moneyToCents(money(purchase.total)) === 0n) {
      throw fieldError('titleId', 'Esta conta não está numa categoria de imobilizado. Troque a categoria dela antes');
    }
    assertRoom(purchase, added);
    return title.id;
  }

  private record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    a: FixedAssetRecord,
    unit: AssetUnit,
    action:
      | 'accounting.asset_created'
      | 'accounting.asset_updated'
      | 'accounting.asset_moved'
      | 'accounting.asset_disposed'
      | 'accounting.asset_disposal_undone'
      | 'accounting.asset_cancelled',
    changes: Record<string, unknown>,
  ): Promise<unknown> {
    return this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: unit.id,
        unitName: unit.name,
        action,
        entityType: 'fixed_asset',
        entityId: a.id,
        entityLabel: labelOf(a),
        changes,
      },
      tx,
    );
  }
}

const UNIT_SELECT = {
  id: true,
  name: true,
  status: true,
  timezone: true,
  legalEntityId: true,
  legalEntity: { select: { cnpj: true } },
} as const;
interface AssetUnit {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly timezone: string;
  readonly legalEntityId: string;
  readonly legalEntity: { readonly cnpj: string };
}

/** Os bens da empresa ou do CNPJ no último dia do mês, com a depreciação até ali. `month_end` é o primeiro dia do mês seguinte. */
const assetsAt = (scope: AccountingScope, month: string): Sql => sql`
  SELECT a.id, a.number, a.name, a.kind, a.use, p.unit_id, u.name AS unit_name, p.legal_entity_id, a.acquired_on, a.in_service_on,
         a.life_months, a.disposed_on, a.cost, a.manufacturer, a.model, a.serial_number, m.month_end,
         coalesce(a.disposed_on < m.month_end, false) AS gone,
         fixed_asset_accumulated(a.cost, a.life_months,
           fixed_asset_months(a.in_service_on, a.disposed_on, a.life_months, (m.month_end - interval '1 month')::date)) AS accumulated,
         fixed_asset_accumulated(a.cost, a.life_months,
           fixed_asset_months(a.in_service_on, a.disposed_on, a.life_months, (m.month_end - interval '2 months')::date)) AS before
    FROM fixed_assets a
   CROSS JOIN (SELECT (${monthStart(month)}::date + interval '1 month')::date AS month_end) m
    JOIN fixed_asset_places p ON p.tenant_id = a.tenant_id AND p.asset_id = a.id
     AND p.from_on < m.month_end AND p.until_on >= m.month_end
    JOIN units u ON u.tenant_id = a.tenant_id AND u.id = p.unit_id
   WHERE a.cancelled_at IS NULL AND a.acquired_on < m.month_end AND p.legal_entity_id = ANY (${scope.ids}::uuid[])`;

const rowView = (r: AssetLine, entities: readonly AccountingLegalEntity[]): FixedAssetRow => ({
  id: r.id,
  number: r.number,
  name: r.name,
  kind: r.kind as FixedAssetKind,
  use: r.use as FixedAssetUse,
  unit: { id: r.unit_id, name: r.unit_name },
  legalEntity: entities.find((e) => e.id === r.legal_entity_id)!,
  acquiredOn: dateOf(r.acquired_on),
  inServiceOn: dateOrNull(r.in_service_on),
  lifeMonths: r.life_months,
  disposedOn: r.gone ? dateOrNull(r.disposed_on) : null,
  cost: money(r.cost),
  before: money(r.before),
  quota: minus(money(r.accumulated), money(r.before)),
  accumulated: money(r.accumulated),
  bookValue: bookValue(r),
});

const MONEY_COLUMNS = new Set<string>([
  'Custo',
  'Depreciação anterior',
  'Depreciação do mês',
  'Depreciação acumulada',
  'Valor contábil',
]);
const EXPORT_WIDTHS = [10, 44, 28, 16, 20, 28, 16, 16, 18, 16, 20, 20, 22, 16, 16];
const cellsOf = (r: FixedAssetRow): (string | null)[] => [
  numberLabel(r.number),
  r.name,
  fixedAssetKindRule(r.kind).label,
  FIXED_ASSET_USE_LABELS[r.use],
  formatCnpj(r.legalEntity.cnpj),
  r.unit.name,
  r.acquiredOn,
  r.inServiceOn,
  String(r.lifeMonths),
  r.cost,
  r.before,
  r.quota,
  r.accumulated,
  r.bookValue,
  r.disposedOn,
];

/** "18000" e "18000.00" são o mesmo custo. */
const cents2 = (value: string): string => centsToMoney(moneyToCents(value));
const columnsOf = (input: Omit<UpdateInput, 'version'>) => ({
  name: input.name,
  kind: input.kind,
  use: input.use,
  cost: cents2(input.cost),
  acquiredOn: dateColumn(input.acquiredOn),
  inServiceOn: input.inServiceOn === null ? null : dateColumn(input.inServiceOn),
  lifeMonths: input.lifeMonths,
  firstUsedOn: input.firstUsedOn === null ? null : dateColumn(input.firstUsedOn),
  manufacturer: input.manufacturer,
  model: input.model,
  serialNumber: input.serialNumber,
  equipmentId: input.equipmentId,
  note: input.note,
});
const detailsOf = (a: FixedAssetRecord) => ({
  name: a.name,
  kind: a.kind,
  use: a.use,
  cost: a.cost.toFixed(2),
  acquiredOn: dateOf(a.acquiredOn),
  inServiceOn: dateOrNull(a.inServiceOn),
  lifeMonths: a.lifeMonths,
  firstUsedOn: dateOrNull(a.firstUsedOn),
  manufacturer: a.manufacturer,
  model: a.model,
  serialNumber: a.serialNumber,
  equipmentId: a.equipmentId,
  note: a.note,
});
/** A observação é texto livre e fica fora da auditoria. */
const auditFields = (a: FixedAssetRecord) => {
  const { note: _note, ...fields } = detailsOf(a);
  return fields;
};
