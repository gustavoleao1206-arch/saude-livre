// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (Etapa 4a, M06 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados da CONFIGURAÇÃO DO FINANCEIRO da 4a (rotas da seção 4.4 de
// `.ai/architecture/M05-M06-vendas-financeiro.md`; ADR-0011). Títulos, baixas, transferências e fluxo
// de caixa chegam na 4b. Erros chegam como `ProblemError` (`finance.*`, …).
//
// Permissões (2.3): ler `finance.read` (sensível); configurar `finance.settings.manage` (rede); saldo
// inicial: `finance.write` pede, `finance.approve` (rede) aprova — nunca a mesma pessoa.
// Saldos (2.4.12): `balance` nulo para quem não pode vê-lo (o saldo total de conta bancária é só da rede).
//
// T-0012: esta fachada delega à API fictícia em memória `@/mocks/commerce/finance` (o Codex implementa).
// Na integração (C-15a), o Claude troca pela API real (as rotas já existem desde a C-12).
import type * as C from "@sl/contracts";
import { createFinanceMock } from "@/mocks/commerce/finance";

export interface FinanceData {
  // --- Contas ---
  /** `GET /finance/accounts` (sem cursor). */
  accounts(query: C.FinanceAccountListQuery): Promise<C.FinanceAccountList>;
  /** `GET /finance/accounts/:id`. */
  account(id: string): Promise<C.FinanceAccount>;
  /** `POST /finance/accounts` → 201 (banco, caixa ou cofre; um cofre ativo por unidade). */
  createAccount(input: C.FinanceAccountCreateRequest): Promise<C.FinanceAccount>;
  /** `PATCH /finance/accounts/:id`: nome e dados do banco (tipo, CNPJ e unidade não mudam). */
  updateAccount(id: string, input: C.FinanceAccountUpdateRequest): Promise<C.FinanceAccount>;
  /** `POST /finance/accounts/:id/deactivate|reactivate` (sem saldo nem caixa em uso). */
  deactivateAccount(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceAccount>;
  reactivateAccount(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceAccount>;

  // --- Saldo inicial (implantação) ---
  /** `GET /finance/openings` (cursor). */
  openings(query: C.FinanceOpeningListQuery): Promise<C.FinanceOpeningPage>;
  /** `POST /finance/openings` → 201 (só conta sem movimento; `finance.opening_closed`). */
  requestOpening(input: C.FinanceOpeningCreateRequest): Promise<C.FinanceOpening>;
  /** `POST /finance/openings/:id/approve` (outra pessoa; lança o saldo). */
  approveOpening(id: string): Promise<C.FinanceOpening>;
  /** `POST /finance/openings/:id/reject` com motivo. */
  rejectOpening(id: string, input: C.FinanceRejectRequest): Promise<C.FinanceOpening>;

  // --- Configurações da unidade ---
  /** `GET /finance/unit-settings/:unitId` (padrões das decisões 6 e 19 com a versão 1). */
  unitSettings(unitId: string): Promise<C.FinanceUnitSettings>;
  /** `PUT /finance/unit-settings/:unitId` com `version`. */
  updateUnitSettings(unitId: string, input: C.FinanceUnitSettingsUpdateRequest): Promise<C.FinanceUnitSettings>;

  // --- Adquirentes e taxas ---
  /** `GET /finance/acquirers`: com as regras vigentes e futuras. */
  acquirers(): Promise<C.CardAcquirerList>;
  createAcquirer(input: C.CardAcquirerCreateRequest): Promise<C.CardAcquirer>;
  updateAcquirer(id: string, input: C.CardAcquirerUpdateRequest): Promise<C.CardAcquirer>;
  deactivateAcquirer(id: string, input: C.FinanceVersionRequest): Promise<C.CardAcquirer>;
  reactivateAcquirer(id: string, input: C.FinanceVersionRequest): Promise<C.CardAcquirer>;
  /** `POST /finance/acquirers/:id/fee-rules` → 201 (regra nova por inclusão; sem vigência retroativa). */
  createFeeRule(acquirerId: string, input: C.CardFeeRuleCreateRequest): Promise<C.CardAcquirer>;

  // --- Categorias ---
  /** `GET /finance/categories`. */
  categories(query: C.FinanceCategoryListQuery): Promise<C.FinanceCategoryList>;
  createCategory(input: C.FinanceCategoryCreateRequest): Promise<C.FinanceCategory>;
  /** `PATCH /finance/categories/:id` (as do sistema → `finance.category_system`). */
  updateCategory(id: string, input: C.FinanceCategoryUpdateRequest): Promise<C.FinanceCategory>;
  deactivateCategory(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceCategory>;
  reactivateCategory(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceCategory>;
}

export function createFinanceData(session: C.SessionContext): FinanceData {
  return createFinanceMock(session);
}
