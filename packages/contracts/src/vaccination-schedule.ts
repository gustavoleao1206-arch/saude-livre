import { z } from 'zod';
import { type ApplicationDose, ApplicationDoseSchema, VaccineApplicationSchema } from './applications.js';
import { type VaccineCardGroup, VaccineCardGroupSchema } from './catalog.js';
import { type ExternalDose, ExternalDoseSchema } from './external-doses.js';

/*
 * Situação vacinal (0.10.0, ADR-0014; M08 item 10 e decisão D5): o que a pessoa já pode tomar e o que vem a
 * seguir, pelos Calendários de Vacinação SBIm 2026/2027 (criança, adolescente, adulto e idoso) para pessoas
 * SEM condição especial, só com as vacinas dos serviços privados. É a lista que o cartão mostra e que o
 * chatbot (módulo 11) vai poder oferecer.
 *
 * A VALIDAR PELO RESPONSÁVEL TÉCNICO. Fora destas regras, o profissional avalia: gestantes, comorbidades,
 * situações ocupacionais e epidemiológicas, esquemas de resgate de crianças maiores e as vacinas que são só
 * da rede pública (BCG, covid-19, hepatite B depois do nascimento).
 */

export const VACCINATION_SCHEDULE_VERSION = 'SBIm 2026/2027 · regras v1 (a validar pelo responsável técnico)';
export const VACCINATION_STATUS_DISCLAIMER =
  'Sugestão pelo calendário SBIm para pessoas sem condições especiais. Não substitui a avaliação do profissional.';

/** Deslocamento de calendário (anos, meses e dias). */
export interface DateOffset {
  readonly y?: number;
  readonly m?: number;
  readonly d?: number;
}

/** Soma anos, meses e dias a uma data `YYYY-MM-DD`; o dia que não existe no mês vira o último dia. */
export function addToDate(iso: string, offset: DateOffset): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const months = y * 12 + (m - 1) + (offset.y ?? 0) * 12 + (offset.m ?? 0);
  const year = Math.floor(months / 12);
  const month = months - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const base = Date.UTC(year, month, Math.min(d, lastDay)) + (offset.d ?? 0) * 86_400_000;
  return new Date(base).toISOString().slice(0, 10);
}

export interface ScheduleStep {
  readonly dose: ApplicationDose;
  /** Dose de quem nunca tomou nenhuma dose da linha (o reforço da adolescência vira a 1ª dose). */
  readonly doseIfNeverVaccinated?: ApplicationDose;
  /** Idade recomendada: a partir dela a dose fica "pode tomar". */
  readonly age: DateOffset;
  /** Intervalo mínimo desde a dose anterior. */
  readonly after?: DateOffset;
  /** Outro intervalo quando a dose anterior foi tomada a partir desta idade (febre amarela, varicela, HPV). */
  readonly afterIfPreviousFrom?: { readonly age: DateOffset; readonly after: DateOffset };
  /** Só faz parte do esquema quando a 1ª dose foi (ou vai ser) a partir desta idade (3ª dose do HPV no adulto). */
  readonly onlyIfFirstFrom?: DateOffset;
}

export interface ScheduleRule {
  readonly group: VaccineCardGroup;
  /** Faixa da idade ATUAL em que a regra vale: de `from` até antes de `to`. */
  readonly from: DateOffset;
  readonly to?: DateOffset;
  /** Só contam as doses tomadas a partir desta idade. */
  readonly countFrom?: DateOffset;
  readonly steps: readonly ScheduleStep[];
  /** Depois da última etapa, uma dose a cada intervalo (gripe anual, dTpa de 10 em 10 anos). */
  readonly every?: { readonly dose: ApplicationDose; readonly after: DateOffset };
  /** A 1ª dose só até esta idade (inclusive), e a série termina antes desta outra (rotavírus). */
  readonly startBy?: DateOffset;
  readonly finishBy?: DateOffset;
  readonly note?: string;
}

const M = (m: number): DateOffset => ({ m });
const Y = (y: number): DateOffset => ({ y });

/** As regras, por linha do cartão. Uma linha pode ter regras para faixas de idade que não se sobrepõem. */
export const VACCINATION_SCHEDULE_RULES: readonly ScheduleRule[] = [
  // ------------------------------------------------------------- criança
  {
    group: 'hepatitis_b',
    from: {},
    to: M(1),
    steps: [{ dose: 'D1', age: {} }],
    note: 'Ao nascer. As doses seguintes vêm na vacina hexavalente.',
  },
  {
    group: 'rotavirus',
    from: {},
    to: M(8),
    startBy: { m: 3, d: 15 },
    finishBy: M(8),
    steps: [
      { dose: 'D1', age: M(2) },
      { dose: 'D2', age: M(4), after: M(1) },
      { dose: 'D3', age: M(6), after: M(1) },
    ],
    note: 'Pentavalente: a 1ª dose até 3 meses e 15 dias e a última até 7 meses e 29 dias.',
  },
  {
    group: 'hexa_penta',
    from: {},
    to: Y(7),
    steps: [
      { dose: 'D1', age: M(2) },
      { dose: 'D2', age: M(4), after: M(1) },
      { dose: 'D3', age: M(6), after: M(1) },
      { dose: 'REF', age: M(15), after: M(6) },
    ],
  },
  {
    group: 'pneumococcal',
    from: {},
    to: Y(2),
    steps: [
      { dose: 'D1', age: M(2) },
      { dose: 'D2', age: M(4), after: M(1) },
      { dose: 'D3', age: M(6), after: M(1) },
      { dose: 'REF', age: M(12), after: M(2) },
    ],
    note: 'Conjugada (VPC20 ou VPC15) no primeiro ano, com reforço entre 12 e 15 meses.',
  },
  {
    group: 'meningo_acwy',
    from: {},
    to: Y(10),
    steps: [
      { dose: 'D1', age: M(3) },
      { dose: 'D2', age: M(5), after: M(2) },
      { dose: 'REF', age: M(12), after: M(2) },
      { dose: 'REF2', age: Y(5), after: Y(1) },
    ],
  },
  {
    group: 'meningo_b',
    from: {},
    to: Y(2),
    steps: [
      { dose: 'D1', age: M(3) },
      { dose: 'D2', age: M(5), after: M(2) },
      { dose: 'REF', age: M(12), after: M(2) },
    ],
  },
  {
    group: 'influenza',
    from: M(6),
    to: Y(9),
    steps: [
      { dose: 'D1', age: M(6) },
      { dose: 'D2', age: M(6), after: M(1) },
    ],
    every: { dose: 'DA', after: Y(1) },
    note: 'Na primeira vez, antes dos 9 anos, duas doses com um mês de intervalo; depois, uma dose por ano.',
  },
  {
    group: 'yellow_fever',
    from: M(9),
    to: Y(60),
    steps: [
      { dose: 'D1', age: M(9) },
      { dose: 'D2', age: Y(4), after: M(1), afterIfPreviousFrom: { age: Y(5), after: Y(10) } },
    ],
    note: 'Duas doses. Quem tomou a 1ª a partir dos 5 anos toma a 2ª dez anos depois.',
  },
  {
    group: 'hepatitis_a',
    from: M(12),
    to: Y(60),
    steps: [
      { dose: 'D1', age: M(12) },
      { dose: 'D2', age: M(18), after: M(6) },
    ],
  },
  {
    group: 'mmr',
    from: M(12),
    to: Y(60),
    steps: [
      { dose: 'D1', age: M(12) },
      { dose: 'D2', age: M(15), after: M(1) },
    ],
  },
  {
    group: 'varicella',
    from: M(12),
    to: Y(60),
    steps: [
      { dose: 'D1', age: M(12) },
      { dose: 'D2', age: M(15), after: M(3), afterIfPreviousFrom: { age: Y(13), after: M(1) } },
    ],
  },
  {
    group: 'dtpa_ipv',
    from: Y(4),
    to: Y(7),
    countFrom: Y(3),
    steps: [{ dose: 'REF', age: Y(4) }],
    note: 'Reforço entre 4 e 6 anos.',
  },
  {
    group: 'rsv',
    from: {},
    to: M(12),
    steps: [{ dose: 'DU', age: {} }],
    note: 'Anticorpo monoclonal (nirsevimabe ou clesrovimabe) no primeiro ano de vida.',
  },
  {
    group: 'dengue',
    from: Y(4),
    to: Y(61),
    steps: [
      { dose: 'D1', age: Y(4) },
      { dose: 'D2', age: Y(4), after: M(3) },
    ],
    note: 'Qdenga, dos 4 aos 60 anos. Contraindicada para gestantes e lactantes.',
  },
  // ------------------------------------------------------------- adolescente
  {
    group: 'hpv',
    from: Y(9),
    to: Y(46),
    steps: [
      { dose: 'D1', age: Y(9) },
      { dose: 'D2', age: Y(9), after: M(6), afterIfPreviousFrom: { age: Y(20), after: M(1) } },
      { dose: 'D3', age: Y(9), after: M(5), onlyIfFirstFrom: Y(20) },
    ],
    note: 'HPV9: duas doses (0 e 6 meses) antes dos 20 anos; três doses (0, 1 a 2 e 6 meses) a partir dos 20.',
  },
  {
    group: 'meningo_acwy',
    from: Y(10),
    to: Y(20),
    countFrom: Y(10),
    steps: [{ dose: 'REF', doseIfNeverVaccinated: 'D1', age: Y(11) }],
    note: 'Reforço aos 11 anos para quem tomou na infância.',
  },
  {
    group: 'meningo_b',
    from: Y(10),
    to: Y(20),
    countFrom: Y(10),
    steps: [
      { dose: 'D1', age: Y(10) },
      { dose: 'D2', age: Y(10), after: M(1) },
    ],
  },
  {
    group: 'dtpa_adult',
    from: Y(9),
    countFrom: Y(9),
    steps: [{ dose: 'REF', age: Y(9) }],
    every: { dose: 'REF', after: Y(10) },
    note: 'Reforço aos 9 anos e depois a cada dez anos.',
  },
  {
    group: 'influenza',
    from: Y(9),
    steps: [{ dose: 'DA', age: M(6) }],
    every: { dose: 'DA', after: Y(1) },
    note: 'Uma dose por ano.',
  },
  // ------------------------------------------------------------- adulto e idoso
  {
    group: 'pneumococcal',
    from: Y(50),
    countFrom: Y(50),
    steps: [{ dose: 'DU', age: Y(50) }],
    note: 'VPC20 em dose única a partir dos 50 anos.',
  },
  {
    group: 'zoster',
    from: Y(50),
    steps: [
      { dose: 'D1', age: Y(50) },
      { dose: 'D2', age: Y(50), after: M(2) },
    ],
    note: 'Vacina inativada (VZR), duas doses com dois meses de intervalo.',
  },
  {
    group: 'rsv',
    from: Y(70),
    countFrom: Y(60),
    steps: [{ dose: 'DU', age: Y(70) }],
    note: 'Rotina a partir dos 70 anos; dos 60 aos 69, só para quem tem maior risco (avaliação do profissional).',
  },
];

/** Uma dose tomada, para a regra: as linhas que ela cobre, a dose e o dia (`YYYY-MM-DD`). */
export interface ScheduleDose {
  readonly groups: readonly VaccineCardGroup[];
  readonly dose: ApplicationDose;
  readonly on: string;
}

export const VACCINATION_STATUS_KINDS = ['due', 'upcoming'] as const;
export const VaccinationStatusKindSchema = z.enum(VACCINATION_STATUS_KINDS);
export type VaccinationStatusKind = z.infer<typeof VaccinationStatusKindSchema>;
export const VACCINATION_STATUS_KIND_LABELS: Record<VaccinationStatusKind, string> = {
  due: 'Pode tomar agora',
  upcoming: 'Próximas doses',
};

export const VaccinationStatusItemSchema = z.object({
  group: VaccineCardGroupSchema,
  dose: ApplicationDoseSchema,
  status: VaccinationStatusKindSchema,
  /** A partir de quando a dose pode ser tomada. */
  dueFrom: z.iso.date(),
  note: z.string().nullable(),
});
export type VaccinationStatusItem = z.infer<typeof VaccinationStatusItemSchema>;

export const VaccinationStatusSchema = z
  .object({
    version: z.string(),
    evaluatedOn: z.iso.date(),
    /** `no_birth_date`: sem a data de nascimento, não dá para calcular. */
    unavailable: z.enum(['no_birth_date']).nullable(),
    items: z.array(VaccinationStatusItemSchema),
  })
  .meta({ id: 'VaccinationStatus' });
export type VaccinationStatus = z.infer<typeof VaccinationStatusSchema>;

function evaluate(rule: ScheduleRule, birth: string, today: string, doses: readonly ScheduleDose[], repeat = true) {
  const at = (o: DateOffset) => addToDate(birth, o);
  if (today < at(rule.from) || (rule.to && today >= at(rule.to))) return null;
  const all = doses
    .filter((d) => d.groups.includes(rule.group) && d.on >= birth)
    .sort((a, b) => (a.on < b.on ? -1 : 1));
  const taken = rule.countFrom ? all.filter((d) => d.on >= at(rule.countFrom!)) : all;
  const firstOn = taken[0]?.on ?? today;
  const steps = rule.steps.filter((s) => !s.onlyIfFirstFrom || firstOn >= at(s.onlyIfFirstFrom));
  const previous = taken.at(-1);
  let dose: ApplicationDose;
  let dueFrom: string;
  if (taken.length < steps.length) {
    if (taken.length === 0 && rule.startBy && today > at(rule.startBy)) return null;
    const step = steps[taken.length]!;
    const after =
      previous && step.afterIfPreviousFrom && previous.on >= at(step.afterIfPreviousFrom.age)
        ? step.afterIfPreviousFrom.after
        : step.after;
    dueFrom = at(step.age);
    if (previous && after) {
      const fromPrevious = addToDate(previous.on, after);
      if (fromPrevious > dueFrom) dueFrom = fromPrevious;
    }
    if (rule.finishBy && dueFrom >= at(rule.finishBy)) return null;
    dose = all.length === 0 && step.doseIfNeverVaccinated ? step.doseIfNeverVaccinated : step.dose;
  } else if (repeat && rule.every && previous) {
    dose = rule.every.dose;
    dueFrom = addToDate(previous.on, rule.every.after);
  } else {
    return null;
  }
  return {
    group: rule.group,
    dose,
    status: dueFrom <= today ? 'due' : 'upcoming',
    dueFrom,
    note: rule.note ?? null,
  } satisfies VaccinationStatusItem;
}

/**
 * O que a pessoa pode tomar agora e as próximas doses, pela idade em `today` e pelas doses já tomadas (da
 * rede e de fora, sem as estornadas ou anuladas). Uma linha por vez: a próxima dose de cada esquema. Ordem:
 * primeiro as que já pode tomar, depois pela data.
 */
export function vaccinationStatus(input: {
  readonly birthDate: string | null;
  readonly today: string;
  readonly doses: readonly ScheduleDose[];
}): VaccinationStatus {
  const base = { version: VACCINATION_SCHEDULE_VERSION, evaluatedOn: input.today };
  if (!input.birthDate) return { ...base, unavailable: 'no_birth_date', items: [] };
  const items = VACCINATION_SCHEDULE_RULES.map((rule) => evaluate(rule, input.birthDate!, input.today, input.doses))
    .filter((item): item is VaccinationStatusItem => item !== null)
    .sort((a, b) => (a.status === b.status ? (a.dueFrom < b.dueFrom ? -1 : 1) : a.status === 'due' ? -1 : 1));
  return { ...base, unavailable: null, items };
}

/**
 * (0.47.0, A2) A dose seguinte do esquema de uma linha do cartão, depois da última dose dela (tomada ou já agendada):
 * a regra da idade nessa data e só as etapas do esquema (sem a repetição anual ou de 10 em 10 anos). Nulo quando o
 * esquema termina, a pessoa está fora da faixa da regra ou não há regra para a linha. Serve à proposta de "agendar o
 * esquema inteiro" (ADR-0042): o responsável técnico confere os intervalos.
 */
export function seriesNextDose(input: {
  readonly birthDate: string;
  readonly group: VaccineCardGroup;
  readonly doses: readonly ScheduleDose[];
}): { readonly dose: ApplicationDose; readonly dueFrom: string; readonly after: string } | null {
  const last = input.doses
    .filter((d) => d.groups.includes(input.group) && d.on >= input.birthDate)
    .reduce<string | null>((max, d) => (max === null || d.on > max ? d.on : max), null);
  if (last === null) return null;
  for (const rule of VACCINATION_SCHEDULE_RULES) {
    if (rule.group !== input.group) continue;
    const item = evaluate(rule, input.birthDate, last, input.doses, false);
    if (item) return { dose: item.dose, dueFrom: item.dueFrom, after: last };
  }
  return null;
}

/**
 * `GET /patients/:id/vaccination-record` (`applications.read`, leitura auditada): o cartão inteiro numa
 * leitura (as aplicações da rede, as doses de outro local e a situação vacinal).
 */
export const VaccinationRecordSchema = z
  .object({
    applications: z.array(VaccineApplicationSchema),
    externalDoses: z.array(ExternalDoseSchema),
    status: VaccinationStatusSchema,
  })
  .meta({ id: 'VaccinationRecord' });
export type VaccinationRecord = z.infer<typeof VaccinationRecordSchema>;

/**
 * Dose de outro local no formato do encaixe do cartão (`placeOnVaccinationCard`). A data vira meio-dia UTC
 * do dia informado; `source` é a dose original.
 */
export function externalDoseCardEntry(dose: ExternalDose) {
  return {
    source: dose,
    vaccine: { cardGroup: dose.cardGroup },
    dose: dose.dose,
    applied: { at: `${dose.appliedOn}T12:00:00.000Z` },
    reversed: dose.voided,
  };
}
export type ExternalDoseCardEntry = ReturnType<typeof externalDoseCardEntry>;
