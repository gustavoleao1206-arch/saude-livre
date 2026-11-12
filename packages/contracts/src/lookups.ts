import { z } from 'zod';
import { RoleScopeSchema } from './access.js';
import { hasNoDuplicates, limitSchema, searchText, UuidSchema } from './common.js';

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

/** Entrada de `unitIds` que pede os papéis de REDE (sai como `unitId: null`). (0.2.1) */
export const ASSIGNABLE_ROLES_NETWORK = 'network';
/** Máximo de entradas por chamada do lote (unidades + a opção de rede). (0.2.1) */
export const ASSIGNABLE_ROLES_BATCH_MAX = 50;

/** Uma entrada do lote: UUID de unidade (qualquer caixa) ou `network`. */
const AssignableRolesEntrySchema = z
  .string()
  .refine(
    (entry) => entry === ASSIGNABLE_ROLES_NETWORK || UuidSchema.safeParse(entry).success,
    'Informe o id de uma unidade ou network',
  );

/**
 * `GET /lookups/assignable-roles/by-unit?unitIds=network,<uuid>,...` (permissão
 * `admin.users.manage`), 0.2.1: os papéis concedíveis de várias unidades numa chamada, com a MESMA
 * regra de `GET /lookups/assignable-roles` para cada entrada (`network` = sem `unitId`). Entre 1 e
 * `ASSIGNABLE_ROLES_BATCH_MAX` entradas separadas por vírgula, sem repetição; UUIDs em qualquer
 * caixa (saem em minúsculas). Unidade inexistente, de outra rede, inativa ou que o operador não
 * gerencia responde com a lista vazia, como na rota de uma unidade.
 */
export const AssignableRolesByUnitQuerySchema = z.object({
  unitIds: z
    .string({ error: 'Campo obrigatório' })
    .trim()
    .toLowerCase()
    .min(1, { message: 'Campo obrigatório', abort: true })
    .max(ASSIGNABLE_ROLES_BATCH_MAX * 37, {
      message: `Informe no máximo ${ASSIGNABLE_ROLES_BATCH_MAX} unidades`,
      abort: true,
    })
    .transform((value) => value.split(',').map((entry) => entry.trim()))
    .pipe(
      z
        .array(AssignableRolesEntrySchema)
        .min(1, 'Campo obrigatório')
        .max(ASSIGNABLE_ROLES_BATCH_MAX, `Informe no máximo ${ASSIGNABLE_ROLES_BATCH_MAX} unidades`)
        .refine(hasNoDuplicates, 'Unidade repetida'),
    )
    .meta({
      description:
        `Até ${ASSIGNABLE_ROLES_BATCH_MAX} entradas separadas por vírgula: ids de unidade e/ou \`network\` ` +
        '(papéis de rede), sem repetição.',
      example: 'network,0b7d6f2e-6c1f-4d1a-9a77-2f3c4b5a6d7e',
    }),
});
/** Entrada (web): `{ unitIds: 'network,<uuid>,...' }`. */
export type AssignableRolesByUnitQuery = z.input<typeof AssignableRolesByUnitQuerySchema>;
/** Validado (API): `unitIds` como lista (UUIDs em minúsculas e/ou `network`), na ordem pedida. */
export type AssignableRolesByUnitQueryParsed = z.output<typeof AssignableRolesByUnitQuerySchema>;

/** Papéis concedíveis numa unidade (`unitId`) ou na rede (`unitId: null`). (0.2.1) */
export const AssignableRolesForUnitSchema = z
  .object({ unitId: UuidSchema.nullable(), roles: z.array(RoleOptionSchema) })
  .meta({ id: 'AssignableRolesForUnit' });
export type AssignableRolesForUnit = z.infer<typeof AssignableRolesForUnitSchema>;

/** Resposta do lote: um item por entrada pedida, na mesma ordem. (0.2.1) */
export const AssignableRolesByUnitSchema = z
  .object({ items: z.array(AssignableRolesForUnitSchema) })
  .meta({ id: 'AssignableRolesByUnit' });
export type AssignableRolesByUnit = z.infer<typeof AssignableRolesByUnitSchema>;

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
