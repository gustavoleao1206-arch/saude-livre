import { z } from 'zod';
import { ApplicationDoseSchema, ApplicationReversalRequestSchema } from './applications.js';
import { VaccineCardGroupSchema } from './catalog.js';
import { cleanText, listOf, nullableFormField, PersonStampSchema, ReasonStampSchema, UuidSchema } from './common.js';

/*
 * Doses tomadas FORA da rede (0.10.0, ADR-0014; M08 item 9, "Histórico externo"): a atendente lança o que
 * está no cartão antigo, no registro do SUS ou no que a pessoa declara. Entram no cartão de vacinas e na
 * situação vacinal (o que falta tomar), marcadas como de outro local, sem estoque e sem direito de dose.
 * Dado de saúde: nada em URL nem em log. Correção por anulação, com motivo (o registro fica).
 */

export const EXTERNAL_DOSE_PLACES = ['public_network', 'private_clinic', 'abroad', 'other'] as const;
export const ExternalDosePlaceSchema = z.enum(EXTERNAL_DOSE_PLACES, { error: 'Selecione onde foi aplicada' });
export type ExternalDosePlace = z.infer<typeof ExternalDosePlaceSchema>;
export const EXTERNAL_DOSE_PLACE_LABELS: Record<ExternalDosePlace, string> = {
  public_network: 'Rede pública (SUS)',
  private_clinic: 'Outra clínica particular',
  abroad: 'Exterior',
  other: 'Outro local',
};

export const EXTERNAL_DOSE_SOURCES = ['vaccination_card', 'sus_record', 'declared'] as const;
export const ExternalDoseSourceSchema = z.enum(EXTERNAL_DOSE_SOURCES, { error: 'Selecione de onde veio a informação' });
export type ExternalDoseSource = z.infer<typeof ExternalDoseSourceSchema>;
export const EXTERNAL_DOSE_SOURCE_LABELS: Record<ExternalDoseSource, string> = {
  vaccination_card: 'Cartão ou caderneta de vacinas',
  sus_record: 'Registro do SUS (Meu SUS Digital)',
  declared: 'Declaração da pessoa',
};

/**
 * `POST /patients/:id/external-doses` (`applications.write`, `Idempotency-Key`). Com `vaccineId` (vacina do
 * catálogo), a API usa o nome, a linha do cartão e as linhas cobertas da vacina. Sem ela, `vaccineName` é
 * obrigatório, e `cardGroup` escolhe a linha (nula = "Outras vacinas"). A data não pode ser futura nem
 * anterior ao nascimento (`appliedOn`).
 */
export const ExternalDoseCreateRequestSchema = z
  .object({
    vaccineId: UuidSchema.nullable().default(null),
    vaccineName: nullableFormField(cleanText(2, 120)).default(null),
    cardGroup: VaccineCardGroupSchema.nullable().default(null),
    dose: ApplicationDoseSchema,
    appliedOn: z.iso.date({ error: 'Informe a data da aplicação' }),
    place: ExternalDosePlaceSchema,
    placeName: nullableFormField(cleanText(2, 120)).default(null),
    lotNumber: nullableFormField(cleanText(1, 40)).default(null),
    manufacturer: nullableFormField(cleanText(2, 80)).default(null),
    source: ExternalDoseSourceSchema,
  })
  .superRefine((v, ctx) => {
    if (!v.vaccineId && !v.vaccineName) {
      ctx.addIssue({ code: 'custom', path: ['vaccineName'], message: 'Informe a vacina' });
    }
  })
  .meta({ id: 'ExternalDoseCreateRequest' });
export type ExternalDoseCreateRequest = z.input<typeof ExternalDoseCreateRequestSchema>;

/** `POST /external-doses/:id/void` (`applications.write`, `Idempotency-Key`): anula com motivo. */
export const ExternalDoseVoidRequestSchema = ApplicationReversalRequestSchema.meta({ id: 'ExternalDoseVoidRequest' });
export type ExternalDoseVoidRequest = z.input<typeof ExternalDoseVoidRequestSchema>;

export const ExternalDoseSchema = z
  .object({
    id: UuidSchema,
    patientId: UuidSchema,
    /** `id` nulo: vacina fora do catálogo (o nome é o informado). */
    vaccine: z.object({ id: UuidSchema.nullable(), name: z.string() }),
    cardGroup: VaccineCardGroupSchema.nullable(),
    alsoCovers: z.array(VaccineCardGroupSchema),
    dose: ApplicationDoseSchema,
    appliedOn: z.iso.date(),
    place: ExternalDosePlaceSchema,
    placeName: z.string().nullable(),
    lotNumber: z.string().nullable(),
    manufacturer: z.string().nullable(),
    source: ExternalDoseSourceSchema,
    recorded: PersonStampSchema,
    recordedUnit: z.object({ id: UuidSchema, name: z.string() }),
    voided: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'ExternalDose' });
export type ExternalDose = z.infer<typeof ExternalDoseSchema>;

export const ExternalDoseListSchema = listOf(ExternalDoseSchema).meta({ id: 'ExternalDoseList' });
export type ExternalDoseList = z.infer<typeof ExternalDoseListSchema>;
