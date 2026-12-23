import { Injectable } from '@nestjs/common';
import type {
  ApplicationLotOption,
  ApplicationRectificationRequestSchema,
  RectificationOptions,
  VaccineApplication,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { PiiCipher } from '../../../core/crypto/pii.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { postDoseRepasse, reverseDoseRepasse } from '../../finance/intercompany-ledger.js';
import { isoDateOf } from '../../patients/patient-rules.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { correctVialUse, useOpenVial } from '../../stock/open-vials.js';
import { activeRecallOf, holdForRecall, lockLotNumber, lockStockCosts, postStock } from '../../stock/stock-ledger.js';
import { OfficialRecordsWorkspaceService } from '../../official-records/official-records-workspace.service.js';
import { ApplicationsService, assertPossibleTime, lockSaleOfDose } from '../applications.service.js';
import { settleForecasts } from './forecasts-sql.js';
import { requeueRectified } from './official-queue.js';

export type ApplicationRectificationInput = z.output<typeof ApplicationRectificationRequestSchema>;

/**
 * Corrigir o registro de uma dose que foi mesmo aplicada (ADR-0068): o lote, a dose do esquema, o local ou a hora saíram
 * errados. O original fica guardado como substituído, e nasce o certo, na mesma transação. O estoque muda só quando o lote
 * muda: a dose volta para o lote errado e sai do certo. O frasco multidose e o retorno acompanham a hora e a dose certas. A
 * dose contratada, a receita, o repasse e o custo ficam contados uma vez. Trocar a pessoa, a vacina ou o vacinador não é
 * correção: é estorno e novo registro.
 */
@Injectable()
export class RectificationService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly pii: PiiCipher,
    private readonly applications: ApplicationsService,
    private readonly officialRecords: OfficialRecordsWorkspaceService,
  ) {}

  async options(auth: RequestAuth, id: string): Promise<RectificationOptions> {
    return this.db.run(async (tx) => {
      const row = await this.correctable(tx, auth, id);
      const unit = auth.units.find((u) => u.id === row.unitId)!;
      const lot = await tx.stockLot.findUniqueOrThrow({
        where: { id: row.lotId },
        include: { product: { select: { tradeName: true, manufacturer: true } } },
      });
      const expiresOn = isoDateOf(lot.expiresOn)!;
      const free = [
        ...(await this.applications.lots(tx, unit.id, unit.timezone, row.vaccineId)),
        ...(await this.applications.lateLots(tx, unit, row.vaccineId, null, { at: row.appliedAt })),
      ];
      const current: ApplicationLotOption = free.find((l) => l.lotId === lot.id) ?? {
        lotId: lot.id,
        lotNumber: lot.lotNumber,
        expiresOn,
        productId: lot.productId,
        tradeName: lot.product.tradeName,
        manufacturer: lot.product.manufacturer,
        // A dose já registrada neste lote: manter o lote não precisa de outra no estoque.
        availableDoses: 1,
        reserved: false,
        openVial: null,
      };
      const sale = await tx.doseEntitlement.findUniqueOrThrow({
        where: { id: row.entitlementId },
        select: { saleId: true },
      });
      const { confirmedAt } = await tx.sale.findUniqueOrThrow({
        where: { id: sale.saleId },
        select: { confirmedAt: true },
      });
      const patient = await tx.patient.findUniqueOrThrow({
        where: { id: row.patientPersonId },
        select: { birthDate: true },
      });
      const earliest = [confirmedAt, patient.birthDate]
        .filter((d): d is Date => d !== null)
        .reduce((max, d) => (d > max ? d : max), new Date(0));
      return {
        current: { lotId: lot.id, lotNumber: lot.lotNumber, expiresOn },
        lots: [current, ...free.filter((l) => l.lotId !== lot.id)],
        earliest: earliest.toISOString(),
        // A pessoa vê antes de gravar se a RNDS vai ser atualizada: é a autorização da retificação oficial (ADR-0072).
        officialEffect: await this.officialRecords.correctionEffect(tx, id),
      };
    });
  }

  async rectify(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: ApplicationRectificationInput,
  ): Promise<VaccineApplication> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const found = await this.correctable(tx, auth, id);
      const unit = auth.units.find((u) => u.id === found.unitId)!;
      // A ordem das travas é a do estorno: a venda, a aplicação, os custos do CNPJ, a dose contratada e o número do lote.
      await lockSaleOfDose(tx, found.entitlementId);
      await tx.$queryRaw`SELECT id FROM vaccine_applications WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await this.correctable(tx, auth, id);
      await lockStockCosts(tx, [unit.id]);
      await tx.$queryRaw`SELECT id FROM dose_entitlements WHERE id = ${row.entitlementId}::uuid FOR UPDATE`;
      const lotNumber = await tx.stockLot.findUniqueOrThrow({ where: { id: row.lotId }, select: { lotNumber: true } });
      await lockLotNumber(tx, tenantId, lotNumber.lotNumber);

      // A tela informa a hora com milissegundos; igual à gravada, fica a gravada.
      const informed = new Date(input.appliedAt);
      const appliedAt = informed.getTime() === row.appliedAt.getTime() ? row.appliedAt : informed;
      const changed = [
        ...(input.lotId !== row.lotId ? ['lot'] : []),
        ...(input.dose !== row.dose ? ['dose'] : []),
        ...(input.site !== row.site ? ['site'] : []),
        ...(appliedAt !== row.appliedAt ? ['appliedAt'] : []),
      ];
      if (changed.length === 0) throw new ProblemException('application.nothing_to_rectify');
      if (appliedAt !== row.appliedAt) {
        const [entitlement, patient] = await Promise.all([
          tx.doseEntitlement.findUniqueOrThrow({ where: { id: row.entitlementId }, select: { saleId: true } }),
          tx.patient.findUniqueOrThrow({ where: { id: row.patientPersonId }, select: { birthDate: true } }),
        ]);
        await assertPossibleTime(tx, {
          at: appliedAt,
          latest: row.createdAt,
          saleId: entitlement.saleId,
          birthDate: patient.birthDate,
          timezone: unit.timezone,
        });
      }
      const sameLot = input.lotId === row.lotId;
      const lot = sameLot
        ? null
        : ((await this.applications.lots(tx, unit.id, unit.timezone, row.vaccineId)).find(
            (l) => l.lotId === input.lotId,
          ) ??
          // O frasco aberto do lote certo já venceu, mas valia na hora da aplicação.
          (await this.applications.lateLots(tx, unit, row.vaccineId, null, { at: appliedAt })).find(
            (l) => l.lotId === input.lotId,
          ));
      if (lot === undefined) throw new ProblemException('application.rectification_lot_unavailable');

      const now = this.clock.now();
      const officialEffect = await this.officialRecords.correctionEffect(tx, id);
      const owner = { tenantId, patientId: row.patientPersonId };
      const reversalMovementId = await postStock(tx, {
        unitId: unit.id,
        lotId: row.lotId,
        kind: 'application_reversal',
        onHand: 1,
        reversesId: row.stockMovementId,
        recordedBy: auth.user.id,
      });
      if (lot) {
        // A dose não era deste lote: volta para ele. Em recolhimento, volta bloqueada, como no estorno.
        const recall = await activeRecallOf(tx, row.lotId);
        if (recall) {
          await holdForRecall(tx, {
            tenantId,
            unitId: unit.id,
            lotId: row.lotId,
            doses: 1,
            recall,
            recordedBy: auth.user.id,
          });
        }
      }
      await tx.vaccineApplication.update({
        where: { id },
        data: {
          reversedAt: now,
          reversedBy: auth.user.id,
          reversalReason: this.pii.sealNote(owner, 'application_note', input.reason),
          reversalMovementId,
        },
      });
      await tx.doseEntitlement.update({
        where: { id: row.entitlementId },
        data: { status: 'pending', applicationUnitId: null },
      });
      await reverseDoseRepasse(tx, { tenantId, applicationId: id, now, recordedBy: auth.user.id });

      const movementId = await this.consume(tx, {
        unitId: unit.id,
        lotId: input.lotId,
        // No mesmo lote, sai a própria dose devolvida: vale mesmo que o lote tenha vencido depois da aplicação.
        reversesId: sameLot ? reversalMovementId : null,
        by: auth.user.id,
      });
      const sameTime = appliedAt === row.appliedAt;
      let openVialId = row.openVialId;
      if (lot || !sameTime) {
        const stays =
          row.openVialId !== null &&
          (await correctVialUse(tx, {
            openVialId: row.openVialId,
            applicationId: id,
            appliedAt: row.appliedAt,
            correctedTo: lot ? null : appliedAt,
            userId: auth.user.id,
            now,
          }));
        if (lot || !stays) {
          openVialId = await useOpenVial(tx, {
            tenantId,
            unitId: unit.id,
            lotId: input.lotId,
            productId: lot ? lot.productId : row.productId,
            userId: auth.user.id,
            now,
            at: appliedAt,
          });
        }
      }
      // O aviso "fora do lote que vence primeiro" era do lote antigo.
      const alerts = sameLot ? row.alerts : row.alerts.filter((a) => a !== 'lot_outside_fefo');
      const created = await tx.vaccineApplication.create({
        data: {
          tenantId,
          unitId: row.unitId,
          patientPersonId: row.patientPersonId,
          guardianPersonId: row.guardianPersonId,
          entitlementId: row.entitlementId,
          vaccineId: row.vaccineId,
          productId: lot ? lot.productId : row.productId,
          lotId: input.lotId,
          dose: input.dose,
          route: row.route,
          site: input.site,
          appliedAt,
          appliedBy: row.appliedBy,
          vaccinatorCouncil: row.vaccinatorCouncil,
          vaccinatorNumber: row.vaccinatorNumber,
          vaccinatorUf: row.vaccinatorUf,
          vaccinatorCnsCiphertext: row.vaccinatorCnsCiphertext,
          screeningVersion: row.screeningVersion,
          alerts,
          riskConfirmation: row.riskConfirmation,
          lotReason: sameLot ? row.lotReason : null,
          stockMovementId: movementId,
          openVialId,
          backdateReason: row.backdateReason,
          notes: row.notes,
          guidance: row.guidance,
          rectifiesId: id,
        },
        select: { id: true },
      });
      const answers = await tx.applicationScreeningAnswer.findMany({ where: { applicationId: id } });
      if (answers.length) {
        await tx.applicationScreeningAnswer.createMany({
          data: answers.map((a) => ({ ...a, applicationId: created.id })),
        });
      }
      await tx.doseEntitlement.update({
        where: { id: row.entitlementId },
        data: { status: 'applied', applicationUnitId: unit.id },
      });
      await postDoseRepasse(tx, {
        tenantId,
        applicationId: created.id,
        rectifiesId: id,
        now,
        recordedBy: auth.user.id,
      });
      await requeueRectified(tx, this.pii, {
        tenantId,
        unitId: unit.id,
        patientId: row.patientPersonId,
        fromId: id,
        toId: created.id,
        userId: auth.user.id,
        reason: input.reason,
        now,
      });
      const forecasts =
        input.dose === row.dose
          ? null
          : await settleForecasts(tx, { fromId: id, toId: created.id, userId: auth.user.id, now });
      const view = await this.applications.view(tx, tenantId, created.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'application.rectified',
          entityType: 'vaccine_application',
          entityId: created.id,
          entityLabel: view.vaccine.name,
          changes: { rectifiesId: id, changed, sameLot, movementId, officialEffect, ...forecasts },
        },
        tx,
      );
      return view;
    });
  }

  /** O registro que nasceu da correção, para repetir a resposta de um pedido já atendido. */
  async result(auth: RequestAuth, id: string): Promise<VaccineApplication> {
    return this.db.run(async (tx) => {
      const row = await tx.vaccineApplication.findUnique({ where: { id }, select: { unitId: true } });
      if (!row || !hasAt(auth.grants, row.unitId, 'applications.reverse')) {
        throw new ProblemException('resource.not_found');
      }
      return this.applications.view(tx, auth.session.tenantId, id);
    });
  }

  private async consume(
    tx: TenantTransactionClient,
    input: { unitId: string; lotId: string; reversesId: string | null; by: string },
  ): Promise<string> {
    try {
      return await postStock(tx, {
        unitId: input.unitId,
        lotId: input.lotId,
        kind: 'consume',
        onHand: -1,
        reversesId: input.reversesId,
        recordedBy: input.by,
      });
    } catch (error) {
      if (error instanceof ProblemException) {
        throw new ProblemException('application.rectification_lot_unavailable');
      }
      throw error;
    }
  }

  /** O registro que vale, na unidade de quem corrige, feito por outra pessoa. */
  private async correctable(tx: TenantTransactionClient, auth: RequestAuth, id: string) {
    const row = await tx.vaccineApplication.findUnique({ where: { id } });
    if (!row || !hasAt(auth.grants, row.unitId, 'applications.reverse')) {
      throw new ProblemException('resource.not_found');
    }
    if (row.reversedAt) throw new ProblemException('application.already_reversed');
    if (row.appliedBy === auth.user.id) throw new ProblemException('application.self_reversal');
    return row;
  }
}
