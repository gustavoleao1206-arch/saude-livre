import {
  type ApplicationDose,
  type ApplicationSite,
  isValidCns,
  isValidCpf,
  RiaClinicalContextSchema,
  type RiaClinicalContext,
  RNDS_CODE_SYSTEMS,
  RNDS_LEPROSY_CONTACT_CODE,
  RNDS_PRIVATE_SERVICE_STRATEGY,
  RNDS_ROUTE_CODES,
  RNDS_SITE_CODES,
  rndsPrivateDose,
  RndsManufacturerCodeSchema,
  SipniCodeSchema,
  type VaccineRoute,
} from '@sl/contracts';
import { localDate, localIso } from './ria-dates.js';

/**
 * Envio ao DATASUS (ADR-0013 e ADR-0066): o Registro de Imunobiológico Administrado em Rotina (RIA-R) como `Bundle` FHIR
 * R4 do tipo `document`, com uma `Composition` e uma `Immunization`, pelos perfis do pacote oficial
 * `br.gov.saude.ria.fhir` 1.0.0 (https://fhir.saude.gov.br/ria/). O mapa de cada campo está em
 * `docs/envio-datasus/MAPA-DE-CAMPOS.md`. `Condition` só existe na estratégia "Especial", que o serviço privado não usa.
 */
export const RIA_R_PROFILES = {
  composition: 'http://www.saude.gov.br/fhir/r4/StructureDefinition/BRRegistroImunobiologicoAdministradoRotina-2.0',
  immunization: 'http://www.saude.gov.br/fhir/r4/StructureDefinition/BRImunobiologicoAdministrado-3.0',
} as const;

/** O título é fixo no perfil, assim mesmo: sem acento e com "na". */
export const RIA_R_TITLE = 'Registro de Imunobiologico Administrado na Rotina';

const NS = 'http://www.saude.gov.br/fhir/r4';
/** O sistema do identificador local: o solicitante dado pela RNDS no credenciamento (pode ter letra, NT 9/2021). */
export const localIdSystem = (requesterId: string): string => `${NS}/NamingSystem/BRRNDS-${requesterId}`;

/** Uma aplicação pronta para virar RIA-R (valores já decifrados e normalizados, só dígitos). */
export interface RiaRecord {
  /** Identificador do solicitante, dado pela RNDS no credenciamento. */
  readonly requesterId: string;
  /** Identificador local do registro: o id da aplicação, o mesmo no registro, na retificação e na consulta. */
  readonly localId: string;
  readonly generatedAt: Date;
  readonly recordedAt: Date;
  /** Fuso da unidade: a data da aplicação é a do dia dela, e as horas levam a diferença do fuso. */
  readonly timezone: string;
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
export const RIA_MISSING = [
  'requester_id',
  'patient_identifier',
  'unit_cnes',
  'professional_cns',
  'sipni_code',
  'manufacturer_code',
  'dose_code',
  'context',
  'leprosy_contact',
  'clinical_data',
] as const;
export type RiaMissing = (typeof RIA_MISSING)[number];

/**
 * O que o documento diz, campo a campo. É a base da impressão digital (o envio recusado volta à fila quando algo aqui
 * muda) e do "o que muda" da retificação. Tem dado da pessoa: só em memória ou cifrado.
 */
export interface RiaContent {
  readonly person: string | null;
  readonly cnes: string | null;
  readonly professional: string | null;
  readonly vaccine: string | null;
  readonly manufacturer: string | null;
  readonly lot: string;
  readonly lotExpiresOn: string | null;
  readonly appliedOn: string | null;
  readonly dose: string | null;
  readonly route: string | null;
  readonly site: string | null;
  readonly group: string | null;
  readonly maternal: string | null;
  readonly leprosyContact: boolean | null;
}

export const RIA_CONTENT_LABELS: Readonly<Record<keyof RiaContent, string>> = {
  person: 'CPF ou CNS do paciente',
  cnes: 'CNES da unidade',
  professional: 'CNS do aplicador',
  vaccine: 'Código da vacina',
  manufacturer: 'Código do fabricante',
  lot: 'Lote',
  lotExpiresOn: 'Validade do lote',
  appliedOn: 'Data da aplicação',
  dose: 'Dose',
  route: 'Via de administração',
  site: 'Local da aplicação',
  group: 'Grupo de atendimento',
  maternal: 'Condição maternal',
  leprosyContact: 'Contato com hanseníase',
};

export type RiaBundleResult =
  | { readonly ok: true; readonly bundle: Record<string, unknown>; readonly professionalCns: string }
  | { readonly ok: false; readonly missing: readonly RiaMissing[] };

const valid = (date: Date): boolean => Number.isFinite(date.getTime());

/**
 * Confere e traduz os dados da aplicação. Um código inválido, inativo ou sem correspondência vira `null`, nunca um
 * código parecido. A pessoa é sempre quem recebeu a dose: o CPF dela, ou o CNS quando não há CPF.
 */
export function riaContent(record: Omit<RiaRecord, 'requesterId' | 'generatedAt'>): RiaContent {
  const cpf = record.patient.cpf ?? '';
  const cns = record.patient.cns ?? '';
  const professional = record.professionalCns ?? '';
  const vaccine = SipniCodeSchema.safeParse(record.sipniCode);
  const manufacturer = RndsManufacturerCodeSchema.safeParse(record.manufacturerCode);
  const context = RiaClinicalContextSchema.safeParse(record.context);
  return {
    person: isValidCpf(cpf) ? cpf : isValidCns(cns) ? cns : null,
    cnes: /^\d{7}$/.test(record.cnes ?? '') ? record.cnes : null,
    professional: isValidCns(professional) ? professional : null,
    vaccine: vaccine.success ? vaccine.data : null,
    manufacturer: manufacturer.success ? manufacturer.data : null,
    lot: record.lotNumber.trim(),
    lotExpiresOn: record.lotExpiresOn,
    appliedOn: valid(record.appliedAt) ? localDate(record.appliedAt, record.timezone) : null,
    dose: rndsPrivateDose(vaccine.success ? vaccine.data : null, record.dose),
    route: RNDS_ROUTE_CODES[record.route]?.code ?? null,
    site: RNDS_SITE_CODES[record.site]?.code ?? null,
    group: context.success ? context.data.group : null,
    maternal: context.success ? context.data.maternal : null,
    leprosyContact: context.success ? (context.data.leprosyContact ?? null) : null,
  };
}

/** O que falta para o registro, na ordem em que a tela mostra. */
export function riaMissing(content: RiaContent): RiaMissing[] {
  const missing: RiaMissing[] = [];
  if (!content.person) missing.push('patient_identifier');
  if (!content.cnes) missing.push('unit_cnes');
  if (!content.professional) missing.push('professional_cns');
  if (!content.vaccine) missing.push('sipni_code');
  if (!content.manufacturer) missing.push('manufacturer_code');
  if (content.vaccine && !content.dose) missing.push('dose_code');
  if (!content.group || !content.maternal) missing.push('context');
  else if (content.vaccine === RNDS_LEPROSY_CONTACT_CODE && content.leprosyContact === null)
    missing.push('leprosy_contact');
  if (!content.lot || !content.appliedOn || !content.route || !content.site) missing.push('clinical_data');
  return missing;
}

/** Rótulos do que mudou entre o documento aceito e o de agora. */
export const riaChanges = (before: RiaContent, now: RiaContent): string[] =>
  (Object.keys(RIA_CONTENT_LABELS) as (keyof RiaContent)[])
    .filter((key) => (before[key] ?? null) !== (now[key] ?? null))
    .map((key) => RIA_CONTENT_LABELS[key]);

const coding = (system: string, code: string) => ({ coding: [{ system, code }] });

/**
 * Monta o RIA-R; sem algum dado obrigatório, devolve a lista do que falta (nunca um documento incompleto). Com
 * `replaces`, é a retificação: mesmo identificador local e a referência ao documento aceito.
 */
export function buildRiaBundle(record: RiaRecord, replaces: string | null = null): RiaBundleResult {
  const content = riaContent(record);
  const missing = riaMissing(content);
  if (!/^[0-9A-Za-z-]{1,40}$/.test(record.requesterId)) missing.unshift('requester_id');
  if (!valid(record.recordedAt) || record.appliedAt > record.generatedAt) {
    if (!missing.includes('clinical_data')) missing.push('clinical_data');
  }
  if (missing.length > 0) return { ok: false, missing };

  const individual = { system: `${NS}/StructureDefinition/BRIndividuo-1.0`, value: content.person! };
  const composition = {
    resourceType: 'Composition',
    id: 'transient-0',
    meta: { profile: [RIA_R_PROFILES.composition] },
    status: 'final',
    type: coding(`${NS}/CodeSystem/BRTipoDocumento`, 'RIA'),
    subject: { identifier: individual },
    // A hora do registro no CRM; a data da aplicação vai em `occurrenceDateTime`.
    date: localIso(record.recordedAt, record.timezone),
    author: [{ identifier: { system: `${NS}/StructureDefinition/BREstabelecimentoSaude-1.0`, value: content.cnes! } }],
    title: RIA_R_TITLE,
    ...(replaces
      ? { relatesTo: [{ code: 'replaces', targetReference: { reference: `Composition/${replaces}` } }] }
      : {}),
    section: [{ entry: [{ reference: 'urn:uuid:transient-1' }] }],
  };
  const immunization = {
    resourceType: 'Immunization',
    id: 'transient-1',
    meta: { profile: [RIA_R_PROFILES.immunization] },
    extension: [
      {
        url: `${NS}/StructureDefinition/BRGrupoAtendimento`,
        valueCodeableConcept: coding(`${NS}/CodeSystem/BRGrupoAtendimento`, content.group!),
      },
      {
        url: `${NS}/StructureDefinition/BRCondicaoMaternal`,
        valueCodeableConcept: coding(`${NS}/CodeSystem/BRCondicaoMaternal`, content.maternal!),
      },
      ...(content.vaccine === RNDS_LEPROSY_CONTACT_CODE
        ? [{ url: `${NS}/StructureDefinition/BRContatoHanseniase`, valueBoolean: content.leprosyContact! }]
        : []),
    ],
    status: 'completed',
    vaccineCode: coding(RNDS_CODE_SYSTEMS.immunobiological, content.vaccine!),
    patient: { identifier: individual },
    occurrenceDateTime: content.appliedOn!,
    primarySource: true,
    manufacturer: { identifier: { system: RNDS_CODE_SYSTEMS.manufacturer, value: content.manufacturer! } },
    lotNumber: content.lot,
    ...(content.lotExpiresOn ? { expirationDate: content.lotExpiresOn } : {}),
    site: coding(RNDS_CODE_SYSTEMS.site, content.site!),
    route: coding(RNDS_CODE_SYSTEMS.route, content.route!),
    performer: [{ actor: { reference: `Practitioner/${content.professional!}` } }],
    protocolApplied: [
      {
        extension: [
          {
            url: `${NS}/StructureDefinition/BREstrategiaVacinacao-1.0`,
            valueCodeableConcept: coding(RNDS_CODE_SYSTEMS.strategy, RNDS_PRIVATE_SERVICE_STRATEGY.code),
          },
        ],
        doseNumberString: content.dose!,
      },
    ],
  };
  const generated = localIso(record.generatedAt, record.timezone);
  return {
    ok: true,
    professionalCns: content.professional!,
    bundle: {
      resourceType: 'Bundle',
      meta: { lastUpdated: generated },
      identifier: { system: localIdSystem(record.requesterId), value: record.localId },
      type: 'document',
      timestamp: generated,
      entry: [
        { fullUrl: 'urn:uuid:transient-0', resource: composition },
        { fullUrl: 'urn:uuid:transient-1', resource: immunization },
      ],
    },
  };
}
