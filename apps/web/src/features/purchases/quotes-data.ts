// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (ADR-0045, etapa 3; 0.53.0). O Codex pode IMPORTAR, não editar.
//
// Fachada das COTAÇÕES DE COMPRA (`purchases.write` na unidade da cotação). A cotação pede preço de vacinas a vários
// fornecedores; as propostas chegam por fora (e-mail, telefone, WhatsApp) e são REGISTRADAS aqui, por fornecedor. A
// tela compara (o total com o frete, o fornecedor completo mais barato e a melhor combinação; proposta vencida não
// entra) e, na escolha, a API gera os RASCUNHOS dos pedidos de compra, um por fornecedor escolhido. O pedido segue a
// alçada de sempre: nada é aprovado nem enviado sozinho, e o pedido não conta como estoque.
//
// Não há envio integrado aos fornecedores (decisão E3 do ADR-0045): a tela exporta a cotação em CSV e na versão para
// imprimir ou salvar em PDF (`quoteCsv` abaixo), e a pessoa compartilha o arquivo à mão.
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`), o
// `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova na criação. Nos testes de componente, `src/test/setup.ts`
// troca esta fachada pela API fictícia em memória `@/mocks/supplies/purchase-quotes`; nos E2E com mocks, a mesma API
// fictícia responde por HTTP (`e2e/support/fake-supplies-api.ts`).
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface PurchaseQuotesData {
  /** `GET /purchase-quotes?unitId&status&cursor&limit` (cursor; as unidades em que a pessoa tem `purchases.write`). */
  list(query: C.PurchaseQuoteListQuery): Promise<C.PurchaseQuotePage>;
  /** `GET /purchase-quotes/:id`: os itens, as propostas por fornecedor, a comparação e os pedidos gerados. */
  get(id: string): Promise<C.PurchaseQuote>;
  /**
   * `POST /purchase-quotes` → 201: abre a cotação (até 50 itens sem apresentação repetida e até 20 fornecedores
   * ativos; `respondBy` não pode estar no passado). Auditado.
   */
  create(input: C.PurchaseQuoteCreateRequest): Promise<C.PurchaseQuote>;
  /**
   * `PUT /purchase-quotes/:id/responses/:supplierId`: registra (ou corrige) a proposta do fornecedor, com a `version`
   * lida. `status: "declined"` = não cotou (sem preços). Cotação fechada → `purchase_quote.closed` (409).
   */
  registerResponse(id: string, supplierId: string, input: C.PurchaseQuoteResponseRequest): Promise<C.PurchaseQuote>;
  /**
   * `POST /purchase-quotes/:id/orders`: o fornecedor escolhido para cada item (só quem respondeu, cotou o item e tem a
   * proposta no prazo). Gera os rascunhos e fecha a cotação; devolve os pedidos para a tela abrir.
   */
  placeOrders(id: string, input: C.PurchaseQuoteOrderRequest): Promise<C.PurchaseQuoteOrderResult>;
  /** `POST /purchase-quotes/:id/cancel` (motivo obrigatório): fecha sem pedido. */
  cancel(id: string, input: C.PurchaseQuoteCancelRequest): Promise<C.PurchaseQuote>;
}

export function createPurchaseQuotesData(session: C.SessionContext): PurchaseQuotesData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  return {
    list: async (query) =>
      parseData(
        C.PurchaseQuotePageSchema,
        await browserApi.GET("/api/v1/purchase-quotes", {
          params: { query: queryOf(C.PurchaseQuoteListQuerySchema, query), header },
        }),
      ),
    get: async (id) =>
      parseData(C.PurchaseQuoteSchema, await browserApi.GET("/api/v1/purchase-quotes/{id}", { params: byId(id) })),
    create: async (input) =>
      parseData(
        C.PurchaseQuoteSchema,
        await browserApi.POST("/api/v1/purchase-quotes", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.PurchaseQuoteCreateRequestSchema, input),
        }),
      ),
    registerResponse: async (id, supplierId, input) =>
      parseData(
        C.PurchaseQuoteSchema,
        await browserApi.PUT("/api/v1/purchase-quotes/{id}/responses/{supplierId}", {
          params: { path: { id: pathId(id), supplierId: pathId(supplierId) }, header },
          body: parseInput(C.PurchaseQuoteResponseRequestSchema, input),
        }),
      ),
    placeOrders: async (id, input) =>
      parseData(
        C.PurchaseQuoteOrderResultSchema,
        await browserApi.POST("/api/v1/purchase-quotes/{id}/orders", {
          params: byId(id),
          body: parseInput(C.PurchaseQuoteOrderRequestSchema, input),
        }),
      ),
    cancel: async (id, input) =>
      parseData(
        C.PurchaseQuoteSchema,
        await browserApi.POST("/api/v1/purchase-quotes/{id}/cancel", {
          params: byId(id),
          body: parseInput(C.PurchaseQuoteCancelRequestSchema, input),
        }),
      ),
  };
}

/** Uma célula do CSV: entre aspas quando precisa; fórmula de planilha neutralizada (`=`, `+`, `-`, `@`). */
function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && typeof value === "string") text = `'${text}`;
  return /[";\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * O pedido de cotação em CSV (separador `;` e BOM, como o Excel em português abre), para mandar aos fornecedores:
 * uma linha por item com a apresentação, o fabricante, o registro, as embalagens e as doses, e as colunas em branco
 * para o fornecedor preencher. Sem dado de paciente; só o que a cotação já mostra.
 */
export function quoteCsv(quote: C.PurchaseQuote): string {
  const header = [
    "Item",
    "Vacina",
    "Apresentação",
    "Fabricante",
    "Doses por embalagem",
    "Embalagens",
    "Doses",
    "Preço da embalagem (R$)",
    "Observações",
  ];
  const rows = quote.items.map((item, index) => [
    index + 1,
    item.vaccineName,
    item.tradeName,
    item.manufacturer,
    item.dosesPerPack,
    item.packs,
    item.doses,
    null,
    null,
  ]);
  const meta = [
    [`Cotação ${quote.number}`, quote.title ?? null],
    ["Unidade", quote.unitName],
    ["Responder até", quote.respondBy ? quote.respondBy.split("-").reverse().join("/") : "sem prazo"],
    [],
  ];
  const lines = [...meta, header, ...rows].map((r) => r.map((c) => csvCell(c ?? null)).join(";"));
  return `﻿${lines.join("\r\n")}\r\n`;
}
