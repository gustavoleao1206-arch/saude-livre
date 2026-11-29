import type { VaccineCreateRequest } from '@sl/contracts';

/**
 * Vacinas dos Calendários de Vacinação SBIm 2026/2027 disponíveis nos serviços PRIVADOS de vacinação
 * (coluna "Serviços privados de vacinação" dos calendários prematuro, criança, adolescente, adulto,
 * gestante e idoso). Lista aprovada pelo proprietário em 21/11/2026 ("só as 26").
 *
 * Ficaram de fora:
 * - só da rede pública: Covid-19, imunoglobulinas (IGHAHB, IGHAVZ, IGHAT), pentavalente e tríplice de
 *   células inteiras, dT, VIP isolada, Hib isolada, rotavírus monovalente, HPV4 e VPC10;
 * - BCG: só da rede pública no calendário (decisão do proprietário em 22/11: fica de fora).
 *
 * Em 22/11/2026 o proprietário incluiu a raiva (pré-exposição) e os anticorpos monoclonais contra o VSR
 * (nirsevimabe e clesrovimabe), que estão na rede privada. Os anticorpos entram na linha VSR do cartão.
 *
 * `cardGroup` (22/11/2026, 0.9.0): a linha do cartão de vacinas impresso, a validar pelo responsável técnico.
 * Sem linha no cartão ("Outras vacinas"): a meningocócica C e a hepatites A e B combinada.
 * `alsoCovers` (0.10.0): as combinadas contam também para outras linhas nos esquemas (hexavalente → hepatite B,
 * tetraviral → varicela, hepatites A e B → as duas).
 */
const SBIM_2026_BASE: readonly VaccineCreateRequest[] = [
  { name: 'Hepatite B', abbreviation: 'HepB', route: 'intramuscular', cardGroup: 'hepatitis_b' },
  {
    name: 'Hexavalente acelular (DTPa-HB-VIP-Hib)',
    abbreviation: 'Hexa',
    route: 'intramuscular',
    cardGroup: 'hexa_penta',
    alsoCovers: ['hepatitis_b'],
  },
  {
    name: 'Pentavalente acelular (DTPa-VIP-Hib)',
    abbreviation: 'Penta acelular',
    route: 'intramuscular',
    cardGroup: 'hexa_penta',
  },
  {
    name: 'Tríplice bacteriana acelular infantil',
    abbreviation: 'DTPa',
    route: 'intramuscular',
    cardGroup: 'dtpa_ipv',
  },
  { name: 'Tetravalente acelular com pólio', abbreviation: 'DTPa-VIP', route: 'intramuscular', cardGroup: 'dtpa_ipv' },
  {
    name: 'Tríplice bacteriana acelular do tipo adulto',
    abbreviation: 'dTpa',
    route: 'intramuscular',
    cardGroup: 'dtpa_adult',
  },
  {
    name: 'Tríplice bacteriana adulto com pólio',
    abbreviation: 'dTpa-VIP',
    route: 'intramuscular',
    cardGroup: 'dtpa_adult',
  },
  { name: 'Rotavírus pentavalente', abbreviation: 'RV5', route: 'oral', cardGroup: 'rotavirus' },
  {
    name: 'Pneumocócica conjugada 20-valente',
    abbreviation: 'VPC20',
    route: 'intramuscular',
    cardGroup: 'pneumococcal',
  },
  {
    name: 'Pneumocócica conjugada 15-valente',
    abbreviation: 'VPC15',
    route: 'intramuscular',
    cardGroup: 'pneumococcal',
  },
  { name: 'Meningocócica C conjugada', abbreviation: 'MenC', route: 'intramuscular', cardGroup: null },
  { name: 'Meningocócica ACWY conjugada', abbreviation: 'MenACWY', route: 'intramuscular', cardGroup: 'meningo_acwy' },
  { name: 'Meningocócica B', abbreviation: 'MenB', route: 'intramuscular', cardGroup: 'meningo_b' },
  { name: 'Influenza trivalente', abbreviation: 'Influenza 3V', route: 'intramuscular', cardGroup: 'influenza' },
  { name: 'Influenza quadrivalente', abbreviation: 'Influenza 4V', route: 'intramuscular', cardGroup: 'influenza' },
  { name: 'Influenza trivalente de alta dose', abbreviation: 'HD3V', route: 'intramuscular', cardGroup: 'influenza' },
  { name: 'Febre amarela', abbreviation: 'FA', route: 'subcutaneous', cardGroup: 'yellow_fever' },
  { name: 'Hepatite A', abbreviation: 'HepA', route: 'intramuscular', cardGroup: 'hepatitis_a' },
  {
    name: 'Hepatites A e B',
    abbreviation: 'HepA+B',
    route: 'intramuscular',
    cardGroup: null,
    alsoCovers: ['hepatitis_a', 'hepatitis_b'],
  },
  { name: 'Tríplice viral (sarampo, caxumba e rubéola)', abbreviation: 'SCR', route: 'subcutaneous', cardGroup: 'mmr' },
  {
    name: 'Tetraviral (sarampo, caxumba, rubéola e varicela)',
    abbreviation: 'SCRV',
    route: 'subcutaneous',
    cardGroup: 'mmr',
    alsoCovers: ['varicella'],
  },
  { name: 'Varicela', abbreviation: 'VZ', route: 'subcutaneous', cardGroup: 'varicella' },
  { name: 'HPV nonavalente', abbreviation: 'HPV9', route: 'intramuscular', cardGroup: 'hpv' },
  { name: 'Herpes-zóster recombinante', abbreviation: 'VZR', route: 'intramuscular', cardGroup: 'zoster' },
  { name: 'Dengue (Qdenga)', abbreviation: 'Dengue', route: 'subcutaneous', cardGroup: 'dengue' },
  { name: 'Vírus sincicial respiratório', abbreviation: 'VSR', route: 'intramuscular', cardGroup: 'rsv' },
  { name: 'Raiva (inativada)', abbreviation: 'Raiva', route: 'intramuscular', cardGroup: null },
  {
    name: 'Nirsevimabe (anticorpo monoclonal contra o VSR)',
    abbreviation: 'Nirsevimabe',
    route: 'intramuscular',
    cardGroup: 'rsv',
  },
  {
    name: 'Clesrovimabe (anticorpo monoclonal contra o VSR)',
    abbreviation: 'Clesrovimabe',
    route: 'intramuscular',
    cardGroup: 'rsv',
  },
];

/**
 * Envio à RNDS (0.22.2, `.ai/architecture/M08-datasus.md`): o código de cada vacina no SI-PNI (BRImunobiologico,
 * `RNDS_IMMUNOBIOLOGICALS` dos contratos), proposto pelo Claude em 29/11/2026 e a conferir pelo responsável técnico.
 * Sem código na vacina (vai na apresentação, ou falta decidir):
 * - Hepatite A (55 infantil, 83 adulto, 35 virossomal) e Hepatites A e B (62 infantil, 63 adulto): pela apresentação;
 * - Vírus sincicial respiratório (108 sem adjuvante, 109 adjuvada) e Nirsevimabe (115 de 0,5 ml, 116 de 1,0 ml): pela
 *   apresentação;
 * - Raiva (inativada): a tabela tem dois códigos ativos (37 e 92), a decidir;
 * - Clesrovimabe: ainda sem código na tabela.
 */
export const SBIM_2026_SIPNI_CODES: Readonly<Record<string, string>> = {
  'Hepatite B': '9',
  'Hexavalente acelular (DTPa-HB-VIP-Hib)': '43',
  'Pentavalente acelular (DTPa-VIP-Hib)': '29',
  'Tríplice bacteriana acelular infantil': '47',
  'Tetravalente acelular com pólio': '58',
  'Tríplice bacteriana acelular do tipo adulto': '57',
  'Tríplice bacteriana adulto com pólio': '111',
  'Rotavírus pentavalente': '65',
  'Pneumocócica conjugada 20-valente': '107',
  'Pneumocócica conjugada 15-valente': '106',
  'Meningocócica C conjugada': '41',
  'Meningocócica ACWY conjugada': '74',
  'Meningocócica B': '78',
  'Influenza trivalente': '33',
  'Influenza quadrivalente': '77',
  'Influenza trivalente de alta dose': '117',
  'Febre amarela': '14',
  'Tríplice viral (sarampo, caxumba e rubéola)': '24',
  'Tetraviral (sarampo, caxumba, rubéola e varicela)': '56',
  Varicela: '34',
  'HPV nonavalente': '93',
  'Herpes-zóster recombinante': '101',
  'Dengue (Qdenga)': '104',
};

export const SBIM_2026_PRIVATE_VACCINES: readonly VaccineCreateRequest[] = SBIM_2026_BASE.map((v) => ({
  ...v,
  sipniCode: SBIM_2026_SIPNI_CODES[v.name] ?? null,
}));
