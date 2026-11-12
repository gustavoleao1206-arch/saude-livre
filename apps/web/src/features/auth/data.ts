// Camada de dados da autenticação (integração C-04a, Claude): chama a API real pelo cliente do
// navegador (CSRF, cookies first-party, erros como ProblemError). Os testes de componente
// substituem este módulo por `@/mocks/auth/data` (vi.mock).
import {
  AuthStatusResponseSchema,
  MfaEnrollConfirmRequestSchema,
  MfaEnrollConfirmResponseSchema,
  MfaEnrollRequestSchema,
  MfaEnrollResponseSchema,
  MfaVerifyRequestSchema,
  type AuthStatusResponse,
  type LoginRequest,
  type MfaEnrollConfirmRequest,
  type MfaEnrollConfirmResponse,
  type MfaEnrollRequest,
  type MfaEnrollResponse,
  type MfaVerifyRequest,
  type RequiredPasswordChangeRequest,
} from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { parseData, parseInput } from "@/lib/api/response";

export async function login(input: LoginRequest): Promise<AuthStatusResponse> {
  return parseData(AuthStatusResponseSchema, await browserApi.POST("/api/v1/auth/login", { body: input }));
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
