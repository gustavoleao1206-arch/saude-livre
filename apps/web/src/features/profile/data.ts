// Camada de dados de "Meu perfil" (integração C-04a, Claude): rotas /me da API real pelo cliente
// do navegador. Os testes de componente substituem este módulo por `@/mocks/auth/data` (vi.mock).
import {
  SessionContextSchema,
  SessionListSchema,
  TrustedDeviceListSchema,
  type ChangePasswordRequest,
  type SessionContext,
  type SessionList,
  type TrustedDeviceList,
} from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { parseData } from "@/lib/api/response";

/** Contexto atual da sessão (GET /me): dados do usuário, MFA, unidades e permissões. */
export async function getProfile(): Promise<SessionContext> {
  return parseData(SessionContextSchema, await browserApi.GET("/api/v1/me"));
}

export async function changePassword(input: ChangePasswordRequest): Promise<void> {
  await browserApi.PUT("/api/v1/me/password", { body: input });
}

export async function listSessions(): Promise<SessionList> {
  return parseData(SessionListSchema, await browserApi.GET("/api/v1/me/sessions"));
}

export async function revokeSession(id: string): Promise<void> {
  await browserApi.DELETE("/api/v1/me/sessions/{id}", { params: { path: { id } } });
}

export async function revokeOtherSessions(): Promise<void> {
  await browserApi.DELETE("/api/v1/me/sessions");
}

export async function listTrustedDevices(): Promise<TrustedDeviceList> {
  return parseData(TrustedDeviceListSchema, await browserApi.GET("/api/v1/me/trusted-devices"));
}

export async function revokeTrustedDevice(id: string): Promise<void> {
  await browserApi.DELETE("/api/v1/me/trusted-devices/{id}", { params: { path: { id } } });
}

export async function revokeAllTrustedDevices(): Promise<void> {
  await browserApi.DELETE("/api/v1/me/trusted-devices");
}
