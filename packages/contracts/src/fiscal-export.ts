import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import { UuidSchema } from './common.js';

/*
 * M13 — Exportação contábil mensal por CNPJ (0.32.0, ADR-0027, decisão F6 de 22/11/2026): um ZIP com os CSV dos
 * lançamentos do mês (notas, recebimentos, contas a pagar, livro-razão e saldos) e os XML das notas autorizadas e
 * canceladas, lidos do armazenamento cifrado. Exportar: `fiscal.export` (rede, sensível, MFA), com CSRF na leitura,
 * auditada e limitada por hora.
 */

/** Primeira competência aceita. */
export const FISCAL_EXPORT_EARLIEST_MONTH = '2020-01';
/** Exportações por pessoa em uma hora (contador de uso `fiscal_export`). */
export const FISCAL_EXPORTS_PER_HOUR = 10;
/** Teto de notas num pacote (o ZIP é montado na memória); acima dele, `fiscal.export_too_large`. */
export const FISCAL_EXPORT_MAX_DOCUMENTS = 20_000;

/** Competência `AAAA-MM`. */
export const FISCAL_EXPORT_MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const FiscalExportMonthSchema = z
  .string({ error: 'Informe o mês' })
  .trim()
  .regex(FISCAL_EXPORT_MONTH_PATTERN, 'Use o mês no formato AAAA-MM')
  .refine((month) => month >= FISCAL_EXPORT_EARLIEST_MONTH, {
    message: `A exportação começa em ${FISCAL_EXPORT_EARLIEST_MONTH}`,
  });

/** O mês anterior a `AAAA-MM`. */
export const previousFiscalMonth = (month: string): string => {
  const [year, mon] = month.split('-').map(Number) as [number, number];
  return mon === 1 ? `${String(year - 1)}-12` : `${String(year)}-${String(mon - 1).padStart(2, '0')}`;
};

/** O primeiro e o último dia (`AAAA-MM-DD`) da competência. */
export const fiscalMonthRange = (month: string): { from: string; to: string } => {
  const [year, mon] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
};

/**
 * `GET /fiscal/accounting-export?legalEntityId&month` (`fiscal.export`, rede; CSRF na leitura) → o ZIP
 * (`application/zip`, `attachment`, `no-store`). Mês futuro: `validation_failed` em `month`; CNPJ de outra rede ou
 * inexistente: `resource.not_found`.
 */
export const FiscalAccountingExportQuerySchema = z.object({
  legalEntityId: z.uuid({ error: 'Selecione o CNPJ' }),
  month: FiscalExportMonthSchema,
});
export type FiscalAccountingExportQuery = z.input<typeof FiscalAccountingExportQuerySchema>;

/** Nome do arquivo, sem dado pessoal: `exportacao-contabil_11222333000181_2026-11.zip` (o CNPJ é da empresa). */
export const fiscalExportFileName = (cnpj: string, month: string): string => `exportacao-contabil_${cnpj}_${month}.zip`;

/** O que vai no pacote (para a tela explicar antes de baixar). */
export const FISCAL_EXPORT_CONTENTS = [
  { file: 'notas-fiscais.csv', description: 'NFS-e autorizadas e canceladas no mês, com os tributos e o tomador' },
  { file: 'recebimentos.csv', description: 'Pagamentos das vendas, devoluções, baixas a receber e receitas extras' },
  { file: 'contas-a-pagar.csv', description: 'Contas a pagar lançadas, pagamentos, estornos e despesas do caixa' },
  { file: 'livro-razao.csv', description: 'Movimentos do mês das contas do CNPJ (banco, caixa, cofre e trânsito)' },
  { file: 'saldos-das-contas.csv', description: 'Saldo anterior, entradas, saídas e saldo final de cada conta' },
  { file: 'xml/', description: 'XML das notas autorizadas e canceladas guardados no sistema' },
  { file: 'LEIA-ME.txt', description: 'Resumo do pacote: competência, contagens, totais e avisos' },
] as const;

/** Um CNPJ que a pessoa pode exportar, com o mês mais recente aceito (o corrente) e o sugerido (o anterior). */
export const FiscalExportLegalEntitySchema = z
  .object({
    id: UuidSchema,
    cnpj: CnpjValueSchema,
    corporateName: z.string(),
    tradeName: z.string().nullable(),
    status: z.enum(['active', 'inactive']),
    latestMonth: z.string().regex(FISCAL_EXPORT_MONTH_PATTERN),
    suggestedMonth: z.string().regex(FISCAL_EXPORT_MONTH_PATTERN),
  })
  .meta({ id: 'FiscalExportLegalEntity' });
export type FiscalExportLegalEntity = z.infer<typeof FiscalExportLegalEntitySchema>;

/** `GET /fiscal/accounting-export/options` (`fiscal.export`, rede): os CNPJs da rede para a tela. */
export const FiscalExportOptionsSchema = z
  .object({
    legalEntities: z.array(FiscalExportLegalEntitySchema),
    earliestMonth: z.string().regex(FISCAL_EXPORT_MONTH_PATTERN),
    exportsPerHour: z.number().int().positive(),
  })
  .meta({ id: 'FiscalExportOptions' });
export type FiscalExportOptions = z.infer<typeof FiscalExportOptionsSchema>;
