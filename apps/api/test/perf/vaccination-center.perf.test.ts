import {
  addDays,
  type VaccinationQueueRequest,
  VaccinationRoomPageSchema,
  type VaccinationRoomRequest,
} from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction, type TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createOwnerClient } from '../support/db.js';
import { relogioDaAgenda, venderDoses } from '../appointments/support.js';
import { abrirAgenda, type Central, montarCentral } from '../vaccination-center/support.js';

/**
 * ADR-0068: o tempo da Central numa unidade com 20 mil pacientes, 5 mil doses em aberto (um terço com horário marcado) e
 * o resto já aplicado. A massa é clonada por SQL, como dono, a partir de uma venda e de um agendamento feitos pela API.
 *
 * ADR-0074: e o tempo da sala, que se atualiza sozinha a cada 20 segundos, num dia com 300 pessoas marcadas na unidade.
 *
 * Metas (p95): os indicadores, cada filtro da fila, a busca, os aprazamentos, a sala e a Visão geral em até 500 ms.
 * Fora da suíte padrão (lenta): `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf/vaccination-center.perf.test.ts`.
 */
const enabled = process.env.SL_PERF === '1';
const PACIENTES = 20_000;
const EM_ABERTO = 5_000;
const COM_HORARIO = Math.floor(EM_ABERTO / 3);
/** Um dia muito cheio: um terço já chegou, um terço está em atendimento e um terço ainda vem. */
const HOJE = 300;
const RODADAS = 10;
const META_MS = 500;

async function clonar(tx: TenantTransactionClient, tabela: string, baseId: string, trocas: Record<string, string>) {
  const rows = await tx.$queryRaw<{ column_name: string }[]>`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ${tabela} ORDER BY ordinal_position`;
  const cols = rows.map((row) => row.column_name);
  const select = cols.map((c) => trocas[c] ?? `b."${c}"`).join(', ');
  return tx.$executeRawUnsafe(
    `INSERT INTO ${tabela} (${cols.map((c) => `"${c}"`).join(', ')})
     SELECT ${select} FROM ${tabela} b CROSS JOIN semente s WHERE b.id = $1::uuid`,
    baseId,
  );
}
const p95 = (amostras: number[]) => {
  const ordenadas = [...amostras].sort((a, b) => a - b);
  return ordenadas[Math.min(ordenadas.length - 1, Math.ceil(ordenadas.length * 0.95) - 1)]!;
};

describe.skipIf(!enabled)('desempenho da Central de Vacinação (5 mil doses em aberto)', () => {
  let owner: PrismaClient;
  let c: Central;
  const resultados: string[] = [];

  beforeAll(async () => {
    owner = createOwnerClient();
    c = await montarCentral(owner, { clock: relogioDaAgenda() });
    await abrirAgenda(c);
    const pessoa = await c.pessoa({ fullName: 'Pessoa Modelo Fictícia' });
    const { direitos } = await venderDoses(c.admin, c.unidade, {
      vacinaId: c.sup.vacinaId,
      beneficiarioId: pessoa,
      pagadorId: pessoa,
      quantidade: 1,
      intent: 'scheduled',
    });
    const agendamento = await c.agendar(pessoa, direitos, c.ag.horario(1, '10:00'));
    // São 20 mil pessoas de uma vez: o limite de 15 s é das operações do sistema, não da semente.
    const semear = async (tx: TenantTransactionClient) => {
      const direito = await tx.doseEntitlement.findUniqueOrThrow({ where: { id: direitos[0]! } });
      const item = await tx.appointmentItem.findFirstOrThrow({ where: { appointmentId: agendamento.id } });
      await tx.$executeRaw`
        CREATE TEMP TABLE semente ON COMMIT DROP AS
        SELECT n, uuidv7() AS pessoa, uuidv7() AS venda, uuidv7() AS item, uuidv7() AS direito, uuidv7() AS agenda,
               uuidv7() AS dose, 'fulana ficticia ' || lpad(n::text, 5, '0') AS nome
          FROM generate_series(1, ${PACIENTES}::int) n`;
      await clonar(tx, 'patients', pessoa, {
        id: 's.pessoa',
        full_name: 'initcap(s.nome)',
        name_key: 's.nome',
        search_name: 's.nome',
        cpf_ciphertext: 'NULL',
        cpf_index: 'NULL',
        cns_ciphertext: 'NULL',
        cns_index: 'NULL',
      });
      await clonar(tx, 'sales', direito.saleId, {
        id: 's.venda',
        number: '100000 + s.n',
        payer_person_id: 's.pessoa',
        created_at: "b.created_at - (s.n || ' minutes')::interval",
      });
      await clonar(tx, 'sale_items', direito.saleItemId, {
        id: 's.item',
        sale_id: 's.venda',
        beneficiary_person_id: 's.pessoa',
      });
      await clonar(tx, 'dose_entitlements', direito.id, {
        id: 's.direito',
        sale_id: 's.venda',
        sale_item_id: 's.item',
        beneficiary_person_id: 's.pessoa',
        status: `CASE WHEN s.n <= ${COM_HORARIO} THEN 'scheduled' WHEN s.n <= ${EM_ABERTO} THEN 'pending' ELSE 'applied' END`,
      });
      await tx.$executeRaw`DELETE FROM semente WHERE n > ${COM_HORARIO}::int`;
      await clonar(tx, 'appointments', agendamento.id, {
        id: 's.agenda',
        patient_id: 's.pessoa',
        // Os primeiros, hoje (o modelo é de amanhã); os outros, de 15 dias atrás até 15 à frente, no mesmo horário.
        starts_at: `b.starts_at + (CASE WHEN s.n <= ${HOJE} THEN -1 ELSE s.n % 31 - 16 END || ' days')::interval`,
        status: `CASE WHEN s.n > ${HOJE} THEN b.status WHEN s.n % 3 = 0 THEN 'arrived' WHEN s.n % 3 = 1 THEN 'in_service' ELSE b.status END`,
        arrived_at: `CASE WHEN s.n <= ${HOJE} AND s.n % 3 < 2 THEN b.created_at - (s.n || ' seconds')::interval END`,
        arrived_by: `CASE WHEN s.n <= ${HOJE} AND s.n % 3 < 2 THEN b.created_by END`,
        service_started_at: `CASE WHEN s.n <= ${HOJE} AND s.n % 3 = 1 THEN b.created_at END`,
        service_started_by: `CASE WHEN s.n <= ${HOJE} AND s.n % 3 = 1 THEN b.created_by END`,
      });
      await clonar(tx, 'appointment_items', item.id, {
        id: 's.dose',
        appointment_id: 's.agenda',
        entitlement_id: 's.direito',
      });
    };
    await runInTenantTransaction(owner, { tenantId: c.net.tenantId }, semear, { timeout: 180_000 });
    await owner.$executeRaw`ANALYZE`;
  }, 300_000);
  afterAll(async () => {
    process.stderr.write(`\n[desempenho da Central]\n${resultados.join('\n')}\n`);
    await c?.fechar();
    await owner.$disconnect();
  });

  const medir = async (nome: string, chamar: () => Promise<unknown>) => {
    const amostras: number[] = [];
    for (let i = 0; i < RODADAS; i += 1) {
      const inicio = performance.now();
      await chamar();
      amostras.push(performance.now() - inicio);
    }
    resultados.push(`${nome}: p95 ${p95(amostras).toFixed(0)} ms (meta ${String(META_MS)} ms)`);
    expect.soft(p95(amostras), nome).toBeLessThan(META_MS);
  };

  it('mede os indicadores, a fila, a busca e os aprazamentos', async () => {
    const fila = (filtros: Omit<VaccinationQueueRequest, 'unitId'>) => () =>
      c.fila(c.gerente, { unitId: c.unidade, ...filtros });
    const tudo = await c.fila(c.gerente, { unitId: c.unidade, period: 'all' });
    expect(tudo.counts!.status.open).toBeGreaterThanOrEqual(EM_ABERTO);

    await medir('indicadores da unidade', () => c.resumo(c.gerente));
    await medir('indicadores da rede', () => c.resumo(c.admin, null));
    await medir('fila de hoje', fila({}));
    await medir('fila, todas as datas', fila({ period: 'all' }));
    await medir('fila da rede, todas as datas', () => c.fila(c.admin, { unitId: null, period: 'all' }));
    await medir('fila, segunda página', fila({ period: 'all', cursor: tudo.nextCursor! }));
    await medir('fila, agendadas', fila({ period: 'all', status: 'scheduled' }));
    await medir('fila, pagas sem aplicação', fila({ period: 'all', payment: 'paid' }));
    await medir('busca por um nome', fila({ period: 'all', search: 'ficticia 04321' }));
    await medir('busca que acha todo mundo', fila({ period: 'all', search: 'fulana' }));
    await medir('aprazamentos', () => c.retornos(c.gerente));
  }, 120_000);

  it('mede a sala por atendimento e a Visão geral (ADR-0074)', async () => {
    const pedir = async (rota: string, corpo: object) => {
      const res = await c.gerente.post(`/vaccination-center/${rota}`, { unitId: c.unidade, ...corpo });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body as unknown;
    };
    const sala = (filtros: Partial<VaccinationRoomRequest>) => pedir('room/query', filtros);
    const fila = VaccinationRoomPageSchema.parse(await sala({}));
    expect(fila.counts!.waiting).toBeGreaterThanOrEqual(HOJE / 3);
    expect(fila.counts!.expected).toBeGreaterThanOrEqual(HOJE / 3);

    await medir('sala, na fila', () => sala({}));
    await medir('sala, segunda página', () => sala({ cursor: fila.nextCursor! }));
    await medir('sala, em atendimento', () => sala({ stage: 'in_service' }));
    await medir('sala, a chegar', () => sala({ stage: 'expected' }));
    await medir('sala, compras fora da fila', () => sala({ stage: 'purchase' }));
    await medir('sala, busca por um nome', () => sala({ search: 'ficticia 00003' }));
    await medir('sala, busca que acha todo mundo', () => sala({ search: 'fulana' }));
    await medir('abrir um atendimento', async () => {
      expect((await c.gerente.get(`/vaccination-center/attendances/${fila.items[0]!.appointmentId!}`)).status).toBe(
        200,
      );
    });
    await medir('Visão geral, um mês', () => pedir('overview', { from: addDays(c.ag.hoje(), -30), to: c.ag.hoje() }));
  }, 120_000);
});
