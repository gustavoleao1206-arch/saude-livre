import {
  type ApplicationDose,
  type ScheduleDose,
  type VaccinationStatus,
  type VaccineCardGroup,
  vaccinationStatus,
} from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { isoDateOf } from '../patients/patient-rules.js';

type Covers = { cardGroup: string | null; alsoCovers: string[] };
/** As linhas do cartão que a vacina (ou a dose de outro local) cobre. */
export const groupsOf = (v: Covers | undefined): VaccineCardGroup[] =>
  v ? ([...(v.cardGroup ? [v.cardGroup] : []), ...v.alsoCovers] as VaccineCardGroup[]) : [];

/**
 * As doses tomadas pela pessoa, para a regra do calendário: as aplicadas na rede (sem as estornadas) e as de outro
 * local (sem as anuladas), pelas linhas do cartão das vacinas no catálogo atual.
 */
export async function patientScheduleDoses(tx: TenantTransactionClient, patientId: string): Promise<ScheduleDose[]> {
  const applications = await tx.vaccineApplication.findMany({
    where: { patientPersonId: patientId, reversedAt: null },
    select: { vaccineId: true, dose: true, appliedAt: true },
  });
  const external = await tx.externalDose.findMany({
    where: { patientPersonId: patientId, voidedAt: null },
    select: { cardGroup: true, alsoCovers: true, dose: true, appliedOn: true },
  });
  const applied = new Map(
    (
      await tx.vaccine.findMany({
        where: { id: { in: [...new Set(applications.map((a) => a.vaccineId))] } },
        select: { id: true, cardGroup: true, alsoCovers: true },
      })
    ).map((v) => [v.id, v]),
  );
  return [
    ...applications.map((a) => ({
      groups: groupsOf(applied.get(a.vaccineId)),
      dose: a.dose as ApplicationDose,
      on: a.appliedAt.toISOString().slice(0, 10),
    })),
    ...external.map((d) => ({ groups: groupsOf(d), dose: d.dose as ApplicationDose, on: isoDateOf(d.appliedOn)! })),
  ];
}

/**
 * Situação vacinal da pessoa no dia `today`: as doses aplicadas na rede (sem as estornadas) e as de outro local (sem
 * as anuladas), pelas linhas do cartão das vacinas no catálogo atual. Serve ao aviso "antes do intervalo mínimo" do
 * agendamento (regra 4) e à leitura das próximas doses (`GET /appointments/next-doses`, 0.13.2).
 */
export async function patientVaccinationStatus(
  tx: TenantTransactionClient,
  patient: { id: string; birthDate: Date | null },
  today: string,
): Promise<VaccinationStatus> {
  const doses = await patientScheduleDoses(tx, patient.id);
  return vaccinationStatus({ birthDate: isoDateOf(patient.birthDate), today, doses });
}
