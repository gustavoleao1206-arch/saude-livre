import { z } from 'zod';

const SecuritySettingsShape = z.object({
  /** Expiração por inatividade (minutos). */
  sessionIdleMinutes: z.number().int().min(5).max(240),
  /** Duração máxima da sessão (horas). */
  sessionMaxHours: z.number().int().min(1).max(24),
  /**
   * Dispositivo confiável: o MFA só é pedido de novo quando o usuário passa mais que
   * estas horas sem acessar naquele dispositivo (decisão do proprietário: 4 h).
   */
  mfaReauthIdleHours: z.number().int().min(1).max(24),
});

type SettingsDraft = Partial<Record<keyof z.infer<typeof SecuritySettingsShape>, unknown>>;

const IDLE_MESSAGE = 'A inatividade não pode passar da duração máxima da sessão';

/**
 * Regra entre campos: a inatividade não passa da duração máxima (`sessionIdleMinutes <=
 * sessionMaxHours * 60`). Só compara quando os dois valores são números válidos (a regra roda
 * mesmo quando um campo já falhou). `mfaReauthIdleHours >= 1` vem do `min(1)` do próprio campo.
 */
const checkCoherence = (v: SettingsDraft, ctx: z.core.$RefinementCtx) => {
  const { sessionIdleMinutes: idle, sessionMaxHours: max } = v;
  if (typeof idle === 'number' && typeof max === 'number' && idle > max * 60) {
    ctx.addIssue({ code: 'custom', path: ['sessionIdleMinutes'], message: IDLE_MESSAGE });
  }
};

/** `GET /settings/security` e resposta do PATCH. */
export const SecuritySettingsSchema = SecuritySettingsShape.superRefine(checkCoherence).meta({
  id: 'SecuritySettings',
});
export type SecuritySettings = z.infer<typeof SecuritySettingsSchema>;

/**
 * `PATCH /settings/security` → `SecuritySettings`. A validação é parcial: aqui só se comparam
 * os campos enviados juntos. A API mescla com os valores atuais e revalida o resultado com
 * `SecuritySettingsSchema` (ex.: enviar só `sessionMaxHours: 1` com inatividade atual de 120 min
 * é recusado com `validation_failed` em `sessionIdleMinutes`).
 */
export const UpdateSecuritySettingsRequestSchema = SecuritySettingsShape.partial()
  .refine((v) => Object.keys(v).length > 0, 'Informe ao menos um campo')
  .superRefine(checkCoherence)
  .meta({ id: 'UpdateSecuritySettingsRequest' });
export type UpdateSecuritySettingsRequest = z.infer<typeof UpdateSecuritySettingsRequestSchema>;

export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  sessionIdleMinutes: 30,
  sessionMaxHours: 12,
  mfaReauthIdleHours: 4,
};
