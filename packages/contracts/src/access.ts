import { z } from 'zod';
import {
  cleanMultilineText,
  cleanText,
  hasNoDuplicates,
  IsoDateTimeSchema,
  nullableFormField,
  UuidSchema,
} from './common.js';
import { isNetworkOnlyPermission, PERMISSION_CATALOG } from './permissions.js';
import { PermissionCodeSchema } from './session.js';

export const RoleScopeSchema = z.enum(['network', 'unit'], { error: 'Selecione o escopo' });
export type RoleScope = z.infer<typeof RoleScopeSchema>;

export const PermissionSchema = z
  .object({
    code: PermissionCodeSchema,
    module: z.string(),
    description: z.string(),
    sensitive: z.boolean(),
    /** Só papéis de rede podem ter esta permissão (o editor de papel de unidade não a oferece). */
    networkOnly: z.boolean(),
  })
  .meta({ id: 'Permission' });
export type Permission = z.infer<typeof PermissionSchema>;

export const PermissionListSchema = z.object({ items: z.array(PermissionSchema) }).meta({ id: 'PermissionList' });
export type PermissionList = z.infer<typeof PermissionListSchema>;

export const RoleSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    description: z.string().nullable(),
    /** network: vale para todas as unidades; unit: precisa de uma unidade no vínculo. */
    scope: RoleScopeSchema,
    /** Papéis do sistema não podem ser excluídos nem renomeados. */
    isSystem: z.boolean(),
    /** Calculado: verdadeiro se o papel tiver qualquer permissão sensível. */
    requiresMfa: z.boolean(),
    permissions: z.array(PermissionCodeSchema),
    memberCount: z.number().int().min(0),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'Role' });
export type Role = z.infer<typeof RoleSchema>;

export const RoleListSchema = z.object({ items: z.array(RoleSchema) }).meta({ id: 'RoleList' });
export type RoleList = z.infer<typeof RoleListSchema>;

const DESCRIPTION_BY_CODE = new Map<string, string>(PERMISSION_CATALOG.map((p) => [p.code, p.description]));

/** (0.3.3) Escrever em pacientes ou mostrar documentos completos só junto com a consulta de pacientes. */
const PATIENTS_READ_REQUIRED = ['patients.write', 'patients.identifiers.reveal'] as const;

const RolePermissionsSchema = z
  .array(PermissionCodeSchema)
  .min(1, { message: 'Selecione ao menos uma permissão', abort: true })
  .max(100, { message: 'Selecione no máximo 100 permissões', abort: true })
  .refine(hasNoDuplicates, 'Permissão repetida')
  .refine(
    (codes) => !PATIENTS_READ_REQUIRED.some((code) => codes.includes(code)) || codes.includes('patients.read'),
    'Cadastrar pacientes ou mostrar documentos completos exige também "Consultar pacientes"',
  );

const RoleNameSchema = cleanText(2, 80);
const RoleDescriptionSchema = nullableFormField(cleanMultilineText(2, 300));

/**
 * Criação de papel. Papel de UNIDADE não pode ter permissão `networkOnly` (erro em `permissions`;
 * a API repete a checagem e responde `access.network_only_permission`).
 */
export const CreateRoleRequestSchema = z
  .object({
    name: RoleNameSchema,
    description: RoleDescriptionSchema.default(null),
    scope: RoleScopeSchema,
    permissions: RolePermissionsSchema,
  })
  .superRefine((v, ctx) => {
    if (v.scope !== 'unit' || !Array.isArray(v.permissions)) return;
    const networkOnly = v.permissions.filter((code) => typeof code === 'string' && isNetworkOnlyPermission(code));
    if (networkOnly.length > 0) {
      const names = networkOnly.map((code) => DESCRIPTION_BY_CODE.get(code) ?? code).join(', ');
      ctx.addIssue({
        code: 'custom',
        path: ['permissions'],
        message: `Papel de unidade não pode ter permissões só de rede: ${names}`,
      });
    }
  })
  .meta({ id: 'CreateRoleRequest' });
export type CreateRoleRequest = z.input<typeof CreateRoleRequestSchema>;

/**
 * O escopo não muda depois de criado. Papéis do sistema aceitam só ajuste de permissões.
 * Como o pedido não traz o escopo, a regra `networkOnly` é checada na API com o escopo gravado.
 */
export const UpdateRoleRequestSchema = z
  .object({
    name: RoleNameSchema.optional(),
    description: RoleDescriptionSchema.optional(),
    permissions: RolePermissionsSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Informe ao menos um campo')
  .meta({ id: 'UpdateRoleRequest' });
export type UpdateRoleRequest = z.input<typeof UpdateRoleRequestSchema>;
