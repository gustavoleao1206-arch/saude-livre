import {
  addDays,
  ApplicationOptionsSchema,
  CashSessionCurrentSchema,
  localDateTimeOf,
  PackageDemandSchema,
  PackageReportSchema,
  ratePercent,
  ReportCatalogSchema,
  ReportOptionsSchema,
  type ReportTable,
  ReportTableSchema,
} from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { diaAberto, semearAgenda } from '../support/appointments.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import { cadastrarEEntrar, criarPapel } from '../isolation/support.js';

/**
 * M12 Relatórios, C-30b (ADR-0021; `.ai/architecture/M12-relatorios.md`, seção 16.9): os números de cada relatório
 * contra uma massa conhecida, a regra S1 do caixa, o acesso por papel e por unidade, a exportação auditada (sem o
 * conteúdo) e o limite por hora (sl_test).
 */
describe('Relatórios: catálogo, tabela, exportação e acesso (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let recepcao: TestBrowser;
  let mcz: string;
  let hoje: string;
  let lugar: { uf: string; city: string };
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;
  let gerenteNome: string;
  let aplicacaoId: string;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': mcz } });
  const periodo = () => `from=${addDays(hoje, -30)}&to=${hoje}`;
  const tabela = async (nav: TestBrowser, caminho: string): Promise<ReportTable> => {
    const res = await nav.get(`/reports/${caminho}`, na());
    expectStatus(res, 200);
    return ReportTableSchema.parse(res.body);
  };
  const linha = (table: ReportTable, coluna: string, valor: string) => {
    const found = table.rows.find((row) => row.values[coluna] === valor);
    if (!found) throw new Error(`Sem a linha ${coluna} = ${valor}: ${JSON.stringify(table.rows)}`);
    return found.values;
  };
  const exportacoes = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'report.exported' }, orderBy: { occurredAt: 'asc' } }),
    );

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    mcz = net.manager.unitIds[0]!;
    const unidade = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } }));
    hoje = localDateTimeOf(t.clock.now(), unidade.timezone).date;
    lugar = { uf: unidade.uf, city: unidade.city };
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    com = await semearComercial(admin, 'A', mcz, unidade.legalEntityId, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    gerenteNome = ((await gerente.get('/me')).body as { user: { name: string } }).user.name;

    // Uma dose aplicada pelo Gerente (do direito da venda semeada) e uma perda de 1 dose do lote, dentro do limite.
    const opcoes = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${mcz}&entitlementId=${com.direitoId}`, na())).body,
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
    aplicacaoId = (aplicada.body as { id: string }).id;
    expectStatus(
      await gerente.post('/stock/losses', { unitId: mcz, lotId: sup.loteId, doses: 1, reason: 'broken' }, na()),
      201,
    );
  });

  afterAll(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses, ...recepcao.responses]);
    await t.close();
    await owner.$disconnect();
  });

  it('catálogo: o Gerente vê e exporta nas próprias unidades; a Recepção não vê', async () => {
    const res = await gerente.get('/reports/catalog', na());
    expectStatus(res, 200);
    const catalogo = ReportCatalogSchema.parse(res.body);
    expect(catalogo.items).toHaveLength(14); // 9, os 4 sanitários (ADR-0045) e o estoque em uma data (ADR-0052)
    for (const item of catalogo.items) {
      expect([...item.unitIds].sort()).toEqual([...net.manager.unitIds].sort());
      expect([...item.exportUnitIds].sort()).toEqual([...net.manager.unitIds].sort());
    }
    const doAdmin = ReportCatalogSchema.parse((await admin.get('/reports/catalog')).body);
    expect(doAdmin.items[0]!.unitIds).toHaveLength(net.units.length);
    expectProblem(await recepcao.get('/reports/catalog'), 403, 'access.forbidden');
    // As opções dos filtros: só id e nome das vacinas e dos pacotes ativos, para quem lê relatórios.
    const opcoes = ReportOptionsSchema.parse((await gerente.get('/reports/options', na())).body);
    expect(opcoes.vaccines.map((vacina) => vacina.id)).toContain(sup.vacinaId);
    expectProblem(await recepcao.get('/reports/options'), 403, 'access.forbidden');
    expectProblem(await recepcao.get(`/reports/applied-doses?${periodo()}`), 403, 'access.forbidden');
  });

  it('doses aplicadas: por vacina, aplicador, origem e dia, com a comparação; sem dado pessoal', async () => {
    const porVacina = await tabela(admin, `applied-doses?unitIds=${mcz}&${periodo()}`);
    expect(linha(porVacina, 'vaccine', sup.vacinaNome)).toMatchObject({ applied: 1, reversed: 0 });
    expect(porVacina.totals).toMatchObject({ applied: 1, reversed: 0 });
    expect(porVacina.query).toMatchObject({ unitIds: [mcz], groupBy: 'vaccine', compare: 'none' });

    expect(
      linha(
        await tabela(admin, `applied-doses?unitIds=${mcz}&groupBy=vaccinator&${periodo()}`),
        'vaccinator',
        gerenteNome,
      ),
    ).toMatchObject({ applied: 1 });
    expect(
      linha(await tabela(admin, `applied-doses?unitIds=${mcz}&groupBy=origin&${periodo()}`), 'origin', 'Avulsa'),
    ).toMatchObject({ applied: 1 });
    expect(
      linha(await tabela(admin, `applied-doses?unitIds=${mcz}&groupBy=day&${periodo()}`), 'date', hoje),
    ).toMatchObject({
      applied: 1,
    });
    expect(
      linha(await tabela(admin, `applied-doses?unitIds=${mcz}&groupBy=vaccine_dose&${periodo()}`), 'dose', '1ª dose'),
    ).toMatchObject({ vaccine: sup.vacinaNome, applied: 1 });

    const comparado = await tabela(admin, `applied-doses?unitIds=${mcz}&compare=previous_period&${periodo()}`);
    expect(linha(comparado, 'vaccine', sup.vacinaNome)).toMatchObject({
      applied: 1,
      appliedPrevious: 0,
      appliedVariation: null,
    });
    expect(comparado.query.comparedTo).toBe(addDays(hoje, -31));

    // LGPD (RL4): nenhum nome nem CPF de paciente no relatório.
    const texto = JSON.stringify([porVacina, comparado]);
    for (const pessoal of [familia.nomeMae, familia.maeCpf, familia.maeId, familia.filhoId]) {
      expect(texto).not.toContain(pessoal);
    }
  });

  it('movimento do estoque: a soma fecha e o saldo final é o saldo do lote', async () => {
    const porLote = await tabela(admin, `stock-movement?unitIds=${mcz}&groupBy=lot&${periodo()}`);
    expect(porLote.rows.length).toBeGreaterThan(0);
    const saldos = await inTenant(owner, net.tenantId, (tx) => tx.stockBalance.findMany({ where: { unitId: mcz } }));
    for (const row of porLote.rows) {
      const v = row.values as Record<string, number>;
      expect(v.opening! + v.received! - v.applied! - v.losses! + v.transfers! + v.adjustments!).toBe(v.closing);
      const lotId = row.key.split(':')[1];
      expect(v.closing).toBe(saldos.find((saldo) => saldo.lotId === lotId)?.onHand ?? 0);
    }
    expect(porLote.rows.find((row) => row.key === `${mcz}:${sup.loteId}`)?.values).toMatchObject({
      applied: 1,
      losses: 1,
    });

    const porVacina = await tabela(admin, `stock-movement?unitIds=${mcz}&${periodo()}`);
    expect(porVacina.totals!.closing).toBe(porLote.totals!.closing);
    expect(porVacina.rows.every((row) => typeof row.values.closingCost === 'string')).toBe(true);
  });

  it('perdas: por motivo, com o filtro e a comparação; a validade é uma foto sem período', async () => {
    const perdas = await tabela(admin, `losses?unitIds=${mcz}&${periodo()}`);
    // A semente deixa um pedido de perda de 11 doses esperando a aprovação (acima do limite).
    expect(linha(perdas, 'reason', 'Quebra')).toMatchObject({ approvedDoses: 1, pendingDoses: 11 });
    const porLote = await tabela(admin, `losses?unitIds=${mcz}&groupBy=lot&${periodo()}`);
    expect(porLote.rows.find((row) => row.key === `${mcz}:${sup.loteId}`)?.values).toMatchObject({
      approvedDoses: 1,
      pendingDoses: 11,
    });
    const filtrado = await tabela(admin, `losses?unitIds=${mcz}&lossReason=expired&${periodo()}`);
    expect(filtrado.rows.some((row) => row.values.reason === 'Quebra')).toBe(false);
    const comparado = await tabela(admin, `losses?unitIds=${mcz}&compare=previous_year&groupBy=vaccine&${periodo()}`);
    expect(linha(comparado, 'vaccine', sup.vacinaNome)).toMatchObject({ approvedDoses: 1, approvedDosesPrevious: 0 });

    ReportTableSchema.parse(await tabela(admin, `expiry?unitIds=${mcz}`));
    ReportTableSchema.parse(await tabela(admin, `expiry?unitIds=${mcz}&groupBy=vaccine`));
    expectProblem(await admin.get(`/reports/expiry?unitIds=${mcz}&${periodo()}`, na()), 400, 'validation_failed');
  });

  it('agenda: agendados, em aberto e a taxa de falta', async () => {
    await semearAgenda(admin, mcz, sup.vacinaId, familia.filhoId, t.clock);
    const agenda = await tabela(admin, `appointments?unitIds=${mcz}&groupBy=unit&from=${hoje}&to=${addDays(hoje, 5)}`);
    expect(agenda.rows).toHaveLength(1);
    expect(agenda.rows[0]!.values).toMatchObject({ scheduled: 1, open: 1, noShow: 0, attended: 0, noShowRate: null });
    // A5 (0.46.0): a grade oferece 20 horários × 5 vagas por dia; o único horário ocupa uma das vagas dos 6 dias. Desde
    // o M07c (ADR-0044), o domingo e o feriado do período não oferecem vaga (o relógio é o real).
    const dias = Array.from({ length: 6 }, (_, i) => addDays(hoje, i));
    const aberto = (d: string) => diaAberto(d, lugar) === d;
    const vagas = dias.filter(aberto).length * 100;
    const marcado = diaAberto(addDays(hoje, 3), lugar);
    expect(agenda.rows[0]!.values).toMatchObject({
      confirmed: 0,
      confirmationRate: 0,
      capacity: vagas,
      occupied: 1,
      occupancyRate: ratePercent(1, vagas),
    });
    expect(agenda.totals).toMatchObject({
      capacity: vagas,
      occupied: 1,
      occupancyRate: ratePercent(1, vagas),
      confirmationRate: 0,
    });
    // Por dia: os dias abertos sem horário marcado também aparecem, com as vagas oferecidas e a ocupação zero; o dia
    // fechado (domingo ou feriado) sem nada marcado fica de fora.
    const porDia = await tabela(admin, `appointments?unitIds=${mcz}&groupBy=day&from=${hoje}&to=${addDays(hoje, 5)}`);
    expect(porDia.rows.map((row) => row.key)).toEqual(dias.filter(aberto));
    const vazio = dias.find((d) => aberto(d) && d !== marcado)!;
    expect(linha(porDia, 'date', vazio)).toMatchObject({ scheduled: 0, capacity: 100, occupied: 0, occupancyRate: 0 });
    expect(linha(porDia, 'date', marcado)).toMatchObject({ capacity: 100, occupied: 1, occupancyRate: 1 });
  });

  it('sessões de caixa: em uso só o fundo; contada, o esperado e a diferença só para quem confere (S1)', async () => {
    const caminho = `cash-sessions?unitIds=${mcz}&from=${hoje}&to=${hoje}`;
    const emUso = await tabela(gerente, caminho);
    const aberta = emUso.rows.find((row) => row.key === com.sessaoId)!.values;
    expect(aberta.openingCounted).not.toBeNull();
    expect(aberta).toMatchObject({ cashReceived: null, closingExpected: null, difference: null });
    expect(emUso.notes.some((nota) => nota.startsWith('Sessões em uso'))).toBe(true);

    const atual = CashSessionCurrentSchema.parse((await admin.get(`/cash/sessions/current?unitId=${mcz}`, na())).body);
    expectStatus(
      await admin.post(
        `/cash/sessions/${com.sessaoId}/submit`,
        { countedAmount: '0.00', version: atual.session!.version },
        na(),
      ),
      200,
    );
    // Contada e à espera da conferência: os valores aparecem; o esperado e a diferença, só depois de confirmada.
    const enviada = (await tabela(gerente, caminho)).rows.find((row) => row.key === com.sessaoId)!.values;
    expect(enviada.cashReceived).toBe('300.00');
    const conferir = (await gerente.get(`/cash/sessions/${com.sessaoId}`, na())).body as { version: number };
    expectStatus(
      await gerente.post(
        `/cash/sessions/${com.sessaoId}/confirm`,
        { note: 'Conferido no teste dos relatórios', version: conferir.version },
        na(),
      ),
      200,
    );
    const contada = (await tabela(gerente, caminho)).rows.find((row) => row.key === com.sessaoId)!.values;
    expect(contada.cashReceived).toBe('300.00');
    expect(contada.closingExpected).not.toBeNull();
    expect(contada.difference).not.toBeNull();

    // Quem só consulta relatórios (sem `sales.approve` nem `finance.read`) não vê o esperado nem a diferença.
    const papel = await criarPapel(admin, 'Só relatórios', 'unit', ['dashboard.view', 'reports.read']);
    const leitor = await cadastrarEEntrar(t, admin, [{ roleId: papel, unitId: mcz }]);
    const restrita = await leitor.nav.get(`/reports/${caminho}`, na());
    expectStatus(restrita, 200);
    const tabelaRestrita = ReportTableSchema.parse(restrita.body);
    expect(tabelaRestrita.rows.find((row) => row.key === com.sessaoId)!.values).toMatchObject({
      cashReceived: '300.00',
      closingExpected: null,
      difference: null,
    });
    expect(tabelaRestrita.notes).toContain(
      'O esperado e a diferença aparecem só para quem confere o caixa da unidade.',
    );
    // Sem `reports.export`, nem o CSV nem a impressão.
    expectProblem(await leitor.nav.get(`/reports/${caminho.replace('?', '/export?')}`, na()), 403, 'access.forbidden');
  });

  it('pacotes e demanda: os mesmos números das rotas dos pacotes', async () => {
    const pacotes = await tabela(gerente, `packages?unitIds=${mcz}&${periodo()}`);
    const original = PackageReportSchema.parse(
      (await gerente.get(`/package-reports/summary?unitId=${mcz}&${periodo()}`, na())).body,
    );
    expect(pacotes.rows).toHaveLength(original.byPackage.length);
    expectProblem(await gerente.get(`/reports/packages?${periodo()}`, na()), 400, 'validation_failed');

    const demanda = await tabela(gerente, `package-demand?unitIds=${mcz}&${periodo()}`);
    const rota = PackageDemandSchema.parse(
      (await gerente.get(`/package-reports/demand?unitId=${mcz}&${periodo()}`, na())).body,
    );
    for (const item of rota.items) {
      expect(demanda.rows.find((row) => row.key === item.vaccineId)?.values).toMatchObject({
        toDeliverPackages: item.toDeliver.packages,
        toDeliverSingle: item.toDeliver.single,
        scheduled: item.scheduled,
        available: item.stock.reduce((soma, s) => soma + s.available, 0),
      });
    }
  });

  it('acesso: unidade fora do vínculo, código desconhecido, filtro recusado; o Auditor vê e não exporta', async () => {
    const outra = net.units.find((unit) => !net.manager.unitIds.includes(unit.id))!.id;
    expectProblem(
      await gerente.get(`/reports/applied-doses?unitIds=${outra}&${periodo()}`, na()),
      403,
      'access.unit_not_allowed',
    );
    expectProblem(await gerente.get(`/reports/nao-existe?${periodo()}`, na()), 404, 'resource.not_found');
    expectProblem(
      await gerente.get(`/reports/stock-movement?groupBy=day&${periodo()}`, na()),
      400,
      'validation_failed',
    );
    expectProblem(
      await gerente.get(`/reports/appointments?compare=previous_period&${periodo()}`, na()),
      400,
      'validation_failed',
    );

    const auditor = await inTenant(owner, net.tenantId, (tx) =>
      tx.role.findFirstOrThrow({ where: { systemKey: 'auditor' }, select: { id: true } }),
    );
    const leitor = await cadastrarEEntrar(t, admin, [{ roleId: auditor.id, unitId: null }]);
    expectStatus(await leitor.nav.get(`/reports/applied-doses?unitIds=${mcz}&${periodo()}`, na()), 200);
    expectProblem(
      await leitor.nav.get(`/reports/applied-doses/export?unitIds=${mcz}&${periodo()}`, na()),
      403,
      'access.forbidden',
    );
    expectProblem(
      await leitor.nav.get(`/reports/applied-doses/print?unitIds=${mcz}&${periodo()}`, na()),
      403,
      'access.forbidden',
    );
  });

  it('exportação: CSV para o Excel e impressão, auditadas sem o conteúdo; até 30 por hora', async () => {
    const antes = (await exportacoes()).length;
    const csv = await gerente.get(`/reports/applied-doses/export?unitIds=${mcz}&${periodo()}`, na());
    expectStatus(csv, 200);
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csv.headers['content-disposition']).toBe(
      `attachment; filename="doses-aplicadas_${addDays(hoje, -30)}_${hoje}.csv"`,
    );
    expect(csv.headers['cache-control']).toBe('no-store');
    const texto = csv.text;
    expect(texto.startsWith('﻿Relatório;Doses aplicadas\r\n')).toBe(true);
    expect(texto).toContain(`\r\n${sup.vacinaNome};1;0\r\n`);
    expect(texto).toContain(`Gerado por;${gerenteNome}`);
    expect(texto).not.toContain(familia.nomeMae);

    const impressa = await gerente.get(`/reports/losses/print?unitIds=${mcz}&${periodo()}`, na());
    expectStatus(impressa, 200);
    ReportTableSchema.parse(impressa.body);

    // O relógio dos testes não anda: as duas têm o mesmo instante, então a ordem não conta.
    const eventos = (await exportacoes())
      .slice(antes)
      .sort((a, b) => String(a.entityId).localeCompare(String(b.entityId)));
    expect(eventos.map((e) => [e.entityType, e.entityId, (e.changes as { format: string }).format])).toEqual([
      ['report', 'applied-doses', 'csv'],
      ['report', 'losses', 'print'],
    ]);
    expect(eventos[0]!.changes).toEqual({
      format: 'csv',
      unitIds: [mcz],
      from: addDays(hoje, -30),
      to: hoje,
      groupBy: 'vaccine',
      compare: 'none',
      vaccineId: null,
      packageId: null,
      lossReason: null,
      rows: 1,
      truncated: false,
    });
    expect(eventos.every((e) => e.actorUserId === net.manager.id)).toBe(true);

    // O limite: 30 exportações por pessoa em uma hora (as duas acima contam).
    for (let i = 0; i < 28; i += 1) {
      expectStatus(await gerente.get(`/reports/expiry/print?unitIds=${mcz}`, na()), 200);
    }
    const barrada = expectProblem(
      await gerente.get(`/reports/expiry/export?unitIds=${mcz}`, na()),
      429,
      'report.export_limit_reached',
    );
    expect((barrada as { retryAfterSeconds?: number }).retryAfterSeconds).toBeGreaterThan(0);
    expect((await exportacoes()).length).toBe(antes + 30);
    // Ver continua liberado.
    expectStatus(await gerente.get(`/reports/expiry?unitIds=${mcz}`, na()), 200);
  });
  it('movimento do estoque: o estorno de uma aplicação de outro período vai para os ajustes, e o aplicado não fica negativo', async () => {
    // O razão grava o instante do banco (o relógio falso não chega lá): o estorno datado de daqui a dois dias é gravado
    // pelo dono, como o da API (o consumo da aplicação volta ao lote), para o período só daquele dia.
    const depois = addDays(hoje, 2);
    await inTenant(owner, net.tenantId, async (tx) => {
      const aplicacao = await tx.vaccineApplication.findUniqueOrThrow({ where: { id: aplicacaoId } });
      await tx.$executeRaw`
        INSERT INTO stock_movements (tenant_id, unit_id, lot_id, kind, on_hand_delta, reserved_delta, blocked_delta,
                                     reverses_id, recorded_by, recorded_at)
        SELECT tenant_id, unit_id, lot_id, 'application_reversal', 1, 0, 0, id, recorded_by, now() + interval '2 days'
          FROM stock_movements WHERE id = ${aplicacao.stockMovementId}::uuid`;
    });
    const res = await admin.get(`/reports/stock-movement?unitIds=${mcz}&groupBy=lot&from=${depois}&to=${depois}`, na());
    expectStatus(res, 200);
    const lote = ReportTableSchema.parse(res.body).rows.find((row) => row.key === `${mcz}:${sup.loteId}`)!.values;
    expect(lote).toMatchObject({ applied: 0, adjustments: 1 });
    expect(lote.closing).toBe((lote.opening as number) + 1);
  });
});
