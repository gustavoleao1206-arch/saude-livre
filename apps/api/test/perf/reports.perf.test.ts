import { addDays, ApplicationOptionsSchema, localDateTimeOf } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction, type TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { semearAgenda } from '../support/appointments.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin, signInWith } from '../support/admin.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/**
 * M12, C-30c (`.ai/architecture/M12-relatorios.md`, seções 12 e 16.8): o tempo dos relatórios com o volume do cenário
 * de cálculo (10 unidades × 80 aplicações por dia ≈ 300 mil aplicações por ano), aqui nas 4 unidades da rede de teste:
 * 300 mil aplicações (cada uma com o direito de dose, a entrada e o consumo no razão) e 100 mil agendamentos, espalhados por 400
 * dias. A massa é clonada por SQL, como dono, a partir de uma aplicação e de um agendamento feitos pela API (as guardas
 * dos gatilhos valem só para o papel da aplicação).
 *
 * Metas (p95): uma unidade e 366 dias em até 1 s; a rede em até 3 s.
 * Fora da suíte padrão (lenta): `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf/reports.perf.test.ts`.
 * Grava no banco de teste, que os outros testes limpam.
 */
const enabled = process.env.SL_PERF === '1';
const APLICACOES = Number(process.env.SL_PERF_APPLICATIONS ?? 300_000);
const AGENDAMENTOS = Number(process.env.SL_PERF_APPOINTMENTS ?? 100_000);
const DIAS = 400;
const RODADAS = 5;
const META_UNIDADE_MS = 1_000;
const META_REDE_MS = 3_000;

/** As colunas da tabela (para clonar uma linha válida trocando só o necessário). */
async function colunas(tx: TenantTransactionClient, tabela: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ column_name: string }[]>`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ${tabela} ORDER BY ordinal_position`;
  return rows.map((row) => row.column_name);
}

/** `INSERT … SELECT` da linha `baseId` uma vez por linha de `semente`, com as colunas trocadas por expressões. */
async function clonar(
  tx: TenantTransactionClient,
  tabela: string,
  baseId: string,
  trocas: Readonly<Record<string, string>>,
): Promise<number> {
  const cols = await colunas(tx, tabela);
  const select = cols.map((c) => trocas[c] ?? `b.${c}`).join(', ');
  return tx.$executeRawUnsafe(
    `INSERT INTO ${tabela} (${cols.join(', ')}) SELECT ${select} FROM ${tabela} b CROSS JOIN semente s WHERE b.id = $1::uuid`,
    baseId,
  );
}

const p95 = (amostras: number[]): number => {
  const ordenadas = [...amostras].sort((a, b) => a - b);
  return ordenadas[Math.min(ordenadas.length - 1, Math.ceil(ordenadas.length * 0.95) - 1)]!;
};

describe.skipIf(!enabled)('desempenho dos relatórios (300 mil aplicações, banco de teste)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let mcz: string;
  let hoje: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;
  const resultados: { relatorio: string; escopo: string; p95: number }[] = [];

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    mcz = net.manager.unitIds[0]!;
    const unidade = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } }));
    hoje = localDateTimeOf(t.clock.now(), unidade.timezone).date;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    com = await semearComercial(admin, 'A', mcz, unidade.legalEntityId, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const na = { headers: { ...chave().headers, 'X-Unit-Id': mcz } };
    const opcoes = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${mcz}&entitlementId=${com.direitoId}`, na)).body,
    );
    const aplicada = await gerente.post(
      '/applications',
      {
        unitId: mcz,
        entitlementId: com.direitoId,
        lotId: sup.loteId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: opcoes.screening.version,
        screening: opcoes.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      chave(),
    );
    expectStatus(aplicada, 201);
    const aplicacaoId = (aplicada.body as { id: string }).id;
    const agenda = await semearAgenda(admin, mcz, sup.vacinaId, familia.filhoId, t.clock);

    const unidades = net.units.map((u) => u.id);
    const inicio = Date.now();
    await runInTenantTransaction(
      owner,
      { tenantId: net.tenantId },
      async (tx) => {
        const base = await tx.vaccineApplication.findUniqueOrThrow({ where: { id: aplicacaoId } });
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE semente ON COMMIT DROP AS
             SELECT g, uuidv7() AS ent_id, uuidv7() AS mov_id, uuidv7() AS app_id,
                    ($1::uuid[])[1 + g % array_length($1::uuid[], 1)] AS unit_id,
                    now() - (g % ${String(DIAS)}) * interval '1 day' - (g % 600) * interval '1 minute' AS at
               FROM generate_series(1, ${String(APLICACOES)}) AS g`,
          unidades,
        );
        await clonar(tx, 'dose_entitlements', base.entitlementId, {
          id: 's.ent_id',
          dose_index: '1000 + s.g',
          created_at: 's.at',
          application_unit_id: 's.unit_id',
        });
        await clonar(tx, 'stock_movements', base.stockMovementId, {
          id: 's.mov_id',
          unit_id: 's.unit_id',
          recorded_at: 's.at',
        });
        // Uma entrada de 1 dose antes de cada consumo: o saldo do lote em cada unidade nunca fica negativo, como no
        // razão de verdade (600 mil movimentos no total).
        const entrada = await tx.stockMovement.findFirstOrThrow({ where: { lotId: base.lotId, kind: 'entry' } });
        await clonar(tx, 'stock_movements', entrada.id, {
          id: 'uuidv7()',
          unit_id: 's.unit_id',
          on_hand_delta: '1',
          recorded_at: "s.at - interval '1 minute'",
        });
        // Estatísticas com o volume novo antes da próxima inserção: logo depois da limpeza do banco elas dizem "5 linhas", e
        // a checagem das chaves estrangeiras das 300 mil aplicações varreria a tabela inteira a cada linha.
        await tx.$executeRawUnsafe('ANALYZE dose_entitlements, stock_movements');
        await clonar(tx, 'vaccine_applications', aplicacaoId, {
          id: 's.app_id',
          unit_id: 's.unit_id',
          entitlement_id: 's.ent_id',
          stock_movement_id: 's.mov_id',
          applied_at: 's.at',
          created_at: 's.at',
        });
        await tx.$executeRawUnsafe('DROP TABLE semente');
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE semente ON COMMIT DROP AS
             SELECT g, uuidv7() AS id, ($1::uuid[])[1 + g % array_length($1::uuid[], 1)] AS unit_id,
                    now() - (g % ${String(DIAS)}) * interval '1 day' + (g % 600) * interval '1 minute' AS at
               FROM generate_series(1, ${String(AGENDAMENTOS)}) AS g`,
          unidades,
        );
        await clonar(tx, 'appointments', agenda.agendamentoId, {
          id: 's.id',
          unit_id: 's.unit_id',
          starts_at: 's.at',
          created_at: 's.at',
          updated_at: 's.at',
        });
        await tx.$executeRawUnsafe('ANALYZE vaccine_applications, stock_movements, dose_entitlements, appointments');
      },
      { timeout: 900_000, maxWait: 30_000 },
    );
    console.warn(
      `massa dos relatórios: ${String(APLICACOES)} aplicações e ${String(AGENDAMENTOS)} agendamentos em ${String(Math.round((Date.now() - inicio) / 1000))} s`,
    );
  }, 1_200_000);

  afterAll(async () => {
    console.warn(
      resultados.map((r) => `${r.escopo.padEnd(8)} ${String(r.p95).padStart(5)} ms  ${r.relatorio}`).join('\n'),
    );
    await t.close();
    await owner.$disconnect();
  });

  const medir = async (relatorio: string, escopo: 'unidade' | 'rede', caminho: string): Promise<number> => {
    const filtro = escopo === 'unidade' ? `unitIds=${mcz}&` : '';
    const url = `/reports/${relatorio}?${filtro}${caminho}`;
    expectStatus(await admin.get(url), 200); // aquece o cache
    const amostras: number[] = [];
    for (let i = 0; i < RODADAS; i += 1) {
      const comeco = performance.now();
      const res = await admin.get(url);
      amostras.push(performance.now() - comeco);
      expectStatus(res, 200);
    }
    const valor = Math.round(p95(amostras));
    resultados.push({
      relatorio: `${relatorio} ${caminho.replace(/from=[^&]*&to=[^&]*&?/, '')}`.trim(),
      escopo,
      p95: valor,
    });
    return valor;
  };

  const periodo = () => `from=${addDays(hoje, -365)}&to=${hoje}`;
  const CASOS: [string, () => string][] = [
    ['applied-doses', () => `${periodo()}&groupBy=vaccine`],
    ['applied-doses', () => `${periodo()}&groupBy=day`],
    ['applied-doses', () => `${periodo()}&groupBy=vaccinator`],
    ['applied-doses', () => `${periodo()}&groupBy=origin&compare=previous_year`],
    ['stock-movement', () => `${periodo()}&groupBy=vaccine`],
    ['stock-movement', () => `${periodo()}&groupBy=lot`],
    ['losses', () => `${periodo()}&groupBy=reason`],
    ['appointments', () => `${periodo()}&groupBy=month`],
    ['cash-sessions', () => periodo()],
    ['expiry', () => 'groupBy=lot'],
  ];

  it.each(CASOS)('uma unidade, 366 dias: %s em até 1 s (p95)', async (relatorio, caminho) => {
    expect(await medir(relatorio, 'unidade', caminho())).toBeLessThanOrEqual(META_UNIDADE_MS);
  });

  it.each(CASOS)('a rede, 366 dias: %s em até 3 s (p95)', async (relatorio, caminho) => {
    expect(await medir(relatorio, 'rede', caminho())).toBeLessThanOrEqual(META_REDE_MS);
  });

  it('o relatório traz o volume semeado (a medição não mediu uma consulta vazia)', async () => {
    const res = await admin.get(`/reports/applied-doses?${periodo()}`);
    expectStatus(res, 200);
    const total = (res.body as { totals: { applied: number } }).totals.applied;
    // 366 dos 400 dias da massa, mais a aplicação feita pela API.
    expect(total).toBeGreaterThan(APLICACOES * 0.85);
  });
});
