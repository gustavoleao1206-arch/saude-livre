import { z } from 'zod';
import { UuidSchema } from './common.js';

// M14b (decisão M14-2): a sugestão de compra por unidade e vacina, sem IA, com a conta à vista. O rascunho do pedido
// é criado pela tela com a rota de pedidos de compra que já existe (`POST /purchase-orders`): o Gerente é o autor e
// o pedido segue as alçadas de sempre; nada é aprovado nem enviado sozinho.

/** Cobertura padrão em dias (o Gerente pode pedir de 7 a 180). */
export const PURCHASE_SUGGESTION_DEFAULT_COVERAGE_DAYS = 30;
/** Janela do consumo médio, em dias. */
export const PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS = 90;

/** `GET /purchase-suggestions?unitId&coverageDays` (`purchases.write` na unidade). */
export const PurchaseSuggestionQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  coverageDays: z.coerce
    .number({ error: 'Informe a cobertura em dias' })
    .int()
    .min(7, 'A cobertura vai de 7 a 180 dias')
    .max(180, 'A cobertura vai de 7 a 180 dias')
    .default(PURCHASE_SUGGESTION_DEFAULT_COVERAGE_DAYS),
});
export type PurchaseSuggestionQuery = z.input<typeof PurchaseSuggestionQuerySchema>;
export type PurchaseSuggestionQueryParsed = z.output<typeof PurchaseSuggestionQuerySchema>;

export const PurchaseSuggestionSchema = z
  .object({
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    /** Doses aplicadas na unidade nos últimos 90 dias (consumo do razão). */
    usedLast90Days: z.number().int().min(0),
    /** Consumo médio por dia × cobertura, arredondado para cima. */
    coverageNeed: z.number().int().min(0),
    /** Doses agendadas na cobertura (com ou sem venda). */
    scheduled: z.number().int().min(0),
    /** Doses já vendidas na unidade e ainda sem agendamento. */
    pendingDoses: z.number().int().min(0),
    minimum: z.number().int().min(0),
    /** Saldo físico menos o bloqueado, nos lotes que não venceram. */
    available: z.number().int().min(0),
    /** Doses dos pedidos de compra em aberto (enviados, aprovados ou em recebimento) que ainda não chegaram. */
    openOrders: z.number().int().min(0),
    /** Doses das transferências em trânsito para a unidade (M10). */
    incomingTransfers: z.number().int().min(0),
    /** necessidade + agendadas + vendidas + mínimo − disponível − pedidos − transferências, nunca negativo. */
    suggestedDoses: z.number().int().min(0),
    /** As apresentações ativas da vacina, com as embalagens que cobrem a sugestão. */
    products: z.array(
      z.object({
        id: UuidSchema,
        tradeName: z.string(),
        manufacturer: z.string(),
        dosesPerPack: z.number().int().min(1),
        suggestedPacks: z.number().int().min(0),
      }),
    ),
  })
  .meta({ id: 'PurchaseSuggestion' });
export type PurchaseSuggestion = z.infer<typeof PurchaseSuggestionSchema>;

export const PurchaseSuggestionListSchema = z
  .object({ coverageDays: z.number().int(), items: z.array(PurchaseSuggestionSchema) })
  .meta({ id: 'PurchaseSuggestionList' });
export type PurchaseSuggestionList = z.infer<typeof PurchaseSuggestionListSchema>;
