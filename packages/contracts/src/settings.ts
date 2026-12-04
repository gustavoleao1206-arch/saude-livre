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
  /**
   * (0.3.0) Exige MFA de TODOS os usuários, além dos papéis com permissão sensível (decisão 8 do
   * M02). Ligar antes do primeiro uso com dados reais. Vale a cada requisição: quem estiver sem MFA
   * cumprido volta ao passo do cadastro ou do código.
   */
  mfaRequiredForAll: z.boolean(),
  /** (0.3.0) Limites por usuário contra cópia em massa da base (M02 2.4.9), gravados no banco. */
  patientSearchesPerHour: z.number().int().min(10).max(5000),
  /** Buscas por CPF, CNS ou documento sem resultado, por dia (testar números). */
  patientIdentifierMissesPerDay: z.number().int().min(5).max(500),
  /** Cadastros DIFERENTES abertos por dia. */
  patientViewsPerDay: z.number().int().min(20).max(5000),
  /** "Mostrar completo" (CPF, CNS e documento). */
  identifierRevealsPerHour: z.number().int().min(5).max(500),
  identifierRevealsPerDay: z.number().int().min(10).max(2000),
  /**
   * (0.39.0, ADR-0037) Leituras de documentos por inteligência artificial por mês, na rede toda (o custo, cerca de
   * US$ 0,05 cada). 0 desliga a IA na rede; a leitura grátis (código do boleto, chave e XML da nota) continua.
   */
  documentAiReadsPerMonth: z.number().int().min(0).max(10000),
});

type SettingsDraft = Partial<Record<keyof z.infer<typeof SecuritySettingsShape>, unknown>>;

const IDLE_MESSAGE = 'A inatividade não pode passar da duração máxima da sessão';
const REVEALS_MESSAGE = 'O limite por hora não pode passar do limite por dia';

/**
 * Regra entre campos: a inatividade não passa da duração máxima (`sessionIdleMinutes <=
 * sessionMaxHours * 60`) e o limite de "mostrar completo" por hora não passa do por dia. Só
 * compara quando os dois valores são números válidos (a regra roda mesmo quando um campo já
 * falhou). `mfaReauthIdleHours >= 1` vem do `min(1)` do próprio campo.
 */
const checkCoherence = (v: SettingsDraft, ctx: z.core.$RefinementCtx) => {
  const { sessionIdleMinutes: idle, sessionMaxHours: max } = v;
  if (typeof idle === 'number' && typeof max === 'number' && idle > max * 60) {
    ctx.addIssue({ code: 'custom', path: ['sessionIdleMinutes'], message: IDLE_MESSAGE });
  }
  const { identifierRevealsPerHour: perHour, identifierRevealsPerDay: perDay } = v;
  if (typeof perHour === 'number' && typeof perDay === 'number' && perHour > perDay) {
    ctx.addIssue({ code: 'custom', path: ['identifierRevealsPerHour'], message: REVEALS_MESSAGE });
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
  mfaRequiredForAll: false,
  patientSearchesPerHour: 300,
  patientIdentifierMissesPerDay: 30,
  patientViewsPerDay: 300,
  identifierRevealsPerHour: 30,
  identifierRevealsPerDay: 100,
  documentAiReadsPerMonth: 300,
};
