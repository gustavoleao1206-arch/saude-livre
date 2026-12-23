import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// Na CI os testes do web rodam junto com os da API: com o padrão de 1 s, `findBy*` e `waitFor`
// desistiam de telas que só estavam lentas (falsos negativos em fluxos longos). A espera termina
// assim que o elemento aparece; o limite só pesa quando o teste vai falhar de qualquer jeito.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
});

// Suprimentos e estoque (C-11): as fachadas falam com a API real; nos testes de componente as telas
// usam a API fictícia em memória `@/mocks/supplies/*` (as regras do M03/M04 2.4, as mesmas da API
// fictícia dos E2E). Os testes da camada de dados (`tests/api/supplies-data-layer.test.ts`)
// desfazem esta troca com `vi.unmock` e conferem as requisições à API.
vi.mock("@/features/catalog/data", async () => ({
  createCatalogData: (await import("@/mocks/supplies/catalog")).createCatalogMock,
}));
// O catálogo novo (ADR-0060): as mesmas regras de `@sl/contracts` sobre o cadastro, o saldo e os preços fictícios.
vi.mock("@/features/catalog/workspace/data", async () => ({
  createCatalogWorkspaceData: (await import("@/mocks/supplies/catalog-workspace")).createCatalogWorkspaceMock,
}));
vi.mock("@/features/suppliers/data", async () => ({
  createSuppliersData: (await import("@/mocks/supplies/suppliers")).createSuppliersMock,
}));
vi.mock("@/features/purchases/data", async () => ({
  createPurchasesData: (await import("@/mocks/supplies/purchases")).createPurchasesMock,
}));
// Cotações de compra (ADR-0045, etapa 3): a API fictícia das cotações; a exportação (CSV) fica a de verdade.
vi.mock("@/features/purchases/quotes-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/purchases/quotes-data")>()),
  createPurchaseQuotesData: (await import("@/mocks/supplies/purchase-quotes")).createPurchaseQuotesMock,
}));
// O estoque também tem funções puras (os arquivos e os avisos da leitura da DANFE): ficam as de verdade.
vi.mock("@/features/stock/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/stock/data")>()),
  createStockData: (await import("@/mocks/supplies/stock")).createStockMock,
}));
vi.mock("@/features/stock/cold-chain-data", async () => ({
  createColdChainData: (await import("@/mocks/supplies/cold-chain")).createColdChainMock,
}));

// Vendas, caixa, financeiro (C-15a) e empresas clientes (4b): as fachadas falam com a API real; nos testes de
// componente as telas usam a API fictícia em memória `@/mocks/commerce/*` (a mesma da API fictícia dos
// E2E). `tests/api/commerce-data-layer.test.ts` desfaz esta troca e confere as requisições à API.
vi.mock("@/features/sales/data", async () => ({
  createSalesData: (await import("@/mocks/commerce/sales")).createSalesMock,
}));
vi.mock("@/features/cash/data", async () => ({
  createCashData: (await import("@/mocks/commerce/cash")).createCashMock,
}));
vi.mock("@/features/finance/data", async () => ({
  createFinanceData: (await import("@/mocks/commerce/finance")).createFinanceMock,
}));
// A leitura do documento da conta (ADR-0064): as funções puras ficam as de verdade; a chamada à API, não.
vi.mock("@/features/finance/document-reading-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/finance/document-reading-data")>()),
  createDocumentReadingData: (await import("@/mocks/commerce/documents")).createDocumentReadingMock,
}));
// Os boletos vinculados à nota (ADR-0071): a prévia sai das mesmas funções de `@sl/contracts` que a API usa.
vi.mock("@/features/finance/boletos-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/finance/boletos-data")>()),
  createBoletosData: (await import("@/mocks/commerce/boletos")).createBoletosMock,
}));
vi.mock("@/features/companies/data", async () => ({
  createCompaniesData: (await import("@/mocks/commerce/companies")).createCompaniesMock,
}));

// Consulta do CEP (ADR-0039): os cadastros de paciente e de unidade usam a API fictícia `@/mocks/addresses/data` (as
// regras do provedor simulado da API). `tests/api/addresses-data-layer.test.ts` desfaz a troca e confere a requisição.
vi.mock("@/features/addresses/data", async () => ({
  createAddressesData: (await import("@/mocks/addresses/data")).createAddressesMock,
}));
