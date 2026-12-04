// API fictícia da consulta do CEP (ADR-0039), com as regras do provedor simulado da API (`SimulatedCepLookupProvider`),
// sem rede. A mesma dos testes de componente (`src/test/setup.ts`) e dos E2E com mocks (`e2e/support/fake-api.ts`):
// - CEP começando com `00` → `address.cep_not_found`;
// - CEP começando com `99` → `address.cep_lookup_unavailable`;
// - CEP começando com `98` → `address.cep_lookup_limit_reached` (só no mock, para a tela mostrar o aviso do limite);
// - CEP terminando em `000` → CEP geral da cidade (só a cidade e a UF);
// - qualquer outro → "Rua Simulada NNN", "Bairro Simulado", Maceió/AL.
// Só quem tem `patients.write` ou `admin.units.manage` na unidade ativa consulta (`access.forbidden`).
import * as C from "@sl/contracts";
import type { AddressesData } from "@/features/addresses/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseInput } from "@/lib/api/response";

export const addressesMockControls = {
  /** Espera artificial (ms) antes de responder, para a tela mostrar o "Buscando o endereço…". */
  delayMs: 0,
};

export function createAddressesMock(session: C.SessionContext): AddressesData {
  return {
    async lookupCep(input) {
      if (addressesMockControls.delayMs > 0) await new Promise((r) => setTimeout(r, addressesMockControls.delayMs));
      const allowed = session.permissions.some((p) => p === "patients.write" || p === "admin.units.manage");
      if (!allowed) throw new ProblemError(problemFromCode("access.forbidden"));
      const { cep } = parseInput(C.CepLookupRequestSchema, { cep: input });
      if (cep.startsWith("00")) throw new ProblemError(problemFromCode("address.cep_not_found"));
      if (cep.startsWith("99")) throw new ProblemError(problemFromCode("address.cep_lookup_unavailable"));
      if (cep.startsWith("98"))
        throw new ProblemError(problemFromCode("address.cep_lookup_limit_reached", { retryAfterSeconds: 1800 }));
      const general = cep.endsWith("000");
      return C.CepAddressSchema.parse({
        postalCode: cep,
        street: general ? null : `Rua Simulada ${cep.slice(5)}`,
        district: general ? null : "Bairro Simulado",
        city: "Maceió",
        uf: "AL",
        source: "simulated",
      });
    },
  };
}
