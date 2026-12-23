import { z } from 'zod';
import type { ApplicationDose, ApplicationSite } from './applications.js';
import type { VaccineRoute } from './catalog.js';

/**
 * Envio ao DataSUS (RNDS), F1 (contratos 0.22.2; `.ai/architecture/M08-datasus.md`): os códigos oficiais que o
 * Registro de Imunobiológico Administrado em Rotina (RIA-R 2.0) usa.
 *
 * Fonte (0.88.0): os CodeSystems do pacote oficial `br.gov.saude.ria.fhir` 1.0.0 (https://fhir.saude.gov.br/ria/, CC0),
 * conferidos código a código em 22/12/2026. A primeira versão desta tabela (29/11/2026) veio do guia público da Secretaria
 * da Saúde de Goiás, que republica os mesmos artefatos. Para conferir de novo: `docs/envio-datasus/TABELAS.md`.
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
  { code: '68', abbreviation: 'HPV2', name: 'vacina HPV bivalente', inactive: true },
  { code: '70', abbreviation: 'Sarampo', name: 'vacina sarampo' },
  { code: '71', abbreviation: 'Rubéola', name: 'vacina rubéola' },
  { code: '72', abbreviation: 'INFH1N1-2009', name: 'vacina influenza A (H1N1) (inativada, fragmentada)' },
  { code: '73', abbreviation: 'SCRV', name: 'vacina sarampo, caxumba, rubéola e varicela', inactive: true },
  { code: '74', abbreviation: 'MenACWY', name: 'vacina meningo ACWY' },
  { code: '75', abbreviation: 'VCO', name: 'vacina cólera oral' },
  { code: '76', abbreviation: 'VHZ', name: 'vacina herpes-zóster (atenuada)' },
  { code: '77', abbreviation: 'INF4', name: 'vacina influenza tetravalente' },
  { code: '78', abbreviation: 'MenB', name: 'vacina meningo B' },
  { code: '82', abbreviation: 'Dengue', name: 'vacina dengue (recombinante e atenuada)' },
  { code: '83', abbreviation: 'HAad', name: 'vacina hepatite A adulto' },
  { code: '84', abbreviation: 'VFA-F', name: 'vacina febre amarela fracionada' },
  { code: '92', abbreviation: 'VR', name: 'vacina raiva', inactive: true },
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
  { code: '119', abbreviation: 'clesrovimabe', name: 'clesrovimabe (anticorpo monoclonal)' },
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
 * BRDose, o código de nome mais próximo de cada dose do CRM. **Não use no envio:** o documento oficial usa
 * `rndsPrivateDose`, que só devolve um código quando o significado é o mesmo e a tabela do PNI o admite para a vacina
 * (ADR-0066). `DA` é "Dose Adicional" na RNDS e "Dose anual" no CRM: são coisas diferentes.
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

/**
 * BRFabricantePNI (0.26.0): os fabricantes de vacinas da tabela da RNDS (52 das 100 linhas; ficam de fora os
 * laboratórios de uso veterinário, de hemoderivados e de diagnóstico). A RNDS identifica o fabricante pelo detentor do
 * registro ou pela fábrica: a apresentação guarda o código escolhido no cadastro.
 */
export const RNDS_MANUFACTURERS: readonly {
  readonly code: string;
  readonly abbreviation: string;
  readonly name: string;
}[] = [
  { code: '141', abbreviation: 'IVB', name: 'INSTITUTO VITAL BRASIL SA' },
  { code: '142', abbreviation: 'PFIZER', name: 'LABORATORIOS PFIZER LTDA' },
  { code: '149', abbreviation: 'FIOCRUZ', name: 'FUNDACAO OSWALDO CRUZ' },
  { code: '150', abbreviation: 'FUNED', name: 'FUNDAÇÃO EZEQUIEL DIAS' },
  { code: '151', abbreviation: 'FAP', name: 'FUNDAÇÃO ATAULPHO DE PAIVA' },
  { code: '152', abbreviation: 'BUTANTAN', name: 'INSTITUTO BUTANTAN' },
  { code: '153', abbreviation: 'TECPAR', name: 'INSTITUTO DE TECNOLOGIA DO PARANÁ' },
  { code: '159', abbreviation: 'SMITHKLINE', name: 'GLAXOSMITHKLINE BEECHAM' },
  { code: '160', abbreviation: 'GREENCROSS', name: 'GREEN CROSS - PHARMACEUTICAL B. M. CORP.' },
  { code: '161', abbreviation: 'AVENTIS', name: 'AVENTIS PASTEUR S.A.' },
  { code: '162', abbreviation: 'CHIRON SPA', name: 'NOVARTIS/CHIRON S.P.A. VACCINES' },
  { code: '163', abbreviation: 'SERUM-INDIA', name: 'SERUM INSTITUTE OF INDIA LTD.' },
  { code: '165', abbreviation: 'MERCK', name: 'MERCK SHARP DOHME CO., INC.' },
  { code: '168', abbreviation: 'BERNE', name: 'SWISS SERUM AND VACCINES INSTITUTE BERNE' },
  { code: '2260', abbreviation: 'CSL', name: 'CSL BEHRING GMBH' },
  { code: '2263', abbreviation: 'WYETH-LTDA', name: 'WYETH INDUSTRIA FARMACEUTICA LTDA' },
  { code: '2355', abbreviation: 'NOVARTIS', name: 'NOVARTIS PHARMA SERVICES INC.' },
  { code: '2769', abbreviation: 'BERNA', name: 'BERNA BIOTECH KOREA CORPORATION' },
  { code: '2862', abbreviation: 'SANPASTEUR', name: 'SANOFI PASTEUR' },
  { code: '10534', abbreviation: 'CRUCELL', name: 'CRUCELL SWEDEN AB' },
  { code: '16763', abbreviation: 'BIOFARMA', name: 'BIOFARMA' },
  { code: '17934', abbreviation: 'BIOLOGICAL', name: 'BIOLOGICAL E. LIMITED' },
  { code: '25538', abbreviation: 'MERCK-CAMPI', name: 'MERCK SHARP & DOHME FARMACEUTICA - CAMPINAS/SP' },
  { code: '26313', abbreviation: 'MERCK-GO', name: 'MERCK SHARP E DOHME FARMACEUTICA LTDA / GO' },
  { code: '27880', abbreviation: 'GSK-BRASIL', name: 'GLAXOSMITHKLINE BRASIL LTDA.' },
  { code: '27883', abbreviation: 'MERCK-RJ', name: 'MERCK S/A - RJ' },
  { code: '28251', abbreviation: 'SANMEDLEY', name: 'SANOFI MEDLEY FARMACEUTICA LTDA' },
  { code: '28289', abbreviation: 'GLAXO-BIO', name: 'GLAXOSMITHKLINE BIOLOGICALS S.A. - BELGICA' },
  { code: '28290', abbreviation: 'PFIZER-BELGICA', name: 'PFIZER MANUFACTURING BELGIUM NV - BELGICA' },
  { code: '29501', abbreviation: 'SINOVAC', name: 'SINOVAC LIFE SCIENCE CO., LTD' },
  { code: '29909', abbreviation: 'ASTRAZENECA', name: 'ASTRAZENECA AB' },
  { code: '30587', abbreviation: 'JANSSEN', name: 'JANSSEN PHARMACEUTICA NV' },
  { code: '33502', abbreviation: 'BAV-NORDIC', name: 'BAVARIAN NORDIC A/S' },
  { code: '35978', abbreviation: 'MODERNA', name: 'MODERNA BIOTECH' },
  { code: '35979', abbreviation: 'BHARAT', name: 'BHARAT BIOTECH' },
  { code: '36271', abbreviation: 'ABBOTT-HOLAN', name: 'ABBOTT BIOLOGICALS B.V. WEESP HOLANDA' },
  { code: '37646', abbreviation: 'EMERGENT', name: 'EMERGENT BIOSOLUTIONS INC.' },
  { code: '39263', abbreviation: 'TAKEDA', name: 'TAKEDA PHARMA LTDA.' },
  { code: '42430', abbreviation: 'MODERNA', name: 'MODERNA SWITZERLAND GMBH' },
  { code: '42490', abbreviation: 'SINOVAC', name: 'SINOVAC BIOTECH CO. LTD' },
  { code: '42655', abbreviation: 'SK-BIOSCEN', name: 'SK BIOSCIENCE CO., LTD' },
  { code: '42931', abbreviation: 'MERCK-SP', name: 'MERCK SHARP & DOHME FARMACEUTICA LTDA - SAO PAULO/SP' },
  { code: '42932', abbreviation: 'MSD-LLC', name: 'MERCK SHARP & DOHME LLC' },
  { code: '43175', abbreviation: 'GSK-SRL', name: 'GLAXOSMITHKLINE VACCINES S.R.L' },
  { code: '43202', abbreviation: 'GSK-FRANCA', name: 'GLAXOSMITHKLINE BIOLOGICALS S.A. - FRANCA' },
  { code: '44618', abbreviation: 'BIONTECH', name: 'BIONTECH MANUFACTURING GMBH' },
  { code: '45086', abbreviation: 'PFIZER-IRLANDA', name: 'PFIZER IRELAND PHARMACEUTICALS' },
  { code: '45240', abbreviation: 'TAKEDA-JAPAO', name: 'TAKEDA GMBH' },
  { code: '45686', abbreviation: 'CORIXA-GSK', name: 'CORIXA CORPORATION DBA GLAXOSMITHKLINE VACCINES' },
  { code: '45915', abbreviation: 'SINOVAC', name: 'SINOVAC (DALIAN) VACCINE TECHNOLOGY CO., LTD.' },
  { code: '47574', abbreviation: 'SANOFI-WIN', name: 'SANOFI WINTHROP INDUSTRIE' },
  { code: '47619', abbreviation: 'LIBBS', name: 'LIBBS FARMACEUTICA LTDA.' },
];

const MANUFACTURER_CODES = new Set(RNDS_MANUFACTURERS.map((m) => m.code));

/** Código do fabricante na RNDS (BRFabricantePNI) de ENTRADA. */
export const RndsManufacturerCodeSchema = z
  .string()
  .trim()
  .refine((v) => MANUFACTURER_CODES.has(v), 'Código do fabricante inexistente na tabela da RNDS')
  .meta({ description: 'Código do fabricante na RNDS (BRFabricantePNI)', example: '27880' });

export const RndsManufacturerCodeValueSchema = z.string().regex(/^\d{1,6}$/);
