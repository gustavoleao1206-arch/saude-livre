import { type CreateUserResponse, CreateUserResponseSchema, type MembershipInput } from '@sl/contracts';
import type request from 'supertest';
import { expect } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectStatus, signIn, TestBrowser, type TestApp } from './auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS } from './auth-fixtures.js';

export type SystemRoleKey =
  'network_admin' | 'unit_manager' | 'finance' | 'reception' | 'cashier' | 'vaccinator' | 'auditor';

/** Ids dos papéis do sistema do tenant, pela chave estável. */
export async function systemRoleIds(owner: PrismaClient, tenantId: string): Promise<Record<SystemRoleKey, string>> {
  const roles = await inTenant(owner, tenantId, (tx) =>
    tx.role.findMany({ where: { isSystem: true }, select: { id: true, systemKey: true } }),
  );
  return Object.fromEntries(roles.map((r) => [r.systemKey, r.id])) as Record<SystemRoleKey, string>;
}

/** Unidade da rede de demonstração pelo código (MCZ-01, REC-01, SSA-01, FOR-01). */
export const unitId = (net: NetworkFixture, code: string): string => net.units.find((u) => u.code === code)!.id;

/** Administrador da rede com sessão completa (troca a senha provisória e cadastra o MFA). */
export async function signInAdmin(t: TestApp, net: NetworkFixture): Promise<TestBrowser> {
  const browser = new TestBrowser(t);
  await signIn(browser, t.clock, {
    email: net.admin.email,
    password: net.admin.temporaryPassword,
    newPassword: PASSWORDS.adminNew,
  });
  return browser;
}

/** Login de quem já tem senha definitiva (MFA cadastrado agora, se o papel exigir). */
export async function signInWith(t: TestApp, email: string, password: string): Promise<TestBrowser> {
  const browser = new TestBrowser(t);
  await signIn(browser, t.clock, { email, password });
  return browser;
}

let sequence = 0;

/**
 * Cria um usuário pela API (`POST /users`) e, com `login`, entra com a senha provisória: troca a
 * senha e cadastra o MFA quando o papel exige. Devolve a resposta do cadastro e o navegador.
 */
export async function createUser(
  t: TestApp,
  operator: TestBrowser,
  input: { name?: string; email?: string; memberships: MembershipInput[] },
  options: { login?: boolean } = {},
): Promise<{ created: CreateUserResponse; browser: TestBrowser | null; password: string }> {
  sequence += 1;
  const res = await operator.post('/users', {
    name: input.name ?? `Pessoa Fictícia ${sequence}`,
    email: input.email ?? `pessoa.${sequence}.${Date.now()}@rede-demo.test`,
    memberships: input.memberships,
  });
  expectStatus(res, 201);
  const created = CreateUserResponseSchema.parse(res.body);
  const password = `Senha definitiva de teste ${sequence} ok`;
  if (!options.login) return { created, browser: null, password };
  const browser = new TestBrowser(t);
  await signIn(browser, t.clock, {
    email: created.user.email,
    password: created.credentials.temporaryPassword,
    newPassword: password,
  });
  return { created, browser, password };
}

/** Nenhum corpo de resposta traz hash de senha, segredo TOTP, token ou contadores internos. */
export function expectNoInternalFields(responses: readonly { route: string; res: request.Response }[]): void {
  for (const { route, res } of responses) {
    const text = JSON.stringify(res.body ?? null);
    expect(text, route).not.toMatch(/argon2|passwordHash|password_hash|secretCiphertext|tokenHash|failedAttempts/);
  }
}

const CNPJ_W1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const CNPJ_W2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const checkDigit = (base: string, weights: readonly number[]): number => {
  const rest = weights.reduce((acc, w, i) => acc + (base.charCodeAt(i) - 48) * w, 0) % 11;
  return rest < 2 ? 0 : 11 - rest;
};

/** CNPJ fictício válido (numérico ou alfanumérico) a partir das 12 primeiras posições. */
export function cnpjFrom(base: string): string {
  const d1 = checkDigit(base, CNPJ_W1);
  const d2 = checkDigit(`${base}${d1}`, CNPJ_W2);
  return `${base}${d1}${d2}`;
}
