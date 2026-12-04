import type { ApplicationDose } from './applications.js';
import { VACCINE_CARD_GROUPS, type VaccineCardGroup } from './catalog.js';

/*
 * Cartão de vacinas da rede (0.9.0): a grade do cartão impresso (modelo A4 de 22/11/2026) e a regra que
 * põe cada aplicação no seu espaço. Cada espaço do cartão tem Lab., Lote, Dose, Data e Ass.; a tela e a
 * impressão preenchem com o fabricante, o lote, a dose, a data e o vacinador com o registro.
 *
 * O encaixe usa a linha da vacina no catálogo (`cardGroup`) e a dose registrada. A lista de linhas e de
 * espaços segue o cartão impresso e fica A VALIDAR pelo responsável técnico, como a triagem.
 */

export interface VaccinationCardSlot {
  /** Chave estável do espaço: `<linha>:<posição>`. */
  readonly key: string;
  readonly group: VaccineCardGroup;
  /** Título do espaço, como no cartão ("1ª dose", "Reforço (4 anos)"); vazio nas linhas sem dose. */
  readonly label: string;
  /** Doses que entram aqui; `null` = qualquer dose, na ordem das datas. */
  readonly doses: readonly ApplicationDose[] | null;
  /** Só a dose aplicada antes de 30 dias de vida (Hepatite B "Ao nascer"). */
  readonly atBirth?: true;
}

const FIRST: readonly ApplicationDose[] = ['D1', 'DU'];

function doses(group: VaccineCardGroup, ...spec: ('1' | '2' | '3' | 'ref')[]): VaccinationCardSlot[] {
  const by = {
    '1': { label: '1ª dose', doses: FIRST },
    '2': { label: '2ª dose', doses: ['D2'] },
    '3': { label: '3ª dose', doses: ['D3'] },
    ref: { label: 'Reforço', doses: ['REF'] },
  } as const;
  return spec.map((s) => ({ key: `${group}:${s}`, group, ...by[s] }));
}

function free(group: VaccineCardGroup, count: number, label = ''): VaccinationCardSlot[] {
  return Array.from({ length: count }, (_, i) => ({ key: `${group}:${i + 1}`, group, label, doses: null }));
}

/** Espaços de cada linha, na ordem em que as doses entram. */
export const VACCINATION_CARD_SLOTS: Readonly<Record<VaccineCardGroup, readonly VaccinationCardSlot[]>> = {
  bcg: free('bcg', 1, 'Dose única'),
  hepatitis_b: [
    { key: 'hepatitis_b:birth', group: 'hepatitis_b', label: 'Ao nascer', doses: FIRST, atBirth: true },
    ...doses('hepatitis_b', '1', '2', '3'),
  ],
  hexa_penta: doses('hexa_penta', '1', '2', '3', 'ref'),
  pneumococcal: doses('pneumococcal', '1', '2', '3', 'ref'),
  rotavirus: doses('rotavirus', '1', '2', '3'),
  yellow_fever: [
    { key: 'yellow_fever:1', group: 'yellow_fever', label: '1ª dose', doses: FIRST },
    { key: 'yellow_fever:2', group: 'yellow_fever', label: '2ª dose', doses: ['D2', 'REF'] },
  ],
  meningo_acwy: doses('meningo_acwy', '1', '2', 'ref'),
  meningo_b: doses('meningo_b', '1', '2', 'ref'),
  hepatitis_a: doses('hepatitis_a', '1', '2'),
  mmr: doses('mmr', '1', '2'),
  varicella: doses('varicella', '1', '2'),
  dtpa_ipv: free('dtpa_ipv', 1, 'Reforço (4 anos)'),
  hpv: doses('hpv', '1', '2', '3'),
  zoster: doses('zoster', '1', '2'),
  pneumo23: free('pneumo23', 2),
  dengue: doses('dengue', '1', '2'),
  rsv: free('rsv', 2),
  influenza: free('influenza', 6),
  covid: free('covid', 3),
  dtpa_adult: free('dtpa_adult', 6),
  campaign: free('campaign', 6),
};

const SLOT_BY_KEY = new Map(
  VACCINE_CARD_GROUPS.flatMap((g) => VACCINATION_CARD_SLOTS[g]).map((slot) => [slot.key, slot] as const),
);

/** O espaço pela chave (erro se a chave não existe: só para as chaves de `VACCINATION_CARD_PAGES`). */
export function vaccinationCardSlot(key: string): VaccinationCardSlot {
  const slot = SLOT_BY_KEY.get(key);
  if (!slot) throw new Error(`Espaço do cartão desconhecido: ${key}`);
  return slot;
}

/**
 * (0.39.1) A dose sugerida ao registrar pelo espaço vazio do cartão ("clicar e adicionar", pedido do proprietário de
 * 03/12/2026): a dose do espaço; nas linhas sem dose, a dose única (BCG e campanha), o reforço (dTpa-VIP dos 4 anos e
 * dTpa do adulto), a dose anual (influenza) ou a dose na ordem do espaço (COVID-19, pneumo 23 e VSR: 1ª, 2ª, 3ª). É só
 * a sugestão: a pessoa pode trocar no formulário. O encaixe continua com `placeOnVaccinationCard`.
 */
export function vaccinationCardSlotDose(slot: VaccinationCardSlot): ApplicationDose {
  if (slot.doses) return slot.doses[0]!;
  if (slot.group === 'bcg' || slot.group === 'campaign') return 'DU';
  if (slot.group === 'dtpa_ipv' || slot.group === 'dtpa_adult') return 'REF';
  if (slot.group === 'influenza') return 'DA';
  const position = Number(slot.key.split(':')[1]);
  const ordered: readonly ApplicationDose[] = ['D1', 'D2', 'D3', 'D4', 'D5'];
  return ordered[Math.min(Math.max(Number.isInteger(position) ? position : 1, 1), ordered.length) - 1]!;
}

/**
 * As duas páginas internas do cartão impresso, na posição de leitura: linhas de 7 espaços, da esquerda
 * para a direita (chaves de `VACCINATION_CARD_SLOTS`). No impresso, espaços vizinhos da mesma linha do
 * catálogo dividem o título (ex.: "Hexavalente / Pentavalente" sobre 4 espaços).
 */
export const VACCINATION_CARD_PAGES: readonly (readonly (readonly string[])[])[] = [
  [
    ['bcg:1', 'hepatitis_b:birth', 'hexa_penta:1', 'hexa_penta:2', 'hexa_penta:3', 'hexa_penta:ref', 'pneumococcal:1'],
    ['rotavirus:1', 'rotavirus:2', 'rotavirus:3', 'yellow_fever:1', 'meningo_acwy:1', 'meningo_b:1', 'pneumococcal:2'],
    ['hepatitis_a:1', 'mmr:1', 'varicella:1', 'yellow_fever:2', 'meningo_acwy:2', 'meningo_b:2', 'pneumococcal:3'],
    ['hepatitis_a:2', 'mmr:2', 'varicella:2', 'dtpa_ipv:1', 'meningo_acwy:ref', 'meningo_b:ref', 'pneumococcal:ref'],
  ],
  [
    ['hpv:1', 'hpv:2', 'hpv:3', 'zoster:1', 'zoster:2', 'pneumo23:1', 'pneumo23:2'],
    ['hepatitis_b:1', 'hepatitis_b:2', 'hepatitis_b:3', 'dengue:1', 'dengue:2', 'rsv:1', 'rsv:2'],
    ['influenza:1', 'influenza:2', 'covid:1', 'dtpa_adult:1', 'dtpa_adult:2', 'campaign:1', 'campaign:2'],
    ['influenza:3', 'influenza:4', 'covid:2', 'dtpa_adult:3', 'dtpa_adult:4', 'campaign:3', 'campaign:4'],
    ['influenza:5', 'influenza:6', 'covid:3', 'dtpa_adult:5', 'dtpa_adult:6', 'campaign:5', 'campaign:6'],
  ],
];

/** O mínimo de uma aplicação que o encaixe usa (`VaccineApplication` serve). */
export interface VaccinationCardEntry {
  readonly vaccine: { readonly cardGroup: VaccineCardGroup | null };
  readonly dose: ApplicationDose;
  readonly applied: { readonly at: string };
  readonly reversed: unknown;
}

export interface VaccinationCardPlacement<T> {
  /** Aplicação de cada espaço ocupado, pela chave do espaço. */
  readonly slots: Readonly<Record<string, T>>;
  /** Aplicações sem espaço no cartão (sem linha, dose sem espaço ou linha cheia), da mais antiga à mais nova. */
  readonly others: readonly T[];
}

const DAY_MS = 86_400_000;

/**
 * Põe cada aplicação NÃO estornada no seu espaço, da mais antiga à mais nova: o primeiro espaço livre da
 * linha da vacina que aceita a dose. "Ao nascer" só recebe a 1ª dose aplicada antes de 30 dias de vida
 * (`birthDate` = data de nascimento, `YYYY-MM-DD`). Sobra vai para `others`.
 */
export function placeOnVaccinationCard<T extends VaccinationCardEntry>(
  applications: readonly T[],
  birthDate: string | null,
): VaccinationCardPlacement<T> {
  const born = birthDate ? Date.parse(`${birthDate}T00:00:00Z`) : Number.NaN;
  const ordered = applications
    .filter((a) => !a.reversed)
    .map((a, i) => ({ a, i, at: Date.parse(a.applied.at) }))
    .sort((x, y) => x.at - y.at || x.i - y.i);
  const slots: Record<string, T> = {};
  const others: T[] = [];
  for (const { a, at } of ordered) {
    const group = a.vaccine.cardGroup;
    const newborn = Number.isFinite(born) && at >= born && at - born < 30 * DAY_MS;
    const slot = group
      ? VACCINATION_CARD_SLOTS[group].find(
          (s) => !slots[s.key] && (!s.atBirth || newborn) && (s.doses === null || s.doses.includes(a.dose)),
        )
      : undefined;
    if (slot) slots[slot.key] = a;
    else others.push(a);
  }
  return { slots, others };
}
