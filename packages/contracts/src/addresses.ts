import { z } from 'zod';
import { CepSchema, CepValueSchema, UfSchema } from './br.js';

/*
 * ADR-0039 (contratos 0.42.0) — Consulta do CEP no cadastro de endereço. O operador digita o CEP e a tela preenche
 * o logradouro, o bairro, a cidade e a UF; ele completa o número e o complemento. Nada é gravado pela consulta: o
 * endereço continua sendo salvo pela rota de sempre (paciente ou unidade), que valida tudo de novo.
 *
 * Provedor: a BrasilAPI (gratuita, sem chave; escolha do proprietário em 04/12/2026, "BrasilAPI agora"). A API do
 * Serpro (Conecta gov.br) fica para quando houver credenciais. Só os 8 dígitos do CEP saem do servidor: nenhum nome,
 * documento ou outro dado de quem mora no endereço.
 */

/** Consultas de CEP por pessoa, por hora (limite contra abuso do provedor gratuito; a resposta se repete em cache). */
export const CEP_LOOKUPS_PER_HOUR = 120;

/**
 * De onde veio o endereço: `brasilapi` (produção), `viacep` (a reserva gratuita, quando a BrasilAPI não traz o
 * endereço) ou `simulated` (fora de produção, sem chamada externa).
 */
export const CEP_LOOKUP_SOURCES = ['brasilapi', 'viacep', 'simulated'] as const;
export const CepLookupSourceSchema = z.enum(CEP_LOOKUP_SOURCES);
export type CepLookupSource = z.infer<typeof CepLookupSourceSchema>;

/**
 * `POST /addresses/cep-lookup` — o CEP vai no CORPO (nunca na URL: o CEP do paciente é parte do endereço dele).
 * Aceita com ou sem hífen; sai com os 8 dígitos.
 */
export const CepLookupRequestSchema = z.object({ cep: CepSchema }).meta({ id: 'CepLookupRequest' });
export type CepLookupRequest = z.input<typeof CepLookupRequestSchema>;

/**
 * O endereço do CEP. O que o provedor não tem vem nulo: o CEP de uma cidade inteira (CEP geral) traz só a cidade e a
 * UF, e a tela deixa o logradouro e o bairro para a pessoa digitar.
 */
export const CepAddressSchema = z
  .object({
    postalCode: CepValueSchema,
    street: z.string().nullable(),
    district: z.string().nullable(),
    city: z.string().nullable(),
    uf: UfSchema.nullable(),
    source: CepLookupSourceSchema,
  })
  .meta({ id: 'CepAddress' });
export type CepAddress = z.infer<typeof CepAddressSchema>;
