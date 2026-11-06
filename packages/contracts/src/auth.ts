import { z } from 'zod';
import { EmailSchema } from './common.js';

/**
 * Senha nova: 12 a 128 caracteres (NIST 800-63B), sem regras de composição.
 * Checados só na API: lista de senhas comuns (`auth.password_too_common`) e reutilização da
 * senha atual ou provisória (`auth.password_reused`, comparando com o hash gravado).
 */
export const NewPasswordSchema = z
  .string({ error: 'Informe a nova senha' })
  .min(12, { message: 'A senha deve ter pelo menos 12 caracteres', abort: true })
  .max(128, 'A senha deve ter no máximo 128 caracteres');

/** Senha informada no login (não valida força — só limita tamanho). */
export const SuppliedPasswordSchema = z
  .string({ error: 'Informe a senha' })
  .min(1, { message: 'Informe a senha', abort: true })
  .max(256, 'Senha muito longa');

/**
 * Resultado de cada passo do login. Ordem dos passos (a API devolve sempre o PRÓXIMO pendente):
 * 1. `mfa_required` — o usuário já tem MFA e o dispositivo não é confiável (ou passou do prazo);
 * 2. `password_change_required` — senha provisória (usuário novo ou senha redefinida pelo
 *    administrador): troque em `POST /auth/password/change-required`;
 * 3. `mfa_enrollment_required` — algum papel exige MFA e o usuário ainda não cadastrou;
 * 4. `authenticated` — sessão completa (cookie de sessão renovado).
 * O MFA vem antes da troca quando já está cadastrado: quem só conhece a senha provisória
 * (ex.: quem a gerou) não consegue trocá-la no lugar do titular.
 */
export const AuthStatusSchema = z.enum([
  'authenticated',
  'mfa_required',
  'mfa_enrollment_required',
  'password_change_required',
]);
export type AuthStatus = z.infer<typeof AuthStatusSchema>;

export const AuthStatusResponseSchema = z.object({ status: AuthStatusSchema }).meta({ id: 'AuthStatusResponse' });
export type AuthStatusResponse = z.infer<typeof AuthStatusResponseSchema>;

export const LoginRequestSchema = z
  .object({ email: EmailSchema, password: SuppliedPasswordSchema })
  .meta({ id: 'LoginRequest' });
export type LoginRequest = z.input<typeof LoginRequestSchema>;

const TOTP_MESSAGE = 'Informe os 6 dígitos do aplicativo autenticador';

/**
 * Código TOTP de 6 dígitos. Espaços são removidos antes de validar (apps mostram "123 456").
 * O `pattern` publicado descreve a entrada aceita (6 dígitos, espaços opcionais).
 */
export const TotpCodeSchema = z
  .string({ error: TOTP_MESSAGE })
  .max(32, { message: TOTP_MESSAGE, abort: true })
  .regex(/^\s*(?:\d\s*){6}$/, TOTP_MESSAGE)
  .overwrite((v) => v.replace(/\s/g, ''));

const RECOVERY_MESSAGE = 'Código de recuperação inválido';

/**
 * Código de recuperação (10 letras/dígitos). Aceita minúsculas, com ou sem hífen/espaços,
 * e sai normalizado como `XXXXX-XXXXX`.
 */
export const RecoveryCodeSchema = z
  .string({ error: RECOVERY_MESSAGE })
  .max(32, { message: RECOVERY_MESSAGE, abort: true })
  .regex(/^\s*[A-Za-z0-9]{5}[\s-]*[A-Za-z0-9]{5}\s*$/, RECOVERY_MESSAGE)
  .overwrite((v) => {
    const raw = v.replace(/[\s-]/g, '').toUpperCase();
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });

/**
 * "Lembrar este dispositivo" (padrão: sim). O usuário desmarca em computador compartilhado
 * (ex.: recepção): nesse caso nenhum cookie de dispositivo confiável é emitido.
 */
const RememberDeviceSchema = z.boolean().default(true);

const MFA_CODE_REQUIRED_MESSAGE = 'Informe o código do aplicativo ou um código de recuperação';

/**
 * Verificação do MFA no login (`POST /auth/mfa/verify`): informe EXATAMENTE um entre
 * `code` (TOTP) e `recoveryCode`. Sem nenhum (ou com os dois), o erro sai no campo `code`.
 */
export const MfaVerifyRequestSchema = z
  .object({
    code: TotpCodeSchema.optional(),
    recoveryCode: RecoveryCodeSchema.optional(),
    rememberDevice: RememberDeviceSchema,
  })
  .superRefine((v, ctx) => {
    const hasCode = v.code !== undefined;
    const hasRecovery = v.recoveryCode !== undefined;
    if (hasCode === hasRecovery) {
      ctx.addIssue({
        code: 'custom',
        path: ['code'],
        message: hasCode ? 'Informe só um dos códigos' : MFA_CODE_REQUIRED_MESSAGE,
      });
    }
  })
  .meta({ id: 'MfaVerifyRequest' });
export type MfaVerifyRequest = z.input<typeof MfaVerifyRequestSchema>;
export type MfaVerifyRequestParsed = z.output<typeof MfaVerifyRequestSchema>;

/**
 * Cadastro do MFA (`POST /auth/mfa/enroll`) — serve ao passo `mfa_enrollment_required` do login
 * e também ao usuário já autenticado que ativa o MFA opcional em Meu perfil. Recusado com
 * `auth.mfa_already_enrolled` se já houver MFA (só o reset do administrador reabre o cadastro).
 * O segredo é exibido UMA vez; o frontend gera o QR a partir do `otpauthUri`.
 */
export const MfaEnrollResponseSchema = z
  .object({
    otpauthUri: z.string().startsWith('otpauth://totp/'),
    secret: z.string().regex(/^[A-Z2-7]+$/, 'Base32'),
  })
  .meta({ id: 'MfaEnrollResponse' });
export type MfaEnrollResponse = z.infer<typeof MfaEnrollResponseSchema>;

/** Confirmação do cadastro (`POST /auth/mfa/enroll/confirm`). */
export const MfaEnrollConfirmRequestSchema = z
  .object({ code: TotpCodeSchema, rememberDevice: RememberDeviceSchema })
  .meta({ id: 'MfaEnrollConfirmRequest' });
export type MfaEnrollConfirmRequest = z.input<typeof MfaEnrollConfirmRequestSchema>;

/** Códigos de recuperação exibidos UMA vez; cada um vale para um único uso. */
export const MfaEnrollConfirmResponseSchema = z
  .object({
    status: AuthStatusSchema,
    recoveryCodes: z.array(z.string().regex(/^[A-Z0-9]{5}-[A-Z0-9]{5}$/)).length(10),
  })
  .meta({ id: 'MfaEnrollConfirmResponse' });
export type MfaEnrollConfirmResponse = z.infer<typeof MfaEnrollConfirmResponseSchema>;

/**
 * Troca obrigatória da senha provisória (`POST /auth/password/change-required`, sessão
 * pré-autenticação no passo `password_change_required`) → `AuthStatusResponse` com o próximo passo.
 * A API recusa nova senha igual à provisória (`auth.password_reused`) e senha provisória vencida
 * (72 h, `auth.temporary_password_expired`).
 */
export const RequiredPasswordChangeRequestSchema = z
  .object({ newPassword: NewPasswordSchema })
  .meta({ id: 'RequiredPasswordChangeRequest' });
export type RequiredPasswordChangeRequest = z.infer<typeof RequiredPasswordChangeRequestSchema>;

/**
 * Não há recuperação de senha por e-mail (decisão do proprietário, 06/11/2026):
 * quem esquece a senha procura o administrador, que gera uma senha provisória no painel.
 */
export const PASSWORD_HELP_MESSAGE =
  'Esqueceu a senha? Procure o administrador da sua unidade para gerar uma senha provisória.';

/** Validade da senha provisória (horas). */
export const TEMPORARY_PASSWORD_TTL_HOURS = 72;

/** Cabeçalho obrigatório em métodos que alteram estado (proteção CSRF). */
export const CSRF_HEADER = 'x-sl-requested-with';
export const CSRF_HEADER_VALUE = 'fetch';
/** Cabeçalho com a unidade ativa informada pelo cliente (sempre validada no servidor). */
export const UNIT_HEADER = 'x-unit-id';
