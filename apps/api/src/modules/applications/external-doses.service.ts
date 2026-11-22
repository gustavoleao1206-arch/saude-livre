import { Injectable } from '@nestjs/common';
import type {
  ApplicationDose,
  ExternalDose,
  ExternalDoseCreateRequestSchema,
  ExternalDosePlace,
  ExternalDoseSource,
  ExternalDoseVoidRequestSchema,
  ScheduleDose,
  VaccineCardGroup,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { PiiCipher } from '../../core/crypto/pii.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { dateColumn, isoDateOf, todayIn } from '../patients/patient-rules.js';
import { requireUnit } from '../stock/stock-reads.service.js';

export type ExternalDoseCreateInput = z.output<typeof ExternalDoseCreateRequestSchema>;
export type ExternalDoseVoidInput = z.output<typeof ExternalDoseVoidRequestSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

type Row = {
  id: string;
  patient_person_id: string;
  vaccine_id: string | null;
  vaccine_name: string;
  card_group: string | null;
  also_covers: string[];
  dose: string;
  applied_on: Date;
  place: string;
  place_name: string | null;
  lot_number: string | null;
  manufacturer: string | null;
  source: string;
  recorded_unit_id: string;
  unit_name: string;
  recorded_by: string;
  recorder_name: string;
  recorded_at: Date;
  voided_at: Date | null;
  voided_by: string | null;
  voider_name: string | null;
  void_reason: Uint8Array | null;
};

/**
 * Doses tomadas fora da rede (M08 item 9, ADR-0014): declaradas, sem estoque e sem direito de dose. Valem para
 * a pessoa na rede inteira (o cadastro é único): quem tem `applications.read` em alguma unidade lê; quem tem
 * `applications.write` na unidade ativa registra e anula, com motivo.
 */
@Injectable()
export class ExternalDosesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly pii: PiiCipher,
  ) {}

  async record(
    auth: RequestAuth,
    client: ClientInfo,
    patientId: string,
    input: ExternalDoseCreateInput,
  ): Promise<ExternalDose> {
    const unit = requireUnit(
      auth,
      (auth.requestUnitId ?? auth.activeUnitId)!,
      'applications.write',
      'registrar vacinas',
    );
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const patient = await tx.patient.findUnique({ where: { id: patientId }, select: { id: true, birthDate: true } });
      if (!patient) throw new ProblemException('resource.not_found');
      if (input.appliedOn > todayIn(unit.timezone, this.clock.now())) {
        throw fieldError('appliedOn', 'A data não pode ser futura');
      }
      const birth = isoDateOf(patient.birthDate);
      if (birth && input.appliedOn < birth) throw fieldError('appliedOn', 'A data é anterior ao nascimento');
      let vaccine: { id: string | null; name: string; cardGroup: string | null; alsoCovers: string[] } = {
        id: null,
        name: input.vaccineName ?? '',
        cardGroup: input.cardGroup,
        alsoCovers: [],
      };
      if (input.vaccineId) {
        const found = await tx.vaccine.findUnique({
          where: { id: input.vaccineId },
          select: { id: true, name: true, cardGroup: true, alsoCovers: true },
        });
        if (!found) throw fieldError('vaccineId', 'Selecione uma vacina do catálogo');
        vaccine = found;
      }
      const row = await tx.externalDose.create({
        data: {
          tenantId,
          patientPersonId: patient.id,
          vaccineId: vaccine.id,
          vaccineName: vaccine.name,
          cardGroup: vaccine.cardGroup,
          alsoCovers: vaccine.alsoCovers,
          dose: input.dose,
          appliedOn: dateColumn(input.appliedOn),
          place: input.place,
          placeName: input.placeName,
          lotNumber: input.lotNumber,
          manufacturer: input.manufacturer,
          source: input.source,
          recordedUnitId: unit.id,
          recordedBy: auth.user.id,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'external_dose.recorded',
          entityType: 'external_dose',
          entityId: row.id,
          entityLabel: vaccine.name,
          changes: { dose: input.dose, place: input.place, source: input.source },
        },
        tx,
      );
      return (await this.rows(tx, tenantId, { id: row.id }))[0]!;
    });
  }

  async void(auth: RequestAuth, client: ClientInfo, id: string, input: ExternalDoseVoidInput): Promise<ExternalDose> {
    const unit = requireUnit(
      auth,
      (auth.requestUnitId ?? auth.activeUnitId)!,
      'applications.write',
      'registrar vacinas',
    );
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const [row] = await tx.$queryRaw<
        { id: string; patient_person_id: string; vaccine_name: string; voided_at: Date | null }[]
      >`
        SELECT id, patient_person_id, vaccine_name, voided_at FROM external_doses WHERE id = ${id}::uuid FOR UPDATE`;
      if (!row) throw new ProblemException('resource.not_found');
      if (row.voided_at) throw new ProblemException('external_dose.already_voided');
      await tx.externalDose.update({
        where: { id: row.id },
        data: {
          voidedAt: this.clock.now(),
          voidedBy: auth.user.id,
          voidReason: this.pii.sealNote(
            { tenantId, patientId: row.patient_person_id },
            'external_dose_note',
            input.reason,
          ),
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'external_dose.voided',
          entityType: 'external_dose',
          entityId: row.id,
          entityLabel: row.vaccine_name,
          changes: {},
        },
        tx,
      );
      return (await this.rows(tx, tenantId, { id: row.id }))[0]!;
    });
  }

  /** As doses da pessoa, da mais recente à mais antiga, com as anuladas (sem auditoria: quem chama audita). */
  list(tx: TenantTransactionClient, tenantId: string, patientId: string): Promise<ExternalDose[]> {
    return this.rows(tx, tenantId, { patientId });
  }

  private async rows(
    tx: TenantTransactionClient,
    tenantId: string,
    where: { id: string } | { patientId: string },
  ): Promise<ExternalDose[]> {
    const byId = 'id' in where ? where.id : null;
    const byPatient = 'patientId' in where ? where.patientId : null;
    const rows = await tx.$queryRaw<Row[]>`
      SELECT d.id, d.patient_person_id, d.vaccine_id, d.vaccine_name, d.card_group, d.also_covers, d.dose,
             d.applied_on, d.place, d.place_name, d.lot_number, d.manufacturer, d.source, d.recorded_unit_id,
             u.name AS unit_name, d.recorded_by, ur.name AS recorder_name, d.recorded_at, d.voided_at,
             d.voided_by, uv.name AS voider_name, d.void_reason
        FROM external_doses d
        JOIN units u ON u.tenant_id = d.tenant_id AND u.id = d.recorded_unit_id
        JOIN users ur ON ur.tenant_id = d.tenant_id AND ur.id = d.recorded_by
        LEFT JOIN users uv ON uv.tenant_id = d.tenant_id AND uv.id = d.voided_by
       WHERE (${byId}::uuid IS NULL OR d.id = ${byId}::uuid)
         AND (${byPatient}::uuid IS NULL OR d.patient_person_id = ${byPatient}::uuid)
       ORDER BY d.applied_on DESC, d.recorded_at DESC
       LIMIT 500`;
    return rows.map((r) => ({
      id: r.id,
      patientId: r.patient_person_id,
      vaccine: { id: r.vaccine_id, name: r.vaccine_name },
      cardGroup: r.card_group as VaccineCardGroup | null,
      alsoCovers: r.also_covers as VaccineCardGroup[],
      dose: r.dose as ApplicationDose,
      appliedOn: isoDateOf(r.applied_on)!,
      place: r.place as ExternalDosePlace,
      placeName: r.place_name,
      lotNumber: r.lot_number,
      manufacturer: r.manufacturer,
      source: r.source as ExternalDoseSource,
      recorded: { at: r.recorded_at.toISOString(), userId: r.recorded_by, name: r.recorder_name },
      recordedUnit: { id: r.recorded_unit_id, name: r.unit_name },
      voided:
        r.voided_at && r.voided_by && r.void_reason
          ? {
              at: r.voided_at.toISOString(),
              userId: r.voided_by,
              name: r.voider_name ?? '',
              reason: this.pii.openNote(
                { tenantId, patientId: r.patient_person_id },
                'external_dose_note',
                r.void_reason,
              ),
            }
          : null,
    }));
  }
}

/** A dose de outro local para a situação vacinal: as linhas que cobre, a dose e o dia (sem as anuladas). */
export const externalScheduleDose = (d: ExternalDose): ScheduleDose | null =>
  d.voided ? null : { groups: [...(d.cardGroup ? [d.cardGroup] : []), ...d.alsoCovers], dose: d.dose, on: d.appliedOn };
