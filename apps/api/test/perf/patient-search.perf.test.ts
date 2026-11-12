import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

/**
 * Medição da busca com 100 mil pessoas sintéticas (M02 3.3 e risco "busca lenta com a base migrada").
 * Fora da suíte padrão (lenta): `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf`.
 * Grava no sl_test, que os outros testes limpam.
 */
const enabled = process.env.SL_PERF === '1';
const TOTAL = 100_000;

describe.skipIf(!enabled)('desempenho da busca de pacientes (100 mil pessoas, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    const unit = unitId(net, 'MCZ-01');
    // Nomes combinados de listas comuns (como uma base real: muitos "Maria", "Silva", "Santos").
    await inTenant(owner, net.tenantId, async (tx) => {
      await tx.tenant.update({ where: { id: net.tenantId }, data: { patientSearchesPerHour: 5000 } });
      await tx.$executeRaw`
        WITH first AS (SELECT array['maria','jose','ana','joao','francisca','antonio','adriana','carlos','juliana',
                         'paulo','marcia','pedro','aline','lucas','sandra','gabriel','camila','rafael','patricia',
                         'luiz','fernanda','marcos','jessica','bruno','leticia','diego','larissa','vitor','beatriz',
                         'thiago'] AS a),
             middle AS (SELECT array['da silva','dos santos','de oliveira','de souza','pereira','lima','ferreira',
                         'alves','rodrigues','gomes','ribeiro','martins','carvalho','almeida','lopes','soares',
                         'fernandes','vieira','barbosa','rocha','dias','nascimento','andrade','moreira','nunes',
                         'marques','machado','mendes','freitas','cardoso'] AS a),
             last AS (SELECT array['cavalcanti','albuquerque','lins','barreto','feitosa','gusmao','holanda','dantas',
                         'moura','farias','tavares','brandao','queiroz','pinheiro','bezerra','sampaio','araujo',
                         'coelho','torres','leite'] AS a),
             gen AS (
               SELECT g,
                      (SELECT a[1 + (g % 30)] FROM first) || ' ' || (SELECT a[1 + ((g / 30) % 30)] FROM middle) || ' ' ||
                      (SELECT a[1 + ((g / 900) % 20)] FROM last) AS key
               FROM generate_series(1, ${TOTAL}) AS g)
        INSERT INTO patients (tenant_id, id, full_name, name_key, search_name, birth_date, phone_1,
                              registered_unit_id, created_at, updated_at)
        SELECT ${net.tenantId}::uuid, uuidv7(), initcap(key) || ' ' || g, key || ' ' || g, key || ' ' || g,
               DATE '1940-01-01' + (g % 30000), '+55829' || lpad((g % 100000000)::text, 8, '0'),
               ${unit}::uuid, now(), now()
        FROM gen`;
      await tx.$executeRaw`ANALYZE patients`;
    });
    admin = await signInAdmin(t, net);
  }, 300_000);

  afterAll(async () => {
    await t?.close();
    await owner?.$disconnect();
  });

  it('nome comum, nome raro, nome + nascimento e telefone: p95 da API abaixo de 300 ms', async () => {
    const casos = [
      { nome: 'nome muito comum (truncado em 50)', corpo: { query: 'Maria Silva' } },
      { nome: 'nome + sobrenome raro', corpo: { query: 'juliana tavares queiroz' } },
      { nome: 'nome + data de nascimento', corpo: { query: 'Maria', birthDate: '1960-05-01' } },
      { nome: 'telefone', corpo: { query: '82 90000-4321' } },
    ];
    const relatorio: string[] = [];
    for (const caso of casos) {
      const tempos: number[] = [];
      for (let i = 0; i < 15; i += 1) {
        const inicio = performance.now();
        const res = await admin.post('/patients/search', caso.corpo);
        tempos.push(performance.now() - inicio);
        expectStatus(res, 200);
      }
      tempos.sort((a, b) => a - b);
      const p50 = tempos[Math.floor(tempos.length * 0.5)]!;
      const p95 = tempos[Math.floor(tempos.length * 0.95)]!;
      relatorio.push(`${caso.nome}: p50 ${p50.toFixed(0)} ms · p95 ${p95.toFixed(0)} ms`);
      expect(p95, caso.nome).toBeLessThan(300);
    }
    const plano = await inTenant(
      owner,
      net.tenantId,
      (tx) =>
        tx.$queryRaw<{ 'QUERY PLAN': string }[]>`
        EXPLAIN (FORMAT TEXT) SELECT p.id FROM patients p
        WHERE p.search_name LIKE '%juliana%' AND p.search_name LIKE '%tavares%' AND p.status = 'active'
        ORDER BY similarity(p.search_name, 'juliana tavares') DESC LIMIT 51`,
    );
    relatorio.push('plano:', ...plano.map((linha) => `  ${linha['QUERY PLAN']}`));
    process.stderr.write(`\n[desempenho da busca — ${TOTAL} pessoas]\n${relatorio.join('\n')}\n`);
  }, 300_000);
});
