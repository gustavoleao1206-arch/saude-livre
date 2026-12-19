import {
  ConsumableMovementPageSchema,
  NfeDocumentDetailSchema,
  NfeDocumentPageSchema,
  NfeDocumentPendingSchema,
  NfeDocumentStoredSchema,
  StockReceiptOptionsSchema,
  StockReceiptSchema,
  type StockTransfer,
  StockTransferSchema,
  StockTransferUnitOptionListSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import {
  cnpjFrom,
  createUser,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  systemRoleIds,
} from '../support/admin.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { type FakeNfe, FULL_TAXES, nfeKey, nfeXml } from '../support/nfe.js';
import { chave } from '../support/patients.js';
import { semearInsumo } from '../support/consumables.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';

/**
 * ADR-0054: notas de entrada em XML e transferência Matriz → Filial com a NF-e conferida. MCZ-01 é a Matriz (0001) e
 * SSA-01 vira a Filial (0002) da mesma empresa; a chave entre CNPJs da rede fica desligada o tempo todo.
 */
describe('Notas de entrada em XML e transferência Matriz → Filial (ADR-0054)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let aplFilial: TestBrowser;
  let sup: Suprimentos;
  let matriz: string;
  let filial: string;
  let cnpjMatriz: string;
  let cnpjFilial: string;

  beforeAll(() => {
    owner = createOwnerClient();
    app = createAppClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    const unit = (code: string) => net.units.find((u) => u.code === code)!.id;
    [matriz, filial] = [unit('MCZ-01'), unit('SSA-01')];
    [cnpjMatriz, cnpjFilial] = await inTenant(owner, net.tenantId, async (tx) => {
      const cnpjOf = async (unitId: string) =>
        (
          await tx.unit.findUniqueOrThrow({
            where: { id: unitId },
            select: { legalEntity: { select: { id: true, cnpj: true } } },
          })
        ).legalEntity;
      const [head, branch] = [await cnpjOf(matriz), await cnpjOf(filial)];
      const cnpj = cnpjFrom(`${head.cnpj.slice(0, 8)}0002`);
      await tx.legalEntity.update({ where: { id: branch.id }, data: { cnpj } });
      return [head.cnpj, cnpj] as const;
    });
    admin = await signInAdmin(t, net);
    sup = await semearSuprimentos(admin, 'A', matriz, t.clock.now());
    const roles = await systemRoleIds(owner, net.tenantId);
    aplFilial = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: filial }] }, { login: true })
    ).browser!;
    gerente = await signInWith(t, net.manager.email, net.manager.password);
  });
  afterEach(async () => {
    for (const nav of [admin, gerente, aplFilial]) expectNoInternalFields(nav.responses);
    await t.close();
  });
  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  const na = (unitId: string) => ({ headers: { ...chave().headers, 'X-Unit-Id': unitId } });
  const guardar = (nav: TestBrowser, unitId: string, xml: string) =>
    nav.post(`/fiscal/nfe-documents?unitId=${unitId}`, Buffer.from(xml, 'utf8'), {
      headers: { 'Content-Type': 'application/xml', 'X-Unit-Id': unitId },
    });
  const notaDeTransferencia = (number: number, doses: number, over: Partial<FakeNfe> = {}): FakeNfe => ({
    issuer: cnpjMatriz,
    recipient: cnpjFilial,
    number,
    operation: 'Transferência de mercadoria',
    items: [
      {
        gtin: sup.gtin,
        cfop: '6152',
        unit: 'DOSE',
        quantity: `${String(doses)}.0000`,
        value: `${String(doses)}.00`,
        lots: [{ lot: 'LA1', quantity: `${String(doses)}.000` }],
      },
    ],
    ...over,
  });
  const enviar = (nav: TestBrowser, doses: number, nfeKeyValue?: string) =>
    nav.post(
      '/stock/transfers',
      {
        fromUnitId: matriz,
        toUnitId: filial,
        lines: [{ lotId: sup.loteId, doses }],
        temperature: 5,
        ...(nfeKeyValue ? { nfeKey: nfeKeyValue } : {}),
      },
      na(matriz),
    );
  const transferencia = (res: Parameters<typeof expectStatus>[0], status = 200): StockTransfer => {
    expectStatus(res, status);
    return StockTransferSchema.parse(res.body);
  };
  const acertos = () => inTenant(owner, net.tenantId, (tx) => tx.intercompanyEntry.count());
  const divergencias = () =>
    inTenant(
      owner,
      net.tenantId,
      (tx) => tx.$queryRaw<unknown[]>`
        SELECT kind::text FROM intercompany_divergences()
        UNION ALL SELECT 'transfer' FROM stock_transfer_divergences()
        UNION ALL SELECT 'ledger' FROM stock_ledger_divergences()
        UNION ALL SELECT 'cost' FROM stock_cost_divergences()
        UNION ALL SELECT 'consumable' FROM consumable_divergences()`,
    );
  const custoMedio = (unitId: string) =>
    inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntityId: true } });
      const [row] = await tx.$queryRaw<{ doses: number; value: string }[]>`
        SELECT doses, value::numeric(14, 2)::text AS value FROM stock_cost_positions
         WHERE legal_entity_id = ${unit.legalEntityId}::uuid`;
      return row ?? null;
    });

  it('a nota confere, a dose viaja com o custo e nada é cobrado entre Matriz e Filial', async () => {
    const units = StockTransferUnitOptionListSchema.parse((await admin.get('/stock/transfers/units')).body).items;
    const rootOf = (id: string) => units.find((u) => u.id === id)!.companyRoot;
    expect(rootOf(matriz)).toBe(rootOf(filial));

    const nota = notaDeTransferencia(301, 5);
    const key = nfeKey(cnpjMatriz, 301);
    // Sem a chave, e com a chave sem o arquivo: nada sai.
    expectProblem(await enviar(admin, 5), 422, 'stock.transfer_nfe_required');
    expectProblem(await enviar(admin, 5, key), 422, 'stock.transfer_nfe_xml_required');

    const guardada = await guardar(admin, matriz, nfeXml(nota));
    expectStatus(guardada, 201);
    expect(NfeDocumentStoredSchema.parse(guardada.body)).toMatchObject({
      kind: 'transfer',
      accessKey: key,
      number: 301,
      created: true,
    });
    expect(guardada.body).not.toHaveProperty('total');

    const enviada = transferencia(await enviar(admin, 5, key), 201);
    expect(enviada).toMatchObject({
      crossEntity: true,
      sameCompany: true,
      nfeKey: key,
      nfeDocumentId: (guardada.body as { id: string }).id,
      fiscalIssues: [],
      status: 'in_transit',
    });
    // Quem conta na Filial não vê as doses, nem na transferência nem na nota (o Aplicador nem tem o Fiscal).
    const url = `/stock/transfers/${enviada.id}`;
    const cega = transferencia(await aplFilial.get(url, na(filial)));
    expect(cega.lines[0]?.dosesSent).toBeNull();
    expect(cega.nfeDocumentId).toBeNull();
    expectProblem(await aplFilial.get('/fiscal/nfe-documents', na(filial)), 403, 'access.forbidden');

    const recebida = transferencia(
      await aplFilial.post(
        `${url}/receive`,
        { version: cega.version, temperature: 5, counts: [{ lineId: cega.lines[0]!.id, doses: 5 }] },
        na(filial),
      ),
    );
    expect(recebida).toMatchObject({ status: 'received', fiscalIssues: [] });
    expect(await custoMedio(matriz)).toEqual({ doses: 15, value: '15.00' });
    expect(await custoMedio(filial)).toEqual({ doses: 5, value: '5.00' });
    expect(await acertos()).toBe(0);
    expect(await divergencias()).toEqual([]);
  });

  it('a nota que não confere segura o envio e diz o que está errado', async () => {
    const tentar = async (nota: FakeNfe, doses = 5) => {
      const res = await guardar(admin, matriz, nfeXml(nota));
      expectStatus(res, 201);
      const envio = await enviar(admin, doses, nfeKey(nota.issuer, nota.number));
      expectProblem(envio, 422, 'stock.transfer_nfe_mismatch');
      return (envio.body as { errors: { path: string; message: string }[] }).errors.map((e) => e.message);
    };
    expect(await tentar(notaDeTransferencia(311, 4))).toEqual(['Lote LA1: a nota tem 4 doses e o envio tem 5 doses.']);
    const venda = notaDeTransferencia(312, 5);
    expect(await tentar({ ...venda, items: [{ ...venda.items![0], cfop: '5102' }] })).toEqual([
      'Item 1: o CFOP não é de transferência (6.152 ou 6.409).',
    ]);
    // A nota da Filial para a Matriz não serve ao envio da Matriz: a chave nem é da origem.
    const volta = notaDeTransferencia(313, 5, { issuer: cnpjFilial, recipient: cnpjMatriz });
    expectStatus(await guardar(admin, matriz, nfeXml(volta)), 201);
    expectProblem(await enviar(admin, 5, nfeKey(cnpjFilial, 313)), 422, 'stock.transfer_nfe_issuer_mismatch');
    const saldo = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockBalance.findFirstOrThrow({ where: { unitId: matriz, lotId: sup.loteId }, select: { onHand: true } }),
    );
    expect(saldo.onHand).toBe(20);
  });

  it('o banco recusa sozinho o envio sem o XML e a cobrança entre Matriz e Filial', async () => {
    const comoApp = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
      runInTenantTransaction(app, { tenantId: net.tenantId, userId: net.admin.id }, fn);
    const entidades = await inTenant(owner, net.tenantId, async (tx) => {
      const units = await tx.unit.findMany({ select: { id: true, legalEntityId: true } });
      return (id: string) => units.find((u) => u.id === id)!.legalEntityId;
    });
    const envio = (key: string) =>
      comoApp((tx) =>
        tx.stockTransfer.create({
          data: {
            tenantId: net.tenantId,
            number: 900,
            fromUnitId: matriz,
            toUnitId: filial,
            fromLegalEntityId: entidades(matriz),
            toLegalEntityId: entidades(filial),
            status: 'in_transit',
            dispatchedAt: new Date(),
            dispatchedBy: net.admin.id,
            dispatchTemperature: 5,
            nfeKey: key,
          },
        }),
      );
    expect(await dbError(envio(nfeKey(cnpjMatriz, 320)))).toMatch(/stock_transfer_nfe_xml/);

    expectStatus(await guardar(admin, matriz, nfeXml(notaDeTransferencia(321, 5))), 201);
    const enviada = transferencia(await enviar(admin, 5, nfeKey(cnpjMatriz, 321)), 201);
    const linha = enviada.lines[0]!.id;
    const movimento = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockTransferMovement.findFirstOrThrow({ where: { lineId: linha }, select: { movementId: true } }),
    );
    const cobranca = comoApp(
      (tx) => tx.$executeRaw`
        INSERT INTO intercompany_entries (tenant_id, kind, creditor_legal_entity_id, debtor_legal_entity_id,
          creditor_unit_id, debtor_unit_id, transfer_line_id, stock_movement_id, lot_id, doses, unit_cost, fee_per_dose,
          amount, competence, occurred_at, recorded_by)
        VALUES (${net.tenantId}::uuid, 'transfer', ${entidades(matriz)}::uuid, ${entidades(filial)}::uuid,
          ${matriz}::uuid, ${filial}::uuid, ${linha}::uuid, ${movimento.movementId}::uuid, ${sup.loteId}::uuid, 5, 1, 0,
          5, date_trunc('month', now() AT TIME ZONE 'America/Maceio')::date, now(), ${net.admin.id}::uuid)`,
    );
    expect(await dbError(cobranca)).toMatch(/mesma empresa não têm acerto/);
  });

  it('cancelar depois da nota abre a pendência, e a mesma nota em outro envio a encerra', async () => {
    expectStatus(await guardar(admin, matriz, nfeXml(notaDeTransferencia(331, 5))), 201);
    const key = nfeKey(cnpjMatriz, 331);
    const primeira = transferencia(await enviar(admin, 5, key), 201);
    const cancelada = transferencia(
      await admin.post(
        `/stock/transfers/${primeira.id}/cancel`,
        { version: primeira.version, reason: 'Caixa errada' },
        na(matriz),
      ),
    );
    expect(cancelada.fiscalIssues).toMatchObject([{ kind: 'cancelled', doses: 5, resolved: null }]);
    expect(cancelada.can.adjustNote).toBe(true);
    const pendentes = async () =>
      NfeDocumentPendingSchema.parse((await admin.get('/fiscal/nfe-documents/pending')).body).transferIssues.map(
        (i) => [i.transferNumber, i.issue.kind],
      );
    expect(await pendentes()).toEqual([[primeira.number, 'cancelled']]);

    transferencia(await enviar(admin, 5, key), 201);
    const depois = transferencia(await admin.get(`/stock/transfers/${primeira.id}`, na(matriz)));
    expect(depois.fiscalIssues[0]?.resolved).toMatchObject({ resolution: 'reused', nfeKey: null });
    expect(depois.can.adjustNote).toBe(false);
    expect(await pendentes()).toEqual([]);
  });

  it('a nota já cancelada na SEFAZ não serve para outro envio', async () => {
    expectStatus(await guardar(admin, matriz, nfeXml(notaDeTransferencia(335, 5))), 201);
    const key = nfeKey(cnpjMatriz, 335);
    const enviada = transferencia(await enviar(admin, 5, key), 201);
    const url = `/stock/transfers/${enviada.id}`;
    const cancelada = transferencia(
      await admin.post(`${url}/cancel`, { version: enviada.version, reason: 'Caixa errada' }, na(matriz)),
    );
    const ajustada = transferencia(
      await admin.post(
        `${url}/fiscal-issues/${cancelada.fiscalIssues[0]!.id}/resolve`,
        { resolution: 'note_cancelled' },
        na(matriz),
      ),
    );
    expect(ajustada.fiscalIssues[0]?.resolved?.resolution).toBe('note_cancelled');
    const recusa = await enviar(admin, 5, key);
    expectProblem(recusa, 422, 'stock.transfer_nfe_mismatch');
    expect(JSON.stringify(recusa.body)).toContain('NF-e cancelada');
  });

  it('perda em trânsito abre a pendência até alguém dizer como a nota foi ajustada', async () => {
    expectStatus(await guardar(admin, matriz, nfeXml(notaDeTransferencia(341, 5))), 201);
    const enviada = transferencia(await enviar(admin, 5, nfeKey(cnpjMatriz, 341)), 201);
    const url = `/stock/transfers/${enviada.id}`;
    const contada = transferencia(
      await aplFilial.post(
        `${url}/receive`,
        { version: enviada.version, temperature: 5, counts: [{ lineId: enviada.lines[0]!.id, doses: 3 }] },
        na(filial),
      ),
    );
    expect(contada.status).toBe('discrepancy');
    const resolvida = transferencia(
      await gerente.post(
        `${url}/resolve`,
        {
          version: contada.version,
          note: 'Frascos quebrados na viagem',
          lines: [{ lineId: enviada.lines[0]!.id, resolution: 'lost' }],
        },
        na(matriz),
      ),
    );
    expect(resolvida.fiscalIssues).toMatchObject([{ kind: 'lost', doses: 2, resolved: null }]);
    const pendencia = `${url}/fiscal-issues/${resolvida.fiscalIssues[0]!.id}/resolve`;
    // O Aplicador não ajusta a nota; a baixa pede a chave da nota nova, que não pode ser a da própria transferência.
    expectProblem(
      await aplFilial.post(pendencia, { resolution: 'note_cancelled' }, na(filial)),
      403,
      'access.forbidden',
    );
    expectProblem(await admin.post(pendencia, { resolution: 'loss_note' }, na(matriz)), 400, 'validation_failed');
    expectProblem(
      await admin.post(pendencia, { resolution: 'loss_note', nfeKey: enviada.nfeKey }, na(matriz)),
      400,
      'validation_failed',
    );
    const ajuste = { resolution: 'loss_note', nfeKey: nfeKey(cnpjMatriz, 342) };
    const ajustada = transferencia(await admin.post(pendencia, ajuste, na(matriz)));
    expect(ajustada.fiscalIssues[0]?.resolved).toMatchObject({ resolution: 'loss_note', nfeKey: ajuste.nfeKey });
    expectProblem(await admin.post(pendencia, ajuste, na(matriz)), 409, 'stock.transfer_issue_resolved');
    const auditoria = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({
        where: { action: 'stock.transfer_note_adjusted' },
        select: { changes: true },
      }),
    );
    expect(auditoria.changes).toMatchObject({ number: enviada.number, kind: 'lost', doses: 2 });
    expect(await divergencias()).toEqual([]);
  });

  // ---------------------------------------------------------------- insumos no envio (ADR-0054 §12)

  const SERINGA = { cfop: '6152', gtin: 'SEM GTIN', unit: 'CX', quantity: '2.0000', value: '20.00', lots: [] };
  /** A seringa da Matriz: 300 unidades a R$ 0,10. */
  const comSeringa = () => semearInsumo(admin, matriz, 'Seringa da Matriz', 300, '0.10');
  const enviarInsumo = (nfeKeyValue: string, corpo: object) =>
    admin.post('/stock/transfers', { fromUnitId: matriz, toUnitId: filial, nfeKey: nfeKeyValue, ...corpo }, na(matriz));
  const insumoEm = (unitId: string) =>
    inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntityId: true } });
      const saldo = await tx.consumableBalance.findFirst({ where: { unitId }, select: { onHand: true } });
      const custo = await tx.consumableCostPosition.findFirst({
        where: { legalEntityId: unit.legalEntityId },
        select: { quantity: true, value: true },
      });
      return [saldo?.onHand ?? 0, custo?.quantity ?? 0, custo?.value.toFixed(2) ?? '0.00'];
    });

  it('vacina e seringa na mesma nota: confere, chega em duas parcelas e leva o custo', async () => {
    const seringa = await comSeringa();
    const base = notaDeTransferencia(371, 5);
    expectStatus(await guardar(admin, matriz, nfeXml({ ...base, items: [...base.items!, SERINGA] })), 201);
    const key = nfeKey(cnpjMatriz, 371);
    const corpo = (quantity: number, noteItemNumber: number | null) => ({
      lines: [{ lotId: sup.loteId, doses: 5 }],
      temperature: 5,
      consumables: [{ consumableId: seringa, quantity, noteItemNumber }],
    });
    const mensagens = (res: Parameters<typeof expectProblem>[0]) =>
      (res.body as { errors: { message: string }[] }).errors.map((e) => e.message);
    const semItem = await enviarInsumo(key, corpo(200, null));
    expectProblem(semItem, 422, 'stock.transfer_nfe_mismatch');
    expect(mensagens(semItem)).toContain('Seringa da Matriz: escolha o item da nota que traz este insumo.');
    const errada = await enviarInsumo(key, corpo(199, 2));
    expectProblem(errada, 422, 'stock.transfer_nfe_mismatch');
    expect(mensagens(errada)).toEqual(['Seringa da Matriz: a nota tem 2 CX no item 2 e o envio tem 199 unidades.']);
    const semSaldo = await enviarInsumo(key, corpo(400, 2));
    expectProblem(semSaldo, 409, 'consumable.insufficient');
    expect(mensagens(semSaldo)).toEqual(['Seringa da Matriz: passa do saldo (300)']);
    expect(await insumoEm(matriz)).toEqual([300, 300, '30.00']);

    const enviada = transferencia(await enviarInsumo(key, corpo(200, 2)), 201);
    expect(enviada.consumables).toMatchObject([
      { consumable: { name: 'Seringa da Matriz', unit: 'unit' }, quantitySent: 200, quantityReceived: null },
    ]);
    expect(await insumoEm(matriz)).toEqual([100, 100, '10.00']);

    const url = `/stock/transfers/${enviada.id}`;
    const cega = transferencia(await aplFilial.get(url, na(filial)));
    expect(cega.consumables[0]?.quantitySent).toBeNull();
    const contar = (version: number, doses: number, quantity: number, over: object = {}) =>
      aplFilial.post(
        `${url}/receive`,
        {
          version,
          temperature: 5,
          counts: [{ lineId: cega.lines[0]!.id, doses }],
          consumables: [{ lineId: cega.consumables[0]!.id, quantity }],
          ...over,
        },
        na(filial),
      );
    expectProblem(await contar(cega.version, 5, 200, { consumables: [] }), 422, 'stock.transfer_counts_incomplete');
    expectProblem(await contar(cega.version, 5, 201), 422, 'stock.transfer_count_above_sent');
    expectProblem(await contar(cega.version, 5, 200, { temperature: null }), 400, 'validation_failed');
    const parcial = transferencia(await contar(cega.version, 0, 120, { partial: true }));
    expect(parcial).toMatchObject({ status: 'in_transit', consumables: [{ quantityReceived: 120 }] });
    expect(parcial.can.cancel).toBe(false);
    const final = transferencia(await contar(parcial.version, 5, 80, { partial: false }));
    expect(final).toMatchObject({
      status: 'received',
      fiscalIssues: [],
      consumables: [{ quantitySent: 200, quantityReceived: 200 }],
    });
    expect(await insumoEm(filial)).toEqual([200, 200, '20.00']);
    expect(await divergencias()).toEqual([]);

    // No razão da Matriz, a saída aponta a transferência e não se estorna avulsa.
    const movimentos = ConsumableMovementPageSchema.parse(
      (await admin.get(`/stock/consumables/movements?unitId=${matriz}`, na(matriz))).body,
    );
    const saida = movimentos.items[0]!;
    expect(saida).toMatchObject({
      kind: 'transfer_out',
      quantity: -200,
      totalCost: '20.00',
      transfer: { id: enviada.id, number: enviada.number },
      canReverse: false,
    });
    expectProblem(
      await admin.post(`/stock/consumables/movements/${saida.id}/reverse`, { reason: 'Teste' }, na(matriz)),
      409,
      'consumable.not_reversible',
    );
  });

  it('só insumos: sem temperatura, com a diferença resolvida e a pendência da nota', async () => {
    const seringa = await comSeringa();
    const nota = notaDeTransferencia(381, 0, { items: [{ ...SERINGA, unit: 'UN', quantity: '50.0000' }] });
    expectStatus(await guardar(admin, matriz, nfeXml(nota)), 201);
    const enviada = transferencia(
      await enviarInsumo(nfeKey(cnpjMatriz, 381), {
        consumables: [{ consumableId: seringa, quantity: 50, noteItemNumber: 1 }],
      }),
      201,
    );
    expect(enviada).toMatchObject({ dispatchTemperature: null, lines: [] });
    const url = `/stock/transfers/${enviada.id}`;
    const linha = enviada.consumables[0]!.id;
    const contada = transferencia(
      await aplFilial.post(
        `${url}/receive`,
        { version: enviada.version, consumables: [{ lineId: linha, quantity: 45 }] },
        na(filial),
      ),
    );
    expect(contada).toMatchObject({ status: 'discrepancy', arrivalTemperature: null, arrivalOutOfRange: false });
    const resolver = (corpo: object) =>
      gerente.post(`${url}/resolve`, { version: contada.version, note: 'Caixa aberta', ...corpo }, na(matriz));
    expectProblem(
      await resolver({ lines: [{ lineId: linha, resolution: 'lost' }] }),
      422,
      'stock.transfer_resolution_invalid',
    );
    const resolvida = transferencia(await resolver({ consumables: [{ lineId: linha, resolution: 'lost' }] }));
    expect(resolvida).toMatchObject({
      status: 'resolved',
      consumables: [{ quantityReceived: 45, resolution: 'lost' }],
      fiscalIssues: [{ kind: 'lost', doses: 0, consumables: 1, resolved: null }],
    });
    expect(await insumoEm(matriz)).toEqual([250, 250, '25.00']);
    expect(await insumoEm(filial)).toEqual([45, 45, '4.50']);
    expect(await divergencias()).toEqual([]);
  });

  it('a falta encontrada entra no destino, a que ficou volta à origem e o cancelamento devolve tudo', async () => {
    const seringa = await comSeringa();
    const enviarCom = async (number: number) => {
      const nota = notaDeTransferencia(number, 0, { items: [{ ...SERINGA, unit: 'UN', quantity: '50.0000' }] });
      expectStatus(await guardar(admin, matriz, nfeXml(nota)), 201);
      return transferencia(
        await enviarInsumo(nfeKey(cnpjMatriz, number), {
          consumables: [{ consumableId: seringa, quantity: 50, noteItemNumber: 1 }],
        }),
        201,
      );
    };
    const comFalta = async (number: number, resolution: 'found' | 'returned') => {
      const enviada = await enviarCom(number);
      const [url, lineId] = [`/stock/transfers/${enviada.id}`, enviada.consumables[0]!.id];
      const contada = transferencia(
        await aplFilial.post(
          `${url}/receive`,
          { version: enviada.version, consumables: [{ lineId, quantity: 40 }] },
          na(filial),
        ),
      );
      return transferencia(
        await gerente.post(
          `${url}/resolve`,
          { version: contada.version, note: 'Conferido de novo', consumables: [{ lineId, resolution }] },
          na(matriz),
        ),
      );
    };
    expect((await comFalta(391, 'found')).fiscalIssues).toEqual([]);
    expect((await comFalta(392, 'returned')).fiscalIssues).toMatchObject([
      { kind: 'returned', doses: 0, consumables: 1 },
    ]);
    expect(await insumoEm(matriz)).toEqual([210, 210, '21.00']);
    expect(await insumoEm(filial)).toEqual([90, 90, '9.00']);

    const terceira = await enviarCom(393);
    expect(await insumoEm(matriz)).toEqual([160, 160, '16.00']);
    const cancelada = transferencia(
      await admin.post(
        `/stock/transfers/${terceira.id}/cancel`,
        { version: terceira.version, reason: 'Motorista não veio' },
        na(matriz),
      ),
    );
    expect(cancelada.fiscalIssues).toMatchObject([{ kind: 'cancelled', doses: 0, consumables: 1 }]);
    expect(await insumoEm(matriz)).toEqual([210, 210, '21.00']);
    expect(await divergencias()).toEqual([]);
  });

  it('entre empresas diferentes, o envio com insumo é recusado antes de olhar a nota', async () => {
    const seringa = await comSeringa();
    await inTenant(owner, net.tenantId, async (tx) => {
      const { legalEntityId } = await tx.unit.findUniqueOrThrow({
        where: { id: filial },
        select: { legalEntityId: true },
      });
      await tx.legalEntity.update({ where: { id: legalEntityId }, data: { cnpj: cnpjFrom('452317890001') } });
    });
    const recusa = await enviarInsumo(nfeKey(cnpjMatriz, 399), {
      consumables: [{ consumableId: seringa, quantity: 1 }],
    });
    expectProblem(recusa, 422, 'stock.transfer_consumables_other_company');
  });

  it('guarda uma vez só, cifrado, e recusa o que não é da unidade', async () => {
    const nota: FakeNfe = {
      issuer: sup.fornecedorCnpj,
      recipient: cnpjMatriz,
      number: 351,
      items: [{ taxes: FULL_TAXES }],
    };
    const xml = nfeXml(nota);
    const primeira = NfeDocumentStoredSchema.parse((await guardar(admin, matriz, xml)).body);
    expect(primeira).toMatchObject({ kind: 'purchase', created: true });
    // O mesmo arquivo, e o mesmo conteúdo salvo com outros espaços: a mesma nota.
    for (const again of [xml, xml.replace('<emit>', '\n  <emit>')]) {
      expect((await guardar(admin, matriz, again)).body).toMatchObject({ id: primeira.id, created: false });
    }
    expectProblem(await guardar(admin, matriz, nfeXml({ ...nota, total: '99.00' })), 409, 'fiscal.nfe_key_conflict');
    expectProblem(await guardar(admin, filial, nfeXml({ ...nota, number: 352 })), 422, 'fiscal.nfe_other_recipient');
    expectProblem(
      await guardar(admin, matriz, nfeXml({ ...nota, number: 353, status: null })),
      422,
      'fiscal.nfe_not_authorized',
    );
    expectProblem(await guardar(admin, matriz, 'não é um XML'), 422, 'fiscal.nfe_file_invalid');
    expectProblem(
      await guardar(admin, matriz, nfeXml({ ...nota, issuer: cnpjMatriz, number: 354 })),
      422,
      'fiscal.nfe_file_invalid',
    );
    // O Aplicador da Filial não envia nota pela Matriz.
    expectProblem(await guardar(aplFilial, matriz, xml), 403, 'access.unit_not_allowed');

    const linha = await inTenant(owner, net.tenantId, (tx) =>
      tx.nfeDocument.findFirstOrThrow({ where: { id: primeira.id }, select: { xmlSealed: true } }),
    );
    expect(Buffer.from(linha.xmlSealed).includes(Buffer.from('infNFe'))).toBe(false);

    const detalhe = NfeDocumentDetailSchema.parse((await admin.get(`/fiscal/nfe-documents/${primeira.id}`)).body);
    expect(detalhe).toMatchObject({
      situation: 'pending',
      total: '100.00',
      issuerState: 'AL',
      issuerTaxRegime: '3',
      link: null,
      items: [
        {
          ncm: '30024120',
          icms: { code: '10', rate: '19', amount: '19.00' },
          pis: { code: '01', rate: '1.65', amount: '1.65' },
          ibsCbs: { cst: '000', classCode: '000001', ibsAmount: '0.10', cbsAmount: '0.90' },
        },
      ],
    });
    const baixado = await admin.get(`/fiscal/nfe-documents/${primeira.id}/xml`, {
      headers: { 'X-Unit-Id': matriz },
    });
    expectStatus(baixado, 200);
    expect(baixado.headers['content-disposition']).toBe(`attachment; filename="nfe-${primeira.accessKey}.xml"`);
    const corpo = Buffer.isBuffer(baixado.body) ? baixado.body.toString('utf8') : baixado.text;
    expect(corpo).toBe(xml);
  });

  it('a compra entra ligada à nota; na Filial, só com o motivo, e nunca com a nota da própria rede', async () => {
    const dia = new Date(t.clock.now().getTime() - 86_400_000).toISOString().slice(0, 10);
    const validade = new Date(t.clock.now().getTime() + 365 * 86_400_000).toISOString().slice(0, 10);
    const compra = (unitId: string, recipient: string, number: number, over: object = {}) => ({
      unitId,
      supplierId: sup.fornecedorId,
      invoice: {
        accessKey: nfeKey(sup.fornecedorCnpj, number),
        number,
        series: 1,
        issuedOn: dia,
        issuerCnpj: sup.fornecedorCnpj,
        recipientCnpj: recipient,
        total: '100.00',
      },
      arrivalTemperatureC: 5,
      withoutOrderReason: 'Compra sintética',
      items: [
        {
          productId: sup.apresentacaoId,
          commercialUnit: 'pack',
          quantity: 1,
          invoiceItemNumber: 1,
          costs: { product: '100.00' },
          lots: [{ lotNumber: 'NOVO1', expiresOn: validade, doses: 10 }],
        },
      ],
      ...over,
    });
    const nota = (recipient: string, number: number): FakeNfe => ({
      issuer: sup.fornecedorCnpj,
      recipient,
      number,
      issuedOn: dia,
    });
    const opcoes = async (unitId: string, issuer: string) =>
      StockReceiptOptionsSchema.parse(
        (await admin.get(`/stock/receipts/options?unitId=${unitId}&issuerCnpj=${issuer}`)).body,
      );
    expect(await opcoes(matriz, sup.fornecedorCnpj)).toMatchObject({ branchPurchase: null, ownNote: false });
    expect(await opcoes(filial, sup.fornecedorCnpj)).toMatchObject({
      branchPurchase: { headOfficeUnit: expect.any(String) as string },
      ownNote: false,
    });
    expect((await opcoes(filial, cnpjMatriz)).ownNote).toBe(true);

    // Com o XML guardado, a data, o total e o custo do item são os da nota.
    expectStatus(await guardar(admin, matriz, nfeXml(nota(cnpjMatriz, 361))), 201);
    const errada = compra(matriz, cnpjMatriz, 361);
    const recusa = await admin.post(
      '/stock/receipts',
      {
        ...errada,
        invoice: { ...errada.invoice, total: '90.00' },
        items: [{ ...errada.items[0], costs: { product: '90.00' } }],
      },
      na(matriz),
    );
    expectProblem(recusa, 422, 'stock.receipt_xml_mismatch');
    expect((recusa.body as { errors: { path: string }[] }).errors.map((e) => e.path)).toEqual([
      'invoice.total',
      'items.0.costs.product',
    ]);
    const entrou = await admin.post('/stock/receipts', errada, na(matriz));
    expectStatus(entrou, 201);
    const recebimento = StockReceiptSchema.parse(entrou.body);
    expect(recebimento).toMatchObject({ xmlStored: true, branchReason: null });
    const lista = NfeDocumentPageSchema.parse((await admin.get('/fiscal/nfe-documents?situation=linked')).body);
    expect(lista.items).toMatchObject([{ number: 361, link: { type: 'receipt', id: recebimento.id } }]);
    expect(
      NfeDocumentPageSchema.parse((await admin.get('/fiscal/nfe-documents?situation=pending')).body).items,
    ).toEqual([]);

    // Um item da nota dividido em duas entradas: só a primeira leva o número dele, e o custo somado é o da nota.
    expectStatus(await guardar(admin, matriz, nfeXml(nota(cnpjMatriz, 365))), 201);
    const dividida = compra(matriz, cnpjMatriz, 365);
    const parte = (product: string, lotNumber: string, over: object = {}) => ({
      ...dividida.items[0],
      costs: { product },
      lots: [{ lotNumber, expiresOn: validade, doses: 10 }],
      ...over,
    });
    const resto = parte('40.00', 'NOVO3', { invoiceItemNumber: null });
    expectProblem(
      await admin.post('/stock/receipts', { ...dividida, items: [parte('101.00', 'NOVO2')] }, na(matriz)),
      422,
      'stock.receipt_xml_mismatch',
    );
    expectStatus(
      await admin.post('/stock/receipts', { ...dividida, items: [parte('60.00', 'NOVO2'), resto] }, na(matriz)),
      201,
    );

    // Filial: o aviso pede o motivo, que fica gravado. Sem o XML, a entrada fica nas pendências.
    const naFilial = compra(filial, cnpjFilial, 362);
    expectProblem(
      await admin.post('/stock/receipts', naFilial, na(filial)),
      422,
      'stock.receipt_branch_reason_required',
    );
    const comMotivo = await admin.post(
      '/stock/receipts',
      { ...naFilial, branchReason: 'Compra de urgência na Filial' },
      na(filial),
    );
    expectStatus(comMotivo, 201);
    expect(comMotivo.body).toMatchObject({ branchReason: 'Compra de urgência na Filial', xmlStored: false });
    const pendencias = NfeDocumentPendingSchema.parse(
      (await admin.get(`/fiscal/nfe-documents/pending?unitId=${filial}`)).body,
    );
    expect(pendencias.receiptsWithoutXml.map((r) => r.invoiceNumber)).toEqual([362]);
    // Depois de enviar o XML, a pendência sai.
    expectStatus(await guardar(admin, filial, nfeXml(nota(cnpjFilial, 362))), 201);
    expect(
      NfeDocumentPendingSchema.parse((await admin.get(`/fiscal/nfe-documents/pending?unitId=${filial}`)).body)
        .receiptsWithoutXml,
    ).toEqual([]);

    // Nota emitida pela própria rede não é compra.
    const interno = await admin.post(
      '/suppliers',
      { cnpj: cnpjMatriz, corporateName: 'Matriz como fornecedora' },
      chave(),
    );
    expectStatus(interno, 201);
    const propria = compra(filial, cnpjFilial, 363, {
      supplierId: (interno.body as { id: string }).id,
      branchReason: 'Teste da nota própria',
    });
    expectProblem(
      await admin.post(
        '/stock/receipts',
        {
          ...propria,
          invoice: { ...propria.invoice, issuerCnpj: cnpjMatriz, accessKey: nfeKey(cnpjMatriz, 363) },
        },
        na(filial),
      ),
      422,
      'stock.receipt_own_note',
    );
  });

  it('o gerente vê as notas do CNPJ dele, e a transferência em viagem fica cega para quem conta no destino', async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const gerenteFilial = (
      await createUser(t, admin, { memberships: [{ roleId: roles.unit_manager, unitId: filial }] }, { login: true })
    ).browser!;
    expectStatus(await guardar(admin, matriz, nfeXml(notaDeTransferencia(371, 5))), 201);
    const compra = { issuer: sup.fornecedorCnpj, recipient: cnpjMatriz, number: 372 };
    const guardada = await guardar(admin, matriz, nfeXml(compra));
    const enviada = transferencia(await enviar(admin, 5, nfeKey(cnpjMatriz, 371)), 201);

    const pagina = NfeDocumentPageSchema.parse((await gerenteFilial.get('/fiscal/nfe-documents', na(filial))).body);
    expect(pagina.items).toMatchObject([{ number: 371, blind: true, total: null, itemCount: null }]);
    const id = pagina.items[0]!.id;
    const cega = NfeDocumentDetailSchema.parse(
      (await gerenteFilial.get(`/fiscal/nfe-documents/${id}`, na(filial))).body,
    );
    expect(cega).toMatchObject({ blind: true, items: [], totals: null });
    expectProblem(await gerenteFilial.get(`/fiscal/nfe-documents/${id}/xml`, na(filial)), 409, 'fiscal.nfe_blind');
    // A compra da Matriz não aparece para o gerente da Filial.
    expectProblem(
      await gerenteFilial.get(`/fiscal/nfe-documents/${(guardada.body as { id: string }).id}`, na(filial)),
      404,
      'resource.not_found',
    );
    transferencia(
      await gerenteFilial.post(
        `/stock/transfers/${enviada.id}/receive`,
        { version: enviada.version, temperature: 5, counts: [{ lineId: enviada.lines[0]!.id, doses: 5 }] },
        na(filial),
      ),
    );
    const aberta = NfeDocumentDetailSchema.parse(
      (await gerenteFilial.get(`/fiscal/nfe-documents/${id}`, na(filial))).body,
    );
    expect(aberta).toMatchObject({ blind: false, total: '5.00' });
    expect(aberta.items).toHaveLength(1);
    // Paginação estável, da emissão mais recente para a mais antiga.
    const um = NfeDocumentPageSchema.parse((await admin.get('/fiscal/nfe-documents?limit=1')).body);
    const dois = NfeDocumentPageSchema.parse(
      (await admin.get(`/fiscal/nfe-documents?limit=1&cursor=${encodeURIComponent(um.nextCursor!)}`)).body,
    );
    expect([um, dois].flatMap((p) => p.items.map((i) => i.number)).sort()).toEqual([371, 372]);
    expect(dois.nextCursor).toBeNull();
    expectNoInternalFields(gerenteFilial.responses);
  });
});
