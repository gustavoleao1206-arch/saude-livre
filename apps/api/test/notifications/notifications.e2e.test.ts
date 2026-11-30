import { NotificationListSchema, NotificationSettingListSchema, StockTransferSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { chave } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/**
 * M14a e M14c (ADR-0025): a central de avisos junta os alertas dos módulos para quem lê, guarda só o "visto" da pessoa
 * e obedece às rotinas prontas da rede. A transferência da MCZ para a REC dá o aviso "a receber" ao Aplicador da REC.
 */
describe('Central de avisos (ADR-0025)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let aplRec: TestBrowser;
  let aplRecId: string;
  let sup: Suprimentos;
  let mcz: string;
  let rec: string;
  let transferId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const unit = (code: string) => net.units.find((u) => u.code === code)!.id;
    [mcz, rec] = [unit('MCZ-01'), unit('REC-01')];
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    const roles = await systemRoleIds(owner, net.tenantId);
    const novo = await createUser(
      t,
      admin,
      { memberships: [{ roleId: roles.vaccinator, unitId: rec }] },
      { login: true },
    );
    aplRec = novo.browser!;
    aplRecId = novo.created.user.id;
    const sent = await admin.post(
      '/stock/transfers',
      { fromUnitId: mcz, toUnitId: rec, lines: [{ lotId: sup.loteId, doses: 1 }], temperature: 5 },
      { headers: { ...chave().headers, 'X-Unit-Id': mcz } },
    );
    expectStatus(sent, 201);
    transferId = StockTransferSchema.parse(sent.body).id;
  });
  afterEach(async () => {
    for (const nav of [admin, aplRec]) expectNoInternalFields(nav.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const avisos = async (nav: TestBrowser, unitId: string) => {
    const res = await nav.get(`/notifications?unitId=${unitId}`, { headers: { 'X-Unit-Id': unitId } });
    expectStatus(res, 200);
    return NotificationListSchema.parse(res.body);
  };
  const key = () => `stock:transfer_to_receive:${transferId}`;

  it('junta os alertas para quem lê, marca o visto da própria pessoa e não mostra o que ela não pode ver', async () => {
    const antes = await avisos(aplRec, rec);
    const chegando = antes.items.find((n) => n.key === key());
    expect(chegando).toMatchObject({
      source: 'stock',
      kind: 'transfer_to_receive',
      entityType: 'stock_transfer',
      seen: false,
    });
    expect(chegando!.refId).toBe(transferId);
    // O Aplicador não lê o financeiro nem as vendas da unidade.
    expect(antes.items.every((n) => n.source === 'stock')).toBe(true);
    expect(antes.unseen).toBe(antes.items.length);

    const marcar = (keys: string[]) =>
      aplRec.post('/notifications/seen', { keys }, { headers: { ...chave().headers, 'X-Unit-Id': rec } });
    const marcado = await marcar([key()]);
    expectStatus(marcado, 200);
    expect(marcado.body).toEqual({ marked: 1 });
    // Marcar de novo não muda nada.
    expect((await marcar([key()])).body).toEqual({ marked: 0 });
    const depois = await avisos(aplRec, rec);
    expect(depois.items.find((n) => n.key === key())!.seen).toBe(true);
    expect(depois.unseen).toBe(antes.unseen - 1);
    // O "visto" é da pessoa: para o administrador, o mesmo aviso continua não visto.
    expect((await avisos(admin, rec)).items.find((n) => n.key === key())!.seen).toBe(false);

    // Chave fora do formato e unidade fora do vínculo são recusadas.
    expectProblem(await marcar(['qualquer coisa']), 400, 'validation_failed');
    expectProblem(
      await aplRec.get(`/notifications?unitId=${mcz}`, { headers: { 'X-Unit-Id': rec } }),
      400,
      'validation_failed',
    );
  });

  it('as rotinas prontas da rede desligam o aviso e são só do Administrador, com auditoria', async () => {
    const padrao = NotificationSettingListSchema.parse((await admin.get('/notification-settings')).body);
    expect(padrao.items).toHaveLength(8);
    expect(padrao.items.find((s) => s.routine === 'lot_expiring')).toMatchObject({ enabled: true, days: 30 });
    // M14c (0.30.1): a sugestão de compra da semana nasce desligada; as outras, ligadas.
    expect(padrao.items.filter((s) => !s.enabled).map((s) => s.routine)).toEqual(['purchase_suggestion_weekly']);

    const items = padrao.items.map((s) => ({
      routine: s.routine,
      enabled: s.routine !== 'transfer_to_receive',
      days: s.routine === 'lot_expiring' ? 15 : s.routine === 'title_due_soon' ? 7 : null,
    }));
    const salvo = await admin.put('/notification-settings', { items });
    expectStatus(salvo, 200);
    const gravado = NotificationSettingListSchema.parse(salvo.body);
    expect(gravado.items.find((s) => s.routine === 'transfer_to_receive')!.enabled).toBe(false);
    expect(gravado.items.find((s) => s.routine === 'lot_expiring')!.days).toBe(15);
    expect((await avisos(aplRec, rec)).items.some((n) => n.key === key())).toBe(false);

    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'notifications.settings_updated' }, select: { changes: true } }),
    );
    expect(eventos).toHaveLength(1);

    // Prazo fora do catálogo, rotina sem prazo com prazo e quem não é Administrador: recusados.
    const mau = items.map((i) => (i.routine === 'lot_expiring' ? { ...i, days: 200 } : i));
    expectProblem(await admin.put('/notification-settings', { items: mau }), 400, 'validation_failed');
    const comPrazo = items.map((i) => (i.routine === 'title_overdue' ? { ...i, days: 3 } : i));
    expectProblem(await admin.put('/notification-settings', { items: comPrazo }), 400, 'validation_failed');
    expectProblem(
      await aplRec.get('/notification-settings', { headers: { 'X-Unit-Id': rec } }),
      403,
      'access.forbidden',
    );
  });

  it('M14c: o título que vence dentro do prazo e a sugestão de compra da semana, que nasce desligada', async () => {
    const hoje = t.clock.now();
    const dia = (n: number) => new Date(hoje.getTime() + n * 86_400_000).toISOString().slice(0, 10);
    const naMcz = () => ({ headers: { ...chave().headers, 'X-Unit-Id': mcz } });
    const categoria = await admin.post(
      '/finance/categories',
      { direction: 'expense', name: 'Energia sintética' },
      chave(),
    );
    expectStatus(categoria, 201);
    const categoryId = (categoria.body as { id: string }).id;
    const titulo = async (description: string, dueOn: string) => {
      const res = await admin.post(
        '/finance/titles',
        {
          direction: 'payable',
          unitId: mcz,
          counterparty: { kind: 'other', name: 'Fornecedor sintético' },
          categoryId,
          description,
          dueOn,
          amount: '80.00',
        },
        naMcz(),
      );
      expectStatus(res, 201);
      return (res.body as { items: { id: string }[] }).items[0]!.id;
    };
    const perto = await titulo('Energia de dezembro', dia(5));
    const longe = await titulo('Aluguel do semestre', dia(20));

    // Prazo padrão de 7 dias: só o que vence em 5 dias, com a data do vencimento.
    let vencendo = (await avisos(admin, mcz)).items.filter((n) => n.kind === 'title_due_soon');
    expect(vencendo.map((n) => n.key)).toEqual([`finance:title_due_soon:${perto}`]);
    expect(vencendo[0]).toMatchObject({ source: 'finance', severity: 'info', refId: perto, at: dia(5) });
    expect(vencendo[0]!.message).toMatch(/^A pagar: Energia de dezembro vence em \d{2}\/\d{2}\/\d{4}$/);
    expect((await avisos(admin, mcz)).items.some((n) => n.source === 'purchases')).toBe(false);

    // O prazo vai de 1 a 30 dias; com 30, o outro título entra. A sugestão de compra é ligada.
    const padrao = NotificationSettingListSchema.parse((await admin.get('/notification-settings')).body);
    const com = (days: number) =>
      padrao.items.map((s) => ({
        routine: s.routine,
        enabled: s.routine === 'purchase_suggestion_weekly' ? true : s.enabled,
        days: s.routine === 'title_due_soon' ? days : s.days,
      }));
    expectProblem(await admin.put('/notification-settings', { items: com(31) }), 400, 'validation_failed');
    expectStatus(await admin.put('/notification-settings', { items: com(30) }), 200);
    vencendo = (await avisos(admin, mcz)).items.filter((n) => n.kind === 'title_due_soon');
    expect(vencendo.map((n) => n.refId).sort()).toEqual([perto, longe].sort());

    // A sugestão positiva (mínimo acima do disponível) dá um aviso da semana, sem pessoa, para quem faz pedidos.
    expectStatus(
      await admin.put(
        '/stock/minimums',
        { unitId: mcz, minimums: [{ vaccineId: sup.vacinaId, minDoses: 500 }] },
        naMcz(),
      ),
      200,
    );
    const compra = (await avisos(admin, mcz)).items.find((n) => n.source === 'purchases')!;
    expect(compra).toMatchObject({ kind: 'purchase_suggestion', severity: 'info', refId: null, unitId: mcz });
    expect(compra.key).toMatch(/^purchases:purchase_suggestion:\d{4}w\d{2}-[0-9a-f-]{28}$/);
    expect(compra.message).toMatch(/^Sugestão de compra da semana: 1 vacina com compra sugerida\./);
    expect((await avisos(aplRec, rec)).items.some((n) => n.source === 'purchases')).toBe(false);
    // O visto da chave nova passa na CHECK do banco; o prazo na rotina sem prazo, não.
    expectStatus(await admin.post('/notifications/seen', { keys: [compra.key] }, chave()), 200);
    expect((await avisos(admin, mcz)).items.find((n) => n.key === compra.key)!.seen).toBe(true);
    await expect(
      inTenant(
        owner,
        net.tenantId,
        (tx) => tx.$executeRaw`UPDATE notification_settings SET days = 3 WHERE routine = 'purchase_suggestion_weekly'`,
      ),
    ).rejects.toThrow(/notification_settings_days_check/);
  });

  it('o "visto" é só da pessoa, também no banco: B não lê nem grava as marcas de A', async () => {
    // A (Aplicador da REC) marca o aviso; B (o administrador) não o vê marcado.
    const marcado = await aplRec.post(
      '/notifications/seen',
      { keys: [key()] },
      { headers: { ...chave().headers, 'X-Unit-Id': rec } },
    );
    expect(marcado.body).toEqual({ marked: 1 });
    expect((await avisos(admin, rec)).items.find((n) => n.key === key())!.seen).toBe(false);

    // No banco, como sl_app na transação de B: nenhuma marca de A aparece, e gravar uma marca em nome de A é recusado.
    const app = createAppClient();
    try {
      const comoB = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
        runInTenantTransaction(app, { tenantId: net.tenantId, userId: net.admin.id }, fn);
      const vistas = await comoB(
        (tx) => tx.$queryRaw<{ u: string }[]>`SELECT user_id::text AS u FROM notification_seen`,
      );
      expect(vistas.filter((r) => r.u === aplRecId)).toEqual([]);
      const recusa = await dbError(
        comoB(
          (tx) => tx.$executeRaw`INSERT INTO notification_seen (tenant_id, user_id, notification_key)
            VALUES (${net.tenantId}::uuid, ${aplRecId}::uuid, ${`stock:recall_active:${transferId}`})`,
        ),
      );
      expect(recusa).toMatch(/row-level security/);
    } finally {
      await app.$disconnect();
    }
    // A marca de A continua lá, e só para A.
    expect((await avisos(aplRec, rec)).items.find((n) => n.key === key())!.seen).toBe(true);
  });
});
