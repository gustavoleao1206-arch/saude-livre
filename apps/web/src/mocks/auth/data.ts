// Fachada FICTÍCIA de autenticação e "Meu perfil", SOMENTE para testes (Vitest). Tem os mesmos
// nomes e assinaturas de `@/features/auth/data` e `@/features/profile/data`, que chamam a API
// real; os testes a usam diretamente ou por `vi.mock(...)`. Nunca é importada pelo app.
import type {
  AuthStatusResponse,
  ChangePasswordRequest,
  LoginRequest,
  LoginResponse,
  MfaEnrollConfirmRequest,
  MfaEnrollConfirmResponse,
  MfaEnrollRequest,
  MfaEnrollResponse,
  MfaVerifyRequest,
  RequiredPasswordChangeRequest,
  SessionContext,
  SessionList,
  TrustedDeviceList,
} from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { authMock, mockRequest } from "./store";

export async function login(input: LoginRequest): Promise<AuthStatusResponse> {
  return mockRequest(() => authMock.login(input));
}
export async function verifyMfa(input: MfaVerifyRequest): Promise<AuthStatusResponse> {
  return mockRequest(() => authMock.verify(input));
}
export async function startMfaEnrollment(input: MfaEnrollRequest = {}): Promise<MfaEnrollResponse> {
  return mockRequest(() => authMock.startEnrollment(input));
}
export async function confirmMfaEnrollment(input: MfaEnrollConfirmRequest): Promise<MfaEnrollConfirmResponse> {
  return mockRequest(() => authMock.confirmEnrollment(input));
}
export async function changeRequiredPassword(input: RequiredPasswordChangeRequest): Promise<AuthStatusResponse> {
  return mockRequest(() => authMock.requiredPassword(input));
}
export async function logout(): Promise<void> {
  return mockRequest(() => authMock.logout());
}
export async function getProfile(): Promise<SessionContext> {
  return mockRequest(() => authMock.profile());
}
export async function changePassword(input: ChangePasswordRequest): Promise<void> {
  return mockRequest(() => authMock.changePassword(input));
}
export async function listSessions(): Promise<SessionList> {
  return mockRequest(() => authMock.sessions());
}
export async function revokeSession(id: string): Promise<void> {
  return mockRequest(() => authMock.revokeSession(id));
}
export async function revokeOtherSessions(): Promise<void> {
  return mockRequest(() => authMock.revokeOthers());
}
export async function listTrustedDevices(): Promise<TrustedDeviceList> {
  return mockRequest(() => authMock.devices());
}
export async function revokeTrustedDevice(id: string): Promise<void> {
  return mockRequest(() => authMock.revokeDevice(id));
}
export async function revokeAllTrustedDevices(): Promise<void> {
  return mockRequest(() => authMock.revokeAllDevices());
}

export async function loginWithChoice(input: LoginRequest): Promise<LoginResponse> {
  return login(input);
}
export async function selectLoginTenant(_tenantId: string): Promise<AuthStatusResponse> {
  void _tenantId;
  throw new ProblemError(problemFromCode("auth.login_choice_expired"));
}
