// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M14b, decisão M14-2). O Codex pode IMPORTAR, não editar.
//
// Fachada da SUGESTÃO DE COMPRA (`purchases.write` na unidade): por vacina, a conta à vista — consumo dos últimos 90
// dias, necessidade na cobertura, agendadas, vendidas sem agendamento, mínimo, disponível, pedidos em aberto e
// transferências a chegar — e as embalagens que cobrem a sugestão. Sem IA e sem gravar nada: o rascunho do pedido é
// criado pela rota de pedidos de sempre (`createPurchasesData(session).create`), com o Gerente como autor, e segue as
// alçadas; nada é aprovado nem enviado sozinho.
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`) e o
// `X-Unit-Id` da unidade ativa. Nos testes de componente, troque esta fachada no próprio arquivo:
// `vi.mock("@/features/purchases/suggestions-data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface PurchaseSuggestionsData {
  /** `GET /purchase-suggestions?unitId&coverageDays` (cobertura de 7 a 180 dias; padrão 30). */
  list(query: C.PurchaseSuggestionQuery): Promise<C.PurchaseSuggestionList>;
}

export function createPurchaseSuggestionsData(session: C.SessionContext): PurchaseSuggestionsData {
  const header = unitHeaders(session);
  return {
    list: async (query) =>
      parseData(
        C.PurchaseSuggestionListSchema,
        await browserApi.GET("/api/v1/purchase-suggestions", {
          params: { query: queryOf(C.PurchaseSuggestionQuerySchema, query), header },
        }),
      ),
  };
}

/** Uma linha escolhida na tela: a apresentação, quantas embalagens e o preço da embalagem (texto decimal, "123.45"). */
export interface SuggestionDraftLine {
  readonly productId: string;
  readonly packs: number;
  readonly packPrice: string;
}

/**
 * O corpo do rascunho do pedido a partir das linhas escolhidas: só as com embalagem (`packs > 0`), na ordem da tela.
 * Valida pelo contrato antes da rede (fornecedor, até 50 itens, apresentação repetida, preço), com as mensagens dele.
 * Quem cria é `createPurchasesData(session).create(...)`.
 */
export function suggestionDraft(input: {
  readonly unitId: string;
  readonly supplierId: string;
  readonly lines: readonly SuggestionDraftLine[];
  readonly notes?: string | null;
  readonly expectedOn?: string | null;
}): C.PurchaseOrderCreateRequest {
  return parseInput(C.PurchaseOrderCreateRequestSchema, {
    unitId: input.unitId,
    supplierId: input.supplierId,
    notes: input.notes ?? null,
    expectedOn: input.expectedOn ?? null,
    items: input.lines
      .filter((l) => l.packs > 0)
      .map((l) => ({ productId: l.productId, packs: l.packs, packPrice: l.packPrice })),
  });
}

/** O total de doses de uma linha (embalagens × doses por embalagem), para a tela mostrar ao lado da sugestão. */
export const draftDoses = (packs: number, dosesPerPack: number): number => Math.max(0, packs) * dosesPerPack;
