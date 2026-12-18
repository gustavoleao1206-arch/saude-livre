import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runInTenantTransaction, type TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, dbError, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';
import { fakeInvoiceKey, postStock, type StockPostArgs } from '../support/stock.js';

/**
 * ADR-0053: o custo médio ponderado móvel por apresentação e CNPJ, no BANCO. A `stock_post` grava o custo em cada
 * lançamento do físico; a posição é sempre a soma do que foi gravado. Cada teste usa uma apresentação nova.
 */
describe('Custo médio por CNPJ (ADR-0053, sl_test)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let f: TenantFixture;
  /** Outra unidade do mesmo CNPJ e uma unidade de outro CNPJ. */
  let filial: string;
  let outroCnpj: string;
  let outraEntidade: string;
  let produto: string;
  let nota = 100;
  let numero = 0;

  const run = <T>(fn: (tx: TenantTransactionClient) => Promise<T>) =>
    runInTenantTransaction(app, { tenantId: f.tenantId, userId: f.userId }, fn);
  const post = (a: Omit<StockPostArgs, 'recordedBy'>) => run((tx) => postStock(tx, { ...a, recordedBy: f.userId }));

  const novoProduto = async (): Promise<string> => {
    numero += 1;
    const row = await run((tx) =>
      tx.vaccineProduct.create({
        data: {
          tenantId: f.tenantId,
          vaccineId: f.vaccineId,
          manufacturer: 'Fabricante Custo',
          tradeName: `Custo ${String(numero)}`,
          anvisaRegistration: String(1_000_000_000_000 + numero),
          dosesPerVial: 1,
          vialsPerPack: 1,
          storageMinC: 2,
          storageMaxC: 8,
          createdBy: f.userId,
          updatedBy: f.userId,
        },
        select: { id: true },
      }),
    );
    return row.id;
  };
  const novoLote = async (productId = produto, expiresOn = '2099-06-30'): Promise<string> => {
    numero += 1;
    const row = await run((tx) =>
      tx.stockLot.create({
        data: {
          tenantId: f.tenantId,
          productId,
          lotNumber: `C${String(numero)}`,
          expiresOn: new Date(expiresOn),
          createdBy: f.userId,
        },
        select: { id: true },
      }),
    );
    return row.id;
  };
  /** O recebimento gravado como a API grava: nota, item com o valor e lote. Sem lançar no razão. */
  const gravarNota = (tx: TenantTransactionClient, unitId: string, lotId: string, doses: number, valor: string) =>
    (async () => {
      nota += 1;
      const lot = await tx.stockLot.findUniqueOrThrow({ where: { id: lotId }, select: { productId: true } });
      const receipt = await tx.stockReceipt.create({
        data: {
          tenantId: f.tenantId,
          unitId,
          supplierId: f.supplierId,
          invoiceKey: fakeInvoiceKey(nota),
          invoiceNumber: nota,
          invoiceSeries: 1,
          issuedOn: new Date('2026-11-10'),
          issuerCnpj: '11444777000161',
          recipientCnpj: '11222333000181',
          invoiceTotal: valor,
          arrivalTemperatureC: 5,
          arrivalOutOfRange: false,
          receivedBy: f.userId,
        },
        select: { id: true },
      });
      const item = await tx.stockReceiptItem.create({
        data: {
          tenantId: f.tenantId,
          receiptId: receipt.id,
          productId: lot.productId,
          commercialUnit: 'dose',
          quantity: doses,
          dosesPerUnit: 1,
          doses,
          isBonus: Number(valor) === 0,
          productValue: valor,
          acquisitionCost: valor,
          unitCostPerDose: (Number(valor) / doses).toFixed(4),
        },
        select: { id: true },
      });
      const itemLot = await tx.stockReceiptItemLot.create({
        data: { tenantId: f.tenantId, receiptItemId: item.id, lotId, doses },
        select: { id: true },
      });
      return { receiptId: receipt.id, receiptItemLotId: itemLot.id };
    })();
  const entrada = (unitId: string, lotId: string, doses: number, valor: string) =>
    run(async (tx) => {
      const refs = await gravarNota(tx, unitId, lotId, doses, valor);
      const id = await postStock(tx, { unitId, lotId, kind: 'entry', onHand: doses, ...refs, recordedBy: f.userId });
      return { id, ...refs };
    });
  const pedido = () =>
    run((tx) =>
      tx.stockRequest.create({
        data: { tenantId: f.tenantId, kind: 'opening', unitId: f.unitId, reason: 'Teste', requestedBy: f.userId },
        select: { id: true },
      }),
    );
  const saldoInicial = async (unitId: string, lotId: string, doses: number, unitCost: string | null) =>
    post({ unitId, lotId, kind: 'opening', onHand: doses, unitCost, requestId: (await pedido()).id });
  const aplicar = (unitId: string, lotId: string, doses = 1) =>
    post({ unitId, lotId, kind: 'consume', onHand: -doses });
  const perder = (unitId: string, lotId: string, doses = 1) =>
    post({ unitId, lotId, kind: 'loss', onHand: -doses, reason: 'broken' });

  const custo = async (id: string) => {
    const m = await run((tx) => tx.stockMovement.findUniqueOrThrow({ where: { id } }));
    return {
      unitario: m.unitCost?.toFixed(4) ?? null,
      total: m.totalCost?.toFixed(4) ?? null,
      semCusto: m.uncostedDoses,
    };
  };
  const posicao = async (legalEntityId = f.legalEntityId, productId = produto) => {
    const p = await run((tx) =>
      tx.stockCostPosition.findUnique({
        where: { tenantId_legalEntityId_productId: { tenantId: f.tenantId, legalEntityId, productId } },
      }),
    );
    return p ? { doses: p.doses, valor: p.value.toFixed(4) } : null;
  };
  const divergencias = () => run((tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_cost_divergences()`);

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    f = await createTenantFixture(app, 'a');
    await run(async (tx) => {
      const unidade = (code: string, legalEntityId: string) =>
        tx.unit.create({
          data: {
            tenantId: f.tenantId,
            legalEntityId,
            name: `Unidade ${code}`,
            code,
            city: 'Maceió',
            uf: 'AL',
            timezone: 'America/Maceio',
          },
          select: { id: true },
        });
      const entidade = await tx.legalEntity.create({
        data: { tenantId: f.tenantId, cnpj: '45723174000110', corporateName: 'Outra Empresa Ltda' },
        select: { id: true },
      });
      outraEntidade = entidade.id;
      filial = (await unidade('CUS-02', f.legalEntityId)).id;
      outroCnpj = (await unidade('CUS-03', entidade.id)).id;
    });
  });
  beforeEach(async () => {
    produto = await novoProduto();
  });
  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('a entrada com custo refaz a média, e a saída leva a média do momento e não muda mais', async () => {
    const [l1, l2] = [await novoLote(), await novoLote()];
    const e1 = await entrada(f.unitId, l1, 10, '100.00');
    expect(await custo(e1.id)).toEqual({ unitario: '10.0000', total: '100.0000', semCusto: 0 });
    const antes = await aplicar(f.unitId, l1);
    expect(await custo(antes)).toEqual({ unitario: '10.0000', total: '10.0000', semCusto: 0 });
    // 9 doses a 10 + 9 doses a 20 = média 15, para os dois lotes.
    await entrada(f.unitId, l2, 9, '180.00');
    expect(await posicao()).toEqual({ doses: 18, valor: '270.0000' });
    const perda = await perder(f.unitId, l1, 2);
    expect(await custo(perda)).toEqual({ unitario: '15.0000', total: '30.0000', semCusto: 0 });
    expect((await custo(antes)).total).toBe('10.0000');
    expect(await posicao()).toEqual({ doses: 16, valor: '240.0000' });
    expect(await divergencias()).toEqual([]);
  });

  it('a média é do CNPJ: vale para todas as unidades dele, e outro CNPJ tem a própria', async () => {
    const l = await novoLote();
    await entrada(f.unitId, l, 10, '100.00');
    await entrada(filial, l, 10, '300.00');
    await entrada(outroCnpj, l, 10, '500.00');
    expect(await custo(await aplicar(filial, l))).toMatchObject({ unitario: '20.0000' });
    expect(await custo(await aplicar(outroCnpj, l))).toMatchObject({ unitario: '50.0000' });
    expect(await posicao()).toEqual({ doses: 19, valor: '380.0000' });
    expect(await posicao(outraEntidade)).toEqual({ doses: 9, valor: '450.0000' });
  });

  it('as saídas de um valor que não divide exato somam o valor da nota, sem sobra de centavo', async () => {
    const l = await novoLote();
    await entrada(f.unitId, l, 7, '100.00');
    const totais: number[] = [];
    for (let i = 0; i < 7; i += 1) totais.push(Number((await custo(await aplicar(f.unitId, l))).total));
    expect(totais.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 6);
    expect(await posicao()).toEqual({ doses: 0, valor: '0.0000' });
    expect(await divergencias()).toEqual([]);
  });

  it('a bonificação é custo conhecido: zero, e puxa a média para baixo', async () => {
    const l = await novoLote();
    await entrada(f.unitId, l, 10, '100.00');
    await entrada(f.unitId, l, 10, '0.00');
    expect(await custo(await aplicar(f.unitId, l))).toEqual({ unitario: '5.0000', total: '5.0000', semCusto: 0 });
  });

  it('o estorno da aplicação devolve a dose pelo custo que ela levou, e não pela média do dia', async () => {
    const l = await novoLote();
    await entrada(f.unitId, l, 10, '100.00');
    const aplicada = await aplicar(f.unitId, l);
    await entrada(f.unitId, l, 10, '500.00');
    const volta = await post({
      unitId: f.unitId,
      lotId: l,
      kind: 'application_reversal',
      onHand: 1,
      reversesId: aplicada,
    });
    expect(await custo(volta)).toEqual({ unitario: '10.0000', total: '10.0000', semCusto: 0 });
    expect(await posicao()).toEqual({ doses: 20, valor: '600.0000' });
    expect(await divergencias()).toEqual([]);
  });

  describe('estorno do recebimento', () => {
    const estornar = async (e: { id: string; receiptId: string }, unitId: string, lotId: string, doses: number) =>
      post({
        unitId,
        lotId,
        kind: 'reversal',
        onHand: -doses,
        receiptId: e.receiptId,
        reversesId: e.id,
        requestId: (await pedido()).id,
      });

    it('daqui para a frente a média é a de quem nunca recebeu a nota; a saída já gravada não muda', async () => {
      const [l1, l2] = [await novoLote(), await novoLote()];
      await entrada(f.unitId, l1, 10, '100.00');
      const errada = await entrada(f.unitId, l2, 10, '900.00');
      const saida = await aplicar(f.unitId, l1, 2);
      expect(await custo(saida)).toMatchObject({ unitario: '50.0000', total: '100.0000' });
      const estorno = await estornar(errada, f.unitId, l2, 10);
      // Sobram 8 doses do lote 1, pelos 10,00 da nota dele. O estorno leva o resto: 900 − 80.
      expect(await posicao()).toEqual({ doses: 8, valor: '80.0000' });
      expect(await custo(estorno)).toMatchObject({ total: '820.0000', semCusto: 0 });
      expect(await custo(saida)).toMatchObject({ unitario: '50.0000', total: '100.0000' });
      expect(await custo(await aplicar(f.unitId, l1))).toMatchObject({ unitario: '10.0000' });
      expect(await divergencias()).toEqual([]);
    });

    it('a dose que voltou de uma aplicação posterior à nota entra na conta pela média refeita', async () => {
      const [l1, l2] = [await novoLote(), await novoLote()];
      await entrada(f.unitId, l1, 10, '100.00');
      const errada = await entrada(f.unitId, l2, 10, '900.00');
      const aplicada = await aplicar(f.unitId, l1);
      await post({ unitId: f.unitId, lotId: l1, kind: 'application_reversal', onHand: 1, reversesId: aplicada });
      await estornar(errada, f.unitId, l2, 10);
      expect(await posicao()).toEqual({ doses: 10, valor: '100.0000' });
      expect(await divergencias()).toEqual([]);
    });

    it('o estorno da única nota zera a posição', async () => {
      const l = await novoLote();
      const e = await entrada(f.unitId, l, 10, '100.00');
      expect(await custo(await estornar(e, f.unitId, l, 10))).toMatchObject({ total: '100.0000' });
      expect(await posicao()).toEqual({ doses: 0, valor: '0.0000' });
    });
  });

  describe('transferência', () => {
    const sair = (lotId: string, doses: number, de = f.unitId) =>
      post({ unitId: de, lotId, kind: 'transfer_out', onHand: -doses, reason: 'transfer' });
    const chegar = (lotId: string, doses: number, costSourceId: string | null, em = outroCnpj) =>
      post({ unitId: em, lotId, kind: 'transfer_in', onHand: doses, reason: 'transfer', costSourceId });

    it('a filial recebe pelo custo que saiu da matriz, e as chegadas em partes somam o valor da saída', async () => {
      const l = await novoLote();
      await entrada(f.unitId, l, 7, '100.00');
      const saida = await sair(l, 6);
      const total = Number((await custo(saida)).total);
      // Entre a saída e a chegada a média da matriz mudou: não importa.
      await entrada(f.unitId, l, 10, '900.00');
      const partes = [await chegar(l, 1, saida), await chegar(l, 2, saida), await chegar(l, 3, saida)];
      const valores = await Promise.all(partes.map(custo));
      expect(valores.reduce((s, v) => s + Number(v.total), 0)).toBeCloseTo(total, 6);
      expect(valores.every((v) => v.semCusto === 0)).toBe(true);
      expect(await posicao(outraEntidade)).toEqual({ doses: 6, valor: total.toFixed(4) });
      expect(await divergencias()).toEqual([]);
    });

    it('entre unidades do mesmo CNPJ a média não muda', async () => {
      const l = await novoLote();
      await entrada(f.unitId, l, 10, '100.00');
      await chegar(l, 4, await sair(l, 4), filial);
      expect(await posicao()).toEqual({ doses: 10, valor: '100.0000' });
      expect(await custo(await aplicar(filial, l))).toMatchObject({ unitario: '10.0000' });
    });

    it('a origem do custo precisa ser uma saída do mesmo lote', async () => {
      const [l1, l2] = [await novoLote(), await novoLote()];
      const e = await entrada(f.unitId, l1, 5, '50.00');
      await entrada(f.unitId, l2, 5, '50.00');
      const saida = await sair(l1, 1);
      expect(await dbError(chegar(l2, 1, saida))).toMatch(/stock_cost_source_mismatch/);
      expect(await dbError(chegar(l1, 1, e.id))).toMatch(/stock_cost_source_mismatch/);
    });
  });

  describe('dose sem custo', () => {
    it('entra sem custo, sai sem custo e nunca vale zero; informar o custo vale dali em diante', async () => {
      const l = await novoLote();
      const entrou = await saldoInicial(f.unitId, l, 5, null);
      expect(await custo(entrou)).toEqual({ unitario: null, total: '0.0000', semCusto: 5 });
      const antes = await aplicar(f.unitId, l);
      expect(await custo(antes)).toEqual({ unitario: null, total: '0.0000', semCusto: 1 });
      expect(await posicao()).toEqual({ doses: 0, valor: '0.0000' });

      const informar = (doses: number, valor: string, motivo = 'Nota antiga') =>
        run(
          (tx) =>
            tx.$queryRaw`SELECT stock_cost_inform(${f.unitId}::uuid, ${l}::uuid, ${doses}::int, ${valor}::numeric,
                                                 ${motivo}::text, ${f.userId}::uuid)::text`,
        );
      expect(await dbError(informar(5, '12.50'))).toMatch(/stock_cost_changed/);
      await informar(4, '12.50');
      expect(await posicao()).toEqual({ doses: 4, valor: '50.0000' });
      expect(await custo(await aplicar(f.unitId, l))).toEqual({ unitario: '12.5000', total: '12.5000', semCusto: 0 });
      expect(await custo(antes)).toMatchObject({ unitario: null, semCusto: 1 });
      expect(await dbError(informar(3, '1.00'))).toMatch(/stock_cost_not_pending/);
      expect(await divergencias()).toEqual([]);
    });

    it('não entra na média; no lote misturado saem primeiro as doses com custo', async () => {
      const [l1, l2] = [await novoLote(), await novoLote()];
      // O saldo inicial vem antes da nota: sem documento nenhum do lote, as doses ficam sem custo.
      await saldoInicial(f.unitId, l1, 3, null);
      await entrada(f.unitId, l1, 2, '20.00');
      await entrada(f.unitId, l2, 2, '60.00');
      expect(await posicao()).toEqual({ doses: 4, valor: '80.0000' });
      expect(await custo(await perder(f.unitId, l1, 3))).toEqual({
        unitario: '20.0000',
        total: '40.0000',
        semCusto: 1,
      });
      expect(await custo(await perder(f.unitId, l1, 2))).toEqual({ unitario: null, total: '0.0000', semCusto: 2 });
      expect(await posicao()).toEqual({ doses: 2, valor: '40.0000' });
      expect(await divergencias()).toEqual([]);
    });

    it('o saldo inicial com custo documentado entra na média; só ele informa custo no lançamento', async () => {
      const l = await novoLote();
      await saldoInicial(f.unitId, l, 4, '25.1234');
      expect(await posicao()).toEqual({ doses: 4, valor: '100.4936' });
      expect(
        await dbError(post({ unitId: f.unitId, lotId: l, kind: 'consume', onHand: -1, unitCost: '1.00' })),
      ).toMatch(/stock_cost_source_mismatch/);
    });
  });

  describe('ponto de partida (estoque anterior à etapa)', () => {
    /** Saldo e razão como eram antes: sem posição e sem custo gravado. */
    const legado = (
      unitId: string,
      lotId: string,
      kind: 'entry' | 'opening' | 'consume',
      doses: number,
      refs: object = {},
    ) =>
      runInTenantTransaction(owner, { tenantId: f.tenantId }, async (tx) => {
        const m = await tx.stockMovement.create({
          data: {
            tenantId: f.tenantId,
            unitId,
            lotId,
            kind,
            onHandDelta: doses,
            reservedDelta: 0,
            blockedDelta: 0,
            recordedBy: f.userId,
            ...refs,
          },
          select: { id: true },
        });
        await tx.$executeRaw`
          INSERT INTO stock_balances (tenant_id, unit_id, lot_id)
          VALUES (${f.tenantId}::uuid, ${unitId}::uuid, ${lotId}::uuid) ON CONFLICT DO NOTHING`;
        await tx.$executeRaw`
          UPDATE stock_balances SET on_hand = on_hand + ${doses}::int
           WHERE unit_id = ${unitId}::uuid AND lot_id = ${lotId}::uuid`;
        return m.id;
      });

    it('o primeiro lançamento abre a posição com o físico e o custo conhecido; a saída antiga fica sem custo gravado', async () => {
      const [comNota, semNota] = [await novoLote(), await novoLote()];
      const refs = await run((tx) => gravarNota(tx, f.unitId, comNota, 10, '120.00'));
      await legado(f.unitId, comNota, 'entry', 10, refs);
      const antiga = await legado(f.unitId, comNota, 'consume', -2);
      await legado(filial, semNota, 'opening', 3, { requestId: (await pedido()).id });
      expect(await posicao()).toBeNull();

      const nova = await aplicar(f.unitId, comNota);
      expect(await custo(nova)).toEqual({ unitario: '12.0000', total: '12.0000', semCusto: 0 });
      expect(await custo(antiga)).toEqual({ unitario: null, total: null, semCusto: null });
      expect(await posicao()).toEqual({ doses: 7, valor: '84.0000' });
      const ajustes = await run((tx) => tx.stockCostAdjustment.findMany({ where: { productId: produto } }));
      expect(ajustes).toHaveLength(1);
      expect(ajustes[0]).toMatchObject({ kind: 'opening', doses: 8, lotId: comNota, recordedBy: null });
      const semCusto = await run((tx) =>
        tx.stockBalance.findUniqueOrThrow({
          where: { tenantId_unitId_lotId: { tenantId: f.tenantId, unitId: filial, lotId: semNota } },
        }),
      );
      expect(semCusto).toMatchObject({ onHand: 3, uncosted: 3 });
      expect(await divergencias()).toEqual([]);

      // O estorno da aplicação antiga volta pelo custo conhecido do lote.
      const volta = await post({
        unitId: f.unitId,
        lotId: comNota,
        kind: 'application_reversal',
        onHand: 1,
        reversesId: antiga,
      });
      expect(await custo(volta)).toMatchObject({ unitario: '12.0000', semCusto: 0 });
    });

    it('o estorno de uma nota antiga tira o valor com que ela entrou no ponto de partida', async () => {
      const [l1, l2] = [await novoLote(), await novoLote()];
      const antiga = await run((tx) => gravarNota(tx, f.unitId, l1, 10, '900.00'));
      const entry = await legado(f.unitId, l1, 'entry', 10, antiga);
      await entrada(f.unitId, l2, 10, '100.00');
      expect(await posicao()).toEqual({ doses: 20, valor: '1000.0000' });
      await aplicar(f.unitId, l2, 2);
      await post({
        unitId: f.unitId,
        lotId: l1,
        kind: 'reversal',
        onHand: -10,
        receiptId: antiga.receiptId,
        reversesId: entry,
        requestId: (await pedido()).id,
      });
      expect(await posicao()).toEqual({ doses: 8, valor: '80.0000' });
      expect(await divergencias()).toEqual([]);
    });
  });

  it('numa sequência longa e variada, a posição é sempre a soma do que foi gravado', async () => {
    // Gerador simples e fixo: a mesma sequência em toda execução.
    let semente = 20261218;
    const sorteio = (n: number) => {
      semente = (semente * 1_103_515_245 + 12_345) % 2_147_483_648;
      return semente % n;
    };
    const lotes = [await novoLote(), await novoLote(), await novoLote()];
    const unidades = [f.unitId, filial, outroCnpj];
    const notas: { id: string; receiptId: string; unitId: string; lotId: string; doses: number }[] = [];
    const aplicadas: { id: string; unitId: string; lotId: string }[] = [];
    for (let i = 0; i < 160; i += 1) {
      const unitId = unidades[sorteio(3)]!;
      const lotId = lotes[sorteio(3)]!;
      const doses = 1 + sorteio(6);
      const passo = async (): Promise<unknown> => {
        switch (sorteio(8)) {
          case 0:
          case 1: {
            const e = await entrada(unitId, lotId, doses, (sorteio(90_000) / 100).toFixed(2));
            return notas.push({ ...e, unitId, lotId, doses });
          }
          case 2:
            return saldoInicial(unitId, lotId, doses, sorteio(2) ? null : (sorteio(9_000) / 100).toFixed(4));
          case 3:
            return perder(unitId, lotId, doses);
          case 4: {
            const para = unidades[sorteio(3)]!;
            const saida = await post({ unitId, lotId, kind: 'transfer_out', onHand: -doses, reason: 'transfer' });
            for (let n = 0; n < doses; n += 1)
              await post({
                unitId: para,
                lotId,
                kind: 'transfer_in',
                onHand: 1,
                reason: 'transfer',
                costSourceId: saida,
              });
            return null;
          }
          case 5: {
            const n = notas.splice(sorteio(notas.length || 1), 1)[0];
            if (!n) return null;
            return post({
              unitId: n.unitId,
              lotId: n.lotId,
              kind: 'reversal',
              onHand: -n.doses,
              receiptId: n.receiptId,
              reversesId: n.id,
              requestId: (await pedido()).id,
            });
          }
          case 6: {
            const a = aplicadas.pop();
            if (!a) return null;
            return post({
              unitId: a.unitId,
              lotId: a.lotId,
              kind: 'application_reversal',
              onHand: 1,
              reversesId: a.id,
            });
          }
          default: {
            const id = await aplicar(unitId, lotId);
            return aplicadas.push({ id, unitId, lotId });
          }
        }
      };
      // Sem doses no lote, o banco recusa o lançamento inteiro: nada muda.
      await passo().catch((error: unknown) => {
        if (!String((error as Error).message).includes('stock_insufficient_available')) throw error;
      });
    }
    expect(await divergencias()).toEqual([]);
    expect(await run((tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_ledger_divergences()`)).toEqual([]);
    expect((await posicao())!.doses).toBeGreaterThan(0);
  }, 60_000);

  it('o sl_app não escreve o custo por fora: só pelas duas funções, e o ajuste não se altera', async () => {
    const rows = await app.$queryRaw<{ nome: string; ok: boolean }[]>`
      SELECT p.proname AS nome, has_function_privilege('sl_app', p.oid, 'EXECUTE') AS ok
        FROM pg_proc p WHERE p.proname LIKE 'stock_cost%' ORDER BY 1`;
    expect(Object.fromEntries(rows.map((r) => [r.nome, r.ok]))).toEqual({
      stock_cost_apply: false,
      stock_cost_divergences: true,
      stock_cost_inform: true,
      stock_cost_lock: true,
      stock_cost_of_lot: false,
      stock_cost_open: false,
      stock_cost_without: false,
    });
    const l = await novoLote();
    await saldoInicial(f.unitId, l, 1, '1.00');
    for (const tabela of ['stock_cost_positions', 'stock_cost_adjustments'])
      expect(await dbError(run((tx) => tx.$executeRawUnsafe(`UPDATE ${tabela} SET doses = 9`)))).toMatch(
        /permission denied/,
      );
  });
});
