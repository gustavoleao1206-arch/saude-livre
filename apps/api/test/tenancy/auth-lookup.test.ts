import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaService } from '../../src/core/prisma/prisma.service.js';
import {
  AuthLookupService,
  findAuthSessionByTokenHash,
  findAuthUsersByEmail,
  MAX_ACCOUNTS_PER_EMAIL,
} from '../../src/core/tenancy/auth-lookup.service.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, dbError, resetTenantData } from '../support/db.js';
import { createTenantFixture, FAKE_PASSWORD_HASH, type TenantFixture } from '../support/fixtures.js';

// M15b (ADR-0028): sem as colunas antigas de contagem (a revisão final do M01 já não as usava).
const USER_COLUMNS = ['id', 'password_hash', 'status', 'tenant_id'];
const SESSION_COLUMNS = [
  'active_unit_id',
  'auth_step',
  'expires_at',
  'id',
  'idle_expires_at',
  'revoked_at',
  'tenant_id',
  'user_id',
];

/** Funções SECURITY DEFINER do login (ADR-0008), chamadas como sl_app. */
describe('funções de login (SECURITY DEFINER)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;
  let b: TenantFixture;

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createTenantFixture(app, 'a');
    b = await createTenantFixture(app, 'b');
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  describe('auth_find_users_by_email', () => {
    it('devolve só os campos previstos, de uma única linha', async () => {
      const rows = await app.$queryRaw<Record<string, unknown>[]>`SELECT * FROM auth_find_users_by_email(${a.email})`;
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0]!).sort()).toEqual(USER_COLUMNS);
    });

    it('localiza o usuário sem diferenciar maiúsculas e informa o tenant dele', async () => {
      const found = await findAuthUsersByEmail(app, a.email.toUpperCase());
      expect(found).toEqual([
        {
          id: a.userId,
          tenantId: a.tenantId,
          passwordHash: FAKE_PASSWORD_HASH,
          status: 'active',
        },
      ]);
      const other = await findAuthUsersByEmail(app, b.email);
      expect(other).toEqual([expect.objectContaining({ id: b.userId, tenantId: b.tenantId })]);
    });

    it('não devolve nada para e-mail desconhecido, vazio ou com curingas', async () => {
      for (const email of ['ninguem@exemplo.test', '', '%', `%${a.email.slice(3)}`, `${a.email} `]) {
        expect(await findAuthUsersByEmail(app, email), email).toEqual([]);
      }
    });

    it('M15b: o mesmo e-mail em várias redes devolve uma linha por rede, até o teto de 5', async () => {
      const shared = `compartilhado.${randomBytes(4).toString('hex')}@exemplo.test`;
      const tenants = [a, b];
      for (let i = 0; i < 5; i++) {
        tenants.push(await createTenantFixture(app, `teto${i}`));
      }
      for (const t of tenants) {
        await runInTenantTransaction(app, { tenantId: t.tenantId }, (tx) =>
          tx.user.create({
            data: {
              tenantId: t.tenantId,
              email: shared,
              name: 'Pessoa Compartilhada',
              passwordHash: FAKE_PASSWORD_HASH,
              mustChangePassword: false,
            },
          }),
        );
      }
      const found = await findAuthUsersByEmail(app, shared.toUpperCase());
      expect(found).toHaveLength(MAX_ACCOUNTS_PER_EMAIL);
      expect(new Set(found.map((f) => f.tenantId)).size).toBe(MAX_ACCOUNTS_PER_EMAIL);
      const [raw] = await app.$queryRaw<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM auth_find_users_by_email(${shared})`;
      expect(raw?.n).toBe(MAX_ACCOUNTS_PER_EMAIL);
    });

    it('pelo serviço injetável (AuthLookupService) o resultado é o mesmo', async () => {
      const service = new AuthLookupService(app as unknown as PrismaService);
      expect(await service.findUsersByEmail(a.email)).toEqual([
        expect.objectContaining({ id: a.userId, tenantId: a.tenantId }),
      ]);
    });
  });

  describe('auth_find_session', () => {
    it('devolve só os campos previstos, da sessão daquele hash', async () => {
      const rows = await app.$queryRaw<
        Record<string, unknown>[]
      >`SELECT * FROM auth_find_session(${a.sessionTokenHash})`;
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0]!).sort()).toEqual(SESSION_COLUMNS);
    });

    it('localiza a sessão pelo hash do token', async () => {
      const found = await findAuthSessionByTokenHash(app, a.sessionTokenHash);
      expect(found).toMatchObject({
        id: a.sessionId,
        tenantId: a.tenantId,
        userId: a.userId,
        authStep: null,
        activeUnitId: a.unitId,
        revokedAt: null,
      });
      expect(found?.expiresAt).toBeInstanceOf(Date);
      expect(found!.idleExpiresAt.getTime()).toBeLessThanOrEqual(found!.expiresAt.getTime());
      expect((await findAuthSessionByTokenHash(app, b.sessionTokenHash))?.tenantId).toBe(b.tenantId);
    });

    it('não devolve nada para hash desconhecido ou de tamanho errado', async () => {
      expect(await findAuthSessionByTokenHash(app, randomBytes(32))).toBeNull();
      expect(await findAuthSessionByTokenHash(app, a.sessionTokenHash.subarray(0, 16))).toBeNull();
      const rows = await app.$queryRaw<unknown[]>`SELECT * FROM auth_find_session(${randomBytes(8)})`;
      expect(rows).toHaveLength(0);
    });
  });

  describe('definição e privilégios', () => {
    it.each([['auth_find_users_by_email(text)'], ['auth_find_session(bytea)']])(
      '%s: SECURITY DEFINER, dono sl_owner, search_path fixo, EXECUTE só para sl_app',
      async (signature) => {
        const [fn] = await owner.$queryRawUnsafe<
          {
            secdef: boolean;
            owner: string;
            config: string[] | null;
            app: boolean;
            readonly: boolean;
            public_grant: boolean;
          }[]
        >(
          `SELECT p.prosecdef AS secdef,
                  pg_get_userbyid(p.proowner) AS owner,
                  p.proconfig AS config,
                  has_function_privilege('sl_app', p.oid, 'EXECUTE') AS app,
                  has_function_privilege('sl_readonly', p.oid, 'EXECUTE') AS readonly,
                  COALESCE((SELECT bool_or(a.grantee = 0) FROM aclexplode(p.proacl) AS a), true) AS public_grant
             FROM pg_proc AS p
            WHERE p.oid = $1::regprocedure`,
          signature,
        );
        expect(fn).toEqual({
          secdef: true,
          owner: 'sl_owner',
          config: ['search_path=pg_catalog, public, pg_temp'],
          app: true,
          readonly: false,
          public_grant: false,
        });
      },
    );

    it('as funções não abrem as tabelas: sl_app continua sem ver users e sessions fora do contexto', async () => {
      const [users] = await app.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
      const [sessions] = await app.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM sessions`;
      expect(users?.n).toBe(0);
      expect(sessions?.n).toBe(0);
    });

    it('sl_app não cria função própria no schema public (não pode imitar uma SECURITY DEFINER)', async () => {
      const error = await dbError(
        app.$executeRawUnsafe(`CREATE FUNCTION public.intrusa() RETURNS int LANGUAGE sql AS 'SELECT 1'`),
      );
      expect(error).toMatch(/permission denied/);
    });
  });
});
