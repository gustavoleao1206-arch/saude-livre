// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M10b, decisão M10-3). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do CAIXA QUE RECEBE A VENDA DE OUTRA UNIDADE do mesmo CNPJ. O caixa acha a venda pelo número e por
// quem paga (`sales.cash.operate` na unidade ATIVA, que é a do caixa) e recebe só o resumo: itens (a vacina pelo nome
// só para o pagador e os dependentes; senão "Vacina"), total, pago e saldo. A leitura fica na auditoria. O pagamento
// segue pela fachada de vendas (`receivePayment`), com a unidade ativa do caixa: a API grava o pagamento, a sessão, o
// recibo e o título nela. Devolução e cancelamento continuam na unidade da venda (`sale.unit_mismatch`).
//
// Nos testes de componente, troque esta fachada no próprio arquivo: `vi.mock("@/features/sales/other-unit-data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { queryOf, unitHeaders } from "@/lib/api/params";
import { parseData } from "@/lib/api/response";

export interface OtherUnitSalesData {
  /** `GET /sales/other-units?unitId&number&personId`: zero ou mais vendas de outras unidades do mesmo CNPJ. */
  find(query: C.SaleOtherUnitQuery): Promise<C.SaleOtherUnitList>;
}

export function createOtherUnitSalesData(session: C.SessionContext, desk = false): OtherUnitSalesData {
  const header = unitHeaders(session);
  return {
    find: async (query) =>
      parseData(
        C.SaleOtherUnitListSchema,
        desk
          ? await browserApi.POST("/api/v1/sales-desk/counter", {
              params: { header },
              body: queryOf(C.SaleOtherUnitQuerySchema, query),
            })
          : await browserApi.GET("/api/v1/sales/other-units", {
              params: { query: queryOf(C.SaleOtherUnitQuerySchema, query), header },
            }),
      ),
  };
}
