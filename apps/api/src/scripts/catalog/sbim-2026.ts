import type { VaccineCreateRequest } from '@sl/contracts';

/**
 * Vacinas dos Calendários de Vacinação SBIm 2026/2027 disponíveis nos serviços PRIVADOS de vacinação
 * (coluna "Serviços privados de vacinação" dos calendários prematuro, criança, adolescente, adulto,
 * gestante e idoso). Lista aprovada pelo proprietário em 21/11/2026 ("só as 26").
 *
 * Ficaram de fora:
 * - só da rede pública: Covid-19, imunoglobulinas (IGHAHB, IGHAVZ, IGHAT), pentavalente e tríplice de
 *   células inteiras, dT, VIP isolada, Hib isolada, rotavírus monovalente, HPV4 e VPC10;
 * - a confirmar pelo proprietário: BCG, raiva e os anticorpos monoclonais contra o VSR (nirsevimabe,
 *   clesrovimabe).
 */
export const SBIM_2026_PRIVATE_VACCINES: readonly VaccineCreateRequest[] = [
  { name: 'Hepatite B', abbreviation: 'HepB', route: 'intramuscular' },
  { name: 'Hexavalente acelular (DTPa-HB-VIP-Hib)', abbreviation: 'Hexa', route: 'intramuscular' },
  { name: 'Pentavalente acelular (DTPa-VIP-Hib)', abbreviation: 'Penta acelular', route: 'intramuscular' },
  { name: 'Tríplice bacteriana acelular infantil', abbreviation: 'DTPa', route: 'intramuscular' },
  { name: 'Tetravalente acelular com pólio', abbreviation: 'DTPa-VIP', route: 'intramuscular' },
  { name: 'Tríplice bacteriana acelular do tipo adulto', abbreviation: 'dTpa', route: 'intramuscular' },
  { name: 'Tríplice bacteriana adulto com pólio', abbreviation: 'dTpa-VIP', route: 'intramuscular' },
  { name: 'Rotavírus pentavalente', abbreviation: 'RV5', route: 'oral' },
  { name: 'Pneumocócica conjugada 20-valente', abbreviation: 'VPC20', route: 'intramuscular' },
  { name: 'Pneumocócica conjugada 15-valente', abbreviation: 'VPC15', route: 'intramuscular' },
  { name: 'Meningocócica C conjugada', abbreviation: 'MenC', route: 'intramuscular' },
  { name: 'Meningocócica ACWY conjugada', abbreviation: 'MenACWY', route: 'intramuscular' },
  { name: 'Meningocócica B', abbreviation: 'MenB', route: 'intramuscular' },
  { name: 'Influenza trivalente', abbreviation: 'Influenza 3V', route: 'intramuscular' },
  { name: 'Influenza quadrivalente', abbreviation: 'Influenza 4V', route: 'intramuscular' },
  { name: 'Influenza trivalente de alta dose', abbreviation: 'HD3V', route: 'intramuscular' },
  { name: 'Febre amarela', abbreviation: 'FA', route: 'subcutaneous' },
  { name: 'Hepatite A', abbreviation: 'HepA', route: 'intramuscular' },
  { name: 'Hepatites A e B', abbreviation: 'HepA+B', route: 'intramuscular' },
  { name: 'Tríplice viral (sarampo, caxumba e rubéola)', abbreviation: 'SCR', route: 'subcutaneous' },
  { name: 'Tetraviral (sarampo, caxumba, rubéola e varicela)', abbreviation: 'SCRV', route: 'subcutaneous' },
  { name: 'Varicela', abbreviation: 'VZ', route: 'subcutaneous' },
  { name: 'HPV nonavalente', abbreviation: 'HPV9', route: 'intramuscular' },
  { name: 'Herpes-zóster recombinante', abbreviation: 'VZR', route: 'intramuscular' },
  { name: 'Dengue (Qdenga)', abbreviation: 'Dengue', route: 'subcutaneous' },
  { name: 'Vírus sincicial respiratório', abbreviation: 'VSR', route: 'intramuscular' },
];
