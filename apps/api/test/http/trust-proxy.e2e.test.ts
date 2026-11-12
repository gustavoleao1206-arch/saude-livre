import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseTrustProxy, type TrustProxy } from '../../src/core/config/env.js';
import { RATE_LIMITS } from '../../src/core/throttling/auth-rate-limit.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';

/*
 * IP do cliente atrás do web (README, "IP do cliente"; ADR-0005, item 7). O supertest conecta por
 * 127.0.0.1, no papel do web; o X-Forwarded-For é o que o web repassaria (um único IP) ou o que um
 * cliente forjaria. IPs de documentação (RFC 5737).
 */
const CLIENT_A = '203.0.113.10';
const CLIENT_B = '198.51.100.20';
const FORGED = '6.6.6.6';
const LOOPBACK = ['127.0.0.1', '::1'];

const trust = (raw: string): TrustProxy => {
  const parsed = parseTrustProxy(raw);
  if (parsed === null) throw new Error(`TRUST_PROXY inválido no teste: ${raw}`);
  return parsed;
};

describe('TRUST_PROXY aplicado pelo configureApp: IP gravado na sessão (sl_test)', () => {
  let owner: PrismaClient;
  let net: NetworkFixture;
  let t: TestApp | undefined;

  beforeAll(async () => {
    owner = createOwnerClient();
    net = await seedNetwork(owner);
  });
  afterEach(async () => {
    await t?.close();
    t = undefined;
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  /** Login da recepcionista com o X-Forwarded-For informado; devolve o IP gravado na sessão nova. */
  async function sessionIpWith(trustProxy: TrustProxy, forwardedFor: string): Promise<string | null> {
    await t?.close();
    t = await createTestApp({ env: { TRUST_PROXY: trustProxy } });
    const sessions = () =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.session.findMany({ where: { userId: net.reception.id }, select: { id: true, ip: true } }),
      );
    const before = new Set((await sessions()).map((s) => s.id));
    const browser = new TestBrowser(t, forwardedFor);
    const res = await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expectStatus(res, 200);
    const created = (await sessions()).filter((s) => !before.has(s.id));
    expect(created).toHaveLength(1);
    return created[0]!.ip;
  }

  it('padrão (false): vale o IP de quem conectou; X-Forwarded-For é ignorado', async () => {
    expect(LOOPBACK).toContain(await sessionIpWith(false, CLIENT_A));
  });

  it.each(['loopback', '1', '127.0.0.1', '127.0.0.0/8,::1/128'])(
    '%s: confia só no salto do web — vale a última entrada do X-Forwarded-For',
    async (raw) => {
      expect(await sessionIpWith(trust(raw), CLIENT_A)).toBe(CLIENT_A);
      // O que estiver à esquerda (escrito pelo cliente) não é usado.
      expect(await sessionIpWith(trust(raw), `${FORGED}, ${CLIENT_A}`)).toBe(CLIENT_A);
    },
  );

  it('sub-rede que não inclui quem conectou: o X-Forwarded-For não é confiável', async () => {
    expect(LOOPBACK).toContain(await sessionIpWith(trust('10.0.0.0/8'), CLIENT_A));
  });

  it('2 saltos e true confiam além do web (o valor forjado à esquerda vira o IP): não use em produção', async () => {
    expect(await sessionIpWith(trust('2'), `${FORGED}, ${CLIENT_A}`)).toBe(FORGED);
    expect(await sessionIpWith(trust('true'), `${FORGED}, ${CLIENT_A}`)).toBe(FORGED);
  });
});

describe('limite por IP: baldes do throttler conforme o TRUST_PROXY (sl_test)', () => {
  let t: TestApp | undefined;
  afterEach(async () => {
    await t?.close();
    t = undefined;
  });

  // Rota com limite próprio por IP (RATE_LIMITS.authPerIp) que falha rápido sem sessão: o
  // throttler roda antes do SessionGuard, então cada tentativa conta e responde 401.
  const ROUTE = '/auth/mfa/enroll';
  const LIMIT = RATE_LIMITS.authPerIp.limit;

  const attempt = (browser: TestBrowser) => browser.post(ROUTE);

  /** Gasta o balde do navegador: LIMIT respostas 401 e então 429. */
  async function exhaust(browser: TestBrowser): Promise<void> {
    for (let i = 0; i < LIMIT; i += 1) expectProblem(await attempt(browser), 401, 'auth.unauthenticated');
    expectProblem(await attempt(browser), 429, 'auth.rate_limited');
  }

  it.each(['loopback', '1'])(
    'TRUST_PROXY=%s: clientes com IPs diferentes (X-Forwarded-For do web) têm baldes separados',
    async (raw) => {
      t = await createTestApp({ env: { TRUST_PROXY: trust(raw) } });
      await exhaust(new TestBrowser(t, CLIENT_A));
      // Outro cliente, outro balde: ainda passa pelo limite (e chega ao 401 da sessão).
      const other = new TestBrowser(t, CLIENT_B);
      expectProblem(await attempt(other), 401, 'auth.unauthenticated');
      // Forjar a parte esquerda da cadeia não abre um balde novo para o cliente A.
      for (const chain of [`${FORGED}, ${CLIENT_A}`, `10.9.8.7, ${FORGED}, ${CLIENT_A}`]) {
        expectProblem(await attempt(new TestBrowser(t, chain)), 429, 'auth.rate_limited');
      }
      expectProblem(await attempt(other), 401, 'auth.unauthenticated');
    },
  );

  it('sem proxy confiável (false): X-Forwarded-For forjado NÃO separa baldes (vale o IP do socket)', async () => {
    t = await createTestApp({ env: { TRUST_PROXY: false } });
    await exhaust(new TestBrowser(t, CLIENT_A));
    for (const forged of [CLIENT_B, FORGED, `${FORGED}, ${CLIENT_B}`]) {
      expectProblem(await attempt(new TestBrowser(t, forged)), 429, 'auth.rate_limited');
    }
  });

  it('IPv6: o balde é o prefixo /64 (trocar os 64 bits finais não abre balde novo)', async () => {
    t = await createTestApp({ env: { TRUST_PROXY: trust('loopback') } });
    const LAN = '2001:db8:aa:bb';
    for (let i = 0; i < LIMIT; i += 1) {
      expectProblem(await attempt(new TestBrowser(t, `${LAN}::${(i + 1).toString(16)}`)), 401, 'auth.unauthenticated');
    }
    expectProblem(await attempt(new TestBrowser(t, `${LAN}:dead:beef:0:1`)), 429, 'auth.rate_limited');
    expectProblem(await attempt(new TestBrowser(t, `2001:0db8:00aa:00bb::ffff`)), 429, 'auth.rate_limited');
    // Outro /64, outro balde.
    expectProblem(await attempt(new TestBrowser(t, '2001:db8:aa:bc::1')), 401, 'auth.unauthenticated');
  });

  it('sub-rede que não inclui quem conectou: X-Forwarded-For também não separa baldes', async () => {
    t = await createTestApp({ env: { TRUST_PROXY: trust('10.0.0.0/8') } });
    await exhaust(new TestBrowser(t, CLIENT_A));
    expectProblem(await attempt(new TestBrowser(t, CLIENT_B)), 429, 'auth.rate_limited');
  });
});
