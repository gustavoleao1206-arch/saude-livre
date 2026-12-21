import { z } from 'zod';
import { IsoDateTimeSchema, UuidSchema } from './common.js';

/*
 * Teste do XML na Produção Restrita, por CNPJ (0.80.0, ADR-0049 §4.11). Pedido do proprietário: validar o XML em
 * homologação para cada CNPJ, sem nota real e sem ligar a emissão automática.
 *
 * `POST /fiscal/settings/:legalEntityId/national-test` monta uma DPS de teste com a configuração gravada do CNPJ (os
 * códigos, a NBS, o IBS/CBS, a série e os tributos aproximados), assina com o A1 dele e envia à Produção Restrita da Sefin
 * Nacional (tpAmb 2, sem valor fiscal). A DPS de teste:
 * - não tem tomador: nenhum dado de paciente sai do sistema;
 * - vale R$ 1,00 e diz na descrição que é teste;
 * - usa a numeração da Produção Restrita do CNPJ (nunca a de produção);
 * - não passa pela fila, não cria nota e não muda o ambiente nem a emissão automática do CNPJ.
 * Sem certificado válido ou com a configuração incompleta, nada é enviado (422). Tudo aqui é de `fiscal.settings.manage`
 * num vínculo de rede, com `Idempotency-Key`.
 */

/** O valor da DPS de teste. */
export const FISCAL_NATIONAL_TEST_AMOUNT = '1.00';
/** O começo da descrição da DPS de teste. */
export const FISCAL_NATIONAL_TEST_PREFIX = 'TESTE DE INTEGRAÇÃO - SEM VALOR FISCAL.';
/** A regra da Sefin que recusa o município sem os emissores nacionais (Anexo I, v1.02). */
export const FISCAL_MUNICIPALITY_BLOCK_CODE = 'E0039';

/** `accepted`: a Sefin gerou a NFS-e de teste. `rejected`: recusou, com os códigos. `unavailable`: não respondeu. */
export const FiscalNationalTestOutcomeSchema = z.enum(['accepted', 'rejected', 'unavailable']);
export type FiscalNationalTestOutcome = z.infer<typeof FiscalNationalTestOutcomeSchema>;

/** Um erro da Sefin, com a descrição dela (a DPS de teste não leva dado pessoal). */
export const FiscalNationalTestErrorSchema = z
  .object({
    code: z.string().max(20),
    message: z.string().max(500),
    detail: z.string().max(500).nullable(),
  })
  .meta({ id: 'FiscalNationalTestError' });
export type FiscalNationalTestError = z.infer<typeof FiscalNationalTestErrorSchema>;

export const FiscalNationalTestSchema = z
  .object({
    legalEntityId: UuidSchema,
    environment: z.literal('homologation'),
    outcome: FiscalNationalTestOutcomeSchema,
    sentAt: IsoDateTimeSchema,
    /** O Id da DPS (45 posições): município, CNPJ, série e número. */
    dpsId: z.string().regex(/^DPS\d{7}2[0-9A-Z]{14}\d{20}$/),
    series: z.string().regex(/^\d{1,5}$/),
    number: z.string().regex(/^\d{1,15}$/),
    /** A chave de acesso da NFS-e de teste, quando aceita. */
    accessKey: z.string().nullable(),
    /** O número da NFS-e de teste, quando aceita. */
    nfseNumber: z.string().nullable(),
    errors: z.array(FiscalNationalTestErrorSchema).max(20),
    /** A Sefin só apontou a E0039: o município não aceita os emissores nacionais para este contribuinte. */
    municipalityBlocked: z.boolean(),
    /** De onde vieram os tributos aproximados (IBPT ou a tabela informada pelo administrador). */
    approximateSource: z.string().max(120),
    /** A DPS assinada, como foi enviada (para conferir ou mandar ao contador). */
    dpsXml: z.string().max(100_000),
  })
  .meta({ id: 'FiscalNationalTest' });
export type FiscalNationalTest = z.infer<typeof FiscalNationalTestSchema>;

/** Só a E0039 na recusa: o XML não foi apontado por nenhuma outra regra. */
export function fiscalMunicipalityBlocked(errors: readonly { code: string }[]): boolean {
  return errors.length > 0 && errors.every((e) => e.code === FISCAL_MUNICIPALITY_BLOCK_CODE);
}
