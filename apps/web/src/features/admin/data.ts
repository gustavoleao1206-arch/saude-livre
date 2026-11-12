// Camada de dados da administração (integração C-04b, Claude): rotas de administração da API real
// (M01 4.3 e 4.4) pelo cliente do navegador — CSRF, cookies first-party e erros como `ProblemError`
// (os campos recebem `errors[].path` por `problemFieldErrors`). Os testes de componente substituem
// este módulo por `@/mocks/admin/data` (vi.mock), que a API fictícia dos E2E também usa por trás do HTTP.
//
// - Corpos e filtros passam pelo esquema do contrato antes da rede (mesma normalização da API): dado
//   inválido vira `validation_failed` com os erros por campo, sem chamar a API. Id fora do formato
//   UUID vira `resource.not_found`, também sem chamar a API.
// - `X-Unit-Id` = unidade ativa da sessão que a tela recebeu: as permissões de unidade são conferidas
//   pela API na mesma unidade em que a interface decidiu o que mostrar (mesmo que outra aba troque a
//   unidade ativa).
// - `Idempotency-Key` (UUID novo a cada envio) nos POSTs de criação e na nova senha provisória: uma
//   repetição do mesmo envio (rede instável, proxy) não cria o registro duas vezes. Com a senha
//   provisória, a API não reenvia a senha numa repetição (responde `conflict.idempotency`).
// - Senha provisória (`createUser`, `resetPassword`): só existe na resposta devolvida à tela. Nada
//   aqui a registra, guarda ou põe em URL; o fetch do navegador não passa pelo cache do Next e a API
//   responde com `Cache-Control: no-store`.
import * as C from "@sl/contracts";
import type { z } from "zod";
import { browserApi } from "@/lib/api/browser";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";

/** Filtros pelo contrato, sem os vazios (busca em branco não vai para a query string). */
function query<T extends z.ZodType>(schema: T, input: z.input<T>): z.output<T> {
  const present = (value: unknown) => value !== undefined && value !== null && value !== "";
  const raw = Object.fromEntries(Object.entries(input ?? {}).filter(([, value]) => present(value)));
  const parsed = parseInput(schema, raw as z.input<T>) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(parsed).filter(([, value]) => present(value))) as z.output<T>;
}

/** Id do caminho: fora do formato UUID não é registro de ninguém (e não vai para a URL). */
function pathId(id: string): { id: string } {
  if (!C.UuidSchema.safeParse(id).success) throw new ProblemError(problemFromCode("resource.not_found"));
  return { id };
}

/**
 * Uma chave por envio (o servidor guarda o resultado por 24 h; ver IdempotencyService na API).
 * `crypto.randomUUID` só existe em contexto seguro (HTTPS ou localhost); fora dele (ex.: o
 * desenvolvimento aberto pelo IP da rede local), UUID v4 com `getRandomValues`, que existe sempre.
 */
export function idempotencyKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Fachada da administração para as telas (`useAdmin()` em components/shared.tsx). A sessão é a do
 * `SessionProvider` (GET /me no servidor); ao trocar de unidade, a tela recria a fachada.
 */
export function createAdminData(session: C.SessionContext) {
  const unit = { "x-unit-id": session.activeUnitId };
  /** Cabeçalhos de uma criação (unidade + chave de idempotência nova). */
  const creation = () => ({ ...unit, "Idempotency-Key": idempotencyKey() });

  return {
    // --- Pessoas jurídicas (CNPJs) ---
    listLegalEntities: async (input: C.LegalEntityListQuery = {}): Promise<C.LegalEntityPage> =>
      parseData(
        C.LegalEntityPageSchema,
        await browserApi.GET("/api/v1/legal-entities", {
          params: { query: query(C.LegalEntityListQuerySchema, input), header: unit },
        }),
      ),
    getLegalEntity: async (id: string): Promise<C.LegalEntity> =>
      parseData(
        C.LegalEntitySchema,
        await browserApi.GET("/api/v1/legal-entities/{id}", { params: { path: pathId(id), header: unit } }),
      ),
    createLegalEntity: async (input: C.CreateLegalEntityRequest): Promise<C.LegalEntity> =>
      parseData(
        C.LegalEntitySchema,
        await browserApi.POST("/api/v1/legal-entities", {
          params: { header: creation() },
          body: parseInput(C.CreateLegalEntityRequestSchema, input),
        }),
      ),
    updateLegalEntity: async (id: string, input: C.UpdateLegalEntityRequest): Promise<C.LegalEntity> =>
      parseData(
        C.LegalEntitySchema,
        await browserApi.PATCH("/api/v1/legal-entities/{id}", {
          params: { path: pathId(id), header: unit },
          body: parseInput(C.UpdateLegalEntityRequestSchema, input),
        }),
      ),
    setLegalEntityStatus: async (id: string, status: C.ActiveStatus): Promise<C.LegalEntity> => {
      const params = { path: pathId(id), header: unit };
      return parseData(
        C.LegalEntitySchema,
        status === "active"
          ? await browserApi.POST("/api/v1/legal-entities/{id}/reactivate", { params })
          : await browserApi.POST("/api/v1/legal-entities/{id}/deactivate", { params }),
      );
    },

    // --- Unidades ---
    listUnits: async (input: C.UnitListQuery = {}): Promise<C.UnitPage> =>
      parseData(
        C.UnitPageSchema,
        await browserApi.GET("/api/v1/units", { params: { query: query(C.UnitListQuerySchema, input), header: unit } }),
      ),
    getUnit: async (id: string): Promise<C.Unit> =>
      parseData(
        C.UnitSchema,
        await browserApi.GET("/api/v1/units/{id}", { params: { path: pathId(id), header: unit } }),
      ),
    createUnit: async (input: C.CreateUnitRequest): Promise<C.Unit> =>
      parseData(
        C.UnitSchema,
        await browserApi.POST("/api/v1/units", {
          params: { header: creation() },
          body: parseInput(C.CreateUnitRequestSchema, input),
        }),
      ),
    updateUnit: async (id: string, input: C.UpdateUnitRequest): Promise<C.Unit> =>
      parseData(
        C.UnitSchema,
        await browserApi.PATCH("/api/v1/units/{id}", {
          params: { path: pathId(id), header: unit },
          body: parseInput(C.UpdateUnitRequestSchema, input),
        }),
      ),
    setUnitStatus: async (id: string, status: C.ActiveStatus): Promise<C.Unit> => {
      const params = { path: pathId(id), header: unit };
      return parseData(
        C.UnitSchema,
        status === "active"
          ? await browserApi.POST("/api/v1/units/{id}/reactivate", { params })
          : await browserApi.POST("/api/v1/units/{id}/deactivate", { params }),
      );
    },

    // --- Usuários e vínculos ---
    listUsers: async (input: C.UserListQuery = {}): Promise<C.UserPage> =>
      parseData(
        C.UserPageSchema,
        await browserApi.GET("/api/v1/users", { params: { query: query(C.UserListQuerySchema, input), header: unit } }),
      ),
    getUser: async (id: string): Promise<C.User> =>
      parseData(
        C.UserSchema,
        await browserApi.GET("/api/v1/users/{id}", { params: { path: pathId(id), header: unit } }),
      ),
    /** Devolve a senha provisória UMA vez (`credentials`); a tela a mostra e a descarta. */
    createUser: async (input: C.CreateUserRequest): Promise<C.CreateUserResponse> =>
      parseData(
        C.CreateUserResponseSchema,
        await browserApi.POST("/api/v1/users", {
          params: { header: creation() },
          body: parseInput(C.CreateUserRequestSchema, input),
        }),
      ),
    updateUser: async (id: string, input: C.UpdateUserRequest): Promise<C.User> =>
      parseData(
        C.UserSchema,
        await browserApi.PATCH("/api/v1/users/{id}", {
          params: { path: pathId(id), header: unit },
          body: parseInput(C.UpdateUserRequestSchema, input),
        }),
      ),
    /** Nova senha provisória, devolvida UMA vez; a API encerra as sessões do usuário. */
    resetPassword: async (id: string): Promise<C.TemporaryPassword> =>
      parseData(
        C.TemporaryPasswordSchema,
        await browserApi.POST("/api/v1/users/{id}/reset-password", {
          params: { path: pathId(id), header: creation() },
        }),
      ),
    resetMfa: async (id: string): Promise<C.User> =>
      parseData(
        C.UserSchema,
        await browserApi.POST("/api/v1/users/{id}/reset-mfa", { params: { path: pathId(id), header: unit } }),
      ),
    setUserStatus: async (id: string, status: C.UserStatus): Promise<C.User> => {
      const params = { path: pathId(id), header: unit };
      return parseData(
        C.UserSchema,
        status === "active"
          ? await browserApi.POST("/api/v1/users/{id}/reactivate", { params })
          : await browserApi.POST("/api/v1/users/{id}/deactivate", { params }),
      );
    },
    getMemberships: async (id: string): Promise<C.MembershipList> =>
      parseData(
        C.MembershipListSchema,
        await browserApi.GET("/api/v1/users/{id}/memberships", { params: { path: pathId(id), header: unit } }),
      ),
    replaceMemberships: async (id: string, input: C.ReplaceMembershipsRequest): Promise<C.MembershipList> =>
      parseData(
        C.MembershipListSchema,
        await browserApi.PUT("/api/v1/users/{id}/memberships", {
          params: { path: pathId(id), header: unit },
          body: parseInput(C.ReplaceMembershipsRequestSchema, input),
        }),
      ),

    // --- Papéis e permissões ---
    listRoles: async (): Promise<C.RoleList> =>
      parseData(C.RoleListSchema, await browserApi.GET("/api/v1/roles", { params: { header: unit } })),
    getRole: async (id: string): Promise<C.Role> =>
      parseData(
        C.RoleSchema,
        await browserApi.GET("/api/v1/roles/{id}", { params: { path: pathId(id), header: unit } }),
      ),
    createRole: async (input: C.CreateRoleRequest): Promise<C.Role> =>
      parseData(
        C.RoleSchema,
        await browserApi.POST("/api/v1/roles", {
          params: { header: creation() },
          body: parseInput(C.CreateRoleRequestSchema, input),
        }),
      ),
    updateRole: async (id: string, input: C.UpdateRoleRequest): Promise<C.Role> =>
      parseData(
        C.RoleSchema,
        await browserApi.PATCH("/api/v1/roles/{id}", {
          params: { path: pathId(id), header: unit },
          body: parseInput(C.UpdateRoleRequestSchema, input),
        }),
      ),
    deleteRole: async (id: string): Promise<void> => {
      await browserApi.DELETE("/api/v1/roles/{id}", { params: { path: pathId(id), header: unit } });
    },
    listPermissions: async (): Promise<C.PermissionList> =>
      parseData(C.PermissionListSchema, await browserApi.GET("/api/v1/permissions", { params: { header: unit } })),

    // --- Opções para selects ---
    assignableRoles: async (input: C.AssignableRolesQuery = {}): Promise<C.RoleOptionList> =>
      parseData(
        C.RoleOptionListSchema,
        await browserApi.GET("/api/v1/lookups/assignable-roles", {
          params: { query: query(C.AssignableRolesQuerySchema, input), header: unit },
        }),
      ),
    /**
     * Papéis concedíveis de várias entradas (`null` = rede) numa chamada, na ordem pedida e com a
     * mesma regra de `assignableRoles` (GET /lookups/assignable-roles/by-unit, contratos 0.2.1).
     * Entradas repetidas são enviadas uma vez; acima de `ASSIGNABLE_ROLES_BATCH_MAX`, uma chamada por
     * bloco (redes maiores que o limite). Lista vazia não chama a API.
     */
    assignableRolesByUnit: async (unitIds: readonly (string | null)[]): Promise<C.AssignableRolesByUnit> => {
      const entries = [...new Set(unitIds)];
      const blocks: (string | null)[][] = [];
      for (let i = 0; i < entries.length; i += C.ASSIGNABLE_ROLES_BATCH_MAX)
        blocks.push(entries.slice(i, i + C.ASSIGNABLE_ROLES_BATCH_MAX));
      const pages = await Promise.all(
        blocks.map(async (block) => {
          const param = block.map((id) => id ?? C.ASSIGNABLE_ROLES_NETWORK).join(",");
          // Validado pelo contrato antes da rede; a query leva o texto (a lista sai separada por vírgula).
          parseInput(C.AssignableRolesByUnitQuerySchema, { unitIds: param });
          return parseData(
            C.AssignableRolesByUnitSchema,
            await browserApi.GET("/api/v1/lookups/assignable-roles/by-unit", {
              params: { query: { unitIds: param }, header: unit },
            }),
          );
        }),
      );
      return { items: pages.flatMap((page) => page.items) };
    },
    userOptions: async (input: C.UserOptionsQuery = {}): Promise<C.UserOptionList> =>
      parseData(
        C.UserOptionListSchema,
        await browserApi.GET("/api/v1/lookups/users", {
          params: { query: query(C.UserOptionsQuerySchema, input), header: unit },
        }),
      ),

    // --- Auditoria ---
    listAuditEvents: async (input: C.AuditEventListQuery = {}): Promise<C.AuditEventPage> =>
      parseData(
        C.AuditEventPageSchema,
        await browserApi.GET("/api/v1/audit-events", {
          params: { query: query(C.AuditEventListQuerySchema, input), header: unit },
        }),
      ),

    // --- Configurações de segurança ---
    getSecuritySettings: async (): Promise<C.SecuritySettings> =>
      parseData(
        C.SecuritySettingsSchema,
        await browserApi.GET("/api/v1/settings/security", { params: { header: unit } }),
      ),
    updateSecuritySettings: async (input: C.UpdateSecuritySettingsRequest): Promise<C.SecuritySettings> =>
      parseData(
        C.SecuritySettingsSchema,
        await browserApi.PATCH("/api/v1/settings/security", {
          params: { header: unit },
          body: parseInput(C.UpdateSecuritySettingsRequestSchema, input),
        }),
      ),
  };
}
export type AdminData = ReturnType<typeof createAdminData>;
