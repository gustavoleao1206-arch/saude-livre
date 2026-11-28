// Rotas de ADMINISTRAÇÃO da API fictícia dos E2E com mocks (somente testes; ver fake-api.ts).
// Mesmas rotas, métodos e status da API real (M01 4.3 e 4.4); as regras e a massa são as do mock
// `src/mocks/admin/data.ts` (o mesmo dos testes de componente), com uma massa NOVA por sessão:
// testes em paralelo não interferem entre si, e cada teste que quer massa limpa abre a própria
// sessão (`useProfile`).
//
// Como a API real: `X-Unit-Id` precisa ser uma unidade da sessão (`access.unit_not_allowed`) e vira
// a unidade da requisição; `Idempotency-Key` fora do formato → `validation_failed` (a repetição não
// é simulada). A senha provisória só sai na resposta (nada é registrado).
import * as C from "@sl/contracts";
import type { z } from "zod";
import { ProblemError, problemFromCode } from "../../src/lib/api/problem";
import { createAdminData } from "../../src/mocks/admin/data";
import { createAdminStore, type AdminStore } from "../../src/mocks/admin/store";

type AdminApi = ReturnType<typeof createAdminData>;
type SessionContext = C.SessionContext;

/** Query pelo contrato, como a API real: inválida → `validation_failed` com os campos. */
function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ProblemError(
    problemFromCode("validation_failed", {
      errors: result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    }),
  );
}
type Query = Record<string, string>;
type Handler = (api: AdminApi, id: string, query: Query, body: never) => Promise<unknown>;

const ID = "([0-9a-fA-F-]{36})";
const route = (method: string, path: string, status: number, handler: Handler) =>
  ({ method, pattern: new RegExp(`^/api/v1/${path.replace(":id", ID)}$`), status, handler }) as const;

const ROUTES = [
  route("GET", "legal-entities", 200, (api, _id, query) => api.listLegalEntities(query)),
  route("POST", "legal-entities", 201, (api, _id, _query, body) => api.createLegalEntity(body)),
  route("GET", "legal-entities/:id", 200, (api, id) => api.getLegalEntity(id)),
  route("PATCH", "legal-entities/:id", 200, (api, id, _query, body) => api.updateLegalEntity(id, body)),
  route("POST", "legal-entities/:id/deactivate", 200, (api, id) => api.setLegalEntityStatus(id, "inactive")),
  route("POST", "legal-entities/:id/reactivate", 200, (api, id) => api.setLegalEntityStatus(id, "active")),
  // (ADR-0022) O cartão CNPJ pela Receita, com o provedor simulado do mock.
  route("POST", "legal-entities/:id/receita-refresh", 200, (api, id) => api.refreshLegalEntityFromReceita(id)),
  route("GET", "units", 200, (api, _id, query) => api.listUnits(query)),
  route("POST", "units", 201, (api, _id, _query, body) => api.createUnit(body)),
  route("GET", "units/:id", 200, (api, id) => api.getUnit(id)),
  route("PATCH", "units/:id", 200, (api, id, _query, body) => api.updateUnit(id, body)),
  route("POST", "units/:id/deactivate", 200, (api, id) => api.setUnitStatus(id, "inactive")),
  route("POST", "units/:id/reactivate", 200, (api, id) => api.setUnitStatus(id, "active")),
  route("GET", "users", 200, (api, _id, query) => api.listUsers(query)),
  route("POST", "users", 201, (api, _id, _query, body) => api.createUser(body)),
  route("GET", "users/:id", 200, (api, id) => api.getUser(id)),
  route("PATCH", "users/:id", 200, (api, id, _query, body) => api.updateUser(id, body)),
  route("POST", "users/:id/reset-password", 200, (api, id) => api.resetPassword(id)),
  route("POST", "users/:id/reset-mfa", 200, (api, id) => api.resetMfa(id)),
  route("POST", "users/:id/deactivate", 200, (api, id) => api.setUserStatus(id, "disabled")),
  route("POST", "users/:id/reactivate", 200, (api, id) => api.setUserStatus(id, "active")),
  route("GET", "users/:id/memberships", 200, (api, id) => api.getMemberships(id)),
  route("PUT", "users/:id/memberships", 200, (api, id, _query, body) => api.replaceMemberships(id, body)),
  route("GET", "roles", 200, (api) => api.listRoles()),
  route("POST", "roles", 201, (api, _id, _query, body) => api.createRole(body)),
  route("GET", "roles/:id", 200, (api, id) => api.getRole(id)),
  route("PATCH", "roles/:id", 200, (api, id, _query, body) => api.updateRole(id, body)),
  route("DELETE", "roles/:id", 204, (api, id) => api.deleteRole(id)),
  route("GET", "permissions", 200, (api) => api.listPermissions()),
  route("GET", "lookups/assignable-roles", 200, (api, _id, query) => api.assignableRoles(query)),
  // Lote: `unitIds=network,<uuid>,...` pelo contrato (inválido → validation_failed), `network` = rede.
  route("GET", "lookups/assignable-roles/by-unit", 200, (api, _id, query) =>
    api.assignableRolesByUnit(
      parse(C.AssignableRolesByUnitQuerySchema, query).unitIds.map((entry) =>
        entry === C.ASSIGNABLE_ROLES_NETWORK ? null : entry,
      ),
    ),
  ),
  route("GET", "lookups/users", 200, (api, _id, query) => api.userOptions(query)),
  route("GET", "audit-events", 200, (api, _id, query) => api.listAuditEvents(query)),
  route("GET", "settings/security", 200, (api) => api.getSecuritySettings()),
  route("PATCH", "settings/security", 200, (api, _id, _query, body) => api.updateSecuritySettings(body)),
];

/** Mesmo formato aceito pela API real (8–255 caracteres ASCII visíveis). */
const IDEMPOTENCY_KEY = /^[!-~]{8,255}$/;

export interface AdminRequest {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
  /** Valor do cabeçalho `X-Unit-Id`, se enviado. */
  unitHeader: string | null;
  /** Valor do cabeçalho `Idempotency-Key`, se enviado. */
  idempotencyKey: string | null;
}

/** Erro de regra que a API fictícia devolve como Problem do catálogo. */
export type AdminFailure = "access.unit_not_allowed" | "validation_failed";

export function createFakeAdminApi(fail: (code: AdminFailure) => never) {
  const stores = new Map<string, AdminStore>();

  /** É caminho de administração? (decide antes de exigir a sessão completa). */
  const matches = (path: string) => ROUTES.some((r) => r.pattern.test(path));

  /** Executa a rota com a sessão completa do token; `null` = método não suportado no caminho. */
  async function handle(
    token: string,
    session: SessionContext,
    request: AdminRequest,
  ): Promise<{ status: number; body?: unknown } | null> {
    const found = ROUTES.map((r) => ({ r, match: r.pattern.exec(request.path) })).find(
      ({ r, match }) => r.method === request.method && match,
    );
    if (!found) return null;
    if (request.unitHeader !== null) {
      if (!session.units.some((u) => u.id === request.unitHeader?.toLowerCase())) fail("access.unit_not_allowed");
      session = { ...session, activeUnitId: request.unitHeader.toLowerCase() };
    }
    if (request.idempotencyKey !== null && !IDEMPOTENCY_KEY.test(request.idempotencyKey)) fail("validation_failed");
    let store = stores.get(token);
    if (!store) stores.set(token, (store = createAdminStore()));
    const api = createAdminData(session, { store, latencyMs: 0 });
    const result = await found.r.handler(
      api,
      found.match![1] ?? "",
      Object.fromEntries(request.search),
      request.body as never,
    );
    return { status: found.r.status, body: found.r.status === 204 ? undefined : result };
  }

  return { matches, handle };
}
