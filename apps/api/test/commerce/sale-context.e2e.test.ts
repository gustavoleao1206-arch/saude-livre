import { randomUUID } from 'node:crypto';
import {
  AppointmentDetailSchema,
  type Sale,
  SaleContextSchema,
  SaleRequestPageSchema,
  SaleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { agendaDe, divergencias, naUnidade, relogioDaAgenda, saldoDe, soUnidade } from '../appointments/support.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { semearPacotes } from '../support/packages.js';
import { adulto, chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

describe('Nova venda por unidade, estoque e agenda (sl_test)', () => {
  let owner: PrismaClient;
  let app: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let reception: TestBrowser;
  let unitId: string;
  let family: Familia;
  let supply: Suprimentos;

  const stock = () => saldoDe(owner, net.tenantId, unitId, supply.loteId);
  const quote = async (itemKind: string, itemId: string, price = '150.00') =>
    expectStatus(await admin.post('/sale-prices', { itemKind, itemId, unitId: null, price }, chave()), 201);
  const context = async (personId?: string) => {
    const response = await reception.post('/sales/context', { unitId, personId }, soUnidade(unitId));
    expectStatus(response, 200);
    expect(JSON.stringify(response.body)).not.toMatch(/cpf|phone|unitCost|lotNumber|tenantId/i);
    return SaleContextSchema.parse(response.body);
  };
  const vaccine = (beneficiaryPersonId = family.filhoId, intent = 'immediate', sourceAppointmentItemId?: string) => ({
    itemKind: 'vaccine',
    itemId: supply.vacinaId,
    quantity: 1,
    intent,
    beneficiaryPersonId,
    sourceAppointmentItemId,
  });
  const draft = async (item: object, options: { browser?: TestBrowser; discount?: string } = {}) => {
    const response = await (options.browser ?? reception).post(
      '/sales',
      {
        unitId,
        payerPersonId: family.maeId,
        items: [item],
        saleDiscount: options.discount ? { kind: 'percent', value: options.discount } : null,
      },
      naUnidade(unitId),
    );
    expectStatus(response, 201);
    return SaleSchema.parse(response.body);
  };
  const confirm = (sale: Sale, browser = reception, headers = naUnidade(unitId)) =>
    browser.post(`/sales/${sale.id}/confirm`, { version: sale.version }, headers);
  const otherPatient = async () => {
    const response = await admin.post('/patients', adulto(app.clock.now()), naUnidade(unitId));
    expectStatus(response, 201);
    return (response.body as { id: string }).id;
  };
  const block = async (doses: number) =>
    expectStatus(
      await admin.post(
        '/stock/blocks',
        {
          unitId,
          lotId: supply.loteId,
          doses,
          origin: 'manual',
          reason: 'Conferência da equipe de estoque',
        },
        chave(),
      ),
      201,
    );
  const appointment = async (days = 0) => {
    const startsAt = agendaDe(app.clock, 'America/Maceio').horario(days, '10:00');
    const response = await reception.post(
      '/appointments',
      {
        unitId,
        patientId: family.filhoId,
        startsAt,
        items: [{ vaccineId: supply.vacinaId }],
      },
      naUnidade(unitId),
    );
    expectStatus(response, 201);
    return AppointmentDetailSchema.parse(response.body);
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    app = await createTestApp({ clock: relogioDaAgenda(), env: { SALES_DESK_UNITS: '*' } });
    net = await seedNetwork(owner, app.clock.now());
    admin = await signInAdmin(app, net);
    reception = await signInWith(app, net.reception.email, net.reception.password);
    unitId = net.reception.unitId;
    family = await semearFamilia(admin, 'A', app.clock.now());
    supply = await semearSuprimentos(admin, 'A', unitId, app.clock.now());
    await quote('vaccine', supply.vacinaId);
  });
  afterEach(async () => {
    try {
      expectNoInternalFields([...admin.responses, ...reception.responses]);
      expect(await divergencias(owner, net.tenantId)).toBe(0);
    } finally {
      await app.close();
    }
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('limita o contexto por unidade, papel, permissão e ativação, sem alterar saldos ou criar direitos', async () => {
    const before = await stock();
    const roles = await systemRoleIds(owner, net.tenantId);
    const { browser } = await createUser(
      app,
      admin,
      { memberships: [{ roleId: roles.vaccinator, unitId }] },
      { login: true },
    );
    expectProblem(await browser!.post('/sales/context', { unitId }, soUnidade(unitId)), 403, 'access.forbidden');
    expectProblem(
      await reception.post('/sales/context', { unitId: randomUUID() }, soUnidade(unitId)),
      400,
      'validation_failed',
    );
    expectProblem(
      await reception.post('/sales/context', { unitId, personId: randomUUID() }, soUnidade(unitId)),
      400,
      'validation_failed',
    );
    app.env.SALES_DESK_UNITS = randomUUID();
    expectProblem(await reception.post('/sales/context', { unitId }, soUnidade(unitId)), 404, 'resource.not_found');
    app.env.SALES_DESK_UNITS = unitId;
    const sale = await draft(vaccine());
    const anonymous = await context();
    expect(anonymous).toMatchObject({ drafts: [], appointments: [], entitlements: [], truncated: false });
    expect(anonymous.vaccines.find((v) => v.vaccineId === supply.vacinaId)).toMatchObject({
      available: 9,
      physical: 20,
      blocked: 11,
      promised: 0,
      ownReserved: 0,
      products: [{ id: supply.apresentacaoId, gtin: supply.gtin, available: 9 }],
    });
    const child = await context(family.filhoId);
    expect(child.drafts.map((row) => row.id)).toEqual([sale.id]);
    expect(child.entitlements).toHaveLength(0);
    expect(await stock()).toEqual(before);
  });

  it('dois operadores não prometem a última dose. Cancelamento libera a previsão sem baixa nem reposição', async () => {
    await block(8);
    const before = await stock();
    const a = await draft(vaccine());
    const b = await draft(vaccine(await otherPatient()), { browser: admin });
    const replies = await Promise.all([confirm(a), confirm(b, admin)]);
    expect(replies.map((response) => response.status).sort()).toEqual([200, 400]);
    const done = SaleSchema.parse(replies.find((response) => response.status === 200)!.body);
    const denied = expectProblem(
      replies.find((response) => response.status === 400)!,
      400,
      'validation_failed',
    );
    expect(denied.errors?.[0]?.path).toBe('items.0.intent');
    expect((await context()).vaccines.find((v) => v.vaccineId === supply.vacinaId)).toMatchObject({
      available: 1,
      promised: 1,
      reserved: 0,
    });
    const other = a.id === done.id ? b : a;
    const rejected = SaleSchema.parse((await admin.get(`/sales/${other.id}`, soUnidade(unitId))).body);
    expect(rejected).toMatchObject({
      status: 'draft',
      number: null,
      version: other.version,
      entitlements: { pending: 0 },
    });
    expect(await stock()).toEqual(before);
    expectStatus(
      await admin.post(
        `/sales/${done.id}/cancel`,
        { version: done.version, reason: 'Desistência antes de aplicar' },
        naUnidade(unitId),
      ),
      200,
    );
    expectStatus(await confirm(other, admin), 200);
    expect(await stock()).toEqual(before);
  });

  it('reutiliza só a reserva do paciente que chegou, trava a origem e tolera repetição idempotente', async () => {
    const slot = await appointment();
    const origin = slot.items[0]!.id;
    const item = vaccine(family.filhoId, 'immediate', origin);
    const body = { unitId, payerPersonId: family.maeId, items: [item] };
    expectProblem(await reception.post('/sales', body, naUnidade(unitId)), 400, 'validation_failed');
    expectStatus(
      await reception.post(`/appointments/${slot.id}/check-in`, { version: slot.version }, naUnidade(unitId)),
      200,
    );
    const otherId = await otherPatient();
    expectProblem(
      await reception.post(
        '/sales',
        { ...body, items: [{ ...item, beneficiaryPersonId: otherId }] },
        naUnidade(unitId),
      ),
      400,
      'validation_failed',
    );
    await block(8);
    const mine = await context(family.filhoId);
    expect(mine.appointments[0]).toMatchObject({ id: slot.id, itemIds: [origin], vaccineIds: [supply.vacinaId] });
    expect(mine.vaccines.find((v) => v.vaccineId === supply.vacinaId)).toMatchObject({
      available: 0,
      reserved: 1,
      ownReserved: 1,
    });
    expect((await context(otherId)).vaccines.find((v) => v.vaccineId === supply.vacinaId)?.ownReserved).toBe(0);
    const first = await draft(item);
    const second = await draft(item);
    expect(first.items[0]?.sourceAppointmentItemId).toBe(origin);
    const headers = naUnidade(unitId);
    expectStatus(await confirm(first, reception, headers), 200);
    expectStatus(await confirm(first, reception, headers), 200);
    const denied = expectProblem(await confirm(second), 400, 'validation_failed');
    expect(denied.errors?.[0]?.path).toBe('items.0.sourceAppointmentItemId');
    const after = await context(family.filhoId);
    expect(after.entitlements).toHaveLength(1);
    expect(after.entitlements[0]).toMatchObject({ status: 'reserved', saleId: first.id, paid: false });
    expect(after.appointments[0]!.vaccineIds).toEqual([]);
    expect(await stock()).toMatchObject({ onHand: 20, reserved: 1 });
  });

  it('agenda futura continua possível sem saldo, sem criar uma reserva nem prometer uso imediato', async () => {
    await block(9);
    const slot = await appointment(10);
    const item = vaccine(family.filhoId, 'scheduled', slot.items[0]!.id);
    const sale = await draft(item);
    // Reversão por unidade. O formulário clássico mantém a origem já vinculada sem criar outras.
    app.env.SALES_DESK_UNITS = '';
    const changed = await reception.patch(
      `/sales/${sale.id}`,
      {
        version: sale.version,
        payerPersonId: family.maeId,
        items: [item],
        notes: 'Horário futuro conferido',
      },
      naUnidade(unitId),
    );
    expectStatus(changed, 200);
    expectStatus(await confirm(SaleSchema.parse(changed.body)), 200);
    app.env.SALES_DESK_UNITS = '*';
    const after = await context(family.filhoId);
    expect(after.entitlements[0]).toMatchObject({ status: 'scheduled', saleId: sale.id });
    expect(after.appointments[0]?.vaccineIds).toEqual([]);
    expect(await stock()).toMatchObject({ onHand: 20, reserved: 0, blocked: 20 });
    const existing = await draft(vaccine());
    const denied = expectProblem(await confirm(existing), 400, 'validation_failed');
    expect(denied.errors?.[0]?.path).toBe('items.0.itemId');
  });

  it('revalida a disponibilidade ao aprovar desconto. Recusa desfaz a aprovação, preservando o pedido', async () => {
    const sale = await draft(vaccine(), { discount: '10' });
    const pending = SaleSchema.parse((await confirm(sale)).body);
    expect(pending.status).toBe('awaiting_approval');
    const queue = SaleRequestPageSchema.parse(
      (await admin.get(`/sale-requests?unitId=${unitId}&awaitingMyApproval=true`, soUnidade(unitId))).body,
    );
    const request = queue.items[0]!;
    await block(9);
    expectProblem(
      await admin.post(`/sale-requests/${request.id}/approve`, { saleVersion: request.saleVersion }, naUnidade(unitId)),
      400,
      'validation_failed',
    );
    const state = await inTenant(owner, net.tenantId, async (tx) => ({
      request: (await tx.saleRequest.findUniqueOrThrow({ where: { id: request.id } })).status,
      doses: await tx.doseEntitlement.count({ where: { saleId: sale.id } }),
    }));
    expect(state).toEqual({ request: 'pending', doses: 0 });
  });

  it('não permite cobrar de novo pacote ainda aberto mesmo sem liquidação', async () => {
    const pack = await semearPacotes(admin, 'A');
    await quote('vaccine', pack.vacinaId);
    await quote('package', pack.pacoteId, '249.00');
    const item = { itemKind: 'package', itemId: pack.pacoteId, beneficiaryPersonId: family.filhoId, quantity: 1 };
    const initial = await draft(item);
    expectStatus(await confirm(initial), 200);
    const rights = (await context(family.filhoId)).entitlements;
    expect(rights).toHaveLength(2);
    expect(rights.every((dose) => !dose.paid && dose.package?.packageId === pack.pacoteId)).toBe(true);
    expectProblem(await confirm(await draft(item)), 400, 'validation_failed');
    expectProblem(await confirm(await draft({ ...vaccine(), itemId: pack.vacinaId })), 400, 'validation_failed');
    expect((await context(family.filhoId)).entitlements).toHaveLength(2);
  });
  it('separa a consulta de direitos utilizáveis da consulta comercial e do saldo de outra unidade', async () => {
    const partner = net.units.find((unit) => unit.code === 'REC-01')!.id;
    const foreign = net.units.find((unit) => unit.code === 'SSA-01')!.id;
    const sale = await draft(vaccine(family.filhoId, 'scheduled'));
    expectStatus(await confirm(sale), 200);
    const load = (unit: string, header = unit) =>
      admin.post('/sales/context', { unitId: unit, personId: family.filhoId }, soUnidade(header));
    expectProblem(await load(partner, unitId), 403, 'access.forbidden');
    expectProblem(
      await admin.post(
        '/sales',
        {
          unitId,
          payerPersonId: family.maeId,
          items: [vaccine()],
        },
        naUnidade(partner),
      ),
      403,
      'access.forbidden',
    );
    const oldTab = await draft(vaccine());
    expectProblem(await confirm(oldTab, admin, naUnidade(partner)), 403, 'access.forbidden');
    const response = await load(partner);
    expectStatus(response, 200);
    const other = SaleContextSchema.parse(response.body);
    expect(other.entitlements).toMatchObject([
      { vaccineId: supply.vacinaId, saleId: null, saleNumber: null, paid: null },
    ]);
    expect(JSON.stringify(response.body)).not.toContain(sale.id);
    expect(other.vaccines.find((v) => v.vaccineId === supply.vacinaId)).toMatchObject({ physical: 0, available: 0 });
    expect(SaleContextSchema.parse((await load(foreign)).body).entitlements).toHaveLength(0);
  });

  it('doze doses pendentes sem apresentação somam no físico e não autorizam aplicar agora', async () => {
    const partner = net.units.find((unit) => unit.code === 'REC-01')!.id;
    const created = await admin.post(
      '/vaccines',
      { name: 'Imunizante sem apresentação', route: 'intramuscular' },
      chave(),
    );
    expectStatus(created, 201);
    const vaccineId = (created.body as { id: string }).id;
    await quote('vaccine', vaccineId);
    const opening = await admin.post(
      '/stock/openings',
      {
        unitId: partner,
        reason: 'Implantação sintética sem apresentação',
        lines: [],
        pendingLines: [{ vaccineId, sourceDescription: 'Doze doses sem lote', doses: 12 }],
      },
      naUnidade(partner),
    );
    expectStatus(opening, 201);
    const manager = await signInWith(app, net.manager.email, net.manager.password);
    const requestId = (opening.body as { id: string }).id;
    expectStatus(await manager.post(`/stock/requests/${requestId}/approve`, { reason: null }, soUnidade(partner)), 200);
    const response = await admin.post('/sales/context', { unitId: partner }, soUnidade(partner));
    const catalog = SaleContextSchema.parse(response.body);
    expect(catalog.vaccines.find((v) => v.vaccineId === vaccineId)).toMatchObject({
      physical: 12,
      pending: 12,
      available: 0,
      products: [],
    });
    const createdSale = await admin.post(
      '/sales',
      {
        unitId: partner,
        payerPersonId: family.maeId,
        items: [{ ...vaccine(), itemId: vaccineId }],
      },
      naUnidade(partner),
    );
    expectStatus(createdSale, 201);
    const sale = SaleSchema.parse(createdSale.body);
    expectProblem(
      await admin.post(`/sales/${sale.id}/confirm`, { version: sale.version }, naUnidade(partner)),
      400,
      'validation_failed',
    );
  });
});
