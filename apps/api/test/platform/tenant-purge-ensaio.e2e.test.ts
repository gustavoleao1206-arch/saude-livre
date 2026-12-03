import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { Prisma, type PrismaClient } from '../../src/generated/prisma/client.js';
import { closeTenant, startClosing } from '../../src/scripts/platform/tenant-close.js';
import { takeFingerprint } from '../../src/scripts/platform/tenant-export/fingerprint.js';
import { checkTenantPurge, purgeTenant } from '../../src/scripts/platform/tenant-purge.js';
import { createAppClient, createOwnerClient, resetTenantData } from '../support/db.js';
import { createTenantFixture, FAKE_PASSWORD_HASH, type TenantFixture } from '../support/fixtures.js';

/**
 * Ensaio da eliminação (ADR-0034) numa rede SINTÉTICA grande, nunca com dado real. Mede o retrato com a impressão, o
 * lacre e a eliminação, e confere que a outra rede, do mesmo tamanho, fica intacta.
 *
 * O volume mira o caminho caro da eliminação sem DDL: as chaves estrangeiras SEM índice que apontam para as tabelas
 * grandes (das pessoas e dos usuários). A conferência de cada uma, ao apagar a pessoa, procura a linha que aponta na
 * tabela de baixo; sem o VACUUM depois de cada etapa, ela leria todas as linhas mortas da rede lá, para cada pessoa
 * apagada (o tempo cresceria com o quadrado do volume). Por pessoa: um consentimento dado por outra pessoa
 * (`given_by_guardian_id`), um contato do CRM, um "visto recentemente", duas doses de outro local e cinco linhas de
 * auditoria, com 200 usuários a mais na rede.
 *
 * O padrão (5 mil pessoas por rede) cabe na suíte; `SL_ENSAIO_PESSOAS=100000` mede a escala de uma rede grande (fora da
 * suíte: alguns minutos), e `SL_ENSAIO_SEM_VACUUM=1` tira o VACUUM das etapas. O resultado do ensaio fica no relatório
 * `.ai/reports/ADR-0034-correcoes-4.md`.
 */
const PESSOAS = Number(process.env.SL_ENSAIO_PESSOAS ?? '5000');
/** `SL_ENSAIO_SEM_VACUUM=1`: a mesma eliminação sem o VACUUM das etapas, para medir o que ele evita. */
const SEM_VACUUM = process.env.SL_ENSAIO_SEM_VACUUM === '1';
const USUARIOS = 200;
const OPERATOR = 'Operador Fictício da Plataforma';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Teto generoso para a suíte (a medida que vale é a impressa): linear, a eliminação do padrão leva segundos. */
const LIMITE_MS = Math.max(120_000, PESSOAS * 30);

describe(`ensaio da eliminação numa rede sintética de ${PESSOAS} pessoas (ADR-0034)`, () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let grande: TenantFixture;
  let vizinha: TenantFixture;
  let t0: number;
  const at = (offset: number) => new Date(t0 + offset);

  /** O volume do ensaio, gerado no banco (as guardas de contexto valem só para o sl_app). */
  const semear = (x: TenantFixture) =>
    runInTenantTransaction(
      owner,
      { tenantId: x.tenantId },
      async (tx) => {
        await tx.$executeRaw`
          INSERT INTO users (tenant_id, email, name, password_hash, must_change_password)
          SELECT ${x.tenantId}::uuid, 'ensaio-' || g || '@' || ${x.label} || '.test', 'Pessoa da Equipe ' || g,
                 ${FAKE_PASSWORD_HASH}, false
            FROM generate_series(1, ${USUARIOS}) AS g`;
        await tx.$executeRaw`
          INSERT INTO patients (tenant_id, id, full_name, name_key, search_name, birth_date, registered_unit_id,
                                created_by, created_at, updated_at)
          SELECT ${x.tenantId}::uuid, uuidv7(), 'Pessoa Ficticia ' || g, 'pessoa ficticia ' || g,
                 'pessoa ficticia ' || g, DATE '1950-01-01' + (g % 25000), ${x.unitId}::uuid, ${x.userId}::uuid,
                 now(), now()
            FROM generate_series(1, ${PESSOAS}) AS g`;
        await tx.$executeRaw`
          CREATE TEMP TABLE ensaio_ids ON COMMIT DROP AS
          SELECT p.id AS patient_id, row_number() OVER (ORDER BY p.id) AS n,
                 lead(p.id) OVER (ORDER BY p.id) AS next_id
            FROM patients p WHERE p.tenant_id = ${x.tenantId}::uuid AND p.full_name LIKE 'Pessoa Ficticia %'`;
        await tx.$executeRaw`
          CREATE TEMP TABLE ensaio_users ON COMMIT DROP AS
          SELECT u.id AS user_id, row_number() OVER (ORDER BY u.id) - 1 AS k
            FROM users u WHERE u.tenant_id = ${x.tenantId}::uuid AND u.email::text LIKE 'ensaio-%'`;
        await tx.$executeRaw`
          INSERT INTO consent_events (tenant_id, patient_id, purpose, channels, given_by, given_by_guardian_id, method,
                                      recorded_by, unit_id)
          SELECT ${x.tenantId}::uuid, i.patient_id, 'vaccination_reminders', '{}', 'guardian', i.next_id,
                 'verbal_in_person', u.user_id, ${x.unitId}::uuid
            FROM ensaio_ids i JOIN ensaio_users u ON u.k = i.n % ${USUARIOS}
           WHERE i.next_id IS NOT NULL`;
        await tx.$executeRaw`
          INSERT INTO crm_contacts (tenant_id, unit_id, patient_id, contacted_person_id, list, channel, outcome,
                                    card_groups, created_by)
          SELECT ${x.tenantId}::uuid, ${x.unitId}::uuid, i.patient_id, i.patient_id, 'offers', 'phone_call',
                 'no_answer', ARRAY['influenza'], u.user_id
            FROM ensaio_ids i JOIN ensaio_users u ON u.k = i.n % ${USUARIOS}`;
        await tx.$executeRaw`
          INSERT INTO patient_recent_views (tenant_id, user_id, patient_id, viewed_at)
          SELECT ${x.tenantId}::uuid, u.user_id, i.patient_id, now()
            FROM ensaio_ids i JOIN ensaio_users u ON u.k = i.n % ${USUARIOS}`;
        await tx.$executeRaw`
          INSERT INTO external_doses (tenant_id, patient_person_id, vaccine_name, card_group, dose, applied_on, place,
                                      source, recorded_unit_id, recorded_by)
          SELECT ${x.tenantId}::uuid, i.patient_id, d.name, d.grp, d.dose, DATE '2024-03-01', 'public_network',
                 'vaccination_card', ${x.unitId}::uuid, u.user_id
            FROM ensaio_ids i JOIN ensaio_users u ON u.k = i.n % ${USUARIOS}
           CROSS JOIN (VALUES ('Gripe', 'influenza', 'DA'), ('Hepatite B', 'hepatitis_b', 'D1')) AS d(name, grp, dose)`;
        await tx.$executeRaw`
          INSERT INTO audit_events (tenant_id, occurred_at, action, outcome, actor_user_id, entity_type, entity_id)
          SELECT ${x.tenantId}::uuid, now() - interval '1 day', 'patient.viewed', 'success', u.user_id, 'patient',
                 i.patient_id
            FROM ensaio_ids i JOIN ensaio_users u ON u.k = i.n % ${USUARIOS}
           CROSS JOIN generate_series(1, 5)`;
      },
      { timeout: 30 * MINUTE },
    );
  const linhas = (x: TenantFixture) =>
    runInTenantTransaction(owner, { tenantId: x.tenantId }, async (tx) => {
      const [row] = await tx.$queryRaw<{ n: bigint }[]>`
        SELECT (SELECT count(*) FROM patients WHERE tenant_id = ${x.tenantId}::uuid)
             + (SELECT count(*) FROM consent_events WHERE tenant_id = ${x.tenantId}::uuid)
             + (SELECT count(*) FROM crm_contacts WHERE tenant_id = ${x.tenantId}::uuid)
             + (SELECT count(*) FROM patient_recent_views WHERE tenant_id = ${x.tenantId}::uuid)
             + (SELECT count(*) FROM external_doses WHERE tenant_id = ${x.tenantId}::uuid)
             + (SELECT count(*) FROM audit_events WHERE tenant_id = ${x.tenantId}::uuid)
             + (SELECT count(*) FROM users WHERE tenant_id = ${x.tenantId}::uuid) AS n`;
      return Number(row!.n);
    });
  const medir = async <T>(nome: string, fn: () => Promise<T>): Promise<{ value: T; ms: number }> => {
    const started = performance.now();
    const value = await fn();
    const ms = Math.round(performance.now() - started);
    process.stderr.write(`[ensaio ADR-0034] ${nome}: ${ms} ms (${PESSOAS} pessoas por rede)\n`);
    return { value, ms };
  };

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    grande = await createTenantFixture(app, 'grande');
    vizinha = await createTenantFixture(app, 'vizinha');
    await medir('carga das duas redes', async () => {
      await semear(grande);
      await semear(vizinha);
    });
    await owner.$executeRawUnsafe('ANALYZE');
    t0 = Date.now();
  }, 60 * MINUTE);

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it(
    'o retrato, o lacre e a eliminação em tempo linear, sem tocar na outra rede',
    async () => {
      const [row] = await owner.$queryRaw<
        { slug: string }[]
      >`SELECT slug FROM tenants WHERE id = ${grande.tenantId}::uuid`;
      const slug = row!.slug;
      const vizinhaAntes = await linhas(vizinha);
      expect(vizinhaAntes).toBeGreaterThan(PESSOAS * 10);

      await startClosing(owner, { slug, operator: OPERATOR }, at(-HOUR));
      // A exportação final simulada: o retrato REPEATABLE READ com a impressão (o arquivo em si é do ADR-0027).
      const retrato = await medir('impressão digital do retrato', () =>
        runInTenantTransaction(
          owner,
          { tenantId: grande.tenantId },
          async (tx) => {
            const id = (
              await tx.$queryRaw<{ id: string }[]>`
              INSERT INTO tenant_exports (tenant_id, requested_by, requested_at, expires_at)
              VALUES (${grande.tenantId}::uuid, ${grande.userId}::uuid, ${at(-30 * MINUTE)}, ${at(30 * DAY)})
              RETURNING id`
            )[0]!.id;
            const fingerprint = await takeFingerprint(tx, grande.tenantId);
            await tx.$executeRaw`
            UPDATE tenant_exports SET status = 'delivered', ready_at = ${new Date(fingerprint.takenAt)},
              file_name = 'exportacao-ensaio.zip', file_size = 1024, file_sha256 = ${'a'.repeat(64)}, chunk_count = 1,
              table_count = 100, row_count = 1000, downloads = 1, last_download_at = ${at(MINUTE)},
              delivered_at = ${at(MINUTE)}, delivered_by = ${grande.userId}::uuid,
              fingerprint = ${JSON.stringify(fingerprint)}::jsonb
            WHERE id = ${id}::uuid`;
            return id;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60 * MINUTE },
        ),
      );
      const lacre = await medir('lacre (a impressão conferida contra o banco)', () =>
        closeTenant(owner, { slug, operator: OPERATOR }, at(2 * MINUTE)),
      );
      expect(lacre.value).toMatchObject({ kind: 'closed', exportId: retrato.value });

      // A conferência sem --confirm, com a impressão refeita (E1 e E5 da quinta revisão), e a fila de gatilhos do maior
      // ciclo de chaves estrangeiras (E8).
      const conferencia = await medir('conferência sem --confirm (com a impressão)', () =>
        checkTenantPurge(owner, { slug, operator: OPERATOR }, at(31 * DAY)),
      );
      expect(conferencia.value.blockers).toEqual([]);
      process.stderr.write(
        `[ensaio ADR-0034] eventos da fila de gatilhos do maior ciclo: ${conferencia.value.cycleTriggerEvents} ` +
          `(${PESSOAS} pessoas por rede)\n`,
      );

      const total = await linhas(grande);
      // O tempo de cada etapa (com o VACUUM dela): as mais lentas vão para a saída.
      const etapas: { tables: string; ms: number }[] = [];
      let last = performance.now();
      const afterStep = (_index: number, tables: readonly string[]) => {
        const now = performance.now();
        etapas.push({ tables: tables.join('+'), ms: Math.round(now - last) });
        last = now;
        return Promise.resolve();
      };
      const eliminacao = await medir(
        `eliminação (etapas, ${SEM_VACUUM ? 'SEM' : 'com'} VACUUM e varredura final)`,
        () =>
          purgeTenant(
            owner,
            { slug, operator: OPERATOR, confirm: slug },
            at(31 * DAY),
            SEM_VACUUM ? { vacuumMinRows: Number.POSITIVE_INFINITY, afterStep } : { afterStep },
          ),
      );
      const lentas = [...etapas].sort((x, y) => y.ms - x.ms).slice(0, 6);
      process.stderr.write(
        `[ensaio ADR-0034] etapas mais lentas: ${lentas.map((e) => `${e.tables} ${e.ms} ms`).join('; ')}\n`,
      );
      expect(eliminacao.value.rows).toBeGreaterThanOrEqual(total);
      expect(eliminacao.ms).toBeLessThan(LIMITE_MS);
      expect(await linhas(grande)).toBe(0);
      expect(await linhas(vizinha)).toBe(vizinhaAntes);
    },
    120 * MINUTE,
  );
});
