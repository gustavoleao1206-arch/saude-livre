// (ADR-0065) Fachada da CONTRATAÇÃO e do TERMO de cada pacote vendido: quem contrata, quem representa, quem assume a
// dívida, a prévia preenchida pelo cadastro, a impressão, o envio para assinatura e os dados da unidade no termo.
//
// O servidor monta o termo e confere tudo (unidade, papel, vínculo, versão). Na tela, CPF e contato vêm mascarados; o
// CPF completo só vem na impressão da venda confirmada, que fica na auditoria. Ids só no caminho; nenhum nome, CPF ou
// contato em URL, no console ou em storage.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { idempotencyKey } from "@/lib/api/idempotency";
import { pathId, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface PackageTermData {
  /** `GET /sales/:id/items/:itemId/term` (`sales.read` na unidade da venda). */
  view(saleId: string, itemId: string): Promise<C.PackageTermView>;
  /** `PUT /sales/:id/items/:itemId/parties` (`sales.write`): grava as escolhas, com a versão própria da contratação. */
  parties(saleId: string, itemId: string, input: C.PackagePartiesUpdateRequest): Promise<C.PackageTermView>;
  /** `POST …/term/print`: o documento para o papel. `documentId` reimprime o que foi guardado, igual ao original. */
  print(saleId: string, itemId: string, input?: C.PackageTermPrintRequest): Promise<C.PackageTermPrint>;
  /** `POST …/term/send` (`Idempotency-Key`). Para repetir o mesmo pedido, passe a mesma chave. */
  send(saleId: string, itemId: string, input: C.PackageTermSendRequest, key?: string): Promise<C.PackageTermView>;
  /** `POST …/term/cancel`: invalida os convites e guarda o documento. */
  cancel(saleId: string, itemId: string, input: C.PackageTermCancelRequest): Promise<C.PackageTermView>;
  /** `GET /patients/:id/package-contracts` (`sales.read`): só o que a pessoa da sessão pode ver. */
  contracts(personId: string): Promise<C.PackageContractList>;
  /** `GET /package-term-settings` (`packages.manage`, rede). */
  settings(): Promise<C.PackageTermSettings>;
  /** `PUT /package-term-settings/:unitId` (`packages.manage`, rede). */
  saveSettings(unitId: string, input: C.PackageTermUnitSettingsRequest): Promise<C.PackageTermUnitSettings>;
}

export function createPackageTermData(session: C.SessionContext): PackageTermData {
  const header = unitHeaders(session);
  const item = (id: string, itemId: string) => ({ path: { id: pathId(id), itemId: pathId(itemId) }, header });
  return {
    view: async (id, itemId) =>
      parseData(
        C.PackageTermViewSchema,
        await browserApi.GET("/api/v1/sales/{id}/items/{itemId}/term", { params: item(id, itemId) }),
      ),
    parties: async (id, itemId, input) =>
      parseData(
        C.PackageTermViewSchema,
        await browserApi.PUT("/api/v1/sales/{id}/items/{itemId}/parties", {
          params: item(id, itemId),
          body: parseInput(C.PackagePartiesUpdateRequestSchema, input),
        }),
      ),
    print: async (id, itemId, input = {}) =>
      parseData(
        C.PackageTermPrintSchema,
        await browserApi.POST("/api/v1/sales/{id}/items/{itemId}/term/print", {
          params: item(id, itemId),
          body: parseInput(C.PackageTermPrintRequestSchema, input),
        }),
      ),
    send: async (id, itemId, input, key = idempotencyKey()) => {
      const { path } = item(id, itemId);
      return parseData(
        C.PackageTermViewSchema,
        await browserApi.POST("/api/v1/sales/{id}/items/{itemId}/term/send", {
          params: { path, header: { ...header, "Idempotency-Key": key } },
          body: parseInput(C.PackageTermSendRequestSchema, input),
        }),
      );
    },
    cancel: async (id, itemId, input) =>
      parseData(
        C.PackageTermViewSchema,
        await browserApi.POST("/api/v1/sales/{id}/items/{itemId}/term/cancel", {
          params: item(id, itemId),
          body: parseInput(C.PackageTermCancelRequestSchema, input),
        }),
      ),
    contracts: async (personId) =>
      parseData(
        C.PackageContractListSchema,
        await browserApi.GET("/api/v1/patients/{id}/package-contracts", {
          params: { path: { id: pathId(personId) }, header },
        }),
      ),
    settings: async () =>
      parseData(
        C.PackageTermSettingsSchema,
        await browserApi.GET("/api/v1/package-term-settings", { params: { header } }),
      ),
    saveSettings: async (unitId, input) =>
      parseData(
        C.PackageTermUnitSettingsSchema,
        await browserApi.PUT("/api/v1/package-term-settings/{unitId}", {
          params: { path: { unitId: pathId(unitId) }, header },
          body: parseInput(C.PackageTermUnitSettingsRequestSchema, input),
        }),
      ),
  };
}
