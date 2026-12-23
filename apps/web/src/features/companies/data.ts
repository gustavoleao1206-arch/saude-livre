// Referência: Etapa 4b, M05 2.4.9.
//
// Fachada de dados das EMPRESAS CLIENTES e dos CONTRATOS (rotas da seção 4.1 de
// `.ai/architecture/M05-M06-vendas-financeiro.md`; decisões em `.ai/architecture/C-14-execucao.md`).
// Erros chegam como `ProblemError` (`company.*`, `contract.*`, …).
//
// Permissões (2.3): ler `companies.read` (lista mínima; contratos só das unidades com a permissão);
// gerir `companies.manage` (rede, sensível). O contato da empresa (pessoa natural) só vem no detalhe, a
// quem gere (`contactHidden` para os outros), e a leitura fica na auditoria (LGPD).
//
// Integração: pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como
// `ProblemError`), `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova a cada envio nas criações.
// Nos testes de componente, `src/test/setup.ts` troca esta fachada pela API fictícia em memória
// `@/mocks/commerce/companies`; nos E2E com mocks, a mesma API fictícia responde por HTTP
// (`e2e/support/fake-commerce-api.ts`).
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";
import { uploadFetch } from "@/features/finance/documents/upload";

export interface CompaniesData {
  // --- Empresas clientes ---
  /**
   * `GET /client-companies` (cursor). Com texto (`q`: CNPJ, razão social ou nome fantasia), `POST
   * /client-companies/search`: o texto vai no corpo, fora da URL (decisão 32).
   */
  companies(query: C.ClientCompanyListQuery & { q?: string }): Promise<C.ClientCompanyPage>;
  /** `GET /client-companies/:id` (o contato só para `companies.manage`; leitura auditada). */
  company(id: string): Promise<C.ClientCompany>;
  /** `POST /client-companies` → 201 (`company.cnpj_duplicate`). */
  createCompany(input: C.ClientCompanyCreateRequest): Promise<C.ClientCompany>;
  /** `PATCH /client-companies/:id` (o CNPJ não muda; `address` substitui o endereço inteiro). */
  updateCompany(id: string, input: C.ClientCompanyUpdateRequest): Promise<C.ClientCompany>;
  /** `POST /client-companies/:id/deactivate|reactivate`. */
  deactivateCompany(id: string, input: C.VersionedRequest): Promise<C.ClientCompany>;
  reactivateCompany(id: string, input: C.VersionedRequest): Promise<C.ClientCompany>;

  // --- Contratos ---
  /** `GET /company-contracts` (cursor; das unidades com `companies.read`). */
  contracts(query: C.CompanyContractListQuery): Promise<C.CompanyContractPage>;
  /** `GET /company-contracts/:id` (com os preços). */
  contract(id: string): Promise<C.CompanyContract>;
  /** `POST /company-contracts` → 201 (nasce rascunho; `company.inactive`). */
  createContract(input: C.CompanyContractCreateRequest): Promise<C.CompanyContract>;
  /** `PATCH /company-contracts/:id` (só o rascunho; `prices` substitui a lista). */
  updateContract(id: string, input: C.CompanyContractUpdateRequest): Promise<C.CompanyContract>;
  /** `POST /company-contracts/:id/activate` (`contract.prices_required`, `company.inactive`). */
  activateContract(id: string, input: C.VersionedRequest): Promise<C.CompanyContract>;
  /** `POST /company-contracts/:id/end` com motivo (as doses vendidas continuam valendo). */
  endContract(id: string, input: C.CompanyContractReasonRequest): Promise<C.CompanyContract>;
  /**
   * `PUT /company-contracts/:id/withholding` (0.76.0, ADR-0057 §4): em rascunho ou ativo. Percentual maior que zero pede o
   * motivo, e cada mudança fica no histórico.
   */
  updateWithholding(id: string, input: C.ContractWithholdingUpdateRequest): Promise<C.CompanyContract>;
  /** `POST /company-contracts/:id/cancel` com motivo, só sem venda (`contract.has_sales`). */
  cancelContract(id: string, input: C.CompanyContractReasonRequest): Promise<C.CompanyContract>;

  // --- Empresas e contratos, tela nova (0.89.0, ADR-0067) ---
  /** `POST /company-contracts/search`: empresa, CNPJ ou número, com o filtro de vigência; o texto fica fora da URL. */
  searchContracts(query: C.CompanyContractSearchRequest): Promise<C.CompanyContractPage>;
  /** `GET /company-contracts/summary`: os quatro números do topo, no alcance de quem lê. */
  summary(unitId?: string): Promise<C.CompaniesSummary>;
  /** `GET /company-contracts/responsibles`: quem pode receber os avisos. */
  responsibles(): Promise<C.ContractResponsibleList>;
  companyHistory(id: string): Promise<C.CompanyHistory>;
  contractHistory(id: string): Promise<C.CompanyHistory>;
  companyDocuments(id: string): Promise<C.ContractDocumentList>;
  contractDocuments(id: string): Promise<C.ContractDocumentList>;
  /** `GET /company-contracts/documents/:id/file` (`companies.manage`; a abertura fica na auditoria). */
  documentFile(id: string): Promise<Blob>;
  setResponsible(id: string, input: C.ContractResponsibleRequest): Promise<C.CompanyContract>;
  /** Aprovar é sempre de outra pessoa (`contract.self_approval`). */
  approveAmendment(
    id: string,
    amendmentId: string,
    input: C.ContractAmendmentApproveRequest,
  ): Promise<C.CompanyContract>;
  rejectAmendment(id: string, amendmentId: string, input: C.ContractAmendmentRejectRequest): Promise<C.CompanyContract>;

  // --- Importação do contrato em PDF ---
  /** `POST /company-contract-imports/files`: o corpo é o próprio PDF. O mesmo arquivo volta como `duplicate`. */
  uploadContract(
    file: File,
    target?: C.ContractImportUploadQuery,
    onSent?: () => void,
  ): Promise<C.ContractImportUploadResult>;
  imports(query: C.ContractImportListQuery): Promise<C.ContractImportPage>;
  contractImport(id: string): Promise<C.ContractImport>;
  /** Salva a revisão: só o que vem muda. */
  updateImport(id: string, input: C.ContractImportUpdateRequest): Promise<C.ContractImport>;
  rereadImport(id: string, input: C.VersionedRequest): Promise<C.ContractImport>;
  removeImportDocument(id: string, documentId: string, input: C.VersionedRequest): Promise<C.ContractImport>;
  discardImport(id: string, input: C.VersionedRequest): Promise<C.ContractImport>;
  /** `POST /company-contract-imports/:id/confirm`: empresa, contrato, preços e documentos numa transação só. */
  confirmImport(id: string, input: C.VersionedRequest): Promise<C.ContractImport>;
}

/** O que o servidor recusaria de qualquer jeito: não é PDF, está vazio ou passa do limite. */
export function contractFileProblem(file: File): string | null {
  if (file.type !== C.CONTRACT_DOCUMENT_TYPE && !/\.pdf$/i.test(file.name)) return "Envie um arquivo PDF.";
  if (file.size === 0) return "O arquivo está vazio. Baixe de novo e envie.";
  if (file.size > C.CONTRACT_DOCUMENT_MAX_BYTES) return "O PDF passa de 15 MB. Envie uma cópia menor.";
  return null;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createCompaniesData(session: C.SessionContext): CompaniesData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  /** Transições: com `Idempotency-Key` nova a cada envio (revisão da 4b, S6). */
  const once = (id: string) => ({ path: { id: pathId(id) }, header: creationHeaders(session) });
  const version = (input: C.VersionedRequest) => parseInput(C.VersionedRequestSchema, input);
  const reason = (input: C.CompanyContractReasonRequest) => parseInput(C.CompanyContractReasonRequestSchema, input);
  return {
    companies: async ({ q, ...query }) =>
      q?.trim()
        ? parseData(
            C.ClientCompanyPageSchema,
            await browserApi.POST("/api/v1/client-companies/search", {
              params: { header },
              body: parseInput(C.ClientCompanySearchRequestSchema, { ...query, q }),
            }),
          )
        : parseData(
            C.ClientCompanyPageSchema,
            await browserApi.GET("/api/v1/client-companies", {
              params: { query: queryOf(C.ClientCompanyListQuerySchema, query), header },
            }),
          ),
    company: async (id) =>
      parseData(C.ClientCompanySchema, await browserApi.GET("/api/v1/client-companies/{id}", { params: byId(id) })),
    createCompany: async (input) =>
      parseData(
        C.ClientCompanySchema,
        await browserApi.POST("/api/v1/client-companies", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.ClientCompanyCreateRequestSchema, input),
        }),
      ),
    updateCompany: async (id, input) =>
      parseData(
        C.ClientCompanySchema,
        await browserApi.PATCH("/api/v1/client-companies/{id}", {
          params: byId(id),
          body: parseInput(C.ClientCompanyUpdateRequestSchema, input),
        }),
      ),
    deactivateCompany: async (id, input) =>
      parseData(
        C.ClientCompanySchema,
        await browserApi.POST("/api/v1/client-companies/{id}/deactivate", { params: once(id), body: version(input) }),
      ),
    reactivateCompany: async (id, input) =>
      parseData(
        C.ClientCompanySchema,
        await browserApi.POST("/api/v1/client-companies/{id}/reactivate", { params: once(id), body: version(input) }),
      ),

    contracts: async (query) =>
      parseData(
        C.CompanyContractPageSchema,
        await browserApi.GET("/api/v1/company-contracts", {
          params: { query: queryOf(C.CompanyContractListQuerySchema, query), header },
        }),
      ),
    contract: async (id) =>
      parseData(C.CompanyContractSchema, await browserApi.GET("/api/v1/company-contracts/{id}", { params: byId(id) })),
    createContract: async (input) =>
      parseData(
        C.CompanyContractSchema,
        await browserApi.POST("/api/v1/company-contracts", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.CompanyContractCreateRequestSchema, input),
        }),
      ),
    updateContract: async (id, input) =>
      parseData(
        C.CompanyContractSchema,
        await browserApi.PATCH("/api/v1/company-contracts/{id}", {
          params: byId(id),
          body: parseInput(C.CompanyContractUpdateRequestSchema, input),
        }),
      ),
    updateWithholding: async (id, input) =>
      parseData(
        C.CompanyContractSchema,
        await browserApi.PUT("/api/v1/company-contracts/{id}/withholding", {
          params: byId(id),
          body: parseInput(C.ContractWithholdingUpdateRequestSchema, input),
        }),
      ),
    activateContract: async (id, input) =>
      parseData(
        C.CompanyContractSchema,
        await browserApi.POST("/api/v1/company-contracts/{id}/activate", { params: once(id), body: version(input) }),
      ),
    endContract: async (id, input) =>
      parseData(
        C.CompanyContractSchema,
        await browserApi.POST("/api/v1/company-contracts/{id}/end", { params: once(id), body: reason(input) }),
      ),
    cancelContract: async (id, input) =>
      parseData(
        C.CompanyContractSchema,
        await browserApi.POST("/api/v1/company-contracts/{id}/cancel", { params: once(id), body: reason(input) }),
      ),

    searchContracts: async (input) =>
      parseData(
        C.CompanyContractPageSchema,
        await browserApi.POST("/api/v1/company-contracts/search", {
          params: { header },
          body: parseInput(C.CompanyContractSearchRequestSchema, input),
        }),
      ),
    summary: async (unitId) =>
      parseData(
        C.CompaniesSummarySchema,
        await browserApi.GET("/api/v1/company-contracts/summary", { params: { query: { unitId }, header } }),
      ),
    responsibles: async () =>
      parseData(
        C.ContractResponsibleListSchema,
        await browserApi.GET("/api/v1/company-contracts/responsibles", { params: { header } }),
      ),
    companyHistory: async (id) =>
      parseData(
        C.CompanyHistorySchema,
        await browserApi.GET("/api/v1/client-companies/{id}/history", { params: byId(id) }),
      ),
    contractHistory: async (id) =>
      parseData(
        C.CompanyHistorySchema,
        await browserApi.GET("/api/v1/company-contracts/{id}/history", { params: byId(id) }),
      ),
    companyDocuments: async (id) =>
      parseData(
        C.ContractDocumentListSchema,
        await browserApi.GET("/api/v1/client-companies/{id}/documents", { params: byId(id) }),
      ),
    contractDocuments: async (id) =>
      parseData(
        C.ContractDocumentListSchema,
        await browserApi.GET("/api/v1/company-contracts/{id}/documents", { params: byId(id) }),
      ),
    documentFile: async (id) => {
      const result = await browserApi.GET("/api/v1/company-contracts/documents/{documentId}/file", {
        params: { path: { documentId: pathId(id) }, header },
        parseAs: "blob",
      });
      const file = result.data as unknown as Blob | undefined;
      if (!file?.type.startsWith(C.CONTRACT_DOCUMENT_TYPE)) throw new ProblemError(problemFromCode("internal_error"));
      return file;
    },
    setResponsible: async (id, input) =>
      parseData(
        C.CompanyContractSchema,
        await browserApi.PUT("/api/v1/company-contracts/{id}/responsible", {
          params: byId(id),
          body: parseInput(C.ContractResponsibleRequestSchema, input),
        }),
      ),
    approveAmendment: async (id, amendmentId, input) =>
      parseData(
        C.CompanyContractSchema,
        await browserApi.POST("/api/v1/company-contracts/{id}/amendments/{amendmentId}/approve", {
          params: { path: { id: pathId(id), amendmentId: pathId(amendmentId) }, header },
          body: parseInput(C.ContractAmendmentApproveRequestSchema, input),
        }),
      ),
    rejectAmendment: async (id, amendmentId, input) =>
      parseData(
        C.CompanyContractSchema,
        await browserApi.POST("/api/v1/company-contracts/{id}/amendments/{amendmentId}/reject", {
          params: { path: { id: pathId(id), amendmentId: pathId(amendmentId) }, header },
          body: parseInput(C.ContractAmendmentRejectRequestSchema, input),
        }),
      ),

    uploadContract: async (file, target = {}, onSent) => {
      if (contractFileProblem(file)) throw new ProblemError(problemFromCode("contract_import.file_invalid"));
      const name = file.name.split(/[\\/]/).pop() || "contrato.pdf";
      return parseData(
        C.ContractImportUploadResultSchema,
        await browserApi.POST("/api/v1/company-contract-imports/files", {
          params: {
            query: queryOf(C.ContractImportUploadQuerySchema, target),
            header: {
              ...header,
              "Content-Type": C.CONTRACT_DOCUMENT_TYPE,
              [C.CONTRACT_DOCUMENT_NAME_HEADER]: encodeURIComponent(name),
            } as never,
          },
          body: file as never,
          bodySerializer: (value: unknown) => value as Blob,
          ...(onSent && { fetch: uploadFetch(onSent) }),
        }),
      );
    },
    imports: async (query) =>
      parseData(
        C.ContractImportPageSchema,
        await browserApi.GET("/api/v1/company-contract-imports", {
          params: { query: queryOf(C.ContractImportListQuerySchema, query), header },
        }),
      ),
    contractImport: async (id) =>
      parseData(
        C.ContractImportSchema,
        await browserApi.GET("/api/v1/company-contract-imports/{id}", { params: byId(id) }),
      ),
    updateImport: async (id, input) =>
      parseData(
        C.ContractImportSchema,
        await browserApi.PATCH("/api/v1/company-contract-imports/{id}", {
          params: byId(id),
          body: parseInput(C.ContractImportUpdateRequestSchema, input),
        }),
      ),
    rereadImport: async (id, input) =>
      parseData(
        C.ContractImportSchema,
        await browserApi.POST("/api/v1/company-contract-imports/{id}/reread", {
          params: byId(id),
          body: version(input),
        }),
      ),
    removeImportDocument: async (id, documentId, input) =>
      parseData(
        C.ContractImportSchema,
        await browserApi.POST("/api/v1/company-contract-imports/{id}/documents/{documentId}/remove", {
          params: { path: { id: pathId(id), documentId: pathId(documentId) }, header },
          body: version(input),
        }),
      ),
    discardImport: async (id, input) =>
      parseData(
        C.ContractImportSchema,
        await browserApi.POST("/api/v1/company-contract-imports/{id}/discard", {
          params: byId(id),
          body: version(input),
        }),
      ),
    confirmImport: async (id, input) =>
      parseData(
        C.ContractImportSchema,
        await browserApi.POST("/api/v1/company-contract-imports/{id}/confirm", {
          params: once(id),
          body: version(input),
        }),
      ),
  };
}
