import type { ChangePasswordRequest, SessionList, TrustedDeviceList, SessionContext } from "@sl/contracts";
import { authMock, mockRequest } from "@/mocks/auth/store";
export async function getProfile(fallback: SessionContext): Promise<SessionContext> {
  return mockRequest(() => authMock.profile(fallback));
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
