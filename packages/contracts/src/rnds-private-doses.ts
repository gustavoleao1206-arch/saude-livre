import type { ApplicationDose } from './applications.js';

/**
 * Envio ao DATASUS (0.88.0, ADR-0066): as doses que a RNDS admite para cada imunobiológico na estratégia "Serviço Privado" (8).
 *
 * Fonte: planilha "Regras de entrada" do PNI, versão 5, publicada em 27/11/2026 (118 linhas da estratégia 8, 39
 * imunobiológicos). A idade mínima e a máxima da planilha são orientação clínica e não entram aqui.
 */
export const RNDS_PRIVATE_DOSES: Readonly<Record<string, readonly string[]>> = {
  /** HB */
  '9': ['1', '2', '3', '8'],
  /** VFA */
  '14': ['8', '9', '38'],
  /** BCG */
  '15': ['9'],
  /** Hib */
  '17': ['1', '2', '3', '6', '9'],
  /** VIP */
  '22': ['1', '2', '3', '6', '7'],
  /** SCR */
  '24': ['1', '2', '57'],
  /** Penta acelular */
  '29': ['1', '2', '3', '6', '7'],
  /** INF3 */
  '33': ['1', '2', '9'],
  /** VZ */
  '34': ['1', '2'],
  /** MenC */
  '41': ['1', '2', '6', '7', '9'],
  /** Hexa acelular */
  '43': ['1', '2', '3', '6', '7'],
  /** DTPa */
  '47': ['1', '2', '3', '6', '7'],
  /** HAinf */
  '55': ['1', '2'],
  /** SCRV */
  '56': ['1', '2', '9'],
  /** dTpa */
  '57': ['8', '38'],
  /** DTPa/VIP */
  '58': ['1', '2', '3', '6', '7'],
  /** VPC13 */
  '59': ['1', '2', '3', '9', '38'],
  /** HA-HBinf */
  '62': ['1', '2'],
  /** HA-HBad */
  '63': ['1', '2', '3'],
  /** ROTA5 */
  '65': ['1', '2', '3'],
  /** MenACWY */
  '74': ['1', '2', '6', '7', '8', '38'],
  /** VHZ */
  '76': ['9'],
  /** INF4 */
  '77': ['1', '2', '9'],
  /** MenB */
  '78': ['1', '2', '38'],
  /** Dengue */
  '82': ['1', '2', '3'],
  /** HAad */
  '83': ['1', '2'],
  /** HPV9 */
  '93': ['1', '2', '3'],
  /** VHZR */
  '101': ['1', '2'],
  /** DNG */
  '104': ['1', '2'],
  /** VPC15 */
  '106': ['1', '2', '3', '38'],
  /** VPC20 */
  '107': ['1', '2', '3', '9', '38'],
  /** VVSR-Rec */
  '108': ['9'],
  /** VVSR-RecAdj */
  '109': ['9'],
  /** INF4-alta dosagem */
  '110': ['9'],
  /** dTpa/VIP */
  '111': ['1', '2', '3', '8', '38'],
  /** NIRSEVIMABE 0,5ml */
  '115': ['59'],
  /** NIRSEVIMABE 1,0ml */
  '116': ['59', '60'],
  /** INF3-alta dosagem */
  '117': ['9'],
  /** clesrovimabe */
  '119': ['59'],
};

/** Situação das tabelas usadas no envio. A data de revisão é a da última conferência com as fontes oficiais. */
export const RNDS_TERMINOLOGY = {
  profile: { name: 'RIA-R (br.gov.saude.ria.fhir)', version: '1.0.0', publishedOn: '2026-12-15' },
  privateDoses: { name: 'Regras de entrada do PNI', version: '5', publishedOn: '2026-11-27' },
  reviewedOn: '2026-12-22',
  /** A Portaria GM/MS 5.663/2024 dá 15 dias para adequar o sistema a uma regra nova: a revisão cabe nesse prazo. */
  reviewEveryDays: 15,
} as const;

/**
 * Os códigos oficiais de mesmo significado de cada dose do CRM, na ordem de preferência. "Reforço" tem nome igual no
 * código 38, e na primeira posição do esquema a tabela chama de "1º Reforço" (6). "Dose anual" não tem código igual.
 */
const SAME_MEANING: Readonly<Record<ApplicationDose, readonly string[]>> = {
  D1: ['1'],
  D2: ['2'],
  D3: ['3'],
  D4: ['4'],
  D5: ['5'],
  REF: ['38', '6'],
  REF2: ['7'],
  DU: ['9'],
  DA: [],
};

/**
 * O código oficial da dose para a vacina no Serviço Privado, ou `null`. Sem correspondência segura não há código
 * aproximado: a dose fica pendente até o responsável técnico conferir.
 */
export function rndsPrivateDose(immunobiological: string | null, dose: ApplicationDose): string | null {
  const allowed = immunobiological ? RNDS_PRIVATE_DOSES[immunobiological] : undefined;
  return allowed ? (SAME_MEANING[dose].find((code) => allowed.includes(code)) ?? null) : null;
}

/** As combinações "vacina:dose do CRM" que têm código oficial (a consulta da tela usa a mesma regra do envio). */
export const RNDS_PRIVATE_COMBINATIONS: readonly string[] = Object.keys(RNDS_PRIVATE_DOSES).flatMap((code) =>
  (Object.keys(SAME_MEANING) as ApplicationDose[]).filter((d) => rndsPrivateDose(code, d)).map((d) => `${code}:${d}`),
);

/** BCG: o perfil oficial exige dizer se a pessoa tem contato com hanseníase. */
export const RNDS_LEPROSY_CONTACT_CODE = '15';
