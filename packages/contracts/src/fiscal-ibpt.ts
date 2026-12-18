import { z } from 'zod';
import { UF_CODES, type Uf, UfSchema } from './br.js';
import { cleanText, IsoDateTimeSchema, PersonStampSchema, ReasonStampSchema, UuidSchema } from './common.js';
import { PercentSchema, PercentValueSchema } from './finance.js';

/*
 * Tributos aproximados pela tabela do IBPT (0.63.0, ADR-0049 etapa 2; Lei 12.741/2012 e Decreto 8.264/2014). Por CNPJ:
 * o token da API "De Olho no Imposto" (cifrado, nunca devolvido), a tabela vigente e o histórico. A carga vem da API, do
 * CSV oficial ou do preenchimento manual autorizado, sempre com versão e vigência. Sem tabela vigente, nada se inventa:
 * valem os percentuais digitados na configuração do CNPJ ou, sem eles, a nota sai sem a linha dos tributos aproximados.
 * Tudo aqui é de `fiscal.settings.manage` num vínculo de rede.
 */

const date = z.iso.date({ error: 'Use uma data no formato AAAA-MM-DD' });

/** Os dois primeiros dígitos do código do município (IBGE) dizem o estado. */
const IBGE_UF: Readonly<Record<string, Uf>> = {
  '11': 'RO',
  '12': 'AC',
  '13': 'AM',
  '14': 'RR',
  '15': 'PA',
  '16': 'AP',
  '17': 'TO',
  '21': 'MA',
  '22': 'PI',
  '23': 'CE',
  '24': 'RN',
  '25': 'PB',
  '26': 'PE',
  '27': 'AL',
  '28': 'SE',
  '29': 'BA',
  '31': 'MG',
  '32': 'ES',
  '33': 'RJ',
  '35': 'SP',
  '41': 'PR',
  '42': 'SC',
  '43': 'RS',
  '50': 'MS',
  '51': 'MT',
  '52': 'GO',
  '53': 'DF',
};
export const ufOfMunicipality = (municipalityCode: string | null | undefined): Uf | null =>
  (municipalityCode && /^\d{7}$/.test(municipalityCode) && IBGE_UF[municipalityCode.slice(0, 2)]) || null;

export const FISCAL_IBPT_RATE_SOURCES = ['api', 'csv', 'manual'] as const;
export const FiscalIbptRateSourceSchema = z.enum(FISCAL_IBPT_RATE_SOURCES);
export type FiscalIbptRateSource = z.infer<typeof FiscalIbptRateSourceSchema>;
export const FISCAL_IBPT_RATE_SOURCE_LABELS: Record<FiscalIbptRateSource, string> = {
  api: 'Consulta ao IBPT',
  csv: 'Tabela CSV do IBPT',
  manual: 'Preenchimento manual',
};

/** O que a última consulta ao IBPT respondeu. */
export const FISCAL_IBPT_RESULTS = [
  'updated',
  'unchanged',
  'token_rejected',
  'code_not_found',
  'expired_table',
  'invalid_response',
  'unavailable',
] as const;
export const FiscalIbptResultSchema = z.enum(FISCAL_IBPT_RESULTS);
export type FiscalIbptResult = z.infer<typeof FiscalIbptResultSchema>;
export const FISCAL_IBPT_RESULT_LABELS: Record<FiscalIbptResult, string> = {
  updated: 'Tabela atualizada',
  unchanged: 'A tabela já estava em dia',
  token_rejected: 'O IBPT recusou o token',
  code_not_found: 'O IBPT não tem este código de serviço',
  expired_table: 'O IBPT respondeu com uma tabela já vencida',
  invalid_response: 'O IBPT respondeu fora do esperado',
  unavailable: 'O IBPT não respondeu',
};

/**
 * Situação da tabela do IBPT do CNPJ hoje: `valid`, `expiring` (vence em até 7 dias, sem outra carregada), `expired` (havia e venceu) ou
 * `missing` (nunca teve para este serviço e estado).
 */
export const FISCAL_IBPT_STATUSES = ['valid', 'expiring', 'expired', 'missing'] as const;
export const FiscalIbptStatusSchema = z.enum(FISCAL_IBPT_STATUSES);
export type FiscalIbptStatus = z.infer<typeof FiscalIbptStatusSchema>;
export const FISCAL_IBPT_STATUS_LABELS: Record<FiscalIbptStatus, string> = {
  valid: 'Tabela vigente',
  expiring: 'Tabela perto de vencer',
  expired: 'Tabela vencida',
  missing: 'Sem tabela',
};
export const FISCAL_IBPT_EXPIRING_DAYS = 7;

/** Os percentuais de um serviço num estado, com a versão e a vigência da tabela de onde vieram. */
export const FiscalIbptRateSchema = z
  .object({
    id: UuidSchema,
    source: FiscalIbptRateSourceSchema,
    /** NBS do serviço (9 dígitos). */
    serviceCode: z.string(),
    uf: UfSchema,
    federal: PercentValueSchema,
    state: PercentValueSchema,
    municipal: PercentValueSchema,
    validFrom: date,
    validTo: date,
    /** Versão da tabela, por exemplo "26.2.D". */
    tableVersion: z.string(),
    /** Chave da versão, como o IBPT informa (nula no preenchimento manual). */
    tableKey: z.string().nullable(),
    /** Só no preenchimento manual: de onde vieram os percentuais e por quê. */
    reason: z.string().nullable(),
    /** `userId` nulo: a rotina automática. */
    created: PersonStampSchema,
    revoked: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'FiscalIbptRate' });
export type FiscalIbptRate = z.infer<typeof FiscalIbptRateSchema>;

/** `GET /fiscal/settings/:legalEntityId/ibpt`. O token nunca volta: só se há um guardado e desde quando. */
export const FiscalIbptStateSchema = z
  .object({
    legalEntityId: UuidSchema,
    enabled: z.boolean(),
    tokenConfigured: z.boolean(),
    tokenUpdatedAt: IsoDateTimeSchema.nullable(),
    /** O que se consulta, da configuração do CNPJ. Nulo: falta preencher lá. */
    serviceCode: z.string().nullable(),
    uf: UfSchema.nullable(),
    municipalityCode: z.string().nullable(),
    status: FiscalIbptStatusSchema,
    /** A linha que a nota de hoje usa (o manual vale antes da tabela automática). Nulo: nenhuma vigente. */
    current: FiscalIbptRateSchema.nullable(),
    lastCheckedAt: IsoDateTimeSchema.nullable(),
    lastResult: FiscalIbptResultSchema.nullable(),
    nextCheckAt: IsoDateTimeSchema.nullable(),
    /** As 30 cargas mais recentes deste CNPJ, com as encerradas. */
    history: z.array(FiscalIbptRateSchema),
    version: z.number().int().min(0),
    updated: PersonStampSchema.nullable(),
  })
  .meta({ id: 'FiscalIbptState' });
export type FiscalIbptState = z.infer<typeof FiscalIbptStateSchema>;

/**
 * `PUT /fiscal/settings/:legalEntityId/ibpt`: liga, desliga e troca o token. Sem `token`, o guardado continua; `null`
 * apaga. `version` 0 cria.
 */
export const FiscalIbptUpdateSchema = z
  .object({
    version: z.number().int().min(0),
    enabled: z.boolean(),
    token: z
      .string({ error: 'Informe o token do IBPT' })
      .trim()
      .min(8, 'O token parece incompleto')
      .max(500, 'O token passa de 500 caracteres')
      // O token vai na consulta como parâmetro da URL: sem espaço nem caractere de controle.
      .regex(/^[\x21-\x7e]+$/, 'O token não tem espaços nem acentos')
      .nullable()
      .optional(),
  })
  .meta({ id: 'FiscalIbptUpdate' });
export type FiscalIbptUpdate = z.input<typeof FiscalIbptUpdateSchema>;

/** `POST /fiscal/settings/:legalEntityId/ibpt/sync`: `test` só consulta e mostra; `sync` guarda a tabela nova. */
export const FiscalIbptSyncRequestSchema = z
  .object({ mode: z.enum(['test', 'sync'], { error: 'Escolha testar ou atualizar' }) })
  .meta({ id: 'FiscalIbptSyncRequest' });
export type FiscalIbptSyncRequest = z.input<typeof FiscalIbptSyncRequestSchema>;

/** Os percentuais que o IBPT respondeu agora, ou os lidos da tabela CSV. */
export const FiscalIbptQuoteSchema = z
  .object({
    serviceCode: z.string(),
    uf: UfSchema,
    federal: PercentValueSchema,
    state: PercentValueSchema,
    municipal: PercentValueSchema,
    validFrom: date,
    validTo: date,
    tableVersion: z.string(),
    tableKey: z.string().nullable(),
  })
  .meta({ id: 'FiscalIbptQuote' });
export type FiscalIbptQuote = z.infer<typeof FiscalIbptQuoteSchema>;

export const FiscalIbptSyncSchema = z
  .object({
    /** `tested`: só consultou, nada foi guardado. `unchanged`: esta tabela já estava guardada. */
    outcome: z.enum(['tested', 'updated', 'unchanged']),
    quote: FiscalIbptQuoteSchema,
    state: FiscalIbptStateSchema,
  })
  .meta({ id: 'FiscalIbptSync' });
export type FiscalIbptSync = z.infer<typeof FiscalIbptSyncSchema>;

/**
 * `POST /fiscal/settings/:legalEntityId/ibpt/rates`: preenchimento manual autorizado. Vale antes da tabela automática até
 * vencer ou até "restaurar a configuração automática". Um novo encerra o anterior.
 */
export const FiscalIbptManualRateSchema = z
  .object({
    federal: PercentSchema,
    state: PercentSchema,
    municipal: PercentSchema,
    validFrom: date,
    validTo: date,
    tableVersion: cleanText(2, 30),
    /** De onde vieram os percentuais e por que foram digitados. */
    reason: cleanText(5, 300),
  })
  .superRefine((v, ctx) => {
    if (v.validTo < v.validFrom) {
      ctx.addIssue({ code: 'custom', path: ['validTo'], message: 'O fim vem depois do início' });
    }
    // Um serviço sempre tem tributo federal: zerado é preenchimento esquecido.
    if (Number(v.federal) === 0) {
      ctx.addIssue({ code: 'custom', path: ['federal'], message: 'O percentual federal não pode ser zero' });
    }
  })
  .meta({ id: 'FiscalIbptManualRate' });
export type FiscalIbptManualRate = z.input<typeof FiscalIbptManualRateSchema>;

/** `POST /fiscal/settings/:legalEntityId/ibpt/restore`: encerra o preenchimento manual e volta à tabela automática. */
export const FiscalIbptRestoreSchema = z.object({ reason: cleanText(5, 300) }).meta({ id: 'FiscalIbptRestore' });
export type FiscalIbptRestore = z.input<typeof FiscalIbptRestoreSchema>;

// ---------------------------------------------------------------- tabela CSV

/**
 * `POST /fiscal/settings/:legalEntityId/ibpt/import`: o corpo é o próprio CSV (até 5 MB) e o nome vai neste cabeçalho, em
 * percent-encoding. O estado só existe no nome do arquivo: por isso ele não pode ser trocado. Só a linha do NBS do CNPJ é
 * guardada. A resposta é `FiscalIbptSync`.
 */
export const FISCAL_IBPT_FILE_TYPE = 'text/csv';
export const FISCAL_IBPT_FILE_NAME_HEADER = 'x-file-name';
export const FISCAL_IBPT_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** O estado no nome do arquivo do IBPT ("TabelaIBPTaxAL26.2.D.csv"). Nulo: o nome não segue o padrão. */
export function ufOfIbptFileName(fileName: string): Uf | null {
  const uf = /IBPTax([A-Z]{2})\d/i.exec(fileName)?.[1]?.toUpperCase();
  return UF_CODES.find((code) => code === uf) ?? null;
}
