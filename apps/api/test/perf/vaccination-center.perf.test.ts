import type { VaccinationQueueRequest } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createOwnerClient } from '../support/db.js';
import { relogioDaAgenda, venderDoses } from '../appointments/support.js';
import { abrirAgenda, type Central, montarCentral } from '../vaccination-center/support.js';

/**
 * ADR-0068: o tempo da Central numa unidade com 20 mil pacientes, 5 mil doses em aberto (um terço com horário marcado) e
 * o resto já aplicado. A massa é clonada por SQL, como dono, a partir de uma venda e de um agendamento feitos pela API.
 *
 * Metas (p95): os indicadores, cada filtro da fila, a busca e os aprazamentos em até 500 ms.
 * Fora da suíte padrão (lenta): `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf/vaccination-center.perf.test.ts`.
 */
const enabled = process.env.SL_PERF === '1';
const PACIENTES = 20_000;
const EM_ABERTO = 5_000;
const COM_HORARIO = Math.floor(EM_ABERTO / 3);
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
    await c.db(async (tx) => {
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
        // De 15 dias atrás até 15 dias à frente, no mesmo horário do modelo.
        starts_at: "b.starts_at + ((s.n % 31 - 16) || ' days')::interval",
      });
      await clonar(tx, 'appointment_items', item.id, {
        id: 's.dose',
        appointment_id: 's.agenda',
        entitlement_id: 's.direito',
      });
    });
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
});
