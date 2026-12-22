import { z } from 'zod';
import { IsoDateTimeSchema, UuidSchema } from './common.js';
import { VaccineCardGroupSchema } from './catalog.js';
import {
  catalogSearchDocument,
  matchCatalog,
  parseCatalogQuery,
  type CatalogMatch,
  type CatalogSearchDocument,
} from './catalog-search.js';
import { MoneyValueSchema } from './money.js';
import { SaleItemKindSchema, SalePriceSourceSchema, type SaleItemKind } from './sales.js';

/*
 * (0.83.0, ADR-0062) A tabela de preços da tela "Preços e serviços": o preço que a venda usa agora em uma unidade, a
 * próxima troca já agendada e o que a busca da tela procura em cada item.
 *
 * O preço vigente sai da MESMA regra de `GET /sale-prices/current` (a venda e o caixa): o da unidade, se houver; senão, o
 * da rede. A troca agendada é essa regra aplicada no instante em que o próximo preço começa, então um preço da rede
 * agendado não aparece como troca numa unidade que tem preço próprio. Item sem preço não vira R$ 0,00: fica de fora,
 * ou aparece só com o agendado (`current` nulo). Ler: `sales.read` na unidade, como a tabela vigente.
 */

/** Um valor da tabela: o preço, de onde ele vem e quando começa a valer. */
export const SalePriceTableValueSchema = z
  .object({
    price: MoneyValueSchema,
    source: SalePriceSourceSchema,
    validFrom: IsoDateTimeSchema,
  })
  .meta({ id: 'SalePriceTableValue' });
export type SalePriceTableValue = z.infer<typeof SalePriceTableValueSchema>;

/** Só nas vacinas: os nomes e códigos do catálogo que a busca procura (sem preço de custo nem estoque). */
export const SalePriceTableCatalogSchema = z
  .object({
    abbreviation: z.string().nullable(),
    /** Os nomes alternativos que a equipe registrou no catálogo (ADR-0060). */
    aliases: z.array(z.string()),
    cardGroup: VaccineCardGroupSchema.nullable(),
    sipniCode: z.string().nullable(),
    /** As apresentações ativas, em ordem de nome comercial. */
    products: z.array(
      z.object({
        tradeName: z.string(),
        manufacturer: z.string(),
        gtin: z.string().nullable(),
        anvisaRegistration: z.string(),
        sipniCode: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: 'SalePriceTableCatalog' });
export type SalePriceTableCatalog = z.infer<typeof SalePriceTableCatalogSchema>;

export const SalePriceTableRowSchema = z
  .object({
    itemKind: SaleItemKindSchema,
    itemId: UuidSchema,
    itemName: z.string(),
    /** O preço que a venda usa agora nesta unidade; nulo quando o item só tem preço agendado. */
    current: SalePriceTableValueSchema.extend({
      /** O preço da unidade é anterior ao último reajuste da rede (o mesmo aviso da tabela vigente). */
      unitPriceOlderThanNetwork: z.boolean(),
    }).nullable(),
    /** A próxima troca do preço nesta unidade, pela mesma regra; nula quando nada está agendado. */
    scheduled: SalePriceTableValueSchema.nullable(),
    catalog: SalePriceTableCatalogSchema.nullable(),
  })
  .meta({ id: 'SalePriceTableRow' });
export type SalePriceTableRow = z.infer<typeof SalePriceTableRowSchema>;

export const SalePriceTableQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type SalePriceTableQuery = z.input<typeof SalePriceTableQuerySchema>;

export const SalePriceTableSchema = z
  .object({
    /** A unidade da consulta: a tela descarta a resposta que não é da unidade ativa. */
    unitId: UuidSchema,
    /** A hora do servidor na consulta: a tela relê a tabela quando a troca agendada mais próxima começa. */
    evaluatedAt: IsoDateTimeSchema,
    /** Em ordem de nome (pt-BR). */
    items: z.array(SalePriceTableRowSchema),
  })
  .meta({ id: 'SalePriceTable' });
export type SalePriceTable = z.infer<typeof SalePriceTableSchema>;

// ---------------------------------------------------------------- busca da tela

/** O documento de busca de um item: nas vacinas, a mesma regra do catálogo; nos serviços e pacotes, só o nome. */
export function salePriceSearchDocument(row: {
  itemId: string;
  itemName: string;
  itemKind: SaleItemKind;
  catalog: SalePriceTableCatalog | null;
}): CatalogSearchDocument {
  const catalog = row.catalog ?? { abbreviation: null, aliases: [], cardGroup: null, sipniCode: null, products: [] };
  return catalogSearchDocument(
    {
      id: row.itemId,
      name: row.itemName,
      abbreviation: catalog.abbreviation,
      aliases: catalog.aliases,
      cardGroup: catalog.cardGroup,
      sipniCode: catalog.sipniCode,
    },
    catalog.products.map((p, i) => ({ id: `${row.itemId}:${String(i)}`, ...p })),
  );
}

/** O item corresponde ao texto digitado? Nulo quando o texto não tem letra nem número (não filtra). */
export function matchSalePrice(query: string, document: CatalogSearchDocument): CatalogMatch | null | undefined {
  const parsed = parseCatalogQuery(query);
  if (!parsed) return undefined;
  return matchCatalog(parsed, document);
}
