// Referência: M02 3.7, integração C-07.
//
// Fachada de dados de Pacientes para as telas: cadastro único de pessoas, responsáveis,
// consentimentos e termos (rotas do M02, seção 4), pela API real com o cliente do navegador
// (cookies first-party, cabeçalho anti-CSRF em toda requisição, erros como `ProblemError`). Os
// testes de componente substituem este módulo pelo mock `@/mocks/patients/data` (`vi.mock`); a API
// fictícia dos E2E usa o mesmo mock por trás do HTTP (`e2e/support/fake-patients-api.ts`).
//
// - Corpo pelo esquema do contrato antes da rede (mesma normalização da API): dado inválido vira
//   `validation_failed` com os erros por campo, sem chamar a API. Id fora do formato UUID vira
//   `resource.not_found`, também sem chamar a API (nada além de um UUID entra no caminho).
// - `X-Unit-Id` = unidade ativa da sessão que a tela recebeu (permissões e "hoje" no fuso dela).
// - `Idempotency-Key` nova a cada envio nas criações (`create`, `linkGuardian`, `recordConsent`): a
//   API guarda só o id criado e, numa repetição, relê o registro (nenhum dado pessoal na chave).
//
// Regras de LGPD que valem para quem usa a fachada:
// - a busca vai sempre no CORPO de um POST: termo, CPF, CNS, documento e telefone nunca entram na
//   URL (nem do navegador, nem da API), no console ou em storage;
// - o identificador completo de `revealIdentifiers` fica só no estado do componente e some ao sair
//   da página (a API responde `Cache-Control: no-store`).
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";

/** Operações de Pacientes. Erros chegam como `ProblemError` (catálogo de `@sl/contracts`). */
export interface PatientsData {
  // --- Pessoas (4.1) ---
  /** `POST /patients/search` (`patients.read`): até 50, sem página seguinte; limites por usuário. */
  search(input: C.PatientSearchRequest): Promise<C.PatientSearchResult>;
  /** `GET /patients/recent` (`patients.read`): últimos 20 cadastros abertos pelo próprio usuário. */
  recent(): Promise<C.PatientRecentList>;
  /**
   * `GET /patients` (`patients.list`, ADR-0036): a lista completa da rede, em páginas de 25, 50 ou 100, com o total,
   * pela ordem do nome exibido sem acento. Filtros: unidade do cadastro (`registeredUnitId`, a de fora da rede vira
   * `validation_failed` no campo), inicial (`initial`, A–Z) e situação (`status`). Cada página conta uma busca no
   * limite de buscas (`patient.usage_limit_reached`, com `retryAfterSeconds`). A query leva só números, o id da
   * unidade e uma letra: nunca nome ou documento.
   */
  list(query: C.PatientListQuery): Promise<C.PatientPage>;
  /**
   * `POST /patients/directory` (`patients.read`, ADR-0073): a lista com a busca junto. O termo (nome, CPF, CNS ou telefone,
   * da pessoa ou do responsável) vai no CORPO, nunca na URL. Com `patients.list`, o termo é opcional, com todas as páginas e o
   * total; sem ela, o termo é obrigatório, com até 50, sem página seguinte (`truncated`).
   */
  directory(input: C.PatientDirectoryRequest): Promise<C.PatientDirectoryPage>;
  /** `POST /patients/duplicate-check` (`patients.write`): mesmo identificador e provável duplicidade. */
  duplicateCheck(input: C.PatientDuplicateCheckRequest): Promise<C.PatientDuplicateCheckResult>;
  /**
   * `POST /patients/cpf-lookup` (`patients.write`, ADR-0012): nome e situação do CPF pela consulta oficial (simulada
   * fora de produção), com a data de nascimento. Nada é guardado; `patient.cpf_lookup_unavailable` (503) quando a
   * consulta está fora do ar ou desligada, e o cadastro segue à mão. Limites próprios de uso (20/h, 100/dia).
   */
  cpfLookup(input: C.PatientCpfLookupRequest): Promise<C.PatientCpfLookupResult>;
  /**
   * `POST /patients` (`patients.write`) → 201. Responsáveis e consentimentos iniciais no mesmo corpo. Para repetir o
   * MESMO pedido (clique duplo, rede caiu antes da resposta), passe a mesma chave: não nasce outro cadastro.
   */
  create(input: C.PatientCreateRequest, key?: string): Promise<C.Patient>;
  /** `GET /patients/:id` (`patients.read`): registra a abertura e entra nos "últimos abertos". */
  get(id: string): Promise<C.Patient>;
  /** `PATCH /patients/:id` (`patients.write`) com `version` (trava otimista). */
  update(id: string, input: C.PatientUpdateRequest): Promise<C.Patient>;
  /** `POST /patients/:id/reveal-identifiers` (`patients.identifiers.reveal`): auditado e limitado. */
  revealIdentifiers(id: string): Promise<C.PatientIdentifiers>;
  /** `POST /patients/:id/inactivate` (`patients.write`); `duplicate` = unificação simples (2.4.7). */
  inactivate(id: string, input: C.PatientInactivateRequest): Promise<C.Patient>;
  /** `POST /patients/:id/reactivate` (`patients.write`; óbito só com a permissão em vínculo de rede). */
  reactivate(id: string, input: C.PatientReactivateRequest): Promise<C.Patient>;

  // --- Responsáveis (4.2) ---
  /** `POST /patients/:id/guardians` (`patients.write`) → 201. */
  linkGuardian(id: string, input: C.GuardianLinkRequest): Promise<C.GuardianLink>;
  /** `PATCH /patients/:id/guardians/:linkId` (`patients.write`). */
  updateGuardian(id: string, linkId: string, input: C.GuardianLinkUpdateRequest): Promise<C.GuardianLink>;
  /** `POST /patients/:id/guardians/:linkId/end` (`patients.write`). */
  endGuardian(id: string, linkId: string, input: C.GuardianLinkEndRequest): Promise<C.GuardianLink>;

  // --- Consentimentos e termos (4.3) ---
  /** `GET /patients/:id/consents` (`patients.read`): estado atual por finalidade e canal + histórico. */
  consents(id: string): Promise<C.PatientConsents>;
  /** `POST /patients/:id/consents` (`patients.write`) → 201. Revogação sempre aceita. */
  recordConsent(id: string, input: C.ConsentRecordRequest): Promise<C.ConsentEvent>;
  /** `GET /consent-terms` (`patients.read`): publicados; rascunhos só com `admin.settings.manage` de rede. */
  consentTerms(): Promise<C.ConsentTermList>;
  /** `POST /consent-terms` (`admin.settings.manage` de rede) → rascunho (201). */
  draftConsentTerm(input: C.ConsentTermDraftRequest): Promise<C.ConsentTerm>;
  /** `POST /consent-terms/:id/publish` (`admin.settings.manage` de rede). */
  publishConsentTerm(id: string): Promise<C.ConsentTerm>;

  // --- As mães já cadastradas como responsáveis (ADR-0040; `admin.data.import` de rede + `patients.write`) ---
  /** `GET /patients/mother-links/preview`: só contagens (nenhum nome). Nada é gravado. */
  motherLinksPreview(): Promise<C.MotherLinkPreview>;
  /**
   * `POST /patients/mother-links` (`Idempotency-Key`): liga as mães encontradas como mãe, responsável legal e
   * financeira. `expectedLinkable` é o `linkable` da prévia mostrada; se mudou, `patient.mother_links_changed` (409) e
   * nada é ligado. Para repetir o MESMO pedido (a rede caiu antes da resposta), passe a mesma chave.
   */
  applyMotherLinks(input: C.MotherLinkApplyRequest, key?: string): Promise<C.MotherLinkResult>;

  // --- O sexo pelo primeiro nome (ADR-0069; `admin.data.import` de rede + `patients.write`) ---
  /** `GET /patients/sex-backfill/preview`: só contagens (nenhum nome). Nada é gravado. */
  sexBackfillPreview(): Promise<C.SexBackfillPreview>;
  /**
   * `POST /patients/sex-backfill` (`Idempotency-Key`): grava o sexo deduzido do primeiro nome nos pacientes que estão
   * com ele em branco. `expectedFillable` é o `fillable` da prévia mostrada; se mudou, `patient.sex_backfill_changed`
   * (409) e nada é gravado. Para repetir o MESMO pedido (a rede caiu antes da resposta), passe a mesma chave.
   */
  applySexBackfill(input: C.SexBackfillApplyRequest, key?: string): Promise<C.SexBackfillResult>;
}

/** Id do caminho: fora do formato UUID não é registro de ninguém (e não vai para a URL). */
function uuid(id: string): string {
  if (!C.UuidSchema.safeParse(id).success) throw new ProblemError(problemFromCode("resource.not_found"));
  return id;
}

/**
 * Fachada para a sessão da tela (`SessionProvider`). A unidade ativa da sessão é a das permissões
 * e das regras que dependem da data de hoje (fuso da unidade); ao trocar de unidade, recrie.
 */
export function createPatientsData(session: C.SessionContext): PatientsData {
  const unit = { "x-unit-id": session.activeUnitId };
  /** Cabeçalhos de uma criação (unidade + chave de idempotência nova). */
  const creation = (key = idempotencyKey()) => ({ ...unit, "Idempotency-Key": key });
  const patient = (id: string) => ({ path: { id: uuid(id) }, header: unit });
  const link = (id: string, linkId: string) => ({ path: { id: uuid(id), linkId: uuid(linkId) }, header: unit });

  return {
    search: async (input) =>
      parseData(
        C.PatientSearchResultSchema,
        await browserApi.POST("/api/v1/patients/search", {
          params: { header: unit },
          body: parseInput(C.PatientSearchRequestSchema, input),
        }),
      ),
    recent: async () =>
      parseData(
        C.PatientRecentListSchema,
        await browserApi.GET("/api/v1/patients/recent", { params: { header: unit } }),
      ),
    list: async (query) =>
      parseData(
        C.PatientPageSchema,
        await browserApi.GET("/api/v1/patients", {
          params: { header: unit, query: parseInput(C.PatientListQuerySchema, query) },
        }),
      ),
    directory: async (input) =>
      parseData(
        C.PatientDirectoryPageSchema,
        await browserApi.POST("/api/v1/patients/directory", {
          params: { header: unit },
          body: parseInput(C.PatientDirectoryRequestSchema, input),
        }),
      ),
    duplicateCheck: async (input) =>
      parseData(
        C.PatientDuplicateCheckResultSchema,
        await browserApi.POST("/api/v1/patients/duplicate-check", {
          params: { header: unit },
          body: parseInput(C.PatientDuplicateCheckRequestSchema, input),
        }),
      ),
    cpfLookup: async (input) =>
      parseData(
        C.PatientCpfLookupResultSchema,
        await browserApi.POST("/api/v1/patients/cpf-lookup", {
          params: { header: unit },
          body: parseInput(C.PatientCpfLookupRequestSchema, input),
        }),
      ),
    create: async (input, key) =>
      parseData(
        C.PatientSchema,
        await browserApi.POST("/api/v1/patients", {
          params: { header: creation(key) },
          body: parseInput(C.PatientCreateRequestSchema, input),
        }),
      ),
    get: async (id) =>
      parseData(C.PatientSchema, await browserApi.GET("/api/v1/patients/{id}", { params: patient(id) })),
    update: async (id, input) =>
      parseData(
        C.PatientSchema,
        await browserApi.PATCH("/api/v1/patients/{id}", {
          params: patient(id),
          body: parseInput(C.PatientUpdateRequestSchema, input),
        }),
      ),
    revealIdentifiers: async (id) =>
      parseData(
        C.PatientIdentifiersSchema,
        await browserApi.POST("/api/v1/patients/{id}/reveal-identifiers", { params: patient(id) }),
      ),
    inactivate: async (id, input) =>
      parseData(
        C.PatientSchema,
        await browserApi.POST("/api/v1/patients/{id}/inactivate", {
          params: patient(id),
          body: parseInput(C.PatientInactivateRequestSchema, input),
        }),
      ),
    reactivate: async (id, input) =>
      parseData(
        C.PatientSchema,
        await browserApi.POST("/api/v1/patients/{id}/reactivate", {
          params: patient(id),
          body: parseInput(C.PatientReactivateRequestSchema, input),
        }),
      ),

    linkGuardian: async (id, input) =>
      parseData(
        C.GuardianLinkSchema,
        await browserApi.POST("/api/v1/patients/{id}/guardians", {
          params: { path: { id: uuid(id) }, header: creation() },
          body: parseInput(C.GuardianLinkRequestSchema, input),
        }),
      ),
    updateGuardian: async (id, linkId, input) =>
      parseData(
        C.GuardianLinkSchema,
        await browserApi.PATCH("/api/v1/patients/{id}/guardians/{linkId}", {
          params: link(id, linkId),
          body: parseInput(C.GuardianLinkUpdateRequestSchema, input),
        }),
      ),
    endGuardian: async (id, linkId, input) =>
      parseData(
        C.GuardianLinkSchema,
        await browserApi.POST("/api/v1/patients/{id}/guardians/{linkId}/end", {
          params: link(id, linkId),
          body: parseInput(C.GuardianLinkEndRequestSchema, input),
        }),
      ),

    consents: async (id) =>
      parseData(
        C.PatientConsentsSchema,
        await browserApi.GET("/api/v1/patients/{id}/consents", { params: patient(id) }),
      ),
    recordConsent: async (id, input) =>
      parseData(
        C.ConsentEventSchema,
        await browserApi.POST("/api/v1/patients/{id}/consents", {
          params: { path: { id: uuid(id) }, header: creation() },
          body: parseInput(C.ConsentRecordRequestSchema, input),
        }),
      ),
    consentTerms: async () =>
      parseData(C.ConsentTermListSchema, await browserApi.GET("/api/v1/consent-terms", { params: { header: unit } })),
    draftConsentTerm: async (input) =>
      parseData(
        C.ConsentTermSchema,
        await browserApi.POST("/api/v1/consent-terms", {
          params: { header: unit },
          body: parseInput(C.ConsentTermDraftRequestSchema, input),
        }),
      ),
    publishConsentTerm: async (id) =>
      parseData(
        C.ConsentTermSchema,
        await browserApi.POST("/api/v1/consent-terms/{id}/publish", { params: patient(id) }),
      ),
    motherLinksPreview: async () =>
      parseData(
        C.MotherLinkPreviewSchema,
        await browserApi.GET("/api/v1/patients/mother-links/preview", { params: { header: unit } }),
      ),
    applyMotherLinks: async (input, key = idempotencyKey()) =>
      parseData(
        C.MotherLinkResultSchema,
        await browserApi.POST("/api/v1/patients/mother-links", {
          params: { header: { ...unit, "Idempotency-Key": key } },
          body: parseInput(C.MotherLinkApplyRequestSchema, input),
        }),
      ),
    sexBackfillPreview: async () =>
      parseData(
        C.SexBackfillPreviewSchema,
        await browserApi.GET("/api/v1/patients/sex-backfill/preview", { params: { header: unit } }),
      ),
    applySexBackfill: async (input, key = idempotencyKey()) =>
      parseData(
        C.SexBackfillResultSchema,
        await browserApi.POST("/api/v1/patients/sex-backfill", {
          params: { header: { ...unit, "Idempotency-Key": key } },
          body: parseInput(C.SexBackfillApplyRequestSchema, input),
        }),
      ),
  };
}
