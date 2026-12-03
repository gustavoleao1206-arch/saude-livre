import { describe, expect, it } from 'vitest';
import { AUDIT_ACTION_LABELS, AUDIT_ACTIONS } from './audit.js';
import {
  ForgotPasswordRequestSchema,
  PASSWORD_RESET_MAX_PER_HOUR,
  PASSWORD_RESET_PATH,
  PASSWORD_RESET_REQUESTED_MESSAGE,
  PASSWORD_RESET_TOKEN_MINUTES,
  PasswordResetRequestedSchema,
  ResetPasswordRequestSchema,
} from './auth.js';
import { problemCodeInfo } from './problems.js';
import { PublicBrandSchema } from './tenant-brand.js';

const messagesOf = (result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  (result.error?.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`);

describe('redefinição de senha por e-mail (0.36.0, ADR-0035)', () => {
  it('prazos e caminho do link', () => {
    expect(PASSWORD_RESET_TOKEN_MINUTES).toBe(30);
    expect(PASSWORD_RESET_MAX_PER_HOUR).toBe(3);
    expect(PASSWORD_RESET_PATH).toBe('/redefinir-senha');
  });

  it('o pedido só leva o e-mail, normalizado como no login', () => {
    expect(ForgotPasswordRequestSchema.parse({ email: '  Pessoa@Exemplo.TEST ' })).toEqual({
      email: 'pessoa@exemplo.test',
    });
    expect(ForgotPasswordRequestSchema.safeParse({ email: 'x' }).success).toBe(false);
    expect(ForgotPasswordRequestSchema.safeParse({}).success).toBe(false);
  });

  it('a resposta do pedido é sempre a mesma mensagem (não revela se a conta existe)', () => {
    expect(PasswordResetRequestedSchema.parse({ message: PASSWORD_RESET_REQUESTED_MESSAGE })).toEqual({
      message: PASSWORD_RESET_REQUESTED_MESSAGE,
    });
    expect(PasswordResetRequestedSchema.safeParse({ message: 'Enviamos para pessoa@exemplo.test' }).success).toBe(
      false,
    );
    expect(PASSWORD_RESET_REQUESTED_MESSAGE).toContain(`${PASSWORD_RESET_TOKEN_MINUTES} minutos`);
  });

  it('a redefinição: o token só pelo tamanho e a senha nova com a política da troca', () => {
    const token = 'A'.repeat(43);
    expect(ResetPasswordRequestSchema.parse({ token, newPassword: 'Coqueiral ao vento 2027' })).toEqual({
      token,
      newPassword: 'Coqueiral ao vento 2027',
    });
    // Um token de formato estranho chega à API, que responde o link inválido de sempre.
    expect(
      ResetPasswordRequestSchema.safeParse({ token: 'curto', newPassword: 'Coqueiral ao vento 2027' }).success,
    ).toBe(true);
    expect(
      messagesOf(ResetPasswordRequestSchema.safeParse({ token: '', newPassword: 'Coqueiral ao vento 2027' })),
    ).toEqual(['token: Link inválido ou vencido. Peça outro.']);
    expect(
      messagesOf(
        ResetPasswordRequestSchema.safeParse({ token: 'x'.repeat(257), newPassword: 'Coqueiral ao vento 2027' }),
      ),
    ).toEqual(['token: Link inválido ou vencido. Peça outro.']);
    expect(messagesOf(ResetPasswordRequestSchema.safeParse({ token, newPassword: 'curta' }))).toEqual([
      'newPassword: A senha deve ter pelo menos 12 caracteres',
    ]);
  });

  it('problemas do catálogo', () => {
    expect(problemCodeInfo('auth.password_reset_invalid')).toMatchObject({
      status: 400,
      message: 'Link inválido ou vencido. Peça outro.',
    });
    expect(problemCodeInfo('auth.password_reset_unavailable')).toMatchObject({
      status: 503,
      message: 'A redefinição por e-mail não está disponível. Procure o administrador da sua unidade.',
    });
  });

  it('auditoria com rótulo', () => {
    for (const action of ['auth.password_reset_requested', 'auth.password_reset_completed'] as const) {
      expect(AUDIT_ACTIONS).toContain(action);
      expect(AUDIT_ACTION_LABELS[action]).toBeTruthy();
    }
  });

  it('a marca pública diz se a redefinição por e-mail está ligada (opcional só para os dados fictícios)', () => {
    expect(PublicBrandSchema.parse({ tenant: null, demonstration: true, passwordResetByEmail: true })).toEqual({
      tenant: null,
      demonstration: true,
      passwordResetByEmail: true,
    });
    expect(PublicBrandSchema.parse({ tenant: null, demonstration: false })).toEqual({
      tenant: null,
      demonstration: false,
    });
    expect(
      PublicBrandSchema.safeParse({ tenant: null, demonstration: true, passwordResetByEmail: 'sim' }).success,
    ).toBe(false);
  });
});
