// Chamadas da sessão feitas pelo navegador (integração C-04a, Claude). Os testes de componente
// substituem este módulo por vi.mock.
import { SessionContextSchema, type SessionContext } from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { parseData } from "@/lib/api/response";

/** PUT /me/active-unit: a API valida a unidade contra os vínculos e renova o token da sessão. */
export async function changeActiveUnit(unitId: string): Promise<SessionContext> {
  return parseData(SessionContextSchema, await browserApi.PUT("/api/v1/me/active-unit", { body: { unitId } }));
}
