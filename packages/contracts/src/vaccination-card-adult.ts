import type { ApplicationDose } from './applications.js';
import { VACCINE_CARD_GROUP_LABELS, VACCINE_CARD_GROUPS, type VaccineCardGroup } from './catalog.js';
import { ADULT_AGE, ageOn } from './patients.js';
import type { VaccinationCardEntry, VaccinationCardPlacement, VaccinationCardSlot } from './vaccination-card.js';
import { vaccinationCardSlotDose } from './vaccination-card.js';

/*
 * (0.45.0) A CARTEIRA DE VACINAS DO ADULTO, no modelo impresso da rede que o proprietário mandou em 05/12/2026
 * ("CADERNETA ADULTO - SAUDE LIVRE.pdf"): "melhore a caderneta dos pacientes coloque exatamente esta".
 *
 * O impresso é uma faixa dobrável com dois lados:
 * - a FRENTE tem a grade com 6 colunas (dTpa/dT, Pneumo, Meningo B, Meningo ACWY, Outras e Outras) e, à direita, a
 *   capa (marca, "Carteira de Vacinas · Adulto", Nome, Data de nascimento e um quadro em branco);
 * - o VERSO tem a grade com 9 colunas (Hepatite A, Hepatite B, Tríplice Viral, Varicela, Febre Amarela, Herpes
 *   Zóster, Dengue, Influenza (Gripe) e HPV).
 *
 * As duas grades têm 4 linhas. Cada coluna tem, de cima para baixo, os espaços com Data, Lote, Unid. e Ass.; as células
 * que sobram ficam em branco, como no impresso (servem para anotar à mão). Não há dose nem laboratório no espaço: as
 * doses entram pela data, da mais antiga para a mais nova.
 *
 * A coluna usa a linha da vacina no catálogo (`cardGroup`), como o cartão infantil. As duas "Outras" recebem as vacinas
 * cuja linha não tem coluna aqui (BCG, rotavírus, COVID-19, VSR, campanha…) e as vacinas sem linha. O que não cabe vai
 * para "Outras vacinas", como no cartão infantil. A lista de colunas fica A VALIDAR pelo responsável técnico.
 */

/** Os dois modelos do cartão. O infantil é o de 22/11/2026 (`VACCINATION_CARD_PAGES`). */
export const VACCINATION_CARD_MODELS = ['child', 'adult'] as const;
export type VaccinationCardModel = (typeof VACCINATION_CARD_MODELS)[number];
export const VACCINATION_CARD_MODEL_LABELS: Record<VaccinationCardModel, string> = {
  child: 'Infantil',
  adult: 'Adulto',
};

/**
 * O modelo que a tela abre: o do adulto a partir de 18 anos (`ADULT_AGE`), o infantil abaixo disso e sem a data de
 * nascimento. A pessoa pode trocar na tela.
 */
export function defaultVaccinationCardModel(birthDate: string | null, today: string): VaccinationCardModel {
  return birthDate && ageOn(birthDate, today) >= ADULT_AGE ? 'adult' : 'child';
}

export interface AdultCardColumn {
  /** Chave estável da coluna. */
  readonly key: string;
  /** O título, como no impresso. */
  readonly title: string;
  /** As linhas do catálogo que entram aqui. Nas duas "Outras": as linhas sem coluna (`ADULT_CARD_OTHER_GROUPS`). */
  readonly groups: readonly VaccineCardGroup[];
  /** Nas duas "Outras": também a vacina sem linha (`cardGroup` nulo). */
  readonly ungrouped: boolean;
  /** Quantos espaços (Data, Lote, Unid., Ass.) a coluna tem, de cima para baixo; o resto das 4 linhas fica em branco. */
  readonly slots: number;
}

export interface AdultCardSlot {
  /** Chave estável do espaço: `adult:<coluna>:<posição>`. */
  readonly key: string;
  readonly column: AdultCardColumn;
  /** A posição na coluna, de 1 a `column.slots`. */
  readonly position: number;
}

/** As linhas de cada coluna nomeada do impresso. */
const NAMED: readonly (readonly [key: string, title: string, groups: readonly VaccineCardGroup[], slots: number])[] = [
  ['dtpa', 'dTpa/dT', ['dtpa_adult'], 2],
  ['pneumo', 'Pneumo', ['pneumococcal', 'pneumo23'], 3],
  ['meningo_b', 'Meningo B', ['meningo_b'], 2],
  ['meningo_acwy', 'Meningo ACWY', ['meningo_acwy'], 2],
  ['hepatitis_a', 'Hepatite A', ['hepatitis_a'], 2],
  ['hepatitis_b', 'Hepatite B', ['hepatitis_b'], 3],
  ['mmr', 'Tríplice Viral', ['mmr'], 2],
  ['varicella', 'Varicela', ['varicella'], 2],
  ['yellow_fever', 'Febre Amarela', ['yellow_fever'], 1],
  ['zoster', 'Herpes Zóster', ['zoster'], 3],
  ['dengue', 'Dengue', ['dengue'], 3],
  ['influenza', 'Influenza (Gripe)', ['influenza'], 4],
  ['hpv', 'HPV', ['hpv'], 3],
];

const NAMED_GROUPS = new Set(NAMED.flatMap(([, , groups]) => groups));

/** As linhas do catálogo sem coluna própria na carteira do adulto: entram nas duas "Outras". */
export const ADULT_CARD_OTHER_GROUPS: readonly VaccineCardGroup[] = VACCINE_CARD_GROUPS.filter(
  (g) => !NAMED_GROUPS.has(g),
);

const named = (key: string): AdultCardColumn => {
  const [, title, groups, slots] = NAMED.find(([k]) => k === key)!;
  return { key, title, groups, ungrouped: false, slots };
};
const other = (key: string): AdultCardColumn => ({
  key,
  title: 'Outras',
  groups: ADULT_CARD_OTHER_GROUPS,
  ungrouped: true,
  slots: 1,
});

/** Quantas linhas cada grade tem no impresso. */
export const ADULT_VACCINATION_CARD_ROWS = 4;

/** As duas grades do impresso, da esquerda para a direita: a frente (com a capa à direita) e o verso. */
export const ADULT_VACCINATION_CARD_SIDES: readonly (readonly AdultCardColumn[])[] = [
  [named('dtpa'), named('pneumo'), named('meningo_b'), named('meningo_acwy'), other('others_1'), other('others_2')],
  [
    named('hepatitis_a'),
    named('hepatitis_b'),
    named('mmr'),
    named('varicella'),
    named('yellow_fever'),
    named('zoster'),
    named('dengue'),
    named('influenza'),
    named('hpv'),
  ],
];

const COLUMNS = ADULT_VACCINATION_CARD_SIDES.flat();

/** Os espaços da coluna, de cima para baixo. */
export function adultCardSlots(column: AdultCardColumn): AdultCardSlot[] {
  return Array.from({ length: column.slots }, (_, i) => ({
    key: `adult:${column.key}:${i + 1}`,
    column,
    position: i + 1,
  }));
}

const SLOT_BY_KEY = new Map(COLUMNS.flatMap(adultCardSlots).map((slot) => [slot.key, slot] as const));

/** O espaço pela chave (erro se a chave não existe). */
export function adultCardSlot(key: string): AdultCardSlot {
  const slot = SLOT_BY_KEY.get(key);
  if (!slot) throw new Error(`Espaço da carteira do adulto desconhecido: ${key}`);
  return slot;
}

/** A coluna aceita a vacina desta linha do catálogo (`null` = vacina sem linha)? */
export function adultCardColumnAccepts(column: AdultCardColumn, cardGroup: VaccineCardGroup | null): boolean {
  return cardGroup === null ? column.ungrouped : column.groups.includes(cardGroup);
}

/**
 * Põe cada aplicação NÃO estornada no primeiro espaço livre da sua coluna, da mais antiga à mais nova, qualquer que seja
 * a dose. As duas "Outras" se enchem na ordem (a primeira, depois a segunda). Sobra vai para `others`.
 */
export function placeOnAdultVaccinationCard<T extends VaccinationCardEntry>(
  applications: readonly T[],
): VaccinationCardPlacement<T> {
  const ordered = applications
    .filter((a) => !a.reversed)
    .map((a, i) => ({ a, i, at: Date.parse(a.applied.at) }))
    .sort((x, y) => x.at - y.at || x.i - y.i);
  const slots: Record<string, T> = {};
  const others: T[] = [];
  for (const { a } of ordered) {
    const slot = COLUMNS.filter((c) => adultCardColumnAccepts(c, a.vaccine.cardGroup))
      .flatMap(adultCardSlots)
      .find((s) => !slots[s.key]);
    if (slot) slots[slot.key] = a;
    else others.push(a);
  }
  return { slots, others };
}

/**
 * A dose sugerida ao registrar pelo espaço vazio da carteira do adulto: a dose anual na Influenza, o reforço na
 * dTpa/dT, a dose única nas colunas de um espaço (Febre Amarela e as duas "Outras") e, nas outras, a dose na ordem do
 * espaço (1ª, 2ª, 3ª). É só a sugestão: a pessoa pode trocar no formulário.
 */
export function adultCardSlotDose(slot: AdultCardSlot): ApplicationDose {
  if (slot.column.key === 'influenza') return 'DA';
  if (slot.column.key === 'dtpa') return 'REF';
  if (slot.column.slots === 1) return 'DU';
  const ordered: readonly ApplicationDose[] = ['D1', 'D2', 'D3', 'D4', 'D5'];
  return ordered[Math.min(slot.position, ordered.length) - 1]!;
}

/**
 * (0.45.0) O alvo do "Adicionar" pelo espaço vazio, nos dois modelos do cartão: o que o formulário de dose de outro
 * local precisa saber do espaço.
 */
export interface VaccinationCardTarget {
  /** O título do espaço, para a janela ("Hexavalente / Pentavalente · 1ª dose", "Pneumo"). */
  readonly title: string;
  /** As linhas do catálogo que o espaço aceita: a escolha da vacina se limita às vacinas ativas destas linhas. */
  readonly groups: readonly VaccineCardGroup[];
  /** Aceita também a vacina sem linha (as "Outras" da carteira do adulto). */
  readonly ungrouped: boolean;
  /** A vacina fora do catálogo: o nome e a linha sugeridos (vazio e nulo nas "Outras"). */
  readonly vaccineName: string;
  readonly cardGroup: VaccineCardGroup | null;
  readonly dose: ApplicationDose;
  /** A Hepatite B "Ao nascer" do cartão infantil: a data sugerida é a do nascimento. */
  readonly atBirth: boolean;
}

/** O alvo do espaço do cartão infantil. */
export function vaccinationCardSlotTarget(slot: VaccinationCardSlot): VaccinationCardTarget {
  const name = VACCINE_CARD_GROUP_LABELS[slot.group];
  return {
    title: `${name}${slot.label ? ` · ${slot.label}` : ''}`,
    groups: [slot.group],
    ungrouped: false,
    vaccineName: name,
    cardGroup: slot.group,
    dose: vaccinationCardSlotDose(slot),
    atBirth: slot.atBirth === true,
  };
}

/** O alvo do espaço da carteira do adulto. */
export function adultCardSlotTarget(slot: AdultCardSlot): VaccinationCardTarget {
  const { column } = slot;
  return {
    title: column.title,
    groups: column.groups,
    ungrouped: column.ungrouped,
    vaccineName: column.ungrouped ? '' : column.title,
    cardGroup: column.ungrouped ? null : column.groups[0]!,
    dose: adultCardSlotDose(slot),
    atBirth: false,
  };
}

/** A vacina desta linha do catálogo pode ser escolhida para o alvo? */
export function vaccinationCardTargetAccepts(
  target: VaccinationCardTarget,
  cardGroup: VaccineCardGroup | null,
): boolean {
  return cardGroup === null ? target.ungrouped : target.groups.includes(cardGroup);
}
