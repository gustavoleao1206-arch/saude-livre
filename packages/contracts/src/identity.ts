import { z } from 'zod';
import { RoleScopeSchema } from './access.js';
import {
  cleanText,
  CursorQuerySchema,
  EmailSchema,
  IsoDateTimeSchema,
  pageOf,
  searchText,
  UuidSchema,
} from './common.js';

export const UserStatusSchema = z.enum(['active', 'disabled'], { error: 'Selecione a situação' });
export type UserStatus = z.infer<typeof UserStatusSchema>;

export const MembershipSchema = z
  .object({
    id: UuidSchema,
    roleId: UuidSchema,
    roleName: z.string(),
    roleScope: RoleScopeSchema,
    /** null = papel de rede (vale para todas as unidades). */
    unitId: UuidSchema.nullable(),
    unitName: z.string().nullable(),
  })
  .meta({ id: 'Membership' });
export type Membership = z.infer<typeof MembershipSchema>;

/**
 * Papel de rede exige unitId null; papel de unidade exige unitId (validado na API, erro
 * `validation_failed` em `memberships.N.unitId`). As opções vêm de `GET /lookups/assignable-roles`.
 */
export const MembershipInputSchema = z
  .object({
    roleId: z.uuid({ error: 'Selecione o papel' }),
    unitId: z.uuid({ error: 'Selecione a unidade' }).nullable(),
  })
  .meta({ id: 'MembershipInput' });
export type MembershipInput = z.infer<typeof MembershipInputSchema>;

const uniqueMemberships = (items: MembershipInput[]) =>
  new Set(items.map((m) => `${m.roleId}:${m.unitId ?? '*'}`)).size === items.length;

const MembershipInputListSchema = z
  .array(MembershipInputSchema)
  .min(1, { message: 'Adicione ao menos um vínculo', abort: true })
  .max(50, { message: 'Use no máximo 50 vínculos', abort: true })
  .refine(uniqueMemberships, 'Vínculo repetido');

export const UserSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    email: z.email(),
    status: UserStatusSchema,
    /** Senha provisória pendente de troca (usuário recém-criado ou senha redefinida pelo administrador). */
    mustChangePassword: z.boolean(),
    mfaEnrolled: z.boolean(),
    /** Calculado: algum papel do usuário exige MFA. */
    mfaRequired: z.boolean(),
    lockedUntil: IsoDateTimeSchema.nullable(),
    lastLoginAt: IsoDateTimeSchema.nullable(),
    memberships: z.array(MembershipSchema),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'User' });
export type User = z.infer<typeof UserSchema>;

/** Cadastro pelo administrador (`POST /users` → `CreateUserResponse`). Não há convite por e-mail. */
export const CreateUserRequestSchema = z
  .object({
    name: cleanText(2, 120),
    email: EmailSchema,
    memberships: MembershipInputListSchema,
  })
  .meta({ id: 'CreateUserRequest' });
export type CreateUserRequest = z.input<typeof CreateUserRequestSchema>;

/**
 * Senha provisória gerada pelo sistema (`POST /users` e `POST /users/:id/reset-password`).
 * Exibida UMA vez a quem executou a ação, que a entrega pessoalmente; vale 72 h e obriga a
 * troca no primeiro acesso. Nunca é registrada em log nem pode ser consultada depois.
 * Quem pode gerar: só quem pode gerenciar o usuário-alvo (regras de contenção no M01, seção 4.3).
 */
export const TemporaryPasswordSchema = z
  .object({ temporaryPassword: z.string().min(12), expiresAt: IsoDateTimeSchema })
  .meta({ id: 'TemporaryPassword' });
export type TemporaryPassword = z.infer<typeof TemporaryPasswordSchema>;

export const CreateUserResponseSchema = z
  .object({ user: UserSchema, credentials: TemporaryPasswordSchema })
  .meta({ id: 'CreateUserResponse' });
export type CreateUserResponse = z.infer<typeof CreateUserResponseSchema>;

/**
 * Edição pelo administrador (`PATCH /users/:id` → `User`): nome e/ou e-mail.
 * Mudar o e-mail (identidade de login) revoga todas as sessões e dispositivos confiáveis do
 * usuário e gera o evento `user.email_changed`.
 */
export const UpdateUserRequestSchema = z
  .object({
    name: cleanText(2, 120).optional(),
    email: EmailSchema.optional(),
  })
  .refine((v) => v.name !== undefined || v.email !== undefined, 'Informe ao menos um campo')
  .meta({ id: 'UpdateUserRequest' });
export type UpdateUserRequest = z.input<typeof UpdateUserRequestSchema>;

/** `PUT /users/:id/memberships` → `MembershipList` (substitui todos os vínculos). */
export const ReplaceMembershipsRequestSchema = z
  .object({ memberships: MembershipInputListSchema })
  .meta({ id: 'ReplaceMembershipsRequest' });
export type ReplaceMembershipsRequest = z.infer<typeof ReplaceMembershipsRequestSchema>;

export const MembershipListSchema = z.object({ items: z.array(MembershipSchema) }).meta({ id: 'MembershipList' });
export type MembershipList = z.infer<typeof MembershipListSchema>;

export const UserListQuerySchema = CursorQuerySchema.extend({
  status: UserStatusSchema.optional(),
  unitId: UuidSchema.optional(),
  roleId: UuidSchema.optional(),
  q: searchText(100).optional(),
});
export type UserListQuery = z.input<typeof UserListQuerySchema>;
export type UserListQueryParsed = z.output<typeof UserListQuerySchema>;

export const UserPageSchema = pageOf(UserSchema).meta({ id: 'UserPage' });
export type UserPage = z.infer<typeof UserPageSchema>;
