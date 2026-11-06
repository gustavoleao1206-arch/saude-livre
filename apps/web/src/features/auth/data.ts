import type {
  LoginRequest,
  AuthStatusResponse,
  MfaVerifyRequest,
  MfaEnrollResponse,
  MfaEnrollConfirmRequest,
  MfaEnrollConfirmResponse,
  RequiredPasswordChangeRequest,
} from "@sl/contracts";
import { authMock, mockRequest } from "@/mocks/auth/store";
export async function login(input: LoginRequest): Promise<AuthStatusResponse> {
  return mockRequest(() => authMock.login(input));
}
export async function verifyMfa(input: MfaVerifyRequest): Promise<AuthStatusResponse> {
  return mockRequest(() => authMock.verify(input));
}
export async function startMfaEnrollment(): Promise<MfaEnrollResponse> {
  return mockRequest(() => authMock.startEnrollment());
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
