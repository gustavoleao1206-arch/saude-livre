import { Injectable } from '@nestjs/common';
import {
  type ColdEquipment,
  type ColdEquipmentCreateRequest,
  type ColdEquipmentKind,
  type ColdEquipmentList,
  type ColdEquipmentUpdateRequest,
  TEMPERATURE_READING_MAX_DELAY_HOURS,
  type TemperatureReading,
  type TemperatureReadingCorrectionRequest,
  type TemperatureReadingCreateRequest,
  type TemperatureReadingListQueryParsed,
  type TemperatureReadingPage,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { noChanges } from '../catalog/catalog.service.js';
import { requireUnit } from './stock-reads.service.js';
import { dateColumn, stampOf, unitOf, userNames } from './stock-views.js';

const HOUR_MS = 3_600_000;
/** Decisão 3 (provisório até o responsável técnico definir os horários): atrasado sem leitura em 12 h. */
export const READING_LATE_HOURS = 12;

const READING_SELECT = {
  id: true,
  equipmentId: true,
  currentC: true,
  minC: true,
  maxC: true,
  rangeMinC: true,
  rangeMaxC: true,
  outOfRange: true,
  measuredAt: true,
  recordedAt: true,
  recordedBy: true,
  correctsId: true,
  correctionReason: true,
  confirmedAt: true,
  confirmedBy: true,
} as const satisfies Prisma.TemperatureReadingSelect;
type ReadingRow = Prisma.TemperatureReadingGetPayload<{ select: typeof READING_SELECT }>;

const EQUIPMENT_SELECT = {
  id: true,
  unitId: true,
  name: true,
  kind: true,
  minC: true,
  maxC: true,
  firstReadingAt: true,
  status: true,
  version: true,
} as const satisfies Prisma.ColdEquipmentSelect;
type EquipmentRow = Prisma.ColdEquipmentGetPayload<{ select: typeof EQUIPMENT_SELECT }>;

const num = (v: { toString(): string } | null): number | null => (v === null ? null : Number(v.toString()));

/**
 * Cadeia de frio (M04 2.4.13, decisão 3): equipamentos da unidade (faixa trava na primeira leitura) e
 * leituras de temperatura (livro-razão; correção por leitura nova que aponta a errada). A faixa e o
 * "fora da faixa" de cada leitura são calculados pelo banco (gatilho), não pela API.
 */
@Injectable()
export class ColdChainService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  async equipments(auth: RequestAuth, unitId: string, status?: 'active' | 'inactive'): Promise<ColdEquipmentList> {
    const unit = requireUnit(auth, unitId, 'stock.read');
    return this.db.run(async (tx) => {
      const rows = await tx.coldEquipment.findMany({
        where: { unitId: unit.id, ...(status ? { status } : {}) },
        select: EQUIPMENT_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      const items: ColdEquipment[] = [];
      for (const row of rows) items.push(await this.equipmentView(tx, auth, row));
      return { items };
    });
  }

  async createEquipment(
    auth: RequestAuth,
    client: ClientInfo,
    input: ColdEquipmentCreateRequest,
  ): Promise<ColdEquipment> {
    const unit = requireUnit(auth, input.unitId, 'stock.settings.manage', 'cadastrar equipamentos');
    return this.db.run(async (tx) => {
      const row = await tx.coldEquipment.create({
        data: {
          tenantId: auth.session.tenantId,
          unitId: unit.id,
          name: input.name,
          kind: input.kind,
          minC: input.minC ?? 2,
          maxC: input.maxC ?? 8,
          createdBy: auth.user.id,
          updatedBy: auth.user.id,
        },
        select: EQUIPMENT_SELECT,
      });
      await this.record(tx, auth, client, unit.id, 'cold_equipment.created', row.id, row.name, {
        name: row.name,
        kind: row.kind,
        minC: num(row.minC),
        maxC: num(row.maxC),
      });
      return this.equipmentView(tx, auth, row);
    });
  }

  async updateEquipment(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: ColdEquipmentUpdateRequest,
  ): Promise<ColdEquipment> {
    return this.db.run(async (tx) => {
      const current = await this.lockEquipment(tx, auth, id, 'stock.settings.manage');
      assertVersion(current, input.version);
      const after: Record<string, unknown> = {};
      const before: Record<string, unknown> = {};
      for (const key of ['name', 'kind', 'minC', 'maxC'] as const) {
        const value = input[key];
        if (value === undefined) continue;
        const old = key === 'minC' || key === 'maxC' ? num(current[key]) : current[key];
        if (value !== old) {
          before[key] = old;
          after[key] = value;
        }
      }
      if (Object.keys(after).length === 0) throw noChanges();
      if (current.firstReadingAt && ('minC' in after || 'maxC' in after))
        throw new ProblemException('stock.equipment_locked');
      const min = (after.minC as number | undefined) ?? num(current.minC)!;
      const max = (after.maxC as number | undefined) ?? num(current.maxC)!;
      if (min >= max) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'maxC', message: 'A máxima deve ser maior que a mínima' }],
        });
      }
      const row = await tx.coldEquipment.update({
        where: { id },
        data: { ...after, version: { increment: 1 }, updatedBy: auth.user.id },
        select: EQUIPMENT_SELECT,
      });
      await this.record(tx, auth, client, row.unitId, 'cold_equipment.updated', id, row.name, { before, after });
      return this.equipmentView(tx, auth, row);
    });
  }

  async setEquipmentStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: 'active' | 'inactive',
  ): Promise<ColdEquipment> {
    return this.db.run(async (tx) => {
      const current = await this.lockEquipment(tx, auth, id, 'stock.settings.manage');
      assertVersion(current, version);
      if (current.status === status) return this.equipmentView(tx, auth, current);
      const row = await tx.coldEquipment.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
        select: EQUIPMENT_SELECT,
      });
      await this.record(
        tx,
        auth,
        client,
        row.unitId,
        status === 'active' ? 'cold_equipment.reactivated' : 'cold_equipment.deactivated',
        id,
        row.name,
        {},
      );
      return this.equipmentView(tx, auth, row);
    });
  }

  async readings(
    auth: RequestAuth,
    equipmentId: string,
    query: TemperatureReadingListQueryParsed,
  ): Promise<TemperatureReadingPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('temperature_readings', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const eq = await tx.coldEquipment.findUnique({ where: { id: equipmentId }, select: { unitId: true } });
      if (!eq || !hasAt(auth.grants, eq.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      const filters: Prisma.TemperatureReadingWhereInput[] = [{ equipmentId }];
      if (query.from) filters.push({ measuredAt: { gte: dateColumn(query.from) } });
      if (query.to) filters.push({ measuredAt: { lt: new Date(dateColumn(query.to).getTime() + 24 * HOUR_MS) } });
      if (query.outOfRange) filters.push({ outOfRange: query.outOfRange === 'true' });
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.temperatureReading.findMany({
        where: { AND: filters },
        select: READING_SELECT,
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('temperature_readings', owner, { name: '', id: last.id }),
      );
      return { items: await this.readingViews(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  async recordReading(
    auth: RequestAuth,
    client: ClientInfo,
    equipmentId: string,
    input: TemperatureReadingCreateRequest & { correctsId?: string; reason?: string },
  ): Promise<TemperatureReading> {
    return this.db.run(async (tx) => {
      const eq = await this.lockEquipment(tx, auth, equipmentId, 'stock.temperature.record');
      if (eq.status !== 'active' && !input.correctsId) {
        throw new ProblemException('validation_failed', { errors: [{ path: '', message: 'Equipamento desativado' }] });
      }
      const now = this.clock.now();
      const measured = new Date(input.measuredAt);
      let original: Date | null = null;
      if (input.correctsId) {
        const wrong = await tx.temperatureReading.findUnique({
          where: { id: input.correctsId },
          select: { equipmentId: true, measuredAt: true },
        });
        if (!wrong || wrong.equipmentId !== equipmentId) throw new ProblemException('resource.not_found');
        original = wrong.measuredAt;
      }
      // Leitura nova: até 24 h depois da medição e nunca no futuro. Correção: pode vir depois da
      // janela (o erro às vezes é achado dias depois), desde que mantenha o horário da leitura corrigida.
      const late = now.getTime() - measured.getTime() > TEMPERATURE_READING_MAX_DELAY_HOURS * HOUR_MS;
      const sameMoment = original !== null && original.getTime() === measured.getTime();
      if (measured.getTime() > now.getTime() + 5 * 60_000 || (late && !sameMoment)) {
        throw new ProblemException('stock.reading_out_of_window');
      }
      let row: ReadingRow;
      try {
        // A faixa e o "fora da faixa" são recalculados pelo gatilho a partir do equipamento.
        row = await tx.temperatureReading.create({
          data: {
            tenantId: auth.session.tenantId,
            equipmentId,
            unitId: eq.unitId,
            currentC: input.currentC,
            minC: input.minC ?? null,
            maxC: input.maxC ?? null,
            rangeMinC: num(eq.minC)!,
            rangeMaxC: num(eq.maxC)!,
            outOfRange: false,
            measuredAt: measured,
            recordedAt: now,
            recordedBy: auth.user.id,
            correctsId: input.correctsId ?? null,
            correctionReason: input.correctsId ? (input.reason ?? null) : null,
          },
          select: READING_SELECT,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ProblemException('validation_failed', {
            errors: [{ path: '', message: 'Esta leitura já foi corrigida' }],
          });
        }
        throw error;
      }
      const changes = {
        equipmentId,
        currentC: num(row.currentC),
        minC: num(row.minC),
        maxC: num(row.maxC),
        rangeMinC: num(row.rangeMinC),
        rangeMaxC: num(row.rangeMaxC),
        measuredAt: row.measuredAt.toISOString(),
      };
      if (input.correctsId) {
        await this.record(tx, auth, client, eq.unitId, 'cold_chain.reading_corrected', row.id, eq.name, {
          ...changes,
          correctsId: input.correctsId,
          reason: input.reason,
        });
      } else if (row.outOfRange) {
        await this.record(tx, auth, client, eq.unitId, 'cold_chain.reading_out_of_range', row.id, eq.name, changes);
      }
      return (await this.readingViews(tx, [row]))[0]!;
    });
  }

  /**
   * Decisão 18 (13/11/2026): confirma a correção de uma leitura fora da faixa (`stock.quality.release`
   * na unidade, nunca quem registrou a correção). Até a confirmação, o alerta de temperatura continua.
   */
  async confirmCorrection(
    auth: RequestAuth,
    client: ClientInfo,
    equipmentId: string,
    readingId: string,
  ): Promise<TemperatureReading> {
    return this.db.run(async (tx) => {
      const eq = await this.lockEquipment(tx, auth, equipmentId, 'stock.quality.release');
      await tx.$queryRaw`SELECT id FROM temperature_readings WHERE id = ${readingId}::uuid FOR UPDATE`;
      const row = await tx.temperatureReading.findUnique({ where: { id: readingId }, select: READING_SELECT });
      if (!row || row.equipmentId !== equipmentId) throw new ProblemException('resource.not_found');
      const [view] = await this.readingViews(tx, [row]);
      if (!view!.awaitingConfirmation) {
        throw new ProblemException('stock.request_decided', {
          detail: 'Esta leitura não é uma correção de leitura fora da faixa aguardando confirmação.',
        });
      }
      if (row.recordedBy === auth.user.id) throw new ProblemException('stock.self_approval');
      const updated = await tx.temperatureReading.update({
        where: { id: readingId },
        data: { confirmedAt: this.clock.now(), confirmedBy: auth.user.id },
        select: READING_SELECT,
      });
      await this.record(tx, auth, client, eq.unitId, 'cold_chain.correction_confirmed', readingId, eq.name, {
        equipmentId,
        correctsId: row.correctsId,
      });
      return (await this.readingViews(tx, [updated]))[0]!;
    });
  }

  correctReading(
    auth: RequestAuth,
    client: ClientInfo,
    equipmentId: string,
    readingId: string,
    input: TemperatureReadingCorrectionRequest,
  ): Promise<TemperatureReading> {
    return this.recordReading(auth, client, equipmentId, { ...input, correctsId: readingId });
  }

  // ---------------------------------------------------------------- apoio

  private async lockEquipment(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    code: string,
  ): Promise<EquipmentRow> {
    await tx.$queryRaw`SELECT id FROM cold_equipments WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const row = await tx.coldEquipment.findUnique({ where: { id }, select: EQUIPMENT_SELECT });
    if (!row || !hasAt(auth.grants, row.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
    if (!hasAt(auth.grants, row.unitId, code)) throw new ProblemException('access.forbidden');
    return row;
  }

  private async readingViews(tx: TenantTransactionClient, rows: ReadingRow[]): Promise<TemperatureReading[]> {
    const corrections = rows.length
      ? await tx.temperatureReading.findMany({
          where: { correctsId: { in: rows.map((r) => r.id) } },
          select: { id: true, correctsId: true },
        })
      : [];
    const correctedBy = new Map(corrections.map((c) => [c.correctsId, c.id]));
    // Decisão 18: a correção de uma leitura FORA DA FAIXA aguarda a confirmação de outra pessoa.
    const originals = rows.some((r) => r.correctsId)
      ? await tx.temperatureReading.findMany({
          where: { id: { in: rows.map((r) => r.correctsId).filter((v): v is string => v !== null) } },
          select: { id: true, outOfRange: true },
        })
      : [];
    const originalOutOfRange = new Set(originals.filter((o) => o.outOfRange).map((o) => o.id));
    const names = await userNames(
      tx,
      rows.flatMap((r) => [r.recordedBy, r.confirmedBy]),
    );
    return rows.map((r) => ({
      id: r.id,
      equipmentId: r.equipmentId,
      currentC: num(r.currentC)!,
      minC: num(r.minC),
      maxC: num(r.maxC),
      rangeMinC: num(r.rangeMinC)!,
      rangeMaxC: num(r.rangeMaxC)!,
      outOfRange: r.outOfRange,
      measuredAt: r.measuredAt.toISOString(),
      recorded: stampOf(names, r.recordedAt, r.recordedBy)!,
      correctsId: r.correctsId,
      correctionReason: r.correctionReason,
      correctedById: correctedBy.get(r.id) ?? null,
      awaitingConfirmation: r.correctsId !== null && originalOutOfRange.has(r.correctsId) && r.confirmedAt === null,
      confirmed: r.confirmedAt ? stampOf(names, r.confirmedAt, r.confirmedBy) : null,
    }));
  }

  private async equipmentView(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    row: EquipmentRow,
  ): Promise<ColdEquipment> {
    const last = await tx.temperatureReading.findFirst({
      where: { equipmentId: row.id },
      select: READING_SELECT,
      orderBy: [{ measuredAt: 'desc' }, { id: 'desc' }],
    });
    const lastView = last ? (await this.readingViews(tx, [last]))[0]! : null;
    const late =
      row.status === 'active' &&
      (!last || this.clock.now().getTime() - last.measuredAt.getTime() > READING_LATE_HOURS * HOUR_MS);
    return {
      id: row.id,
      unitId: row.unitId,
      unitName: unitOf(auth, row.unitId)?.name ?? '',
      name: row.name,
      kind: row.kind as ColdEquipmentKind,
      minC: num(row.minC)!,
      maxC: num(row.maxC)!,
      locked: row.firstReadingAt !== null,
      status: row.status as 'active' | 'inactive',
      lastReading: lastView,
      readingLate: late,
      version: row.version,
    };
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    action:
      | 'cold_equipment.created'
      | 'cold_equipment.updated'
      | 'cold_equipment.deactivated'
      | 'cold_equipment.reactivated'
      | 'cold_chain.reading_out_of_range'
      | 'cold_chain.reading_corrected'
      | 'cold_chain.correction_confirmed',
    id: string,
    label: string,
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId,
        unitName: unitOf(auth, unitId)?.name ?? null,
        action,
        entityType: 'cold_equipment',
        entityId: id,
        entityLabel: label,
        changes,
      },
      tx,
    );
  }
}
