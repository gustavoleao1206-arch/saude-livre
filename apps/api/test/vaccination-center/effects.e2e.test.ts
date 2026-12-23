import {
  AccountingClosingOverviewSchema,
  addDays,
  localDateTimeOf,
  type VaccineApplication,
  VaccineApplicationSchema,
  VaccinationForecastSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { postStock } from '../../src/modules/stock/stock-ledger.js';
import { expectProblem, expectStatus, FakeClock, HOUR, type TestBrowser } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { divergencias, receberLote, venderDoses } from '../appointments/support.js';
import { type Central, montarCentral } from './support.js';

const DIA = 24 * HOUR;
const dia = (d: Date) => d.toISOString().slice(0, 10);

/**
 * O último dia de um mês que já passou, ao meio-dia UTC: a correção do dia seguinte cai no mês seguinte. O banco não aceita
 * aplicação depois da hora dele, por isso o relógio do teste fica no passado.
 */
const ultimoDiaDoMes = () => {
  const n = new Date(Date.now() - 3 * DIA);
  return new FakeClock(new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 0, 12)));
};

/**
 * Central de Vacinação (ADR-0068): o que a correção, o estorno e o registro atrasado causam nos outros módulos, dias depois
 * da aplicação. A receita, o custo, o acerto entre CNPJs, o frasco aberto e o retorno continuam fechando.
 */
describe('Central de Vacinação: efeitos da correção e do estorno em outro dia', () => {
  let owner: PrismaClient;
  let c: Central;
  let pessoa: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    c = await montarCentral(owner, { clock: ultimoDiaDoMes() });
    pessoa = await c.pessoa({ fullName: 'Efeito Fictício' });
  }, 60_000);
  afterEach(() => c.fechar());
  afterAll(() => owner.$disconnect());

  const vender = async (quantidade = 1, beneficiarioId = pessoa) =>
    (
      await venderDoses(c.admin, c.unidade, {
        vacinaId: c.sup.vacinaId,
        beneficiarioId,
        pagadorId: c.familia.maeId,
        quantidade,
        intent: 'immediate',
      })
    ).direitos;
  const receber = (
    lote: string,
    doses: number,
    over: { valor?: string; apresentacaoId?: string } = {},
    onde = c.unidade,
  ) =>
    receberLote(c.admin, c.sup, onde, {
      lote,
      validade: addDays(c.ag.hoje(), 900),
      doses,
      hoje: c.ag.hoje(),
      ...over,
    });
  const corrigir = async (nav: TestBrowser, a: VaccineApplication, over: Record<string, unknown>) => {
    const res = await nav.post(
      `/applications/${a.id}/rectification`,
      {
        lotId: a.lot.id,
        dose: a.dose,
        site: a.site,
        appliedAt: a.applied.at,
        reason: 'O registro conferido estava diferente',
        ...over,
      },
      chave(),
    );
    expectStatus(res, 201);
    return VaccineApplicationSchema.parse(res.body);
  };
  const estornar = async (id: string) =>
    expectStatus(
      await c.gerente.post(
        `/applications/${id}/reversal`,
        { reason: 'Registro sem aplicação', doseOutcome: 'returned' },
        chave(),
      ),
      200,
    );
  /** Um lote de apresentação multidose: frascos de 10 doses, válidos por 6 horas depois de abertos. */
  const multidose = async (lote: string, doses: number) => {
    const produto = await c.admin.post(
      '/vaccine-products',
      {
        vaccineId: c.sup.vacinaId,
        manufacturer: 'Fabricante A',
        tradeName: 'Produto Multidose',
        anvisaRegistration: '1234567890999',
        dosesPerVial: 10,
        vialsPerPack: 1,
        openVialHours: 6,
      },
      chave(),
    );
    expectStatus(produto, 201);
    return receber(lote, doses, { apresentacaoId: (produto.body as { id: string }).id });
  };
  /** Abertura, validade, doses usadas, situação e motivo do fechamento. */
  const todosOsFrascos = () =>
    c.db(async (tx) =>
      (await tx.stockOpenVial.findMany({ orderBy: [{ openedAt: 'asc' }, { id: 'asc' }] })).map((v) => [
        v.openedAt.toISOString(),
        v.expiresAt.toISOString(),
        v.dosesUsed,
        v.status,
        v.closeReason,
      ]),
    );
  const livres = async (nav: TestBrowser, direito: string, lote: string) =>
    (await c.opcoes(nav, direito)).lots.find((l) => l.lotId === lote)?.availableDoses ?? 0;
  /** Sem a hora informada, o banco grava a dele; aqui vale a do relógio do teste. */
  const aplicar = (nav: TestBrowser, direito: string, over: Record<string, unknown> = {}) =>
    c.aplicar(nav, direito, { appliedAt: c.t.clock.now().toISOString(), ...over });
  const passarUmDia = async () => {
    c.t.clock.advance(DIA);
    await c.entrarDeNovo();
  };
  const receita = async () =>
    (await c.db((tx) => tx.saleRevenueEntry.findMany({ orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }] }))).map((e) => [
      e.kind,
      e.applicationId,
      dia(e.recognizedOn),
      dia(e.originOn),
      e.amount.toFixed(2),
    ]);
  const semReceita = () => c.db((tx) => tx.$queryRaw<unknown[]>`SELECT sale_id::text FROM sale_revenue_divergences()`);
  /** Os movimentos da dose: o consumo do registro e, se houver, a volta. */
  const custos = (id: string) =>
    c.db(async (tx) => {
      const a = await tx.vaccineApplication.findUniqueOrThrow({ where: { id } });
      const de = async (movimento: string | null) =>
        movimento
          ? (await tx.stockMovement.findUniqueOrThrow({ where: { id: movimento } })).totalCost!.toFixed(4)
          : null;
      return { saiu: await de(a.stockMovementId), voltou: await de(a.reversalMovementId) };
    });
  const posicao = () =>
    c.db(async (tx) =>
      (await tx.stockCostPosition.findMany({ orderBy: [{ legalEntityId: 'asc' }, { productId: 'asc' }] })).map((p) => [
        p.doses,
        p.value.toFixed(4),
      ]),
    );
  const fatos = async (id: string) => {
    const a = await c.db((tx) => tx.vaccineApplication.findUniqueOrThrow({ where: { id } }));
    const linhas = await c.db(
      (tx) => tx.$queryRaw<{ source_id: string; occurred_on: Date }[]>`
        SELECT DISTINCT source_id::text, occurred_on FROM accounting_stock_facts
         WHERE source_id = ${a.stockMovementId}::uuid OR source_id = ${a.reversalMovementId}::uuid`,
    );
    const quando = (movimento: string | null) =>
      linhas.filter((l) => l.source_id === movimento).map((l) => dia(l.occurred_on));
    return { saiu: quando(a.stockMovementId), voltou: quando(a.reversalMovementId) };
  };

  it('corrigir no mês seguinte: a receita volta e entra de novo no dia da correção, e a dose seguinte é lançada', async () => {
    const [um, dois] = await vender(2);
    const a = await aplicar(c.aplicadora, um!);
    const d1 = c.ag.hoje();
    await passarUmDia();
    const d2 = c.ag.hoje();
    expect(d2.slice(0, 7)).not.toBe(d1.slice(0, 7));
    const b = await corrigir(c.gerente, a, { site: 'right_deltoid' });
    // A hora do dia da aplicação não muda; corrigida outra vez, continua no dia de cada correção.
    const segunda = await aplicar(c.aplicadora, dois!, { dose: 'D2' });
    const valor = (await receita())[0]![4]!;
    expect(await receita()).toEqual([
      ['dose_applied', a.id, d1, d1, valor],
      ['dose_applied', b.id, d2, d1, valor],
      ['dose_reversed', a.id, d2, d1, `-${valor}`],
      ['dose_applied', segunda.id, d2, d2, valor],
    ]);
    expect(await semReceita()).toEqual([]);
    // O custo segue o mesmo dia: sai no mês da aplicação, volta e sai de novo no da correção.
    expect(await fatos(a.id)).toEqual({ saiu: [d1], voltou: [d2] });
    expect(await fatos(b.id)).toEqual({ saiu: [d2], voltou: [] });
    // Estornada depois de corrigida, a venda fecha do mesmo jeito.
    await estornar(b.id);
    expect((await receita()).slice(-1)).toEqual([['dose_reversed', b.id, d2, d1, `-${valor}`]]);
    expect(await semReceita()).toEqual([]);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
  });

  it('o mês que já passou não muda: a dose sem custo corrigida depois avisa no mês da correção', async () => {
    const vacina = await c.admin.post(
      '/vaccine-products',
      {
        vaccineId: c.sup.vacinaId,
        manufacturer: 'Fabricante A',
        tradeName: 'Produto Sem Custo',
        anvisaRegistration: '1234567890777',
        dosesPerVial: 1,
        vialsPerPack: 1,
      },
      chave(),
    );
    expectStatus(vacina, 201);
    const productId = (vacina.body as { id: string }).id;
    const lote = await c.db(async (tx) => {
      const tenantId = c.net.tenantId;
      const { id: lotId } = await tx.stockLot.create({
        data: {
          tenantId,
          productId,
          lotNumber: 'SEMCUSTO1',
          expiresOn: new Date(`${addDays(c.ag.hoje(), 900)}T00:00:00Z`),
        },
        select: { id: true },
      });
      const pedido = await tx.stockRequest.create({
        data: { tenantId, kind: 'opening', unitId: c.unidade, reason: 'Teste', requestedBy: c.net.manager.id },
        select: { id: true },
      });
      await postStock(tx, {
        unitId: c.unidade,
        lotId,
        kind: 'opening',
        onHand: 3,
        unitCost: null,
        requestId: pedido.id,
        recordedBy: c.net.manager.id,
      });
      return lotId;
    });
    const [direito] = await vender();
    const a = await aplicar(c.aplicadora, direito!, { lotId: lote, lotReason: 'Lote separado para o teste' });
    const pendencia = async () => {
      const res = await c.admin.get('/accounting/closings');
      expectStatus(res, 200);
      const f = AccountingClosingOverviewSchema.parse(res.body);
      return { mes: f.month, doses: f.issues.find((i) => i.key === 'doses_without_cost')?.count ?? 0 };
    };
    const mes = c.ag.hoje().slice(0, 7);
    expectStatus(await c.admin.put('/accounting/settings', { startMonth: mes }), 200);
    expect(await pendencia()).toEqual({ mes, doses: 1 });
    await passarUmDia();
    const b = await corrigir(c.gerente, a, { site: 'right_deltoid' });
    expect(await custos(b.id)).toEqual({ saiu: '0.0000', voltou: null });
    await c.entrarAdmin();
    expect(await pendencia()).toEqual({ mes, doses: 0 });
  });

  it('corrigir no mesmo lote devolve e tira a dose pelo mesmo custo, mesmo com a média mudada no meio', async () => {
    const [um, dois] = await vender(2);
    const a = await aplicar(c.aplicadora, um!);
    const caro = await receber('CARO0001', 10, { valor: '500.00' });
    const antes = await posicao();
    const b = await corrigir(c.gerente, a, { site: 'right_deltoid' });
    expect(await custos(a.id)).toEqual({ saiu: '1.0000', voltou: '1.0000' });
    expect(await custos(b.id)).toEqual({ saiu: '1.0000', voltou: null });
    expect(await posicao()).toEqual(antes);
    // Noutro lote é outra dose: sai pela média do dia, como qualquer aplicação.
    const outro = await corrigir(c.gerente, b, { lotId: caro });
    expect(Number((await custos(outro.id)).saiu)).toBeGreaterThan(1);
    // E a aplicação comum continua pela média.
    expect(Number((await custos((await aplicar(c.aplicadora, dois!, { dose: 'D2' })).id)).saiu)).toBeGreaterThan(1);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
  });

  it('estornar uma nota depois da correção no mesmo lote devolve a posição ao que ela era sem a nota', async () => {
    const [um] = await vender(1);
    const a = await aplicar(c.aplicadora, um!);
    await receber('CARO0001', 10, { valor: '500.00' });
    const semANota = await posicao();
    const lote = await receber('ENGANO01', 10, { valor: '1000.00' });
    await corrigir(c.gerente, a, { site: 'right_deltoid' });
    const nota = await c.db((tx) =>
      tx.stockMovement.findFirstOrThrow({ where: { lotId: lote, kind: 'entry' }, select: { receiptId: true } }),
    );
    const pedido = await c.admin.post(
      `/stock/receipts/${nota.receiptId}/reversal`,
      { reason: 'Nota lançada em duplicidade' },
      chave(),
    );
    expectStatus(pedido, 201);
    expectStatus(
      await c.gerente.post(`/stock/requests/${(pedido.body as { id: string }).id}/approve`, { reason: null }),
      200,
    );
    expect(await posicao()).toEqual(semANota);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
  });

  it('o acerto entre CNPJs da dose corrigida repete a taxa e o custo combinados na aplicação', async () => {
    const { nav: daOutra } = await c.usuario('unit_manager', c.outra, true);
    const { nav: conferente } = await c.usuario('unit_manager', c.outra, true);
    const ajustar = async (version: number, feePerDose: string) =>
      expectStatus(
        await c.admin.patch('/finance/intercompany/settings', { version, crossEntityEnabled: true, feePerDose }),
        200,
      );
    await ajustar(0, '2.50');
    const lote = await receber('ACERTO01', 4, { valor: '40.00' }, c.outra);
    const outroLote = await receber('ACERTO02', 4, { valor: '80.00' }, c.outra);
    const [direito] = await vender();
    const a = await aplicar(daOutra, direito!, { unitId: c.outra, lotId: lote });
    await ajustar(1, '9.00');
    const b = await corrigir(conferente, a, { site: 'right_deltoid' });
    const linhas = async () =>
      (await c.db((tx) => tx.intercompanyEntry.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }))).map(
        (e) => [e.applicationId, e.unitCost.toFixed(2), e.feePerDose.toFixed(2), e.amount.toFixed(2)],
      );
    expect(await linhas()).toEqual([
      [a.id, '10.00', '2.50', '12.50'],
      [a.id, '10.00', '2.50', '-12.50'],
      [b.id, '10.00', '2.50', '12.50'],
    ]);
    // Em outro lote muda o custo, que é o do lote certo; a taxa continua a combinada.
    const d = await corrigir(conferente, b, { lotId: outroLote });
    expect((await linhas()).slice(-2)).toEqual([
      [b.id, '10.00', '2.50', '-12.50'],
      [d.id, '20.00', '2.50', '22.50'],
    ]);
  });

  it('frasco multidose: a dose registrada depois sai do frasco daquela hora, e não abre outro', async () => {
    const lote = await multidose('MULTI001', 30);
    const direitos = await vender(4);
    const abertura = c.t.clock.now();
    const naHora = (h: number) => new Date(abertura.getTime() + h * HOUR).toISOString();
    const frascos = async () => (await todosOsFrascos()).map((f) => f.slice(0, 3));
    const doLote = { lotId: lote, lotReason: 'Frasco separado para o teste' };
    await aplicar(c.gerente, direitos[0]!, doLote);
    expect(await frascos()).toEqual([[naHora(0), naHora(6), 1]]);

    // Oito horas depois o frasco venceu; a dose aplicada duas horas após a abertura saiu dele.
    c.t.clock.advance(8 * HOUR);
    await c.entrarDeNovo();
    const atrasada = { ...doLote, backdateReason: 'Sistema fora do ar na sala' };
    const segunda = await aplicar(c.gerente, direitos[1]!, { ...atrasada, dose: 'D2', appliedAt: naHora(2) });
    expect(await frascos()).toEqual([[naHora(0), naHora(6), 2]]);
    // Uma hora antes da abertura registrada, o frasco é o mesmo: os registros chegaram fora de ordem.
    await aplicar(c.gerente, direitos[2]!, { ...atrasada, dose: 'D3', appliedAt: naHora(1) });
    expect(await frascos()).toEqual([[naHora(0), naHora(6), 3]]);
    // Agora, sim: o frasco de antes venceu, e a dose abre outro.
    await aplicar(c.gerente, direitos[3]!, { ...doLote, dose: 'D4' });
    const depois = await frascos();
    expect(depois).toHaveLength(2);
    expect(depois[1]![2]).toBe(1);
    // Corrigida para o lote comum, a dose volta para o frasco vencido (o descarte conta certo); de volta, sai dele de novo.
    await c.entrarAdmin();
    const { nav: conferente } = await c.usuario('unit_manager', c.unidade, true);
    const comum = await corrigir(conferente, segunda, { lotId: c.sup.loteId });
    expect((await frascos()).map((f) => f[2])).toEqual([2, 1]);
    await corrigir(conferente, comum, { lotId: lote });
    expect((await frascos()).map((f) => f[2])).toEqual([3, 1]);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
  });

  it('frasco multidose: corrigir a hora de quem abriu o frasco corrige a validade dele', async () => {
    const lote = await multidose('MULTI002', 30);
    const direitos = await vender(3);
    // A venda foi uma hora antes: a hora certa da aplicação não pode ser anterior a ela.
    c.t.clock.advance(HOUR);
    await c.entrarDeNovo();
    const abertura = c.t.clock.now();
    const naHora = (h: number) => new Date(abertura.getTime() + h * HOUR).toISOString();
    const doLote = { lotId: lote, lotReason: 'Frasco separado para o teste' };
    const errada = await aplicar(c.aplicadora, direitos[0]!, doLote);
    c.t.clock.advance(3 * HOUR);
    await c.entrarDeNovo();
    const segunda = await aplicar(c.aplicadora, direitos[1]!, { ...doLote, dose: 'D2' });
    expect(await todosOsFrascos()).toEqual([[naHora(0), naHora(6), 2, 'open', null]]);

    // O frasco foi aberto meia hora antes do que constava: vence meia hora antes, com as mesmas doses usadas.
    const certa = await corrigir(c.gerente, errada, { appliedAt: naHora(-0.5) });
    expect(await todosOsFrascos()).toEqual([[naHora(-0.5), naHora(5.5), 2, 'open', null]]);
    // A hora de quem veio depois não muda a abertura, e corrigir o local também não.
    const outra = await corrigir(c.gerente, segunda, { appliedAt: naHora(2) });
    await corrigir(c.gerente, outra, { site: 'right_deltoid' });
    expect(await todosOsFrascos()).toEqual([[naHora(-0.5), naHora(5.5), 2, 'open', null]]);
    // Corrigida para depois da segunda dose, quem abriu o frasco foi a segunda.
    await corrigir(c.gerente, certa, { appliedAt: naHora(2.5) });
    expect(await todosOsFrascos()).toEqual([[naHora(2), naHora(8), 2, 'open', null]]);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
  });

  it('frasco multidose: o lote errado não deixa um frasco que ninguém abriu, e as doses dele continuam boas', async () => {
    const lote = await multidose('MULTI003', 10);
    const direitos = await vender(4);
    const abertura = c.t.clock.now();
    const naHora = (h: number) => new Date(abertura.getTime() + h * HOUR).toISOString();
    const doLote = { lotId: lote, lotReason: 'Frasco separado para o teste' };
    const errada = await aplicar(c.aplicadora, direitos[0]!, doLote);
    await corrigir(c.gerente, errada, { lotId: c.sup.loteId });
    expect(await todosOsFrascos()).toEqual([[naHora(0), naHora(6), 0, 'discarded', 'not_opened']]);
    // Um dia depois, as dez doses do lote continuam disponíveis: nenhum frasco venceu.
    c.t.clock.advance(DIA);
    await c.entrarDeNovo();
    expect(await livres(c.aplicadora, direitos[1]!, lote)).toBe(10);

    // Com outra dose no frasco, ele foi aberto por ela, e a validade conta dali.
    const engano = await aplicar(c.aplicadora, direitos[1]!, { ...doLote, dose: 'D2' });
    c.t.clock.advance(2 * HOUR);
    await c.entrarDeNovo();
    const outra = await aplicar(c.aplicadora, direitos[2]!, { ...doLote, dose: 'D3' });
    await corrigir(c.gerente, engano, { lotId: c.sup.loteId });
    const validade = new Date(Date.parse(outra.applied.at) + 6 * HOUR).toISOString();
    expect((await todosOsFrascos())[1]).toEqual([outra.applied.at, validade, 1, 'open', null]);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
  });

  it('frasco multidose: a última dose boa do lote pode ser registrada depois que o frasco venceu', async () => {
    const lote = await multidose('MULTI004', 10);
    const direitos = await vender(4);
    const abertura = c.t.clock.now();
    const naHora = (h: number) => new Date(abertura.getTime() + h * HOUR).toISOString();
    const doLote = { lotId: lote, lotReason: 'Frasco separado para o teste' };
    await aplicar(c.gerente, direitos[0]!, doLote);
    // Só este lote tem estoque: as doses livres do outro saem.
    const comum = await c.estoque(c.sup.loteId);
    await c.db((tx) =>
      postStock(tx, {
        unitId: c.unidade,
        lotId: c.sup.loteId,
        kind: 'loss',
        onHand: comum.blocked - comum.onHand,
        reason: 'broken',
        note: 'Esvazia o lote no teste',
        recordedBy: c.net.admin.id,
      }),
    );

    // Cinco minutos depois de vencer, a aplicadora registra a dose aplicada cinco minutos antes disso.
    c.t.clock.advance(6 * HOUR + HOUR / 12);
    await c.entrarDeNovo();
    const opcoes = await c.opcoes(c.aplicadora, direitos[1]!);
    expect(opcoes.lots).toEqual([]);
    expect(opcoes.lateLots).toMatchObject([
      { lotId: lote, availableDoses: 9, openVial: { remainingDoses: 9, expiresAt: naHora(6) } },
    ]);
    expect((await c.conferir(c.aplicadora, direitos[1]!)).blocks).toEqual([]);
    const antesDeVencer = new Date(abertura.getTime() + 6 * HOUR - HOUR / 12).toISOString();
    expectProblem(
      await c.tentar(c.aplicadora, direitos[1]!, { lotId: lote, dose: 'D2' }),
      422,
      'application.lot_unavailable',
    );
    expectProblem(
      await c.tentar(c.aplicadora, direitos[1]!, { lotId: lote, dose: 'D2', appliedAt: naHora(6.05) }),
      422,
      'application.lot_unavailable',
    );
    const registrada = await aplicar(c.aplicadora, direitos[1]!, { lotId: lote, dose: 'D2', appliedAt: antesDeVencer });
    expect(registrada.alerts).toEqual([]);
    expect(await todosOsFrascos()).toEqual([[naHora(0), naHora(6), 2, 'open', null]]);

    // No dia seguinte, só quem pode corrigir ainda registra.
    c.t.clock.advance(DIA);
    await c.entrarDeNovo();
    expect((await c.opcoes(c.aplicadora, direitos[2]!)).lateLots).toBeUndefined();
    expect((await c.conferir(c.aplicadora, direitos[2]!)).blocks).toContain('lot_expired_vial');
    expect((await c.conferir(c.gerente, direitos[2]!)).blocks).toEqual([]);
    const tardia = { lotId: lote, dose: 'D3', appliedAt: naHora(5), backdateReason: 'Sistema fora do ar na sala' };
    await aplicar(c.gerente, direitos[2]!, tardia);
    expect((await c.estoque(lote)).onHand).toBe(7);
    expect(await todosOsFrascos()).toEqual([[naHora(0), naHora(6), 3, 'open', null]]);

    // E a correção aceita o lote do frasco vencido quando ele valia na hora da aplicação.
    await c.entrarAdmin();
    const novo = await receber('COMUM002', 5);
    const engano = await aplicar(c.gerente, direitos[3]!, { ...tardia, lotId: novo, dose: 'D4', lotReason: undefined });
    const { nav: conferente } = await c.usuario('unit_manager', c.unidade, true);
    await corrigir(conferente, engano, { lotId: lote });
    expect(await todosOsFrascos()).toEqual([[naHora(0), naHora(6), 4, 'open', null]]);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
  });

  it('retorno: corrigir a dose do esquema cumpre a previsão certa e devolve a que tinha sido cumprida por engano', async () => {
    const prever = (dose: string) =>
      c.gerente
        .post(
          '/vaccination-center/forecasts',
          {
            unitId: c.unidade,
            personId: pessoa,
            vaccineId: c.sup.vacinaId,
            basis: 'manual',
            confirm: true,
            dueOn: addDays(c.ag.hoje(), 30),
            dose,
          },
          chave(),
        )
        .then((r) => expectStatus(r, 201));
    const situacoes = async () =>
      (await c.db((tx) => tx.doseForecast.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }))).map((f) => [
        f.dose,
        f.status,
        f.applicationId,
      ]);
    const [um] = await vender(1);
    await prever('D2');
    // Era a segunda dose, e saiu como primeira: a previsão da segunda ficaria em atraso para sempre.
    const a = await aplicar(c.aplicadora, um!, { dose: 'D1' });
    expect(await situacoes()).toEqual([['D2', 'confirmed', null]]);
    const b = await corrigir(c.gerente, a, { dose: 'D2' });
    expect(await situacoes()).toEqual([['D2', 'done', b.id]]);
    // Ao contrário: registrada como segunda por engano, o retorno da segunda volta para revisão, com a data combinada.
    const d = await corrigir(c.gerente, b, { dose: 'D1' });
    expect(await situacoes()).toEqual([
      ['D2', 'done', b.id],
      ['D2', 'review', null],
    ]);
    const eventos = await c.db((tx) =>
      tx.auditEvent.findMany({ where: { action: 'application.rectified' }, orderBy: { occurredAt: 'asc' } }),
    );
    expect(eventos.map((e) => e.changes)).toMatchObject([
      { closedForecasts: 1, reopenedForecasts: 0 },
      { closedForecasts: 0, reopenedForecasts: 1 },
    ]);
    // Estornar a primeira não mexe no retorno da segunda; com o descarte, a auditoria também conta o que voltou.
    await estornar(d.id);
    expect(await situacoes()).toHaveLength(2);
    const outra = await aplicar(c.aplicadora, um!, { dose: 'D2' });
    expect((await situacoes())[1]).toEqual(['D2', 'done', outra.id]);
    expectStatus(
      await c.gerente.post(
        `/applications/${outra.id}/reversal`,
        { reason: 'Registro sem aplicação', doseOutcome: 'discarded', lossReason: 'broken' },
        chave(),
      ),
      200,
    );
    expect((await situacoes()).at(-1)).toEqual(['D2', 'review', null]);
    const estornos = await c.db((tx) =>
      tx.auditEvent.findMany({ where: { action: 'application.reversed' }, orderBy: { occurredAt: 'asc' } }),
    );
    expect(estornos.map((e) => (e.changes as Record<string, unknown>).reopenedForecasts)).toEqual([undefined, 1]);
  });

  it('retorno: só a dose prevista cumpre a previsão, a correção não a reabre, e o estorno a devolve para revisão', async () => {
    const prever = async (over: Record<string, unknown>) => {
      const res = await c.gerente.post(
        '/vaccination-center/forecasts',
        {
          unitId: c.unidade,
          personId: pessoa,
          vaccineId: c.sup.vacinaId,
          basis: 'manual',
          confirm: true,
          dueOn: addDays(c.ag.hoje(), 30),
          ...over,
        },
        chave(),
      );
      expectStatus(res, 201);
      return VaccinationForecastSchema.parse(res.body);
    };
    const situacoes = async () =>
      (await c.db((tx) => tx.doseForecast.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }))).map((f) => [
        f.dose,
        f.entitlementId,
        f.status,
        f.applicationId,
      ]);
    // Combinada antes de comprar: a segunda dose. Aplicar a primeira não a encerra.
    await prever({ dose: 'D2', note: 'Combinado com a família.' });
    const [um, dois] = await vender(2);
    const a = await aplicar(c.aplicadora, um!);
    expect(await situacoes()).toEqual([['D2', null, 'confirmed', null]]);
    const b = await aplicar(c.aplicadora, dois!, { dose: 'D2' });
    expect(await situacoes()).toEqual([['D2', null, 'done', b.id]]);
    // Corrigir não mexe no retorno; estornar a dose corrigida devolve a previsão, com a data combinada.
    await passarUmDia();
    const corrigida = await corrigir(c.gerente, b, { site: 'right_deltoid' });
    expect(await situacoes()).toEqual([['D2', null, 'done', b.id]]);
    await estornar(corrigida.id);
    expect(await situacoes()).toEqual([
      ['D2', null, 'done', b.id],
      ['D2', null, 'review', null],
    ]);
    const lista = await c.retornos(c.gerente, { unitId: c.unidade, view: 'review' });
    expect(lista.items).toMatchObject([
      {
        patient: { personId: pessoa },
        forecast: { status: 'review', dueOn: addDays(localDateTimeOf(new Date(a.applied.at), c.ag.tz).date, 30) },
      },
    ]);
    const eventos = await c.db((tx) => tx.auditEvent.findMany({ where: { action: 'application.reversed' } }));
    expect(eventos.map((e) => (e.changes as Record<string, unknown>).reopenedForecasts)).toEqual([1]);
    // Estornar a primeira, que não cumpriu nenhuma, não cria outra.
    await estornar(a.id);
    expect(await situacoes()).toHaveLength(2);
  });

  it('retorno em disputa: aplicar e marcar a mesma dose juntas nunca dá erro interno nem deixa data para dose aplicada', async () => {
    const direitos = await vender(6);
    const marcar = (entitlementId: string, over: object = {}) =>
      c.gerente.post(
        '/vaccination-center/forecasts',
        {
          unitId: c.unidade,
          personId: pessoa,
          vaccineId: c.sup.vacinaId,
          basis: 'manual',
          confirm: true,
          entitlementId,
          dueOn: addDays(c.ag.hoje(), 30),
          ...over,
        },
        chave(),
      );
    for (const [i, d] of direitos.slice(0, 5).entries()) {
      const [aplicada, marcada] = await Promise.all([
        c.tentar(c.aplicadora, d, { appliedAt: c.t.clock.now().toISOString(), dose: `D${String(i + 1)}` }),
        marcar(d),
      ]);
      expectStatus(aplicada, 201);
      expect([201, 409], JSON.stringify(marcada.body)).toContain(marcada.status);
    }
    expect(await c.db((tx) => tx.doseForecast.count({ where: { endedAt: null } }))).toBe(0);

    // A data marcada por outra unidade só é trocada por quem aplica nela.
    const minha = await marcar(direitos[5]!);
    expectStatus(minha, 201);
    const { nav: daOutra } = await c.usuario('unit_manager', c.outra, true);
    const troca = await daOutra.post(
      '/vaccination-center/forecasts',
      {
        unitId: c.outra,
        personId: pessoa,
        vaccineId: c.sup.vacinaId,
        entitlementId: direitos[5],
        basis: 'manual',
        confirm: true,
        dueOn: addDays(c.ag.hoje(), 50),
        replacesId: (minha.body as { id: string }).id,
      },
      chave(),
    );
    expectProblem(troca, 403, 'forecast.other_unit');
    expect(await c.db((tx) => tx.doseForecast.count({ where: { endedAt: null } }))).toBe(1);
  });
});
