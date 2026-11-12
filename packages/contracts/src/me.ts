import { z } from 'zod';
import { NewPasswordSchema, PendingAuthStepSchema } from './auth.js';
import { IsoDateTimeSchema, UuidSchema } from './common.js';

export const ChangeActiveUnitRequestSchema = z.object({ unitId: UuidSchema }).meta({ id: 'ChangeActiveUnitRequest' });
export type ChangeActiveUnitRequest = z.infer<typeof ChangeActiveUnitRequestSchema>;

/**
 * Troca de senha pelo próprio usuário (`PUT /me/password` → 204). Encerra as outras sessões e
 * revoga os dispositivos confiáveis. Senha atual errada → `auth.current_password_invalid`.
 */
export const ChangePasswordRequestSchema = z
  .object({
    currentPassword: z
      .string({ error: 'Informe a senha atual' })
      .min(1, { message: 'Informe a senha atual', abort: true })
      .max(256, 'Senha muito longa'),
    newPassword: NewPasswordSchema,
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    message: 'A nova senha deve ser diferente da atual',
    path: ['newPassword'],
  })
  .meta({ id: 'ChangePasswordRequest' });
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

/**
 * Sessão ativa do próprio usuário. O IP é exibido parcialmente (ex.: "177.12.x.x").
 * `pendingStep` (0.2.2): sessão pré-autenticação — a senha foi conferida e falta um passo do login
 * (ex.: `mfa_required`). Aparece para o titular encerrá-la: se não foi ele, alguém sabe a senha.
 */
export const SessionSummarySchema = z
  .object({
    id: UuidSchema,
    current: z.boolean(),
    pendingStep: PendingAuthStepSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    lastSeenAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
    ipHint: z.string().nullable(),
    userAgent: z.string().max(512).nullable(),
  })
  .meta({ id: 'SessionSummary' });
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const SessionListSchema = z.object({ items: z.array(SessionSummarySchema) }).meta({ id: 'SessionList' });
export type SessionList = z.infer<typeof SessionListSchema>;

/**
 * Dispositivo confiável do próprio usuário (dispensa o MFA enquanto for usado com intervalo
 * menor que `mfaReauthIdleHours`; teto absoluto de 7 dias). O token fica num cookie `HttpOnly`
 * próprio, preso ao usuário, e só o hash é gravado.
 */
export const TrustedDeviceSchema = z
  .object({
    id: UuidSchema,
    createdAt: IsoDateTimeSchema,
    lastUsedAt: IsoDateTimeSchema,
    /** Quando deixa de valer se não for usado de novo: min(último uso + mfaReauthIdleHours, criação + 7 dias). */
    expiresAt: IsoDateTimeSchema,
    userAgent: z.string().max(512).nullable(),
    /** É o dispositivo desta requisição. */
    current: z.boolean(),
  })
  .meta({ id: 'TrustedDevice' });
export type TrustedDevice = z.infer<typeof TrustedDeviceSchema>;

export const TrustedDeviceListSchema = z
  .object({ items: z.array(TrustedDeviceSchema) })
  .meta({ id: 'TrustedDeviceList' });
export type TrustedDeviceList = z.infer<typeof TrustedDeviceListSchema>;
