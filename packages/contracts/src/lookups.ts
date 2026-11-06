import { z } from 'zod';
import { RoleScopeSchema } from './access.js';
import { limitSchema, searchText, UuidSchema } from './common.js';

/*
 * Opções para selects das telas de administração, sem exigir `admin.roles.manage` nem
 * `admin.units.manage`. As unidades disponíveis vêm do `SessionContext.units`.
 */

/** Papel que o ator pode atribuir (`GET /lookups/assignable-roles`). */
export const RoleOptionSchema = z
  .object({ id: UuidSchema, name: z.string(), scope: RoleScopeSchema })
  .meta({ id: 'RoleOption' });
export type RoleOption = z.infer<typeof RoleOptionSchema>;

export const RoleOptionListSchema = z.object({ items: z.array(RoleOptionSchema) }).meta({ id: 'RoleOptionList' });
export type RoleOptionList = z.infer<typeof RoleOptionListSchema>;

/**
 * `GET /lookups/assignable-roles?unitId=` (permissão `admin.users.manage`).
 * - com `unitId`: papéis de UNIDADE que o ator pode conceder naquela unidade;
 * - sem `unitId`: papéis de REDE que o ator pode conceder (lista vazia se ele não tiver
 *   `admin.users.manage` num vínculo de rede).
 * A lista já vem filtrada: só papéis cujas permissões estão contidas nas permissões efetivas
 * do ator naquela unidade.
 */
export const AssignableRolesQuerySchema = z.object({
  unitId: UuidSchema.optional(),
});
export type AssignableRolesQuery = z.input<typeof AssignableRolesQuerySchema>;

/** Usuário para filtros e selects (`GET /lookups/users`). */
export const UserOptionSchema = z.object({ id: UuidSchema, name: z.string() }).meta({ id: 'UserOption' });
export type UserOption = z.infer<typeof UserOptionSchema>;

export const UserOptionListSchema = z.object({ items: z.array(UserOptionSchema) }).meta({ id: 'UserOptionList' });
export type UserOptionList = z.infer<typeof UserOptionListSchema>;

/**
 * `GET /lookups/users?q=&limit=` (permissão `admin.users.manage` ou `admin.audit.read`).
 * Busca por nome ou e-mail; devolve só `{ id, name }` (sem e-mail), ordenado por nome.
 * Quem só tem `admin.users.manage` de unidade vê apenas usuários com vínculo nas suas unidades.
 */
export const UserOptionsQuerySchema = z.object({
  q: searchText(100).optional(),
  limit: limitSchema(20, 50),
});
export type UserOptionsQuery = z.input<typeof UserOptionsQuerySchema>;
export type UserOptionsQueryParsed = z.output<typeof UserOptionsQuerySchema>;
