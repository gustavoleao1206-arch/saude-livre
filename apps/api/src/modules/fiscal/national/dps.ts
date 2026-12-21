import { fiscalInfoLine } from '@sl/contracts';
import { cleanText, group, leaf, NFSE_NAMESPACE, XML_DECLARATION } from './xml.js';

/*
 * DPS (Declaração de Prestação de Serviço), leiaute v1.02 (ADR-0020, C-21b). Fontes: o XSD `DPS_v1.02.xsd`
 * (08/12/2026), o Anexo I v1.02 (10/12/2026) e a NT 009 v1.02 (IBS e CBS). A Produção Restrita só aceita a v1.02: em
 * 21/12/2026 ela recusou a v1.01 (E1235).
 *
 * O que a v1 declara, para a clínica emitindo como prestadora (tpEmit = 1), Lucro Real (F7):
 * - prestador: só CNPJ, inscrição municipal e regime (com tpEmit = 1 o nome não vai, E0218; o endereço vem do
 *   cadastro da Sefin);
 * - tomador: CPF ou CNPJ e o nome, sem endereço (com cIndOp 030101 o local é o estabelecimento do prestador, e um
 *   endereço informado seria conferido com o cadastro, NT 009 §2.10);
 * - serviço no município do CNPJ, tributável (tribISSQN = 1); ISS retido pelo tomador (tpRetISSQN = 2) só com a
 *   configuração do CNPJ mandando e tomador empresa (ADR-0049), senão não retido (tpRetISSQN = 1);
 * - código de tributação municipal (cTribMun, 3 dígitos) quando configurado, e as informações complementares
 *   (xInfComp: continuação da descrição e os tributos aproximados da Lei 12.741) quando houver;
 * - alíquota do ISS só quando a configuração manda (E0617: com convênio ativo, a Sefin usa a do município);
 * - tributos aproximados em percentual (pTotTrib): o não optante não pode usar indTotTrib (E0713);
 * - grupo IBS/CBS (obrigatório desde a competência 01/10/2026, E0855) com CST e cClassTrib, e o cIndOp quando a
 *   classificação tem tributação a declarar (E0859, E0860).
 * Fora da v1: Simples Nacional, retenção pelo intermediário, descontos, tributos federais (PIS/COFINS), substituição e
 * intermediário.
 */

export const DPS_VERSION = '1.02';
/** Brasil sem horário de verão desde 2019: as unidades estão em UTC−3. */
const BRASILIA_OFFSET_MINUTES = -180;

export type DpsEnvironment = 'homologation' | 'production';

export interface DpsInput {
  readonly environment: DpsEnvironment;
  /** dhEmi: o momento da emissão (o chamador desconta a folga de relógio, E0008). */
  readonly issuedAt: Date;
  /** dCompet: quando o serviço foi prestado ou pago (nunca depois de dhEmi, E0015). */
  readonly competenceAt: Date;
  /** verAplic (até 20 caracteres). */
  readonly appVersion: string;
  readonly series: string;
  readonly number: bigint;
  /** cLocEmi e local da prestação: IBGE do município do CNPJ. */
  readonly municipalityCode: string;
  readonly provider: {
    readonly cnpj: string;
    readonly municipalRegistration: string | null;
    readonly specialTaxRegime: string;
  };
  /** `null`: tomador não identificado. */
  readonly taker:
    | { readonly kind: 'person'; readonly cpf: string; readonly name: string }
    | { readonly kind: 'company'; readonly cnpj: string; readonly name: string }
    | null;
  readonly service: {
    /** cTribNac (6 dígitos). */
    readonly nationalCode: string;
    /** cTribMun (3 dígitos); `null` = não informar. */
    readonly municipalCode?: string | null;
    /** cNBS (9 dígitos). */
    readonly nbsCode: string;
    readonly description: string;
  };
  /** xInfComp (até 2000 caracteres); `null` = sem informações complementares. */
  readonly additionalInfo?: string | null;
  /** ISS retido pelo tomador (só com tomador empresa). */
  readonly issWithheld?: boolean;
  /** vServ, texto decimal com 2 casas ("150.00"), até o limite da nota no banco (14,2). */
  readonly amount: string;
  /** pAliq; `null` = não informar (convênio do município ativo). */
  readonly issRate: string | null;
  readonly approximateTaxes: { readonly federal: string; readonly state: string; readonly municipal: string };
  readonly ibsCbs: { readonly cst: string; readonly classCode: string; readonly operationIndicator: string | null };
}

export interface BuiltDps {
  /** Identificador (45 posições): também consultado em `/dps/{id}` antes de reenviar. */
  readonly id: string;
  /** XML sem a assinatura. */
  readonly xml: string;
}

/** A configuração ou a nota não formam uma DPS válida: a nota é rejeitada sem enviar. */
export class DpsInputError extends Error {
  override readonly name = 'DpsInputError';
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

const ensure = (ok: boolean, field: string, message: string): void => {
  if (!ok) throw new DpsInputError(field, message);
};

/** Texto decimal com 2 casas (sem zeros à esquerda), como pedem os tipos TSDec*V2. */
function decimal(value: string, field: string, { max }: { max: number }): string {
  ensure(/^\d+(\.\d{1,2})?$/.test(value.trim()), field, `${field}: valor decimal inválido`);
  const n = Number(value);
  ensure(n >= 0 && n <= max, field, `${field}: fora do intervalo de 0 a ${max}`);
  const [int, frac = ''] = value.trim().split('.');
  return `${BigInt(int ?? '0').toString()}.${frac.padEnd(2, '0')}`;
}

const pad = (n: number, size = 2) => String(n).padStart(size, '0');

/** Data e hora no fuso de Brasília, como pede o TSDateTimeUTC: `AAAA-MM-DDThh:mm:ss-03:00`. */
export function brasiliaDateTime(at: Date): string {
  const local = new Date(at.getTime() + BRASILIA_OFFSET_MINUTES * 60_000);
  const sign = BRASILIA_OFFSET_MINUTES < 0 ? '-' : '+';
  const offset = Math.abs(BRASILIA_OFFSET_MINUTES);
  return (
    `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}` +
    `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}` +
    `${sign}${pad(Math.floor(offset / 60))}:${pad(offset % 60)}`
  );
}

/** Só a data (`AAAA-MM-DD`) no fuso de Brasília. */
export function brasiliaDate(at: Date): string {
  return brasiliaDateTime(at).slice(0, 10);
}

/** "DPS" + IBGE (7) + tipo de inscrição (2 = CNPJ) + CNPJ (14) + série (5) + número (15). */
export function dpsId(municipalityCode: string, cnpj: string, series: string, number: bigint): string {
  return `DPS${municipalityCode}2${cnpj}${series.padStart(5, '0')}${number.toString().padStart(15, '0')}`;
}

/** Monta a DPS (sem assinatura). Recusa com `DpsInputError` o que o XSD ou as regras básicas recusariam. */
export function buildDps(input: DpsInput): BuiltDps {
  ensure(/^\d{7}$/.test(input.municipalityCode), 'municipalityCode', 'Município sem os 7 dígitos do IBGE');
  ensure(/^[0-9A-Z]{14}$/.test(input.provider.cnpj), 'cnpj', 'CNPJ do prestador inválido');
  // E0010: o aplicativo próprio do contribuinte usa as séries 00001 a 49999 (as outras faixas são dos emissores
  // públicos e da emissão manual).
  ensure(
    /^(?:\d{1,4}|[0-4]\d{4})$/.test(input.series) && Number(input.series) > 0,
    'series',
    'Série da DPS fora da faixa do aplicativo próprio (1 a 49999, E0010)',
  );
  ensure(input.number >= 1n && input.number <= 999_999_999_999_999n, 'number', 'Número da DPS fora de 1 a 15 dígitos');
  ensure(/^\d{6}$/.test(input.service.nationalCode), 'serviceCode', 'Código de tributação nacional sem 6 dígitos');
  ensure(/^\d{9}$/.test(input.service.nbsCode), 'nbsCode', 'Código NBS sem 9 dígitos');
  const municipalCode = input.service.municipalCode?.trim() || null;
  ensure(municipalCode === null || /^\d{3}$/.test(municipalCode), 'municipalTaxCode', 'Código municipal sem 3 dígitos');
  ensure(/^\d{3}$/.test(input.ibsCbs.cst), 'ibsCbs.cst', 'CST do IBS e da CBS sem 3 dígitos');
  ensure(
    /^\d{6}$/.test(input.ibsCbs.classCode) && input.ibsCbs.classCode.startsWith(input.ibsCbs.cst),
    'ibsCbs.classCode',
    'A classificação tributária precisa de 6 dígitos começando pelo CST (E0959)',
  );
  ensure(
    input.ibsCbs.operationIndicator === null || /^\d{6}$/.test(input.ibsCbs.operationIndicator),
    'ibsCbs.operationIndicator',
    'Indicador da operação sem 6 dígitos',
  );
  ensure(
    ['0', '1', '2', '3', '4', '5', '6', '9'].includes(input.provider.specialTaxRegime),
    'specialTaxRegime',
    'Regime especial inválido',
  );
  const registration = input.provider.municipalRegistration?.trim() || null;
  ensure(
    registration === null || registration.length <= 15,
    'municipalRegistration',
    'Inscrição municipal com mais de 15 caracteres',
  );
  const amount = decimal(input.amount, 'amount', { max: 999_999_999_999.99 });
  ensure(Number(amount) > 0, 'amount', 'A nota precisa de valor maior que zero');
  // Regime especial e alíquota não andam juntos (E0604).
  ensure(
    input.issRate === null || input.provider.specialTaxRegime === '0',
    'issRate',
    'Com regime especial de tributação a alíquota não vai na DPS (E0604)',
  );
  const issRate = input.issRate === null ? null : decimal(input.issRate, 'issRate', { max: 5 });
  const description = cleanText(input.service.description, 2000, { multiline: true });
  ensure(description.length > 0, 'serviceDescription', 'Descrição do serviço vazia');
  // xInfComp é TSString: uma linha, só Latin-1 (a descrição já sai assim; aqui só a garantia).
  const additionalInfo = input.additionalInfo ? cleanText(fiscalInfoLine(input.additionalInfo), 2000) || null : null;
  const appVersion = cleanText(input.appVersion, 20);
  ensure(appVersion.length > 0, 'appVersion', 'Versão do aplicativo vazia');
  const competenceAt = input.competenceAt.getTime() > input.issuedAt.getTime() ? input.issuedAt : input.competenceAt;

  const id = dpsId(input.municipalityCode, input.provider.cnpj, input.series, input.number);
  const taker = input.taker;
  const takerName = taker ? cleanText(taker.name, 300) : '';
  if (taker) {
    if (taker.kind === 'person') ensure(/^\d{11}$/.test(taker.cpf), 'taker.cpf', 'CPF do tomador inválido');
    else ensure(/^[0-9A-Z]{14}$/.test(taker.cnpj), 'taker.cnpj', 'CNPJ do tomador inválido');
    ensure(takerName.length > 0, 'taker.name', 'Nome do tomador vazio');
    ensure(
      !(taker.kind === 'company' && taker.cnpj === input.provider.cnpj),
      'taker.cnpj',
      'O tomador é o próprio prestador (E0202)',
    );
  }
  const withheld = input.issWithheld === true;
  ensure(!withheld || taker?.kind === 'company', 'issWithheld', 'ISS retido só com tomador empresa identificado');

  const infDps = group(
    'infDPS',
    [
      leaf('tpAmb', input.environment === 'production' ? '1' : '2'),
      leaf('dhEmi', brasiliaDateTime(input.issuedAt)),
      leaf('verAplic', appVersion),
      leaf('serie', input.series),
      leaf('nDPS', input.number.toString()),
      leaf('dCompet', brasiliaDate(competenceAt)),
      leaf('tpEmit', '1'),
      leaf('finNFSe', '0'),
      leaf('cLocEmi', input.municipalityCode),
      group('prest', [
        leaf('CNPJ', input.provider.cnpj),
        leaf('IM', registration),
        group('regTrib', [leaf('opSimpNac', '1'), leaf('regEspTrib', input.provider.specialTaxRegime)]),
      ]),
      taker
        ? group('toma', [
            taker.kind === 'person' ? leaf('CPF', taker.cpf) : leaf('CNPJ', taker.cnpj),
            leaf('xNome', takerName),
          ])
        : null,
      leaf('indDest', '0'),
      group('serv', [
        group('locPrest', [leaf('cLocPrestacao', input.municipalityCode)]),
        group('cServ', [
          leaf('cTribNac', input.service.nationalCode),
          leaf('cTribMun', municipalCode),
          leaf('cNBS', input.service.nbsCode),
          leaf('xDescServ', description),
        ]),
        additionalInfo ? group('infoCompl', [leaf('xInfComp', additionalInfo)]) : null,
      ]),
      group('valores', [
        group('vServPrest', [leaf('vServ', amount)]),
        group('trib', [
          group('tribMun', [leaf('tribISSQN', '1'), leaf('tpRetISSQN', withheld ? '2' : '1'), leaf('pAliq', issRate)]),
          group('totTrib', [
            group('pTotTrib', [
              leaf('pTotTribFed', decimal(input.approximateTaxes.federal, 'approximateTaxes.federal', { max: 100 })),
              leaf('pTotTribEst', decimal(input.approximateTaxes.state, 'approximateTaxes.state', { max: 100 })),
              leaf(
                'pTotTribMun',
                decimal(input.approximateTaxes.municipal, 'approximateTaxes.municipal', { max: 100 }),
              ),
            ]),
          ]),
        ]),
      ]),
      group('IBSCBS', [
        leaf('cIndOp', input.ibsCbs.operationIndicator),
        group('valores', [group('trib', [leaf('CST', input.ibsCbs.cst), leaf('cClassTrib', input.ibsCbs.classCode)])]),
      ]),
    ],
    { Id: id },
  );
  const xml = `${XML_DECLARATION}${group('DPS', [infDps], { xmlns: NFSE_NAMESPACE, versao: DPS_VERSION }) ?? ''}`;
  return { id, xml };
}
