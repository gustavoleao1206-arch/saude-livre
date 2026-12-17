import { Injectable } from '@nestjs/common';
import {
  type ApplicationDose,
  centsToMoney,
  type DoseEntitlementStatus,
  type PatientPackage,
  type PatientPackageDose,
  type PatientPackageList,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { displayNameOf } from '../patients/patient-rules.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { packageDoses } from '../sales/sale-packages.js';
import { personAliases } from '../sales/sales.service.js';
import { requireUnit } from '../stock/stock-reads.service.js';
import { userNames } from '../stock/stock-views.js';
import { packageItemAmounts } from './package-amounts.js';

// A permissão para utilizar uma dose compartilhada não libera o financeiro ou a agenda de outra unidade.
export function packageAccess(auth: RequestAuth, unitId: string) {
  const units = (code: string) => unitsWith(auth.grants, auth.units, code);
  return {
    sales: new Set(units('sales.read')),
    appointments: hasAt(auth.grants, unitId, 'appointments.read') ? units('appointments.read') : [],
    applications: new Set(units('applications.read')),
  };
}
const OPEN = ['pending', 'scheduled', 'reserved'];
const ACTIVE_APPOINTMENT = ['scheduled', 'confirmed', 'arrived', 'in_service'];
const m2 = (v: { toFixed(d: number): string }) => v.toFixed(2);

/**
 * M09, C-26 (pedido de 28/11/2026): a aba "Meus pacotes" da ficha da pessoa. Para a recepção responder, no balcão ou na
 * ligação: o que foi comprado, o que já foi aplicado, o que ainda está disponível, o próximo retorno e quanto falta
 * pagar. A unidade autorizada vê o saldo de doses conforme a versão e a política de uso entre CNPJs.
 */
@Injectable()
export class PackageStatementService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth, client: ClientInfo, personId: string, unitId: string): Promise<PatientPackageList> {
    // Quem vende (`sales.read`) ou quem aplica (`applications.write`) na unidade.
    const unit = hasAt(auth.grants, unitId, 'applications.write')
      ? requireUnit(auth, unitId, 'applications.write')
      : requireUnit(auth, unitId, 'sales.read', 'consultar os pacotes');
    return this.db.run(async (tx) => {
      const patient = await tx.patient.findUnique({ where: { id: personId }, select: { id: true } });
      if (!patient) throw new ProblemException('resource.not_found');
      const aliases = await personAliases(tx, personId);
      const items = await this.packagesOf(tx, unit.id, aliases, packageAccess(auth, unit.id));
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'package.statement_viewed',
          entityType: 'patient',
          entityId: personId,
          changes: { packages: items.length, doses: items.reduce((n, p) => n + p.contracted, 0) },
        },
        tx,
      );
      return { personId, unitId: unit.id, items };
    });
  }

  /** Itens de pacote confirmados da pessoa: vendidos na unidade ou que valem nela (Q1), do mais recente ao mais antigo. */
  async packagesOf(
    tx: TenantTransactionClient,
    unitId: string,
    personIds: readonly string[],
    access: ReturnType<typeof packageAccess>,
    saleItemId?: string,
  ): Promise<PatientPackage[]> {
    const found = await tx.$queryRaw<{ id: string }[]>`
      SELECT i.id
        FROM sale_items i
        JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
        JOIN units u ON u.tenant_id = i.tenant_id AND u.id = ${unitId}::uuid
        LEFT JOIN vaccine_package_versions v ON v.tenant_id = i.tenant_id AND v.id = i.package_version_id
       WHERE i.item_kind = 'package' AND i.beneficiary_person_id = ANY (${[...personIds]}::uuid[])
         AND s.confirmed_at IS NOT NULL
         AND (${saleItemId ?? null}::uuid IS NULL OR i.id = ${saleItemId ?? null}::uuid)
         AND (s.unit_id = ${unitId}::uuid
              OR (${unitId}::uuid = ANY (v.unit_ids) AND (u.legal_entity_id = s.legal_entity_id OR intercompany_enabled(i.tenant_id))))
       ORDER BY s.confirmed_at DESC, s.number DESC, i.id
       LIMIT 200`;
    if (found.length === 0) return [];
    const itemIds = found.map((f) => f.id);
    const items = await tx.saleItem.findMany({
      where: { id: { in: itemIds } },
      select: {
        id: true,
        saleId: true,
        packageId: true,
        packageVersionId: true,
        total: true,
        sale: {
          select: {
            number: true,
            unitId: true,
            confirmedAt: true,
            confirmedBy: true,
            payerPersonId: true,
          },
        },
      },
    });
    const [doses, amounts, versions] = await Promise.all([
      tx.doseEntitlement.findMany({
        where: { saleItemId: { in: itemIds } },
        orderBy: [{ packageItemPosition: 'asc' }, { doseIndex: 'asc' }],
      }),
      packageItemAmounts(
        tx,
        items.filter((item) => access.sales.has(item.sale.unitId)).map((item) => item.id),
      ),
      tx.vaccinePackageVersion.findMany({
        where: { id: { in: items.map((i) => i.packageVersionId!) } },
        select: { id: true, number: true },
      }),
    ]);
    const doseIds = doses.map((d) => d.id);
    const [timeline, applications, slots, vaccines] = await Promise.all([
      packageDoses(tx, doses, this.clock.now()),
      tx.vaccineApplication.findMany({
        where: { entitlementId: { in: doseIds }, reversedAt: null },
        select: {
          id: true,
          entitlementId: true,
          appliedAt: true,
          dose: true,
          unitId: true,
          lotId: true,
          appliedBy: true,
        },
      }),
      tx.appointmentItem.findMany({
        where: { entitlementId: { in: doseIds }, status: 'open', appointment: { status: { in: ACTIVE_APPOINTMENT } } },
        select: { entitlementId: true, appointment: { select: { id: true, startsAt: true, unitId: true } } },
      }),
      tx.vaccine.findMany({
        where: { id: { in: [...new Set(doses.map((d) => d.vaccineId))] } },
        select: { id: true, name: true },
      }),
    ]);
    const [units, lots, users, payers] = await Promise.all([
      tx.unit.findMany({
        where: {
          id: {
            in: [
              ...new Set([
                ...items.map((i) => i.sale.unitId),
                ...applications.map((a) => a.unitId),
                ...slots.map((s) => s.appointment.unitId),
              ]),
            ],
          },
        },
        select: { id: true, name: true },
      }),
      tx.stockLot.findMany({
        where: { id: { in: applications.map((a) => a.lotId) } },
        select: { id: true, lotNumber: true },
      }),
      userNames(tx, [...items.map((i) => i.sale.confirmedBy), ...applications.map((a) => a.appliedBy)]),
      tx.patient.findMany({
        where: { id: { in: items.map((i) => i.sale.payerPersonId).filter((x): x is string => !!x) } },
        select: { id: true, fullName: true, socialName: true },
      }),
    ]);
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    const unitRef = (id: string) => ({ id, name: unitName.get(id) ?? '' });
    const lotNumber = new Map(lots.map((l) => [l.id, l.lotNumber]));
    const vaccineName = new Map(vaccines.map((v) => [v.id, v.name]));
    const payerName = new Map(payers.map((p) => [p.id, displayNameOf(p)]));
    const versionNumber = new Map(versions.map((v) => [v.id, v.number]));
    const appliedOf = new Map(applications.map((a) => [a.entitlementId, a]));
    const slotOf = new Map(slots.map((s) => [s.entitlementId!, s.appointment]));

    const byId = new Map(items.map((i) => [i.id, i]));
    return itemIds.map((itemId) => {
      const item = byId.get(itemId)!;
      const sale = item.sale;
      const own = doses.filter((d) => d.saleItemId === item.id);
      const lines: PatientPackageDose[] = own.map((d) => {
        const info = timeline.get(d.id);
        const app = appliedOf.get(d.id);
        const slot = slotOf.get(d.id);
        const hideAppointment = !!slot && !access.appointments.includes(slot.unitId);
        // O extrato já permite à recepção conferir a aplicação local. Fora da unidade, vale a permissão do evento.
        const hideApplication = !!app && app.unitId !== unitId && !access.applications.has(app.unitId);
        return {
          entitlementId: d.id,
          vaccineId: d.vaccineId,
          vaccineName: vaccineName.get(d.vaccineId) ?? '',
          position: d.packageItemPosition!,
          doseIndex: d.doseIndex,
          vaccineDoses: info?.vaccineDoses ?? 1,
          status: d.status as DoseEntitlementStatus,
          dueAt: info?.dueAt ?? (sale.confirmedAt ?? new Date(0)).toISOString(),
          expired: info?.expired ?? false,
          ...(hideAppointment ? { scheduledRestricted: true } : {}),
          ...(hideApplication ? { applicationRestricted: true } : {}),
          scheduled:
            slot && !hideAppointment
              ? { appointmentId: slot.id, startsAt: slot.startsAt.toISOString(), unit: unitRef(slot.unitId) }
              : null,
          application:
            app && !hideApplication
              ? {
                  applicationId: app.id,
                  appliedAt: app.appliedAt.toISOString(),
                  dose: app.dose as ApplicationDose,
                  unit: unitRef(app.unitId),
                  lot: { id: app.lotId, number: lotNumber.get(app.lotId) ?? '' },
                  professional: { userId: app.appliedBy, name: users.get(app.appliedBy) ?? '' },
                }
              : null,
          cancelledAt: d.cancelledAt?.toISOString() ?? null,
        };
      });
      const usable = lines.filter((l) => OPEN.includes(l.status));
      // Próximo retorno: o agendamento mais próximo; sem agendamento, a menor previsão das doses ainda a usar.
      const nextSlot = usable
        .filter((l) => l.scheduled && !l.expired)
        .sort((a, b) => a.scheduled!.startsAt.localeCompare(b.scheduled!.startsAt))[0];
      const nextDue = usable.filter((l) => !l.expired).sort((a, b) => a.dueAt.localeCompare(b.dueAt))[0];
      const value = amounts.get(item.id);
      const hiddenSlot = usable.some((d) => d.scheduledRestricted && !d.expired);
      return {
        saleId: item.saleId,
        saleNumber: sale.number ?? 0,
        saleItemId: item.id,
        soldUnit: unitRef(sale.unitId),
        sold: {
          at: (sale.confirmedAt ?? new Date(0)).toISOString(),
          userId: value ? sale.confirmedBy : null,
          name: value && sale.confirmedBy ? (users.get(sale.confirmedBy) ?? '') : '',
        },
        payer:
          value && sale.payerPersonId
            ? { personId: sale.payerPersonId, name: payerName.get(sale.payerPersonId) ?? '' }
            : null,
        packageId: item.packageId!,
        packageName: timeline.get(own[0]?.id ?? '')?.packageName ?? '',
        versionNumber: versionNumber.get(item.packageVersionId!) ?? 1,
        usableUntil: own[0]?.usableUntil?.toISOString().slice(0, 10) ?? null,
        contracted: lines.length,
        applied: lines.filter((l) => l.status === 'applied').length,
        available: usable.length,
        cancelled: lines.filter((l) => l.status === 'cancelled').length,
        nextReturn: nextSlot
          ? { kind: 'scheduled', at: nextSlot.scheduled!.startsAt, unit: nextSlot.scheduled!.unit }
          : !hiddenSlot && nextDue
            ? { kind: 'due', at: nextDue.dueAt, unit: null }
            : null,
        total: value ? m2(item.total) : null,
        paid: value ? centsToMoney(value.paid) : null,
        toReceive: value ? centsToMoney(value.toReceive) : null,
        doses: lines,
      };
    });
  }
}
