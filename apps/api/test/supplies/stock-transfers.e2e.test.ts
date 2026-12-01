import { nfeAccessKeyCheckDigit, type StockTransfer, StockTransferSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/**
 * M10a (ADR-0024): transferência de estoque entre unidades, com a conferência cega no destino (M10-1) e a chave da
 * NF-e de transferência entre CNPJs (M10-6). MCZ-01 e REC-01 são do mesmo CNPJ; SSA-01 é do outro (sl_*_test).
 */
describe('Estoque: transferência entre unidades (ADR-0024)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let aplMcz: TestBrowser;
  let aplRec: TestBrowser;
  let sup: Suprimentos;
  let mcz: string;
  let rec: string;
  let ssa: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const unit = (code: string) => net.units.find((u) => u.code === code)!.id;
    [mcz, rec, ssa] = [unit('MCZ-01'), unit('REC-01'), unit('SSA-01')];
    // 20 doses do lote em MCZ-01, 11 bloqueadas pela perda pendente: 9 disponíveis.
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    const roles = await systemRoleIds(owner, net.tenantId);
    aplMcz = (await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: mcz }] }, { login: true }))
      .browser!;
    aplRec = (await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: rec }] }, { login: true }))
      .browser!;
    gerente = await signInWith(t, net.manager.email, net.manager.password);
  });
  afterEach(async () => {
    for (const nav of [admin, gerente, aplMcz, aplRec]) expectNoInternalFields(nav.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const na = (unitId: string, idempotente = true) => ({
    headers: { ...(idempotente ? chave().headers : {}), 'X-Unit-Id': unitId },
  });
  const transferencia = (res: Parameters<typeof expectStatus>[0], status = 200): StockTransfer => {
    expectStatus(res, status);
    return StockTransferSchema.parse(res.body);
  };
  const saldo = (unitId: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.stockBalance.findUnique({
        where: { tenantId_unitId_lotId: { tenantId: net.tenantId, unitId, lotId: sup.loteId } },
        select: { onHand: true, blocked: true },
      }),
    );
  const divergencias = () =>
    inTenant(owner, net.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_transfer_divergences()`);
  const enviar = (nav: TestBrowser, doses: number, corpo: object = {}, de = mcz, para = rec) =>
    nav.post(
      '/stock/transfers',
      { fromUnitId: de, toUnitId: para, lines: [{ lotId: sup.loteId, doses }], temperature: 5, ...corpo },
      na(de),
    );
  const receber = (nav: TestBrowser, tr: StockTransfer, doses: number, temperature = 5) =>
    nav.post(
      `/stock/transfers/${tr.id}/receive`,
      { version: tr.version, temperature, counts: [{ lineId: tr.lines[0]!.id, doses }] },
      na(tr.toUnit.id),
    );

  it('pedido, envio e recebimento cego: o estoque sai da origem e entra no destino, no mesmo lote', async () => {
    // O Aplicador da MCZ escolhe o destino entre as unidades ativas da rede, inclusive as fora do vínculo dele.
    const unidades = await aplMcz.get('/stock/transfers/units', { headers: { 'X-Unit-Id': mcz } });
    expectStatus(unidades, 200);
    expect((unidades.body as { items: { id: string }[] }).items.map((u) => u.id)).toEqual(
      expect.arrayContaining([mcz, rec, ssa]),
    );
    const pedido = transferencia(
      await gerente.post(
        '/stock/transfers/requests',
        { fromUnitId: mcz, toUnitId: rec, items: [{ productId: sup.apresentacaoId, doses: 4 }], note: 'Campanha' },
        na(rec),
      ),
      201,
    );
    expect(pedido).toMatchObject({ status: 'requested', number: 1, crossEntity: false, items: [{ doses: 4 }] });
    expect(pedido.can).toMatchObject({ dispatch: true, reject: true, cancel: true });

    // A origem envia 3 (ajusta o pedido) com a caixa a 4,5 °C.
    const enviada = transferencia(
      await aplMcz.post(
        `/stock/transfers/${pedido.id}/dispatch`,
        { version: pedido.version, lines: [{ lotId: sup.loteId, doses: 3 }], temperature: 4.5, note: 'Vão 3 doses' },
        na(mcz),
      ),
    );
    expect(enviada).toMatchObject({ status: 'in_transit', dispatchTemperature: 4.5, nfeKey: null });
    expect(enviada.lines[0]).toMatchObject({ dosesSent: 3, dosesCounted: null });
    expect(await saldo(mcz)).toMatchObject({ onHand: 17 });
    expect(await saldo(rec)).toBeNull();

    // Conferência cega: quem recebe no destino não vê o enviado.
    const vista = transferencia(await aplRec.get(`/stock/transfers/${pedido.id}`, { headers: { 'X-Unit-Id': rec } }));
    expect(vista.lines[0]!.dosesSent).toBeNull();
    expect(vista.dispatchNote).toBeNull();
    // O alerta da unidade avisa a chegada (sem pessoas), com a entidade para o link do detalhe.
    const alertas = await aplRec.get(`/stock/alerts?unitId=${rec}`, { headers: { 'X-Unit-Id': rec } });
    expectStatus(alertas, 200);
    expect((alertas.body as { items: { kind: string; entityType: string; entityId: string }[] }).items).toContainEqual(
      expect.objectContaining({ kind: 'transfer_to_receive', entityType: 'stock_transfer', entityId: pedido.id }),
    );
    expect(vista.can.receive).toBe(true);

    const recebida = transferencia(await receber(aplRec, vista, 3));
    expect(recebida).toMatchObject({ status: 'received', arrivalOutOfRange: false });
    expect(recebida.lines[0]).toMatchObject({ dosesSent: 3, dosesCounted: 3, dosesReceived: 3 });
    expect(await saldo(rec)).toMatchObject({ onHand: 3, blocked: 0 });
    expect(await divergencias()).toEqual([]);
  });

  it('diferença: o destino conta menos, e outra pessoa resolve (encontrada no destino)', async () => {
    const enviada = transferencia(await enviar(aplMcz, 4), 201);
    const comDiferenca = transferencia(await receber(aplRec, enviada, 1));
    expect(comDiferenca).toMatchObject({ status: 'discrepancy', can: { resolve: false } });
    expect(await saldo(rec)).toMatchObject({ onHand: 1 });
    const corpo = {
      version: comDiferenca.version,
      note: 'Contagem refeita na geladeira',
      lines: [{ lineId: enviada.lines[0]!.id, resolution: 'found' }],
    };
    const alertas = await gerente.get(`/stock/alerts?unitId=${rec}`, { headers: { 'X-Unit-Id': rec } });
    expect((alertas.body as { items: { kind: string }[] }).items.map((a) => a.kind)).toContain('transfer_discrepancy');
    // O Aplicador não tem a permissão de resolver; o gerente (outra pessoa) resolve.
    expectProblem(
      await aplRec.post(`/stock/transfers/${enviada.id}/resolve`, corpo, na(rec, false)),
      403,
      'access.forbidden',
    );
    const resolvida = transferencia(
      await gerente.post(`/stock/transfers/${enviada.id}/resolve`, corpo, na(rec, false)),
    );
    expect(resolvida).toMatchObject({
      status: 'resolved',
      resolved: { reason: 'Contagem refeita na geladeira' },
      lines: [{ resolution: 'found' }],
    });
    expect(await saldo(rec)).toMatchObject({ onHand: 4 });
    expect(await saldo(mcz)).toMatchObject({ onHand: 16 });
    expect(await divergencias()).toEqual([]);
  });

  it('quem enviou não recebe e quem enviou ou recebeu não resolve', async () => {
    const enviada = transferencia(await enviar(admin, 2), 201);
    expectProblem(await receber(admin, enviada, 2), 403, 'stock.transfer_self');
    const recebida = transferencia(await receber(aplRec, enviada, 1));
    expectProblem(
      await admin.post(
        `/stock/transfers/${enviada.id}/resolve`,
        {
          version: recebida.version,
          note: 'Contagem refeita',
          lines: [{ lineId: enviada.lines[0]!.id, resolution: 'lost' }],
        },
        na(rec, false),
      ),
      403,
      'stock.transfer_self',
    );
    // O gerente resolve: a dose que faltou ficou na origem.
    const resolvida = transferencia(
      await gerente.post(
        `/stock/transfers/${enviada.id}/resolve`,
        {
          version: recebida.version,
          note: 'A dose não saiu da caixa',
          lines: [{ lineId: enviada.lines[0]!.id, resolution: 'returned' }],
        },
        na(rec, false),
      ),
    );
    expect(resolvida).toMatchObject({ status: 'resolved', lines: [{ resolution: 'returned', dosesReceived: 1 }] });
    expect(await saldo(mcz)).toMatchObject({ onHand: 19 });
    expect(await saldo(rec)).toMatchObject({ onHand: 1 });
    expect(await divergencias()).toEqual([]);
  });

  it('a contagem precisa cobrir todos os lotes e não passar do enviado', async () => {
    const enviada = transferencia(await enviar(aplMcz, 2), 201);
    expectProblem(await receber(aplRec, enviada, 3), 422, 'stock.transfer_count_above_sent');
    expectProblem(
      await aplRec.post(
        `/stock/transfers/${enviada.id}/receive`,
        { version: enviada.version, temperature: 5, counts: [{ lineId: sup.loteId, doses: 2 }] },
        na(rec),
      ),
      422,
      'stock.transfer_counts_incomplete',
    );
  });

  it('temperatura: a caixa fora de 2–8 °C não sai, e na chegada fora da faixa as doses entram bloqueadas', async () => {
    expectProblem(await enviar(aplMcz, 1, { temperature: 8.5 }), 422, 'stock.transfer_temperature');
    const enviada = transferencia(await enviar(aplMcz, 2), 201);
    const recebida = transferencia(await receber(aplRec, enviada, 2, 9.4));
    expect(recebida).toMatchObject({ status: 'received', arrivalOutOfRange: true, arrivalTemperature: 9.4 });
    expect(await saldo(rec)).toMatchObject({ onHand: 2, blocked: 2 });
    const bloqueios = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockBlock.findMany({ where: { unitId: rec }, select: { origin: true, dosesRemaining: true, reason: true } }),
    );
    expect(bloqueios).toEqual([
      { origin: 'arrival_temperature', dosesRemaining: 2, reason: 'Transferência nº 1 chegou a 9,4 °C' },
    ]);
    expect(await divergencias()).toEqual([]);
  });

  it('o cancelamento em trânsito devolve as doses à origem', async () => {
    const enviada = transferencia(await enviar(aplMcz, 5), 201);
    expect(await saldo(mcz)).toMatchObject({ onHand: 15 });
    const cancelada = transferencia(
      await aplMcz.post(
        `/stock/transfers/${enviada.id}/cancel`,
        { version: enviada.version, reason: 'A caixa não saiu' },
        na(mcz, false),
      ),
    );
    expect(cancelada).toMatchObject({ status: 'cancelled', cancelled: { reason: 'A caixa não saiu' } });
    expect(await saldo(mcz)).toMatchObject({ onHand: 20 });
    expectProblem(await receber(aplRec, enviada, 5), 409, 'resource.version_conflict');
    expect(await divergencias()).toEqual([]);
  });

  it('entre CNPJs, o envio exige a chave da rede e a chave da NF-e de transferência da origem (M10-6, ADR-0030)', async () => {
    // M10c (Q4): com a chave da rede desligada (o padrão), nada sai para outro CNPJ.
    expectProblem(await enviar(admin, 1, {}, mcz, ssa), 409, 'stock.transfer_other_entity');
    expectStatus(await admin.patch('/finance/intercompany/settings', { version: 0, crossEntityEnabled: true }), 200);
    expectProblem(await enviar(admin, 1, {}, mcz, ssa), 422, 'stock.transfer_nfe_required');
    const chaveDe = (cnpj: string, numero: number) => {
      const first43 = `272611${cnpj}55001${String(numero).padStart(9, '0')}112345678`;
      return first43 + String(nfeAccessKeyCheckDigit(first43));
    };
    // A nota de transferência é emitida pela origem: a chave com o CNPJ do fornecedor é recusada.
    expectProblem(
      await enviar(admin, 1, { nfeKey: chaveDe(sup.fornecedorCnpj, 777) }, mcz, ssa),
      422,
      'stock.transfer_nfe_issuer_mismatch',
    );
    const cnpjMcz = ((await admin.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] }).units.find(
      (u) => u.id === mcz,
    )!.legalEntityCnpj;
    const nfeKey = chaveDe(cnpjMcz, 777);
    const enviada = transferencia(await enviar(admin, 1, { nfeKey }, mcz, ssa), 201);
    expect(enviada).toMatchObject({ crossEntity: true, nfeKey, status: 'in_transit' });
    // A mesma nota não serve a outra transferência.
    expectProblem(await enviar(admin, 1, { nfeKey }, mcz, ssa), 409, 'stock.transfer_nfe_duplicate');
    // No mesmo CNPJ, a chave é ignorada.
    const mesmo = transferencia(await enviar(admin, 1, { nfeKey }), 201);
    expect(mesmo).toMatchObject({ crossEntity: false, nfeKey: null });
  });

  it('a unidade de fora não vê a transferência das outras duas', async () => {
    const enviada = transferencia(await enviar(admin, 1, {}, mcz, rec), 201);
    const forUnit = net.units.find((u) => u.code === 'FOR-01')!.id;
    const roles = await systemRoleIds(owner, net.tenantId);
    const aplFor = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: forUnit }] }, { login: true })
    ).browser!;
    expectProblem(
      await aplFor.get(`/stock/transfers/${enviada.id}`, { headers: { 'X-Unit-Id': forUnit } }),
      404,
      'resource.not_found',
    );
    const lista = await aplFor.get('/stock/transfers', { headers: { 'X-Unit-Id': forUnit } });
    expectStatus(lista, 200);
    expect((lista.body as { items: unknown[] }).items).toEqual([]);
  });
});
