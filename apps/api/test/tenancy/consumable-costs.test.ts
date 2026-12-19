import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runInTenantTransaction, type TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { type ConsumablePost, postConsumable } from '../../src/modules/stock/consumable-ledger.js';
import { criarInsumo } from '../support/consumables.js';
import { createAppClient, createOwnerClient, dbError, resetTenantData } from '../support/db.js';
import { nfeKey } from '../support/nfe.js';
import { createTenantFixture, FAKE_PASSWORD_HASH, type TenantFixture } from '../support/fixtures.js';

/**
 * ADR-0054 §11: o saldo e o custo médio dos insumos, no BANCO. A `consumable_post` é a única que grava; a posição é sempre
 * a soma do que foi gravado no razão. Cada teste usa um insumo novo.
 */
describe('Insumos: saldo e custo médio por CNPJ (ADR-0054 §11, sl_test)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let f: TenantFixture;
  /** Outra unidade do mesmo CNPJ e uma unidade de outro CNPJ. */
  let filial: string;
  let outroCnpj: string;
  let outraEntidade: string;
  let insumo: string;
  let outraPessoa: string;
  let numero = 0;

  const run = <T>(fn: (tx: TenantTransactionClient) => Promise<T>) =>
    runInTenantTransaction(app, { tenantId: f.tenantId, userId: f.userId }, fn);
  const post = (a: Omit<ConsumablePost, 'recordedBy' | 'consumableId'>, consumableId = insumo) =>
    run((tx) => postConsumable(tx, { ...a, consumableId, recordedBy: f.userId }));
  const novoInsumo = async () => {
    numero += 1;
    return run((tx) => criarInsumo(tx, f, `Insumo ${String(numero)}`));
  };
  /** A linha da nota como a API grava, no recebimento da rede de teste. */
  const linha = (tx: TenantTransactionClient, quantidade: number, valor: string, consumableId = insumo) =>
    tx.consumableReceiptItem.create({
      data: {
        tenantId: f.tenantId,
        receiptId: f.receiptId,
        consumableId,
        quantity: quantidade,
        unitsPerPackage: 1,
        accepted: quantidade,
        isBonus: Number(valor) === 0,
        productValue: valor,
        acquisitionCost: valor,
      },
      select: { id: true },
    });
  const entrada = (quantidade: number, valor: string) =>
    run(async (tx) => {
      const item = await linha(tx, quantidade, valor);
      return postConsumable(tx, {
        unitId: f.unitId,
        consumableId: insumo,
        kind: 'entry',
        quantity: quantidade,
        receiptItemId: item.id,
        recordedBy: f.userId,
      });
    });
  const abrir = (unitId: string, quantity: number, unitCost: string) =>
    post({ unitId, kind: 'opening', quantity, unitCost, reason: 'Saldo' });
  const usar = (unitId: string, quantity: number) => post({ unitId, kind: 'consumption', quantity: -quantity });
  const estornar = async (id: string) => {
    const m = await run((tx) => tx.consumableMovement.findUniqueOrThrow({ where: { id } }));
    return post({ unitId: m.unitId, kind: 'reversal', quantity: -m.quantity, reversesId: id, reason: 'Estorno' });
  };
  const custo = async (id: string) => {
    const m = await run((tx) => tx.consumableMovement.findUniqueOrThrow({ where: { id } }));
    return [m.unitCost.toFixed(4), m.totalCost.toFixed(4)];
  };
  const posicao = async (legalEntityId = f.legalEntityId) => {
    const p = await run((tx) =>
      tx.consumableCostPosition.findUnique({
        where: {
          tenantId_legalEntityId_consumableId: { tenantId: f.tenantId, legalEntityId, consumableId: insumo },
        },
      }),
    );
    return p ? [p.quantity, p.value.toFixed(4)] : null;
  };
  const saldo = async (unitId: string) =>
    (
      await run((tx) =>
        tx.consumableBalance.findFirst({ where: { unitId, consumableId: insumo }, select: { onHand: true } }),
      )
    )?.onHand ?? 0;
  const divergencias = () => run((tx) => tx.$queryRaw<unknown[]>`SELECT * FROM consumable_divergences()`);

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
      filial = (await unidade('INS-02', f.legalEntityId)).id;
      outroCnpj = (await unidade('INS-03', entidade.id)).id;
      const conferente = await tx.user.create({
        data: {
          tenantId: f.tenantId,
          email: 'conferente@exemplo.test',
          name: 'Conferente',
          passwordHash: FAKE_PASSWORD_HASH,
          mustChangePassword: false,
        },
        select: { id: true },
      });
      outraPessoa = conferente.id;
    });
  }, 120_000);
  beforeEach(async () => {
    insumo = await novoInsumo();
  });
  afterAll(async () => {
    await resetTenantData(owner);
    await Promise.all([owner.$disconnect(), app.$disconnect()]);
  });

  it('a saída leva a média do CNPJ, somando as unidades dele; o outro CNPJ tem a média própria', async () => {
    await entrada(100, '50.00');
    await abrir(filial, 100, '1.50');
    await abrir(outroCnpj, 10, '9.00');
    // (50 + 150) / 200 = 1,00
    expect(await custo(await usar(filial, 30))).toEqual(['1.0000', '30.0000']);
    expect(await posicao()).toEqual([170, '170.0000']);
    expect(await posicao(outraEntidade)).toEqual([10, '90.0000']);
    expect(await Promise.all([saldo(f.unitId), saldo(filial), saldo(outroCnpj)])).toEqual([100, 70, 10]);
    expect(await divergencias()).toEqual([]);
  });

  it('a última saída leva o valor que sobrou: a posição zera sem centavo perdido', async () => {
    await entrada(3, '10.00');
    expect(await custo(await usar(f.unitId, 1))).toEqual(['3.3333', '3.3333']);
    expect(await custo(await usar(f.unitId, 1))).toEqual(['3.3334', '3.3334']);
    expect(await custo(await usar(f.unitId, 1))).toEqual(['3.3333', '3.3333']);
    expect(await posicao()).toEqual([0, '0.0000']);
    expect(await divergencias()).toEqual([]);
  });

  it('ninguém gasta o que a unidade não tem, mesmo com saldo em outra unidade do CNPJ', async () => {
    await entrada(5, '5.00');
    await expect(usar(filial, 1)).rejects.toMatchObject({ code: 'consumable.insufficient' });
    await expect(usar(f.unitId, 6)).rejects.toMatchObject({ code: 'consumable.insufficient' });
    expect(await saldo(f.unitId)).toBe(5);
  });

  it('a entrada confere com a linha da nota: quantidade, unidade e insumo', async () => {
    const item = await run((tx) => linha(tx, 10, '10.00'));
    const errada = (a: Partial<ConsumablePost>) =>
      dbError(
        run((tx) =>
          postConsumable(tx, {
            unitId: f.unitId,
            consumableId: insumo,
            kind: 'entry',
            quantity: 10,
            receiptItemId: item.id,
            recordedBy: f.userId,
            ...a,
          }),
        ),
      );
    const outro = await novoInsumo();
    for (const a of [{ quantity: 9 }, { unitId: filial }, { consumableId: outro }, { receiptItemId: null }])
      expect(await errada(a)).toMatch(/consumable_entry_mismatch/);
    // A mesma linha não entra duas vezes.
    await post({ unitId: f.unitId, kind: 'entry', quantity: 10, receiptItemId: item.id });
    expect(await errada({})).toMatch(/consumable_movements_entry_key/);
  });

  it('a bonificação entra sem custo e baixa a média', async () => {
    await entrada(10, '20.00');
    await entrada(10, '0.00');
    expect(await custo(await usar(f.unitId, 1))).toEqual(['1.0000', '1.0000']);
  });

  it('o saldo inicial é o primeiro lançamento da unidade; estornado, pode ser refeito', async () => {
    const primeiro = await abrir(f.unitId, 10, '2.00');
    await expect(abrir(f.unitId, 5, '2.00')).rejects.toMatchObject({ code: 'consumable.opening_exists' });
    await estornar(primeiro);
    expect(await posicao()).toEqual([0, '0.0000']);
    await abrir(f.unitId, 12, '3.00');
    expect(await posicao()).toEqual([12, '36.0000']);
    expect(await divergencias()).toEqual([]);
  });

  it('a sobra da contagem entra pela média, ou pelo último custo com a posição zerada; sem custo, é recusada', async () => {
    const sobra = (n: number) => post({ unitId: f.unitId, kind: 'count_in', quantity: n });
    await expect(sobra(1)).rejects.toMatchObject({ code: 'consumable.cost_unknown' });
    await entrada(10, '25.00');
    expect(await custo(await sobra(2))).toEqual(['2.5000', '5.0000']);
    await usar(f.unitId, 12);
    expect(await posicao()).toEqual([0, '0.0000']);
    expect(await custo(await sobra(1))).toEqual(['2.5000', '2.5000']);
    expect(await divergencias()).toEqual([]);
  });

  it('o estorno de uma saída devolve o custo que saiu, mesmo com a média mudada', async () => {
    await entrada(10, '10.00');
    const saida = await usar(f.unitId, 4);
    await entrada(4, '22.00');
    // Posição: 6 + 22 = 28 por 10.
    expect(await custo(await estornar(saida))).toEqual(['1.0000', '4.0000']);
    expect(await posicao()).toEqual([14, '32.0000']);
    expect(await dbError(estornar(saida))).toMatch(/consumable_movements_reverses_key/);
  });

  it('o estorno de uma entrada deixa a posição como se ela não tivesse acontecido', async () => {
    await entrada(10, '10.00');
    const cara = await entrada(10, '50.00');
    await usar(f.unitId, 5);
    await estornar(cara);
    // Sem a entrada cara: 10 a 1,00 e 5 gastas. O custo gravado na saída não muda.
    expect(await posicao()).toEqual([5, '5.0000']);
    expect(await divergencias()).toEqual([]);
  });

  it('o estorno confere com o lançamento: unidade, quantidade e o que já é estorno', async () => {
    await entrada(10, '10.00');
    const saida = await usar(f.unitId, 4);
    const errado = (a: Partial<ConsumablePost>) =>
      dbError(post({ unitId: f.unitId, kind: 'reversal', quantity: 4, reversesId: saida, reason: 'Estorno', ...a }));
    expect(await errado({ quantity: 3 })).toMatch(/consumable_reversal_mismatch/);
    expect(await errado({ unitId: filial })).toMatch(/consumable_reversal_mismatch/);
    const estorno = await estornar(saida);
    expect(await errado({ reversesId: estorno, quantity: -4 })).toMatch(/consumable_reversal_mismatch/);
  });

  it('só o saldo inicial informa o custo', async () => {
    expect(await dbError(post({ unitId: f.unitId, kind: 'opening', quantity: 1, reason: 'Saldo' }))).toMatch(
      /consumable_cost_source/,
    );
    await entrada(2, '2.00');
    expect(await dbError(post({ unitId: f.unitId, kind: 'consumption', quantity: -1, unitCost: '1.00' }))).toMatch(
      /consumable_cost_source/,
    );
  });

  it('depois do primeiro movimento, a unidade de controle não muda', async () => {
    const trocar = (unit: string) =>
      run((tx) => tx.consumable.update({ where: { id: insumo }, data: { unit, version: { increment: 1 } } }));
    await trocar('box');
    await abrir(f.unitId, 1, '1.00');
    expect(await dbError(trocar('unit'))).toMatch(/consumables_locked_after_use/);
  });

  it('saídas ao mesmo tempo não passam do saldo nem perdem custo', async () => {
    await entrada(20, '30.00');
    const tentativas = await Promise.allSettled([
      ...Array.from({ length: 6 }, () => usar(f.unitId, 4)),
      abrir(filial, 10, '3.00'),
    ]);
    expect(tentativas.filter((r) => r.status === 'fulfilled')).toHaveLength(6);
    expect(await saldo(f.unitId)).toBe(0);
    expect(await divergencias()).toEqual([]);
  }, 60_000);

  it('uma sequência qualquer fecha com a soma do razão', async () => {
    // Sequência fixa (gerador linear), para a falha se repetir.
    let semente = 7;
    const sorteio = (n: number) => {
      semente = (semente * 1_103_515_245 + 12_345) % 2_147_483_648;
      return semente % n;
    };
    const feitos: string[] = [];
    await entrada(50, '77.77');
    await abrir(filial, 31, '1.2345');
    for (let i = 0; i < 60; i += 1) {
      const unidade = sorteio(2) === 0 ? f.unitId : filial;
      const n = 1 + sorteio(9);
      const passo = [
        () => usar(unidade, n),
        () => post({ unitId: unidade, kind: 'loss', quantity: -n, reason: 'Quebra' }),
        () => post({ unitId: unidade, kind: 'count_in', quantity: n }),
        () => post({ unitId: unidade, kind: 'count_out', quantity: -n }),
        () => entrada(n, `${String(1 + sorteio(40))}.${String(10 + sorteio(89))}`),
        () => (feitos.length > 0 ? estornar(feitos.splice(sorteio(feitos.length), 1)[0]!) : usar(unidade, n)),
      ][sorteio(6)]!;
      await passo().then(
        (id) => feitos.push(id),
        (error: unknown) => {
          // Sem saldo ou estorno de estorno, o banco recusa o lançamento inteiro: nada muda.
          const texto = `${String((error as { code?: string }).code)} ${String((error as Error).message)}`;
          if (!/consumable\.insufficient|consumable_reversal_mismatch/.test(texto)) throw error;
        },
      );
      const p = await posicao();
      expect(Number(p![1])).toBeGreaterThanOrEqual(0);
    }
    expect(await divergencias()).toEqual([]);
    expect((await posicao())![0]).toBe((await saldo(f.unitId)) + (await saldo(filial)));
  }, 60_000);

  // ---------------------------------------------------------------- ADR-0054 §12: transferência entre unidades

  /** Uma transferência em trânsito, com o insumo do teste, como a API grava. */
  const enviar = (para: string, quantidade: number) =>
    run(async (tx) => {
      const unidades = await tx.unit.findMany({
        where: { id: { in: [f.unitId, para] } },
        select: { id: true, legalEntityId: true },
      });
      const entidade = (id: string) => unidades.find((u) => u.id === id)!.legalEntityId;
      numero += 1;
      const t = await tx.stockTransfer.create({
        data: {
          tenantId: f.tenantId,
          number: 1000 + numero,
          fromUnitId: f.unitId,
          toUnitId: para,
          fromLegalEntityId: entidade(f.unitId),
          toLegalEntityId: entidade(para),
          status: 'in_transit',
          dispatchedAt: new Date(),
          dispatchedBy: f.userId,
        },
        select: { id: true },
      });
      const linhaDoEnvio = await tx.stockTransferConsumable.create({
        data: { tenantId: f.tenantId, transferId: t.id, consumableId: insumo, quantitySent: quantidade },
        select: { id: true },
      });
      const saida = await postConsumable(tx, {
        unitId: f.unitId,
        consumableId: insumo,
        kind: 'transfer_out',
        quantity: -quantidade,
        recordedBy: f.userId,
        transfer: { lineId: linhaDoEnvio.id, role: 'dispatch' },
      });
      return { transferId: t.id, lineId: linhaDoEnvio.id, saida };
    });
  const chegar = (
    envio: { transferId: string; lineId: string },
    quantidade: number,
    a: Partial<ConsumablePost> = {},
    total = quantidade,
  ) =>
    run(async (tx) => {
      const id = await postConsumable(tx, {
        unitId: filial,
        consumableId: insumo,
        kind: 'transfer_in',
        quantity: quantidade,
        recordedBy: outraPessoa,
        transfer: { lineId: envio.lineId, role: 'receipt' },
        ...a,
      });
      await tx.stockTransferConsumable.update({ where: { id: envio.lineId }, data: { quantityReceived: total } });
      return id;
    });
  const transferencias = () => run((tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_transfer_divergences()`);

  it('a transferência sai pela média e chega pelo custo que saiu, sem perder centavo entre as parcelas', async () => {
    await entrada(3, '10.00');
    const envio = await enviar(filial, 3);
    expect(await custo(envio.saida)).toEqual(['3.3333', '10.0000']);
    expect(await posicao()).toEqual([0, '0.0000']);
    const primeira = await chegar(envio, 1);
    await run((tx) =>
      tx.stockTransfer.update({ where: { id: envio.transferId }, data: { version: { increment: 1 } } }),
    );
    const segunda = await chegar(envio, 2, {}, 3);
    expect([(await custo(primeira))[1], (await custo(segunda))[1]]).toEqual(['3.3333', '6.6667']);
    await run((tx) =>
      tx.stockTransfer.update({
        where: { id: envio.transferId },
        data: { status: 'received', receivedAt: new Date(), receivedBy: outraPessoa, version: { increment: 1 } },
      }),
    );
    expect(await posicao()).toEqual([3, '10.0000']);
    expect(await Promise.all([saldo(f.unitId), saldo(filial)])).toEqual([0, 3]);
    expect([...(await divergencias()), ...(await transferencias())]).toEqual([]);
    // O que chegou não se estorna avulso.
    expect(await dbError(estornar(segunda))).toMatch(/consumable_reversal_mismatch/);
    expect(await dbError(estornar(envio.saida))).toMatch(/consumable_reversal_mismatch/);
  });

  it('a chegada confere com a linha: quantidade, unidade, pessoa e papel', async () => {
    await entrada(10, '10.00');
    const envio = await enviar(filial, 4);
    const errada = (quantidade: number, a: Partial<ConsumablePost>) => dbError(chegar(envio, quantidade, a));
    for (const [quantidade, a] of [
      [5, {}],
      [4, { unitId: f.unitId }],
      [4, { recordedBy: f.userId }],
      [4, { transfer: { lineId: envio.lineId, role: 'found' } }],
      [3, { unitId: f.unitId, transfer: { lineId: envio.lineId, role: 'cancel_return' } }],
      [4, { transfer: undefined }],
    ] as const)
      expect(await errada(quantidade, a), JSON.stringify(a)).toMatch(/consumable_transfer_mismatch/);
    // Contar sem lançar, ou fechar sem contar, o banco recusa.
    const linha = (data: object) =>
      dbError(run((tx) => tx.stockTransferConsumable.update({ where: { id: envio.lineId }, data })));
    expect(await linha({ quantityReceived: 2 })).toMatch(/stock_transfer_state/);
    expect(await linha({ resolution: 'lost' })).toMatch(/stock_transfer/);
    const fechar = dbError(
      run((tx) =>
        tx.stockTransfer.update({
          where: { id: envio.transferId },
          data: { status: 'received', receivedAt: new Date(), receivedBy: outraPessoa, version: { increment: 1 } },
        }),
      ),
    );
    expect(await fechar).toMatch(/stock_transfer_state/);
  });

  it('entre empresas diferentes o insumo não viaja', async () => {
    await entrada(10, '10.00');
    // A chave entre CNPJs desligada já recusa o cabeçalho; por isso a linha vai numa transferência do dono.
    const transferId = await runInTenantTransaction(owner, { tenantId: f.tenantId, userId: f.userId }, async (tx) => {
      numero += 1;
      const t = await tx.stockTransfer.create({
        data: {
          tenantId: f.tenantId,
          number: 1000 + numero,
          fromUnitId: f.unitId,
          toUnitId: outroCnpj,
          fromLegalEntityId: f.legalEntityId,
          toLegalEntityId: outraEntidade,
          status: 'in_transit',
          dispatchedAt: new Date(),
          dispatchedBy: f.userId,
          nfeKey: nfeKey('11222333000181', 1000 + numero),
        },
        select: { id: true },
      });
      return t.id;
    });
    const linhaDeFora = run((tx) =>
      tx.stockTransferConsumable.create({
        data: { tenantId: f.tenantId, transferId, consumableId: insumo, quantitySent: 1, noteItemNumber: 1 },
      }),
    );
    expect(await dbError(linhaDeFora)).toMatch(/stock_transfer_consumable_company/);
  });

  it('o estorno da entrada refaz a média também do que foi e voltou por transferência', async () => {
    await entrada(10, '10.00');
    const cara = await entrada(10, '50.00');
    const envio = await enviar(filial, 5);
    await chegar(envio, 5);
    expect(await posicao()).toEqual([20, '60.0000']);
    await estornar(cara);
    expect(await posicao()).toEqual([10, '10.0000']);
    expect(await divergencias()).toEqual([]);
  });

  it('o sl_app não escreve por fora da função, e o razão e a linha da nota não mudam', async () => {
    const rows = await app.$queryRaw<{ nome: string; ok: boolean }[]>`
      SELECT p.proname AS nome, has_function_privilege('sl_app', p.oid, 'EXECUTE') AS ok
        FROM pg_proc p WHERE p.proname LIKE 'consumable%' ORDER BY 1`;
    expect(Object.fromEntries(rows.map((r) => [r.nome, r.ok]))).toMatchObject({
      consumable_cost_without: false,
      consumable_divergences: true,
      consumable_post: true,
    });
    await entrada(1, '1.00');
    for (const comando of [
      'UPDATE consumable_balances SET on_hand = 9',
      'UPDATE consumable_cost_positions SET value = 9',
      'UPDATE consumable_movements SET total_cost = 9',
      'DELETE FROM consumable_movements',
      'UPDATE consumable_receipt_items SET acquisition_cost = 9',
      'DELETE FROM consumables',
      'UPDATE consumables SET first_used_at = NULL',
    ])
      expect(await dbError(run((tx) => tx.$executeRawUnsafe(comando))), comando).toMatch(/permission denied/);
  });
});
