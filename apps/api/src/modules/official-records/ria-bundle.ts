import {
  type ApplicationDose,
  isValidCns,
  isValidCpf,
  RiaClinicalContextSchema,
  type RiaClinicalContext,
  RndsManufacturerCodeSchema,
  SipniCodeSchema,
  type ApplicationSite,
  RNDS_CODE_SYSTEMS,
  RNDS_DOSE_CODES,
  RNDS_PRIVATE_SERVICE_STRATEGY,
  RNDS_ROUTE_CODES,
  RNDS_SITE_CODES,
  type VaccineRoute,
} from '@sl/contracts';

/**
 * Envio à RNDS, F2 (`.ai/architecture/M08-datasus.md`): o Registro de Imunobiológico Administrado em Rotina (RIA-R)
 * como `Bundle` FHIR R4 do tipo `document`, com uma `Composition` e uma `Immunization`, conforme o modelo
 * computacional do guia oficial (https://fhir.saude.gov.br/ria/pt-BR/miRiar.html), pacote 1.0.0 em 15/12/2026.
 * Uso exclusivo de rotina em serviço privado, submetido à validação por estabelecimento pelo adaptador.
 * Exclusão lógica usa DELETE do documento oficial de origem. Este construtor só gera registros originais.
 */
export const RIA_R_PROFILES = {
  composition: 'http://www.saude.gov.br/fhir/r4/StructureDefinition/BRRegistroImunobiologicoAdministradoRotina-2.0',
  immunization: 'http://www.saude.gov.br/fhir/r4/StructureDefinition/BRImunobiologicoAdministrado-3.0',
} as const;

const NS = 'http://www.saude.gov.br/fhir/r4';

/** Uma aplicação pronta para virar RIA-R (valores já decifrados e normalizados, só dígitos). */
export interface RiaRecord {
  /** Identificador do solicitante, dado pela RNDS no credenciamento. */
  readonly requesterId: string;
  /** Identificador local do registro: o id da aplicação, o mesmo no registro e no cancelamento. */
  readonly localId: string;
  readonly generatedAt: Date;
  readonly recordedAt: Date;
  readonly context: RiaClinicalContext | null;
  readonly patient: { readonly cpf: string | null; readonly cns: string | null };
  readonly cnes: string | null;
  readonly professionalCns: string | null;
  readonly sipniCode: string | null;
  readonly manufacturerCode: string | null;
  readonly lotNumber: string;
  /** AAAA-MM-DD. */
  readonly lotExpiresOn: string | null;
  readonly appliedAt: Date;
  readonly dose: ApplicationDose;
  readonly route: VaccineRoute;
  readonly site: ApplicationSite;
}

/** O que falta no cadastro para montar o registro; o envio espera até ser completado. */
export type RiaMissing =
  | 'requester_id'
  | 'patient_identifier'
  | 'unit_cnes'
  | 'professional_cns'
  | 'sipni_code'
  | 'manufacturer_code'
  | 'context'
  | 'clinical_data';

export type RiaBundleResult =
  | { readonly ok: true; readonly bundle: Record<string, unknown>; readonly professionalCns: string }
  | { readonly ok: false; readonly missing: readonly RiaMissing[] };

const coding = (system: string, code: string) => ({ coding: [{ system, code }] });

/** Monta o RIA-R; sem algum dado obrigatório, devolve a lista do que falta (nunca um documento incompleto). */
export function buildRiaBundle(record: RiaRecord): RiaBundleResult {
  const cpf = record.patient.cpf ?? '';
  const cns = record.patient.cns ?? '';
  const person = /^\d{11}$/.test(cpf) && isValidCpf(cpf) ? cpf : /^\d{15}$/.test(cns) && isValidCns(cns) ? cns : null;
  const missing: RiaMissing[] = [];
  if (!/^\d+$/.test(record.requesterId)) missing.push('requester_id');
  if (!person) missing.push('patient_identifier');
  if (!/^\d{7}$/.test(record.cnes ?? '')) missing.push('unit_cnes');
  if (!/^\d{15}$/.test(record.professionalCns ?? '') || !isValidCns(record.professionalCns ?? ''))
    missing.push('professional_cns');
  if (!SipniCodeSchema.safeParse(record.sipniCode).success) missing.push('sipni_code');
  if (!RndsManufacturerCodeSchema.safeParse(record.manufacturerCode).success) missing.push('manufacturer_code');
  if (!RiaClinicalContextSchema.safeParse(record.context).success) missing.push('context');
  if (
    !record.lotNumber.trim() ||
    !Number.isFinite(record.appliedAt.getTime()) ||
    !Number.isFinite(record.recordedAt.getTime()) ||
    record.appliedAt > record.generatedAt ||
    !RNDS_DOSE_CODES[record.dose] ||
    !RNDS_ROUTE_CODES[record.route] ||
    !RNDS_SITE_CODES[record.site]
  )
    missing.push('clinical_data');
  if (missing.length > 0) return { ok: false, missing };

  const individual = { system: `${NS}/StructureDefinition/BRIndividuo-1.0`, value: person! };
  const composition = {
    resourceType: 'Composition',
    meta: { profile: [RIA_R_PROFILES.composition] },
    status: 'final',
    type: coding(`${NS}/CodeSystem/BRTipoDocumento`, 'RIA'),
    subject: { identifier: individual },
    date: record.generatedAt.toISOString(),
    author: [{ identifier: { system: `${NS}/StructureDefinition/BREstabelecimentoSaude-1.0`, value: record.cnes! } }],
    title: 'Registro de Imunobiológico Administrado em Rotina',
    section: [{ entry: [{ reference: 'urn:uuid:transient-1' }] }],
  };
  const immunization = {
    resourceType: 'Immunization',
    meta: { profile: [RIA_R_PROFILES.immunization] },
    status: 'completed',
    primarySource: true,
    recorded: record.recordedAt.toISOString(),
    extension: [
      {
        url: `${NS}/StructureDefinition/BRGrupoAtendimento`,
        valueCodeableConcept: coding(`${NS}/CodeSystem/BRGrupoAtendimento`, record.context!.group),
      },
      {
        url: `${NS}/StructureDefinition/BRCondicaoMaternal`,
        valueCodeableConcept: coding(`${NS}/CodeSystem/BRCondicaoMaternal`, record.context!.maternal),
      },
    ],
    vaccineCode: coding(RNDS_CODE_SYSTEMS.immunobiological, record.sipniCode!),
    patient: { identifier: individual },
    occurrenceDateTime: record.appliedAt.toISOString(),
    manufacturer: { identifier: { system: RNDS_CODE_SYSTEMS.manufacturer, value: record.manufacturerCode! } },
    lotNumber: record.lotNumber,
    ...(record.lotExpiresOn ? { expirationDate: record.lotExpiresOn } : {}),
    site: coding(RNDS_CODE_SYSTEMS.site, RNDS_SITE_CODES[record.site].code),
    route: coding(RNDS_CODE_SYSTEMS.route, RNDS_ROUTE_CODES[record.route].code),
    performer: [{ actor: { reference: `Practitioner/${record.professionalCns!}` } }],
    protocolApplied: [
      {
        doseNumberString: RNDS_DOSE_CODES[record.dose].code,
        extension: [
          {
            url: `${NS}/StructureDefinition/BREstrategiaVacinacao-1.0`,
            valueCodeableConcept: coding(RNDS_CODE_SYSTEMS.strategy, RNDS_PRIVATE_SERVICE_STRATEGY.code),
          },
        ],
      },
    ],
  };
  return {
    ok: true,
    professionalCns: record.professionalCns!,
    bundle: {
      resourceType: 'Bundle',
      identifier: { system: `${NS}/NamingSystem/BRRNDS-${record.requesterId}`, value: record.localId },
      type: 'document',
      timestamp: record.generatedAt.toISOString(),
      entry: [
        { fullUrl: 'urn:uuid:transient-0', resource: composition },
        { fullUrl: 'urn:uuid:transient-1', resource: immunization },
      ],
    },
  };
}
