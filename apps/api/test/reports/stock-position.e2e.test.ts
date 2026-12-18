import { addDays, localDateTimeOf, nfeAccessKeyCheckDigit, type ReportTable, ReportTableSchema } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const NCM = '30024120';
const NCM_TELA = '3002.41.20';
const chaveNfe = (cnpj: string, numero: number): string => {
  const first43 = `272612${cnpj}55001${String(numero).padStart(9, '0')}112345678`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

/**
 * Estoque em uma data (ADR-0052, etapa 0). Quatro unidades, com dados sintéticos:
 * - MCZ-01: uma nota sem NCM (20 doses a R$ 1,00) e uma com NCM (10 doses a R$ 100,00);
 * - REC-01 (mesmo CNPJ): 3 doses recebidas da MCZ-01 por transferência; mais 2 enviadas e ainda em trânsito;
 * - FOR-01 (outro CNPJ): 1 dose recebida da MCZ-01;
 * - SSA-01: só o saldo inicial, com um lote completo e três linhas de cadastro pendente (o caso da implantação).
 */
describe('Estoque em uma data (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let recepcao: TestBrowser;
  let sup: Suprimentos;
  let hoje: string;
  let [mcz, rec, ssa, fortaleza] = ['', '', '', ''];
  let loteNcm: string;
  let chaveNcm: string;

  const unidade = (codigo: string) => net.units.find((u) => u.code === codigo)!.id;
  const na = (unitId: string) => ({ headers: { ...chave().headers, 'X-Unit-Id': unitId } });
  const posicao = async (filtros: string, nav = admin): Promise<ReportTable> => {
    const res = await nav.get(`/reports/stock-position?${filtros}`, na(mcz));
    expectStatus(res, 200);
    return ReportTableSchema.parse(res.body);
  };
  const doLote = (tabela: ReportTable, unitId: string, lotId: string) =>
    tabela.rows.find((row) => row.key === `${unitId}:${lotId}`)?.values;

  const receber = async (numero: number, preco: string, ncm: string | null) => {
    const me = (await admin.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] };
    const accessKey = chaveNfe(sup.fornecedorCnpj, numero);
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId: mcz,
        supplierId: sup.fornecedorId,
        invoice: {
          accessKey,
          number: numero,
          series: 1,
          issuedOn: addDays(hoje, -1),
          issuerCnpj: sup.fornecedorCnpj,
          recipientCnpj: me.units.find((u) => u.id === mcz)!.legalEntityCnpj,
          total: preco,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Teste do estoque em uma data',
        items: [
          {
            productId: sup.apresentacaoId,
            commercialUnit: 'dose',
            quantity: 10,
            costs: { product: preco },
            ...(ncm ? { ncm } : {}),
            lots: [{ lotNumber: 'NCM-1', expiresOn: addDays(hoje, 300), doses: 10 }],
          },
        ],
      },
      na(mcz),
    );
    expectStatus(res, 201);
    const corpo = res.body as { id: string; items: { lots: { lot: { id: string } }[] }[] };
    return { id: corpo.id, loteId: corpo.items[0]!.lots[0]!.lot.id, accessKey };
  };

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    [mcz, rec, ssa, fortaleza] = ['MCZ-01', 'REC-01', 'SSA-01', 'FOR-01'].map(unidade) as [
      string,
      string,
      string,
      string,
    ];
    hoje = localDateTimeOf(t.clock.now(), 'America/Maceio').date;
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    const comNcm = await receber(950, '1000.00', NCM);
    loteNcm = comNcm.loteId;
    chaveNcm = comNcm.accessKey;

    // Transferências: 3 doses que chegaram, 2 que ficaram na estrada e 1 que foi para o outro CNPJ, com a NF-e dela.
    expectStatus(await admin.patch('/finance/intercompany/settings', { version: 0, crossEntityEnabled: true }), 200);
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { browser: outroCnpj } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.vaccinator, unitId: fortaleza }] },
      { login: true },
    );
    const cnpjs = (await admin.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] };
    const cnpjMcz = cnpjs.units.find((u) => u.id === mcz)!.legalEntityCnpj;
    for (const [para, doses, quemRecebe] of [
      [rec, 3, gerente],
      [rec, 2, null],
      [fortaleza, 1, outroCnpj],
    ] as const) {
      const enviada = await admin.post(
        '/stock/transfers',
        {
          fromUnitId: mcz,
          toUnitId: para,
          lines: [{ lotId: loteNcm, doses }],
          temperature: 5,
          ...(para === fortaleza ? { nfeKey: chaveNfe(cnpjMcz, 777) } : {}),
        },
        na(mcz),
      );
      expectStatus(enviada, 201);
      const tr = enviada.body as { id: string; version: number; lines: { id: string }[] };
      // Quem envia não confirma a chegada.
      if (quemRecebe)
        expectStatus(
          await quemRecebe.post(
            `/stock/transfers/${tr.id}/receive`,
            { version: tr.version, temperature: 5, counts: [{ lineId: tr.lines[0]!.id, doses }] },
            na(para),
          ),
          200,
        );
    }

    // O saldo inicial da unidade nova: só o administrador na rede, então ele mesmo aprova (exceção da implantação).
    const abertura = await admin.post(
      '/stock/openings',
      {
        unitId: ssa,
        reason: 'Implantação do estoque (carga sintética)',
        lines: [
          {
            productId: sup.apresentacaoId,
            lotNumber: 'INI-1',
            expiresOn: addDays(hoje, 200),
            doses: 5,
            unitCostPerDose: '20.00',
          },
        ],
        pendingLines: [
          {
            vaccineId: sup.vacinaId,
            sourceDescription: 'Vacina antiga com lote',
            lotNumber: 'HAA-77',
            expiresOn: addDays(hoje, 100),
            doses: 3,
            unitCostPerDose: '169.00',
          },
          { vaccineId: sup.vacinaId, sourceDescription: 'Vacina antiga sem custo', doses: 2 },
          { vaccineId: sup.vacinaId, sourceDescription: 'Vacina antiga sem lote', doses: 9, unitCostPerDose: '399.00' },
        ],
      },
      na(ssa),
    );
    expectStatus(abertura, 201);
    expectStatus(
      await admin.post(`/stock/requests/${(abertura.body as { id: string }).id}/approve`, { reason: null }, na(ssa)),
      200,
    );
  }, 60_000);

  afterAll(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses, ...recepcao.responses]);
    await t.close();
    await owner.$disconnect();
  });

  it('cada lote traz o CNPJ, a nota, o NCM, o custo e o valor', async () => {
    const tabela = await posicao(`to=${hoje}&unitIds=${mcz}`);
    expect(tabela.query).toMatchObject({ from: hoje, to: hoje, groupBy: 'lot' });
    expect(doLote(tabela, mcz, loteNcm)).toMatchObject({
      lot: 'NCM-1',
      origin: 'Nota de entrada',
      ncm: NCM_TELA,
      supplier: sup.fornecedorNome,
      invoices: '950/1',
      invoiceKeys: chaveNcm.replace(/(.{4})(?=.)/g, '$1 '),
      // 10 recebidas, 4 transferidas e 2 em trânsito.
      onHand: 4,
      unitCost: '100.00',
      cost: '400.00',
    });
    expect(doLote(tabela, mcz, sup.loteId)).toMatchObject({ ncm: null, onHand: 20, unitCost: '1.00', cost: '20.00' });
    expect(tabela.totals).toMatchObject({ onHand: 24, cost: '420.00', unitCost: null });
    expect(tabela.notes.join(' ')).toContain('2 doses em trânsito');
  });

  it('a dose transferida mostra a nota de origem, e avisa quando a nota é de outro CNPJ', async () => {
    const mesmoCnpj = await posicao(`to=${hoje}&unitIds=${rec}`);
    expect(mesmoCnpj.rows).toHaveLength(1);
    expect(doLote(mesmoCnpj, rec, loteNcm)).toMatchObject({ origin: 'Nota de entrada', invoices: '950/1', onHand: 3 });
    // O aviso do que está em trânsito sai na unidade que enviou, uma vez só.
    expect(mesmoCnpj.notes.join(' ')).not.toContain('em trânsito');
    expect(doLote(await posicao(`to=${hoje}&unitIds=${fortaleza}`), fortaleza, loteNcm)).toMatchObject({
      origin: 'Nota de entrada de outro CNPJ',
      invoices: '950/1',
      ncm: NCM_TELA,
      onHand: 1,
      cost: '100.00',
    });
  });

  it('o saldo inicial com cadastro pendente entra, mesmo sem lote no razão', async () => {
    const tabela = await posicao(`to=${hoje}&unitIds=${ssa}`);
    const por = (apresentacao: string) => tabela.rows.find((row) => row.values.product === apresentacao)!.values;
    expect(tabela.rows).toHaveLength(4);
    expect(por(sup.apresentacaoNome)).toMatchObject({ origin: 'Saldo inicial', lot: 'INI-1', cost: '100.00' });
    expect(por('Vacina antiga com lote')).toMatchObject({
      origin: 'Saldo inicial (cadastro pendente)',
      lot: 'HAA-77',
      expiresOn: addDays(hoje, 100),
      manufacturer: null,
      invoices: null,
      cost: '507.00',
    });
    expect(por('Vacina antiga sem custo')).toMatchObject({ lot: null, unitCost: null, cost: '0.00' });
    expect(tabela.totals).toMatchObject({ onHand: 19, cost: '4198.00' });
    expect(tabela.notes.join(' ')).toContain('14 doses do saldo inicial ainda com cadastro pendente');
    expect(tabela.notes.join(' ')).toContain('sem custo de entrada');
  });

  it('os agrupamentos somam o mesmo total, e o NCM que falta fica à vista', async () => {
    const porLote = await posicao(`to=${hoje}`);
    for (const grupo of ['ncm', 'vaccine', 'legal_entity', 'unit']) {
      const tabela = await posicao(`to=${hoje}&groupBy=${grupo}`);
      expect(tabela.totals).toMatchObject({
        lots: porLote.rows.length,
        onHand: porLote.totals!.onHand,
        cost: porLote.totals!.cost,
      });
    }
    const porNcm = await posicao(`to=${hoje}&groupBy=ncm`);
    expect(porNcm.rows.map((row) => [row.values.ncm, row.values.onHand, row.values.cost])).toEqual([
      [NCM_TELA, 8, '800.00'],
      ['Não informado', 39, '4218.00'],
    ]);
  });

  it('a data é obrigatória, única e nunca futura', async () => {
    const caminho = '/reports/stock-position';
    for (const filtros of ['', `?from=${hoje}&to=${hoje}`, `?to=${addDays(hoje, 1)}`, `?to=${hoje}&groupBy=day`])
      expectProblem(await admin.get(`${caminho}${filtros}`, na(mcz)), 400, 'validation_failed');
    expect((await posicao(`to=${addDays(hoje, -1)}`)).rows).toEqual([]);
  });

  it('a planilha e o CSV são auditados; a Recepção não lê, e o Gerente só lê as unidades dele', async () => {
    const planilha = await gerente.get(`/reports/stock-position/spreadsheet?to=${hoje}&unitIds=${mcz}`, na(mcz));
    expectStatus(planilha, 200);
    ReportTableSchema.parse(planilha.body);
    const csv = await gerente.get(`/reports/stock-position/export?to=${hoje}&unitIds=${mcz}`, na(mcz));
    expectStatus(csv, 200);
    expect(csv.headers['content-disposition']).toBe(`attachment; filename="estoque-em-uma-data_${hoje}.csv"`);
    expect(csv.text).toContain(`\r\nPosição em;${hoje.split('-').reverse().join('/')}\r\n`);
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'report.exported' } }),
    );
    expect(eventos.map((e) => (e.changes as { format: string }).format).sort()).toEqual(['csv', 'spreadsheet']);
    expectProblem(
      await gerente.get(`/reports/stock-position?to=${hoje}&unitIds=${ssa}`, na(mcz)),
      403,
      'access.unit_not_allowed',
    );
    expectProblem(await recepcao.get(`/reports/stock-position?to=${hoje}`), 403, 'access.forbidden');
    expectProblem(await recepcao.get(`/reports/stock-position/spreadsheet?to=${hoje}`), 403, 'access.forbidden');
  });

  it('o que acontece depois da data não muda a posição, nem o custo', async () => {
    const ontem = addDays(hoje, -1);
    const antes = await posicao(`to=${hoje}&unitIds=${mcz}`);
    // O razão grava o instante do banco: o dono da base recua tudo um dia, e a nota nova entra hoje, do mesmo lote e
    // quatro vezes mais cara.
    await inTenant(owner, net.tenantId, async (tx) => {
      for (const tabela of ['stock_movements', 'stock_receipts', 'stock_transfers'])
        await tx.$executeRawUnsafe(`ALTER TABLE ${tabela} DISABLE TRIGGER USER`);
      await tx.$executeRaw`UPDATE stock_movements SET recorded_at = recorded_at - interval '1 day'`;
      await tx.$executeRaw`UPDATE stock_receipts SET received_at = received_at - interval '1 day'`;
      await tx.$executeRaw`UPDATE stock_transfers SET dispatched_at = dispatched_at - interval '1 day'`;
      for (const tabela of ['stock_movements', 'stock_receipts', 'stock_transfers'])
        await tx.$executeRawUnsafe(`ALTER TABLE ${tabela} ENABLE TRIGGER USER`);
    });
    await receber(951, '4000.00', NCM);

    const depois = await posicao(`to=${ontem}&unitIds=${mcz}`);
    expect(depois.rows).toEqual(antes.rows);
    expect(depois.totals).toEqual(antes.totals);
    expect(depois.notes[0]).toBe('A posição é a do fim do dia, no fuso de cada unidade.');
    expect(depois.notes.join(' ')).toContain('2 doses em trânsito');
    // Hoje entram as 10 doses novas, pela média das duas notas.
    expect(doLote(await posicao(`to=${hoje}&unitIds=${mcz}`), mcz, loteNcm)).toMatchObject({
      invoices: '950/1; 951/1',
      onHand: 14,
      unitCost: '250.00',
      cost: '3500.00',
    });
  });
});
