import { type PatientDirectoryPage } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

/**
 * (ADR-0073) A lista com a busca junto, com o volume da clínica (2.400 pessoas) e com 25 vezes mais (60 mil), todas
 * sintéticas; metade é criança com a mãe vinculada. Fora da suíte padrão:
 * `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf/patient-directory`. Grava no sl_test.
 */
const enabled = process.env.SL_PERF === '1';

describe.skipIf(!enabled).each([2_400, 60_000])('desempenho da lista com busca (%i pessoas, sl_test)', (total) => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    const unit = unitId(net, 'MCZ-01');
    await inTenant(owner, net.tenantId, async (tx) => {
      await tx.tenant.update({ where: { id: net.tenantId }, data: { patientSearchesPerHour: 5000 } });
      // Ímpares: a mãe; pares: a criança da mãe anterior, vinculada a ela.
      await tx.$executeRaw`
        WITH names AS (SELECT array['maria','jose','ana','joao','francisca','antonio','adriana','carlos','juliana','paulo'] AS f,
                              array['da silva','dos santos','de oliveira','de souza','pereira','lima','ferreira'] AS m,
                              array['cavalcanti','albuquerque','lins','barreto','feitosa','gusmao','holanda','dantas'] AS l),
             gen AS (SELECT g, f[1 + g % 10] || ' ' || m[1 + (g / 10) % 7] || ' ' || l[1 + (g / 70) % 8] || ' ' ||
                            chr(97 + g % 26) || chr(97 + (g / 26) % 26) AS key,
                            f[1 + (g - 1) % 10] || ' ' || m[1 + ((g - 1) / 10) % 7] || ' ' || l[1 + ((g - 1) / 70) % 8] AS mother
                     FROM names, generate_series(1, ${total}) AS g)
        INSERT INTO patients (tenant_id, id, full_name, name_key, search_name, birth_date, phone_1, mother_name, mother_key,
                              cpf_pending, registered_unit_id, created_at, updated_at)
        SELECT ${net.tenantId}::uuid, ('00000000-0000-7000-8000-' || lpad(g::text, 12, '0'))::uuid, initcap(key), key, key,
               CASE WHEN g % 2 = 0 THEN DATE '2015-01-01' + g % 3000 ELSE DATE '1970-01-01' + g % 9000 END,
               CASE WHEN g % 2 = 1 THEN '+558298' || lpad(g::text, 7, '0') END,
               CASE WHEN g % 2 = 0 THEN initcap(mother) END, CASE WHEN g % 2 = 0 THEN mother END,
               g % 2 = 0, ${unit}::uuid, now(), now()
        FROM gen`;
      await tx.$executeRaw`
        INSERT INTO patient_guardians (tenant_id, patient_id, guardian_id, relationship, is_legal, is_financial)
        SELECT ${net.tenantId}::uuid, ('00000000-0000-7000-8000-' || lpad(g::text, 12, '0'))::uuid,
               ('00000000-0000-7000-8000-' || lpad((g - 1)::text, 12, '0'))::uuid, 'mother', true, true
        FROM generate_series(2, ${total}, 2) AS g`;
      await tx.$executeRaw`ANALYZE patients`;
      await tx.$executeRaw`ANALYZE patient_guardians`;
    });
    admin = await signInAdmin(t, net);
  }, 300_000);

  afterAll(async () => {
    await t?.close();
    await owner?.$disconnect();
  });

  it('primeira e última página, filtros, nome comum e telefone do responsável: p95 da API abaixo de 400 ms', async () => {
    const casos: [string, object][] = [
      ['lista, 50 por página', {}],
      ['lista, 100 por página, última página', { pageSize: 100, page: Math.floor(total / 100) }],
      ['inicial A', { initial: 'A' }],
      ['nome muito comum', { query: 'maria silva', pageSize: 100 }],
      ['nome + sobrenome', { query: 'juliana lins' }],
      ['telefone da mãe', { query: '82 98000-0001' }],
    ];
    const relatorio: string[] = [];
    for (const [nome, corpo] of casos) {
      const tempos: number[] = [];
      let achados: PatientDirectoryPage | null = null;
      for (let i = 0; i < 12; i += 1) {
        const inicio = performance.now();
        const res = await admin.post('/patients/directory', corpo);
        tempos.push(performance.now() - inicio);
        expectStatus(res, 200);
        achados = res.body as PatientDirectoryPage;
      }
      tempos.sort((a, b) => a - b);
      const p95 = tempos[Math.floor(tempos.length * 0.95)]!;
      relatorio.push(
        `${nome}: ${achados!.total} no total · p50 ${tempos[Math.floor(tempos.length / 2)]!.toFixed(0)} ms · p95 ${p95.toFixed(0)} ms`,
      );
      expect(p95, nome).toBeLessThan(400);
    }
    process.stderr.write(`\n[lista com busca — ${total} pessoas]\n${relatorio.join('\n')}\n`);
  }, 300_000);
});
