// Camada de dados da autenticação (integração C-04a, Claude): chama a API real pelo cliente do
// navegador (CSRF, cookies first-party, erros como ProblemError). Os testes de componente
// substituem este módulo por `@/mocks/auth/data` (vi.mock).
import {
  AuthStatusResponseSchema,
  ForgotPasswordRequestSchema,
  type PasswordResetRequested,
  PasswordResetRequestedSchema,
  ResetPasswordRequestSchema,
  MfaEnrollConfirmRequestSchema,
  MfaEnrollConfirmResponseSchema,
  MfaEnrollRequestSchema,
  MfaEnrollResponseSchema,
  MfaVerifyRequestSchema,
  type AuthStatusResponse,
  type LoginRequest,
  type LoginResponse,
  LoginResponseSchema,
  SelectLoginTenantRequestSchema,
  type MfaEnrollConfirmRequest,
  type MfaEnrollConfirmResponse,
  type MfaEnrollRequest,
  type MfaEnrollResponse,
  type MfaVerifyRequest,
  type RequiredPasswordChangeRequest,
} from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";

/**
 * (M15b, ADR-0028) Com o mesmo e-mail em várias redes, a resposta pode ser `tenant_selection_required`, com só as
 * redes em que a senha conferiu (`tenants`) e sem sessão: a tela pede a escolha e chama `selectLoginTenant` em até
 * 2 minutos (o cookie da escolha é `HttpOnly`, a tela não o vê).
 */
export async function loginWithChoice(input: LoginRequest): Promise<LoginResponse> {
  return parseData(LoginResponseSchema, await browserApi.POST("/api/v1/auth/login", { body: input }));
}

/**
 * Login com os passos de sempre. Enquanto a tela não tiver a escolha da rede (tarefa do Codex, que passa a usar
 * `loginWithChoice`), a conta em mais de uma rede recebe uma mensagem clara em vez de um erro de formato.
 */
export async function login(input: LoginRequest): Promise<AuthStatusResponse> {
  const result = await loginWithChoice(input);
  if (result.status === "tenant_selection_required") {
    throw new ProblemError(
      problemFromCode("auth.login_choice_expired", {
        detail: "Este e-mail tem acesso a mais de uma rede, e a escolha da rede ainda não está disponível nesta tela.",
      }),
    );
  }
  return { status: result.status };
}

/** `POST /auth/login/tenant`: a rede escolhida; daí em diante, os passos de sempre daquela conta. */
export async function selectLoginTenant(tenantId: string): Promise<AuthStatusResponse> {
  const body = parseInput(SelectLoginTenantRequestSchema, { tenantId });
  return parseData(AuthStatusResponseSchema, await browserApi.POST("/api/v1/auth/login/tenant", { body }));
}

export async function verifyMfa(input: MfaVerifyRequest): Promise<AuthStatusResponse> {
  // Pelo contrato: aplica o padrão "lembrar este dispositivo" e normaliza os códigos.
  const body = parseInput(MfaVerifyRequestSchema, input);
  return parseData(AuthStatusResponseSchema, await browserApi.POST("/api/v1/auth/mfa/verify", { body }));
}

let enrollment: Promise<MfaEnrollResponse> | null = null;

/**
 * Cada chamada gera um segredo novo na API (o anterior deixa de valer). Chamadas simultâneas
 * sem senha (ex.: efeito executado duas vezes no modo estrito do React) compartilham a mesma
 * requisição, para o QR exibido ser sempre o do segredo gravado.
 *
 * Contratos 0.2.2 (revisão final do M01, S2): fora do primeiro acesso, a API pede a senha atual
 * (`auth.password_confirmation_required`); a tela repete a chamada com `currentPassword`.
 */
export function startMfaEnrollment(input: MfaEnrollRequest = {}): Promise<MfaEnrollResponse> {
  const body = parseInput(MfaEnrollRequestSchema, input);
  const request = () =>
    browserApi.POST("/api/v1/auth/mfa/enroll", { body }).then((result) => parseData(MfaEnrollResponseSchema, result));
  if (body.currentPassword !== undefined) return request();
  enrollment ??= request().finally(() => {
    enrollment = null;
  });
  return enrollment;
}

export async function confirmMfaEnrollment(input: MfaEnrollConfirmRequest): Promise<MfaEnrollConfirmResponse> {
  const body = parseInput(MfaEnrollConfirmRequestSchema, input);
  return parseData(MfaEnrollConfirmResponseSchema, await browserApi.POST("/api/v1/auth/mfa/enroll/confirm", { body }));
}

export async function changeRequiredPassword(input: RequiredPasswordChangeRequest): Promise<AuthStatusResponse> {
  return parseData(
    AuthStatusResponseSchema,
    await browserApi.POST("/api/v1/auth/password/change-required", { body: input }),
  );
}

export async function logout(): Promise<void> {
  await browserApi.POST("/api/v1/auth/logout");
}

/**
 * (0.36.0, ADR-0035) `POST /auth/password/forgot` → 202 com a mesma mensagem para qualquer e-mail (a tela mostra
 * `message` e não diz se o e-mail tem conta). Só existe com `PublicBrand.passwordResetByEmail`; desligado no servidor,
 * `auth.password_reset_unavailable` (ProblemError, 503).
 */
export async function requestPasswordReset(email: string): Promise<PasswordResetRequested> {
  const body = parseInput(ForgotPasswordRequestSchema, { email });
  return parseData(PasswordResetRequestedSchema, await browserApi.POST("/api/v1/auth/password/forgot", { body }));
}

/**
 * (0.36.0, ADR-0035) `POST /auth/password/reset` → 204. O `token` vem do FRAGMENTO do link (`#token=`, em
 * `window.location.hash`, que o navegador não envia ao servidor): a tela o lê uma vez e o tira da barra de endereço
 * (`history.replaceState`) antes de pedir a senha. Link desconhecido, vencido ou usado: `auth.password_reset_invalid`;
 * senha recusada: `auth.password_too_common` ou `auth.password_reused` (campo `newPassword`). Não abre sessão: depois,
 * a tela leva ao login.
 */
export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const body = parseInput(ResetPasswordRequestSchema, { token, newPassword });
  await browserApi.POST("/api/v1/auth/password/reset", { body });
}
