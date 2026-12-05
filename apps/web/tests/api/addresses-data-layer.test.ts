// Camada de dados REAL da consulta do CEP (ADR-0039) contra um fetch simulado: rota, método, CEP no corpo (nunca na
// URL), X-Unit-Id da unidade ativa, cabeçalho anti-CSRF, CEP inválido recusado antes da rede e resposta pelo contrato.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createAddressesData } from "@/features/addresses/data";
import { createAddressesMock } from "@/mocks/addresses/data";
import { getMockSession } from "@/mocks/session";

// O setup troca a fachada pela API fictícia em memória; aqui vale a fachada real.
vi.unmock("@/features/addresses/data");

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("recepcao");
const requests = () => fetchMock.mock.calls.map(([input]) => input as Request);

const ADDRESS: C.CepAddress = {
  postalCode: "57035123",
  street: "Rua Simulada 123",
  district: "Bairro Simulado",
  city: "Maceió",
  uf: "AL",
  source: "simulated",
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("fachada da consulta do CEP (API real)", () => {
  it("POST com o CEP no corpo (8 dígitos), a unidade ativa e o anti-CSRF; a resposta chega pelo contrato", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(ADDRESS));
    expect(await createAddressesData(session).lookupCep("57035-123")).toEqual(ADDRESS);
    const [request] = requests();
    const url = new URL(request!.url);
    expect([request!.method, url.pathname, url.search]).toEqual(["POST", "/api/v1/addresses/cep-lookup", ""]);
    expect(await request!.clone().json()).toEqual({ cep: "57035123" });
    expect(request!.headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);
    expect(request!.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    expect(request!.headers.get("idempotency-key")).toBeNull();
  });

  it("CEP incompleto vira validation_failed sem chamar a API", async () => {
    for (const cep of ["", "5703512", "57035-1234", "abcdefgh"]) {
      await expect(createAddressesData(session).lookupCep(cep)).rejects.toMatchObject({
        problem: { code: "validation_failed" },
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resposta fora do contrato vira internal_error; o problema da API chega com o código", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...ADDRESS, uf: "XX" }));
    await expect(createAddressesData(session).lookupCep("57035123")).rejects.toMatchObject({
      problem: { code: "internal_error" },
    });
    const info = C.problemCodeInfo("address.cep_lookup_limit_reached");
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { type: "about:blank", title: info.message, status: 429, code: info.code, retryAfterSeconds: 600 },
        { status: 429, headers: { "content-type": "application/problem+json" } },
      ),
    );
    await expect(createAddressesData(session).lookupCep("57035123")).rejects.toMatchObject({
      problem: { code: "address.cep_lookup_limit_reached", retryAfterSeconds: 600 },
    });
  });
});

describe("API fictícia da consulta do CEP (as regras do provedor simulado)", () => {
  it("endereço, CEP geral, não encontrado, fora do ar, limite e permissão", async () => {
    const mock = createAddressesMock(session);
    expect(await mock.lookupCep("57035-123")).toEqual(ADDRESS);
    expect(await mock.lookupCep("57000000")).toMatchObject({ street: null, district: null, city: "Maceió", uf: "AL" });
    await expect(mock.lookupCep("00123456")).rejects.toMatchObject({ problem: { code: "address.cep_not_found" } });
    await expect(mock.lookupCep("99123456")).rejects.toMatchObject({
      problem: { code: "address.cep_lookup_unavailable" },
    });
    await expect(mock.lookupCep("98123456")).rejects.toMatchObject({
      problem: { code: "address.cep_lookup_limit_reached", retryAfterSeconds: 1800 },
    });
    await expect(mock.lookupCep("123")).rejects.toMatchObject({ problem: { code: "validation_failed" } });
    await expect(createAddressesMock(getMockSession("aplicador")).lookupCep("57035123")).rejects.toMatchObject({
      problem: { code: "access.forbidden" },
    });
    expect(await createAddressesMock(getMockSession("admin")).lookupCep("57035123")).toEqual(ADDRESS);
  });
});
