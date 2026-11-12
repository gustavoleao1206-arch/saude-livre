// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M02 3.7). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados de Pacientes para as telas: cadastro único de pessoas, responsáveis,
// consentimentos e termos (rotas do M02, seção 4). As telas só falam com esta interface; nenhum
// componente chama `fetch`.
//
// Até a C-07, a implementação é a API fictícia em memória `@/mocks/patients/data` (T-0005, do
// Codex), com as mesmas regras e os mesmos erros da API real. Na C-07 o Claude troca o corpo de
// `createPatientsData` pelas chamadas à API real (corpo validado pelo contrato, `X-Unit-Id`,
// `Idempotency-Key` por envio, busca sempre no CORPO de um POST), sem mudar a interface; os testes
// de componente continuam usando o mock por `vi.mock`.
//
// Regras de LGPD que valem para quem usa a fachada:
// - o identificador completo de `revealIdentifiers` fica só no estado do componente (nada em URL,
//   `localStorage`, `sessionStorage`, cache ou log) e some ao sair da página;
// - termo de busca, CPF, CNS, documento e telefone nunca vão para a URL nem para o console.
import type * as C from "@sl/contracts";
import { createPatientsMock } from "@/mocks/patients/data";

/** Operações de Pacientes. Erros chegam como `ProblemError` (catálogo de `@sl/contracts`). */
export interface PatientsData {
  // --- Pessoas (4.1) ---
  /** `POST /patients/search` (`patients.read`): até 50, sem página seguinte; limites por usuário. */
  search(input: C.PatientSearchRequest): Promise<C.PatientSearchResult>;
  /** `GET /patients/recent` (`patients.read`): últimos 20 cadastros abertos pelo próprio usuário. */
  recent(): Promise<C.PatientRecentList>;
  /** `POST /patients/duplicate-check` (`patients.write`): mesmo identificador e provável duplicidade. */
  duplicateCheck(input: C.PatientDuplicateCheckRequest): Promise<C.PatientDuplicateCheckResult>;
  /** `POST /patients` (`patients.write`) → 201. Responsáveis e consentimentos iniciais no mesmo corpo. */
  create(input: C.PatientCreateRequest): Promise<C.Patient>;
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
  /** `GET /consent-terms` (`patients.read`): publicados; rascunhos só com `admin.settings.manage`. */
  consentTerms(): Promise<C.ConsentTermList>;
  /** `POST /consent-terms` (`admin.settings.manage` de rede) → rascunho (201). */
  draftConsentTerm(input: C.ConsentTermDraftRequest): Promise<C.ConsentTerm>;
  /** `POST /consent-terms/:id/publish` (`admin.settings.manage` de rede). */
  publishConsentTerm(id: string): Promise<C.ConsentTerm>;
}

/**
 * Fachada para a sessão da tela (`SessionProvider`). A unidade ativa da sessão é a das permissões
 * e das regras que dependem da data de hoje (fuso da unidade); ao trocar de unidade, recrie.
 */
export function createPatientsData(session: C.SessionContext): PatientsData {
  return createPatientsMock(session);
}
