import { z } from 'zod';
import { PERMISSION_CODES } from './permissions.js';

export const PermissionCodeSchema = z.enum(PERMISSION_CODES);
export type PermissionCode = z.infer<typeof PermissionCodeSchema>;

/** Unidade (clínica/filial) à qual o usuário tem acesso. */
export const SessionUnitSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  city: z.string().min(1),
  uf: z.string().regex(/^[A-Z]{2}$/, 'UF deve ter duas letras maiúsculas'),
  legalEntityId: z.uuid(),
  legalEntityName: z.string().min(1),
});
export type SessionUnit = z.infer<typeof SessionUnitSchema>;

/**
 * Contexto da sessão entregue ao frontend.
 * O tenant é determinado pela sessão no servidor e nunca pelo cliente.
 */
export const SessionContextSchema = z
  .object({
    user: z.object({
      id: z.uuid(),
      name: z.string().min(1),
      email: z.email(),
      avatarUrl: z.url().nullable(),
      roleLabel: z.string().min(1),
    }),
    tenant: z.object({
      id: z.uuid(),
      name: z.string().min(1),
    }),
    units: z.array(SessionUnitSchema).min(1),
    activeUnitId: z.uuid(),
    permissions: z.array(PermissionCodeSchema),
  })
  .refine((s) => s.units.some((u) => u.id === s.activeUnitId), {
    message: 'activeUnitId deve pertencer a units',
    path: ['activeUnitId'],
  });
export type SessionContext = z.infer<typeof SessionContextSchema>;

export const NotificationKindSchema = z.enum(['stock_low', 'lot_expiring', 'appointment', 'finance', 'system']);
export type NotificationKind = z.infer<typeof NotificationKindSchema>;

export const NotificationItemSchema = z.object({
  id: z.uuid(),
  kind: NotificationKindSchema,
  title: z.string().min(1),
  description: z.string(),
  /** Data/hora ISO 8601 em UTC. */
  createdAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
  /** Rota interna relativa (ex.: /estoque/lotes/123) ou null. */
  href: z
    .string()
    .regex(/^\/(?!\/)/, 'href deve ser uma rota interna relativa')
    .nullable(),
});
export type NotificationItem = z.infer<typeof NotificationItemSchema>;
