// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (ADR-0039, contratos 0.42.0). O Codex pode IMPORTAR, não editar.
//
// Fachada da consulta do CEP: o cadastro de endereço (paciente e unidade) começa pelo CEP, e a tela preenche o
// logradouro, o bairro, a cidade e a UF com a resposta. Nada é gravado pela consulta; o endereço continua sendo salvo
// pela rota de sempre (paciente ou unidade).
//
// - O CEP vai no CORPO de um POST (nunca na URL, no console ou em storage): o CEP do paciente é parte do endereço dele.
// - O CEP passa pelo esquema do contrato antes da rede: com ou sem hífen; CEP incompleto vira `validation_failed`
//   sem chamar a API.
// - `X-Unit-Id` = unidade ativa da sessão (a permissão `patients.write` é da unidade).
//
// Nos testes de componente, `src/test/setup.ts` troca esta fachada pela API fictícia `@/mocks/addresses/data`; nos
// E2E com mocks, a mesma API fictícia responde por HTTP (`e2e/support/fake-api.ts`).
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface AddressesData {
  /**
   * `POST /addresses/cep-lookup` (`patients.write` ou `admin.units.manage`): o endereço do CEP. O que o provedor não
   * tem vem nulo (o CEP geral de uma cidade traz só a cidade e a UF). Erros, todos com o endereço editável à mão:
   * - `address.cep_not_found` (422);
   * - `address.cep_lookup_unavailable` (503: provedor fora do ar ou consulta desligada no servidor);
   * - `address.cep_lookup_limit_reached` (429, com `retryAfterSeconds`; 120 consultas novas por pessoa, por hora);
   * - `validation_failed` (CEP sem 8 dígitos, antes da rede).
   */
  lookupCep(cep: string): Promise<C.CepAddress>;
}

/** Fachada para a sessão da tela (`useSession`); ao trocar de unidade, recrie. */
export function createAddressesData(session: C.SessionContext): AddressesData {
  const header = unitHeaders(session);
  return {
    lookupCep: async (cep) =>
      parseData(
        C.CepAddressSchema,
        await browserApi.POST("/api/v1/addresses/cep-lookup", {
          params: { header },
          body: parseInput(C.CepLookupRequestSchema, { cep }),
        }),
      ),
  };
}
