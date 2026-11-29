import { z } from 'zod';
import type { ApplicationDose, ApplicationSite } from './applications.js';
import type { VaccineRoute } from './catalog.js';

/**
 * Envio ao DataSUS (RNDS), F1 (contratos 0.22.2; `.ai/architecture/M08-datasus.md`): os códigos oficiais que o
 * Registro de Imunobiológico Administrado em Rotina (RIA-R 2.0) usa.
 *
 * Fonte: os CodeSystems da RNDS (endereços canônicos `http://www.saude.gov.br/fhir/r4/CodeSystem/...`), lidos em
 * 29/11/2026 no guia público da Secretaria de Estado da Saúde de Goiás (REDS-GO 1.1.0,
 * https://fhir.saude.go.gov.br/r4/reds-go/), que republica os artefatos da RNDS "sem alteração semântica". O projeto
 * do Ministério no Simplifier pede login. Antes do envio real, conferir contra a tabela que o DATASUS entregar no
 * credenciamento.
 *
 * Só as vacinas e os anticorpos monoclonais de uso numa clínica privada: ficam de fora soros, imunoglobulinas,
 * diluentes e as vacinas da covid-19 (do SUS).
 */

export const RNDS_CODE_SYSTEMS = {
  immunobiological: 'http://www.saude.gov.br/fhir/r4/CodeSystem/BRImunobiologico',
  dose: 'http://www.saude.gov.br/fhir/r4/CodeSystem/BRDose',
  route: 'http://www.saude.gov.br/fhir/r4/CodeSystem/BRViaAdministracao',
  site: 'http://www.saude.gov.br/fhir/r4/CodeSystem/BRLocalAplicacao',
  strategy: 'http://www.saude.gov.br/fhir/r4/CodeSystem/BREstrategiaVacinacao',
  manufacturer: 'http://www.saude.gov.br/fhir/r4/CodeSystem/BRFabricantePNI',
} as const;

export interface RndsImmunobiological {
  readonly code: string;
  readonly abbreviation: string;
  readonly name: string;
  /** Inativo: a RNDS só aceita na transcrição de caderneta, nunca numa aplicação. */
  readonly inactive?: true;
}

/** BRImunobiologico: vacinas (sem as da covid-19) e anticorpos monoclonais. */
export const RNDS_IMMUNOBIOLOGICALS: readonly RndsImmunobiological[] = [
  { code: '5', abbreviation: 'DT', name: 'vacina difteria e tétano infantil' },
  { code: '9', abbreviation: 'HB', name: 'vacina hepatite B' },
  { code: '13', abbreviation: 'MenAC', name: 'vacina meningo AC' },
  { code: '14', abbreviation: 'VFA', name: 'vacina febre amarela' },
  { code: '15', abbreviation: 'BCG', name: 'vacina BCG' },
  { code: '17', abbreviation: 'Hib', name: 'vacina Hib' },
  { code: '18', abbreviation: 'VR embrião de galinha', name: 'vacina raiva embrião de galinha', inactive: true },
  { code: '21', abbreviation: 'VPP23', name: 'vacina pneumo 23' },
  { code: '22', abbreviation: 'VIP', name: 'vacina inativada poliomielite' },
  { code: '24', abbreviation: 'SCR', name: 'vacina tríplice viral' },
  { code: '25', abbreviation: 'dT', name: 'vacina difteria e tétano adulto' },
  { code: '26', abbreviation: 'VPC10', name: 'vacina pneumo 10' },
  { code: '28', abbreviation: 'VOPb', name: 'vacina oral poliomielite bivalente' },
  { code: '29', abbreviation: 'Penta acelular', name: 'vacina penta acelular (DTPa/VIP/Hib)' },
  { code: '30', abbreviation: 'FTp', name: 'vacina febre tifóide' },
  { code: '33', abbreviation: 'INF3', name: 'vacina influenza trivalente' },
  { code: '34', abbreviation: 'VZ', name: 'vacina varicela' },
  { code: '35', abbreviation: 'HA virossomal', name: 'vacina hepatite A (virossomal)' },
  { code: '36', abbreviation: 'SR', name: 'vacina dupla viral' },
  { code: '37', abbreviation: 'VR', name: 'vacina raiva (inativada)' },
  { code: '39', abbreviation: 'Tetra', name: 'vacina DTP/Hib' },
  { code: '40', abbreviation: 'VPC7', name: 'vacina pneumo 7' },
  { code: '41', abbreviation: 'MenC', name: 'vacina meningo C' },
  { code: '42', abbreviation: 'Penta', name: 'vacina penta (DTP/HB/Hib)' },
  { code: '43', abbreviation: 'Hexa acelular', name: 'vacina hexa acelular (DTPa/HB/VIP/Hib)' },
  { code: '44', abbreviation: 'INFH1N1-2009', name: 'vacina influenza A (H1N1) (inativada, fragmentada)' },
  { code: '45', abbreviation: 'ROTA', name: 'vacina rotavírus' },
  { code: '46', abbreviation: 'DTP', name: 'vacina DTP' },
  { code: '47', abbreviation: 'DTPa', name: 'vacina DTPa infantil' },
  { code: '51', abbreviation: 'Fta', name: 'vacina febre tifóide (atenuada)' },
  { code: '55', abbreviation: 'HAinf', name: 'vacina hepatite A infantil' },
  { code: '56', abbreviation: 'SCRV', name: 'vacina tetraviral' },
  { code: '57', abbreviation: 'dTpa', name: 'vacina dTpa adulto' },
  { code: '58', abbreviation: 'DTPa/VIP', name: 'vacina tetra acelular DTPa/VIP' },
  { code: '59', abbreviation: 'VPC13', name: 'vacina pneumo 13' },
  { code: '60', abbreviation: 'HPV2', name: 'vacina HPV bivalente' },
  { code: '61', abbreviation: 'Tétano', name: 'vacina tétano' },
  { code: '62', abbreviation: 'HA-HBinf', name: 'vacina hepatite A e B infantil' },
  { code: '63', abbreviation: 'HA-HBad', name: 'vacina hepatite A e B adulto' },
  { code: '64', abbreviation: 'INF3-ID', name: 'vacina influenza trivalente ID' },
  { code: '65', abbreviation: 'ROTA5', name: 'vacina rotavírus pentavalente' },
  { code: '66', abbreviation: 'MenBC', name: 'vacina meningo BC' },
  { code: '67', abbreviation: 'HPV4', name: 'vacina HPV quadrivalente' },
  { code: '68', abbreviation: 'HPV2', name: 'vacina HPV bivalente' },
  { code: '70', abbreviation: 'Sarampo', name: 'vacina sarampo' },
  { code: '71', abbreviation: 'Rubéola', name: 'vacina rubéola' },
  { code: '72', abbreviation: 'INFH1N1-2009', name: 'vacina influenza A (H1N1) (inativada, fragmentada)' },
  { code: '73', abbreviation: 'SCRV', name: 'vacina sarampo, caxumba, rubéola e varicela' },
  { code: '74', abbreviation: 'MenACWY', name: 'vacina meningo ACWY' },
  { code: '75', abbreviation: 'VCO', name: 'vacina cólera oral' },
  { code: '76', abbreviation: 'VHZ', name: 'vacina herpes-zóster (atenuada)' },
  { code: '77', abbreviation: 'INF4', name: 'vacina influenza tetravalente' },
  { code: '78', abbreviation: 'MenB', name: 'vacina meningo B' },
  { code: '82', abbreviation: 'Dengue', name: 'vacina dengue (recombinante e atenuada)' },
  { code: '83', abbreviation: 'HAad', name: 'vacina hepatite A adulto' },
  { code: '84', abbreviation: 'VFA-F', name: 'vacina febre amarela fracionada' },
  { code: '92', abbreviation: 'VR', name: 'vacina raiva' },
  { code: '93', abbreviation: 'HPV9', name: 'vacina HPV nonavalente' },
  { code: '100', abbreviation: 'VVS', name: 'vacina varíola símia (atenuada)' },
  { code: '101', abbreviation: 'VHZR', name: 'vacina herpes-zóster (recombinante)' },
  { code: '104', abbreviation: 'DNG', name: 'vacina dengue (atenuada)' },
  { code: '106', abbreviation: 'VPC15', name: 'vacina pneumo 15' },
  { code: '107', abbreviation: 'VPC20', name: 'vacina pneumo 20' },
  { code: '108', abbreviation: 'VVSR-Rec', name: 'vacina vírus sincicial infecções A e B (recombinante)' },
  {
    code: '109',
    abbreviation: 'VVSR-RecAdj',
    name: 'vacina vírus sincicial contra infecções (recombinante, adjuvada)',
  },
  { code: '110', abbreviation: 'Dosagem INF4-alta', name: 'vacina influenza tetravalente - alta dosagem' },
  { code: '111', abbreviation: 'dTpa/VIP', name: 'vacina tetra acelular dTpa/VIP' },
  { code: '113', abbreviation: 'CHIKUNGUNYA', name: 'vacina chikungunya (recombinante e atenuada)' },
  { code: '115', abbreviation: 'NIRSEVIMABE 0,5ml', name: 'nirsevimabe 0,5 ml (anticorpo monoclonal)' },
  { code: '116', abbreviation: 'NIRSEVIMABE 1,0ml', name: 'nirsevimabe 1,0 ml (anticorpo monoclonal)' },
  { code: '117', abbreviation: 'Dosagem INF3-alta', name: 'vacina influenza trivalente - alta dosagem' },
];

const ACTIVE_CODES = new Set(RNDS_IMMUNOBIOLOGICALS.filter((i) => !i.inactive).map((i) => i.code));

/** O imunobiológico pelo código (ou `undefined`). */
export const rndsImmunobiological = (code: string): RndsImmunobiological | undefined =>
  RNDS_IMMUNOBIOLOGICALS.find((i) => i.code === code);

/** Código do imunobiológico na RNDS (SI-PNI) de ENTRADA: só os ativos da tabela acima. */
export const SipniCodeSchema = z
  .string()
  .trim()
  .refine((v) => ACTIVE_CODES.has(v), 'Código do SI-PNI inexistente ou inativo')
  .meta({ description: 'Código do imunobiológico na RNDS (BRImunobiologico)', example: '107' });

/** Código do SI-PNI em RESPOSTAS. */
export const SipniCodeValueSchema = z.string().regex(/^\d{1,6}$/);

/**
 * BRDose. `DA` é "Dose Adicional" na RNDS; no CRM o rótulo é "Dose anual" (a confirmar com o responsável técnico
 * antes do envio real, `.ai/architecture/M08-datasus.md`).
 */
export const RNDS_DOSE_CODES: Readonly<Record<ApplicationDose, { code: string; display: string }>> = {
  D1: { code: '1', display: '1ª Dose' },
  D2: { code: '2', display: '2ª Dose' },
  D3: { code: '3', display: '3ª Dose' },
  D4: { code: '4', display: '4ª Dose' },
  D5: { code: '5', display: '5ª Dose' },
  REF: { code: '6', display: '1º Reforço' },
  REF2: { code: '7', display: '2º Reforço' },
  DU: { code: '9', display: 'Única' },
  DA: { code: '37', display: 'Dose Adicional' },
};

/** BRViaAdministracao. */
export const RNDS_ROUTE_CODES: Readonly<Record<VaccineRoute, { code: string; display: string }>> = {
  intramuscular: { code: '10890', display: 'Intramuscular' },
  subcutaneous: { code: '10916', display: 'Subcutânea' },
  intradermal: { code: '10885', display: 'Intradérmica' },
  oral: { code: '10907', display: 'Oral' },
  intranasal: { code: '10904', display: 'Nasal' },
};

/** BRLocalAplicacao. O nariz não tem local próprio na tabela: vai como "Outro". */
export const RNDS_SITE_CODES: Readonly<Record<ApplicationSite, { code: string; display: string }>> = {
  right_deltoid: { code: '1', display: 'Deltóide Direito' },
  left_deltoid: { code: '2', display: 'Deltóide Esquerdo' },
  right_vastus_lateralis: { code: '3', display: 'Vasto Lateral da Coxa Direita' },
  left_vastus_lateralis: { code: '4', display: 'Vasto Lateral da Coxa Esquerda' },
  right_ventrogluteal: { code: '5', display: 'Ventroglúteo Direito' },
  left_ventrogluteal: { code: '6', display: 'Ventroglúteo Esquerdo' },
  right_arm: { code: '14', display: 'Face Externa Superior do Braço Direito' },
  left_arm: { code: '15', display: 'Face Externa Superior do Braço Esquerdo' },
  mouth: { code: '9', display: 'Boca' },
  nose: { code: '99', display: 'Outro' },
};

/** BREstrategiaVacinacao: a clínica privada registra como "Serviço Privado". */
export const RNDS_PRIVATE_SERVICE_STRATEGY = { code: '8', display: 'Serviço Privado' } as const;
