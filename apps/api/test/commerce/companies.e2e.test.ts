import {
  ClientCompanyPageSchema,
  ClientCompanySchema,
  CompanyContractPageSchema,
  CompanyContractSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { cnpjFrom, expectNoInternalFields, signInAdmin, signInWith, unitId } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { activateAsOther, financePerson } from '../support/company-contracts.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { chave } from '../support/patients.js';

const CONTACT = {
  contactName: 'Contato Fictício',
  contactEmail: 'contato@empresa-ficticia.test',
  contactPhone: '+5582988887777',
};

/**
 * Etapa 4b, parte 1 (C-14): empresas clientes e contratos (2.4.9). Cadastro, lista mínima, contato só
 * para quem gere (com a leitura auditada), contratos com as transições, visibilidade por unidade e as
 * regras no banco.
 */
describe('Etapa 4b: empresas clientes e contratos (sl_test)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let manager: TestBrowser;
  let reception: TestBrowser;
  let vaccineId: string;
  let serviceId: string;

  const MCZ = () => unitId(net, 'MCZ-01');
  const SSA = () => unitId(net, 'SSA-01');
  const created = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id: string; version: number };
  };
  const audits = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));
  const newCompany = async (base = '112223330001', extra: object = {}) =>
    ClientCompanySchema.parse(
      (
        await admin.post(
          '/client-companies',
          { cnpj: cnpjFrom(base), corporateName: `Indústria ${base} Ltda`, ...extra },
          chave(),
        )
      ).body,
    );
  const newContract = async (companyId: string, extra: object = {}) => {
    const res = await admin.post(
      '/company-contracts',
      { companyId, unitId: MCZ(), startsOn: '2020-01-01', paymentTermDays: 30, ...extra },
      chave(),
    );
    expectStatus(res, 201);
    return CompanyContractSchema.parse(res.body);
  };
  const vaccinePrice = (price = '120.00') => ({ itemKind: 'vaccine', itemId: vaccineId, price });
  const asApp = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: net.tenantId }, fn);

  beforeAll(() => {
    owner = createOwnerClient();
    app = createAppClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    vaccineId = (await created('/vaccines', { name: 'Influenza tetravalente', route: 'intramuscular' })).id;
    serviceId = (await created('/sale-services', { name: 'Vacinação in company' })).id;
    manager = await signInWith(t, net.manager.email, net.manager.password);
    reception = await signInWith(t, net.reception.email, net.reception.password);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await Promise.all([owner.$disconnect(), app.$disconnect()]);
  });

  it('empresa: cadastro, CNPJ duplicado, lista mínima e o contato só para quem gere (leitura auditada)', async () => {
    const company = await newCompany('112223330001', {
      tradeName: 'Fictícia',
      billingEmail: 'cobranca@empresa-ficticia.test',
      address: { postalCode: '57000-000', city: 'Maceió', uf: 'AL' },
      ...CONTACT,
    });
    expect(company).toMatchObject({
      cnpj: '11222333000181',
      contactHidden: false,
      contact: { name: CONTACT.contactName, email: CONTACT.contactEmail, phone: CONTACT.contactPhone },
      address: { postalCode: '57000000', city: 'Maceió', uf: 'AL', street: null },
      activeContracts: 0,
      status: 'active',
    });
    expectProblem(
      await admin.post('/client-companies', { cnpj: '11.222.333/0001-81', corporateName: 'Outra Ltda' }, chave()),
      409,
      'company.cnpj_duplicate',
    );

    // Lista mínima (sem contato, e-mail nem endereço), também pela busca com máscara — no corpo (decisão 32).
    const searched = await admin.post('/client-companies/search', { q: '11.222.333' });
    expectStatus(searched, 200);
    const page = ClientCompanyPageSchema.parse(searched.body);
    expect(page.items.map((c) => c.id)).toEqual([company.id]);
    // Na URL, o texto é ignorado: a lista vem inteira.
    const listed = ClientCompanyPageSchema.parse((await admin.get('/client-companies?q=nada-casa')).body);
    expect(listed.items.length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(page.items[0]!).sort()).toEqual([
      'cnpj',
      'contractsInForce',
      'corporateName',
      'id',
      'nextEndsOn',
      'status',
      'tradeName',
      'version',
    ]);

    // O Gerente lê (companies.read) sem o contato; a leitura dele não vai para a auditoria.
    const seen = ClientCompanySchema.parse((await manager.get(`/client-companies/${company.id}`)).body);
    expect(seen).toMatchObject({ contact: null, contactHidden: true, billingEmail: 'cobranca@empresa-ficticia.test' });
    expect(await audits('client_company.contact_viewed')).toHaveLength(0);
    // Quem gere vê o contato, e a leitura fica na auditoria.
    const full = ClientCompanySchema.parse((await admin.get(`/client-companies/${company.id}`)).body);
    expect(full.contact?.name).toBe(CONTACT.contactName);
    const viewed = await audits('client_company.contact_viewed');
    expect(viewed).toHaveLength(1);
    expect(viewed[0]).toMatchObject({ entityType: 'client_company', entityId: company.id });

    // O contato não entra na trilha do cadastro: só a lista dos campos.
    const [creation] = await audits('client_company.created');
    const trail = JSON.stringify(creation!.changes);
    expect(trail).not.toContain(CONTACT.contactName);
    expect(trail).not.toContain('contato@');
    expect(trail).not.toContain('988887777');
    expect(creation!.changes).toMatchObject({
      cnpj: '11222333000181',
      contactFieldsChanged: ['contactName', 'contactEmail', 'contactPhone'],
    });

    // Sem companies.read (Recepção) não lê; sem companies.manage de rede (Gerente) não cadastra.
    expectProblem(await reception.get('/client-companies'), 403, 'access.forbidden');
    expectProblem(
      await manager.post('/client-companies', { cnpj: cnpjFrom('998887770001'), corporateName: 'X Ltda' }, chave()),
      403,
      'access.forbidden',
    );
  });

  it('empresa: edição sem o CNPJ, contato na trilha só como lista; versão, sem mudança, desativação e reativação', async () => {
    const company = await newCompany('AB12CD340001', CONTACT);
    expect(company.cnpj).toBe(cnpjFrom('AB12CD340001'));
    const edited = await admin.patch(`/client-companies/${company.id}`, {
      version: company.version,
      tradeName: 'Nome Fantasia',
      contactEmail: 'novo.contato@empresa-ficticia.test',
      address: { city: 'Recife', uf: 'PE' },
    });
    expectStatus(edited, 200);
    expect(ClientCompanySchema.parse(edited.body)).toMatchObject({
      version: 2,
      tradeName: 'Nome Fantasia',
      address: { city: 'Recife', uf: 'PE' },
      contact: { email: 'novo.contato@empresa-ficticia.test' },
    });
    const [update] = await audits('client_company.updated');
    expect(JSON.stringify(update!.changes)).not.toContain('novo.contato');
    expect(update!.changes).toMatchObject({
      before: { tradeName: null },
      after: { tradeName: 'Nome Fantasia' },
      contactFieldsChanged: ['contactEmail'],
    });
    expectProblem(
      await admin.patch(`/client-companies/${company.id}`, { version: 1, tradeName: 'Outra' }),
      409,
      'resource.version_conflict',
    );
    expectProblem(
      await admin.patch(`/client-companies/${company.id}`, { version: 2, tradeName: 'Nome Fantasia' }),
      400,
      'validation_failed',
    );
    const off = await admin.post(`/client-companies/${company.id}/deactivate`, { version: 2 }, chave());
    expectStatus(off, 200);
    expect(ClientCompanySchema.parse(off.body).status).toBe('inactive');
    const inactive = ClientCompanyPageSchema.parse((await admin.get('/client-companies?status=inactive')).body);
    expect(inactive.items.map((c) => c.id)).toEqual([company.id]);
    const on = await admin.post(`/client-companies/${company.id}/reactivate`, { version: 3 }, chave());
    expect(ClientCompanySchema.parse(on.body)).toMatchObject({ status: 'active', version: 4 });
    expect((await audits('client_company.deactivated')).length).toBe(1);
    expect((await audits('client_company.reactivated')).length).toBe(1);
    // Revisão da 4b (S9): a resposta da desativação e da reativação trouxe o contato: a leitura fica na trilha.
    expect((await audits('client_company.contact_viewed')).length).toBe(2);
  });

  it('contrato: rascunho numerado; ativação com preço e empresa ativa; termos só no rascunho; encerramento', async () => {
    const company = await newCompany();
    const first = await newContract(company.id);
    const second = await newContract(company.id, { installments: 2 });
    expect([first.number, second.number]).toEqual([1, 2]);
    expect(first).toMatchObject({
      status: 'draft',
      inForce: false,
      installments: 1,
      lateFinePercent: '0.00',
      modality: 'prepaid',
      prices: [],
      salesCount: 0,
      company: { id: company.id, cnpj: company.cnpj },
      unitId: MCZ(),
      activated: null,
    });
    expect(first.created.userId).toBe(net.admin.id);

    // Sem preço não ativa.
    expectProblem(
      await admin.post(`/company-contracts/${first.id}/activate`, { version: 1 }, chave()),
      422,
      'contract.prices_required',
    );
    // Edição do rascunho: termos e a lista de preços inteira.
    const edited = await admin.patch(`/company-contracts/${first.id}`, {
      version: 1,
      installments: 3,
      lateFinePercent: '2',
      lateInterestPercent: '1',
      prices: [vaccinePrice(), { itemKind: 'service', itemId: serviceId, price: '30.00' }],
    });
    expectStatus(edited, 200);
    const draft = CompanyContractSchema.parse(edited.body);
    expect(draft).toMatchObject({ version: 2, installments: 3, lateFinePercent: '2.00', lateInterestPercent: '1.00' });
    expect(draft.prices).toEqual([
      { itemKind: 'service', itemId: serviceId, itemName: 'Vacinação in company', price: '30.00' },
      { itemKind: 'vaccine', itemId: vaccineId, itemName: 'Influenza tetravalente', price: '120.00' },
    ]);
    expectProblem(
      await admin.patch(`/company-contracts/${first.id}`, { version: 2, installments: 3 }),
      400,
      'validation_failed',
    );

    // Empresa desativada: o contrato não ativa.
    expectStatus(await admin.post(`/client-companies/${company.id}/deactivate`, { version: 1 }, chave()), 200);
    expectProblem(
      await admin.post(`/company-contracts/${first.id}/activate`, { version: 2 }, chave()),
      409,
      'company.inactive',
    );
    expectStatus(await admin.post(`/client-companies/${company.id}/reactivate`, { version: 2 }, chave()), 200);

    const finance = await financePerson(t, owner, net.tenantId, admin);
    const activated = await finance.browser.post(`/company-contracts/${first.id}/activate`, { version: 2 }, chave());
    expectStatus(activated, 200);
    const active = CompanyContractSchema.parse(activated.body);
    expect(active).toMatchObject({ status: 'active', inForce: true, version: 3 });
    expect(active.activated?.userId).toBe(finance.id);
    expect(ClientCompanySchema.parse((await admin.get(`/client-companies/${company.id}`)).body).activeContracts).toBe(
      1,
    );

    // Ativo: termos e preços não mudam; ativar de novo não vale.
    expectProblem(
      await admin.patch(`/company-contracts/${first.id}`, { version: 3, installments: 1 }),
      409,
      'contract.invalid_transition',
    );
    expectProblem(
      await admin.post(`/company-contracts/${first.id}/activate`, { version: 3 }, chave()),
      409,
      'contract.invalid_transition',
    );
    expectProblem(
      await admin.post(`/company-contracts/${first.id}/end`, { version: 3 }, chave()),
      400,
      'validation_failed',
    );
    const ended = await admin.post(
      `/company-contracts/${first.id}/end`,
      { version: 3, reason: 'Fim da campanha' },
      chave(),
    );
    expectStatus(ended, 200);
    expect(CompanyContractSchema.parse(ended.body)).toMatchObject({
      status: 'ended',
      inForce: false,
      ended: { userId: net.admin.id, reason: 'Fim da campanha' },
    });
    expectProblem(
      await admin.post(`/company-contracts/${first.id}/cancel`, { version: 4, reason: 'Tarde demais' }, chave()),
      409,
      'contract.invalid_transition',
    );

    // Auditoria: cada transição, na unidade do contrato, sem as notas livres.
    const actions = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { entityType: 'company_contract', entityId: first.id },
        orderBy: { id: 'asc' },
        select: { action: true, unitId: true, entityLabel: true },
      }),
    );
    expect(actions.map((a) => a.action)).toEqual([
      'company_contract.created',
      'company_contract.updated',
      'company_contract.activated',
      'company_contract.ended',
    ]);
    // Decisão 32: o rótulo leva o CNPJ mascarado, não a razão social.
    for (const a of actions) {
      expect(a.unitId).toBe(MCZ());
      expect(a.entityLabel).toMatch(/^Contrato nº 1 · Empresa ••\.•••\./);
      expect(a.entityLabel).not.toContain(company.corporateName);
    }
  });

  it('quem lançou ou alterou o rascunho não ativa, nem direto no banco; o contrato que já era ativo não muda', async () => {
    const company = await newCompany();
    const finance = await financePerson(t, owner, net.tenantId, admin);
    const third = await financePerson(t, owner, net.tenantId, admin);
    const { id } = await newContract(company.id, { prices: [vaccinePrice()] });
    const seenBy = async (b: TestBrowser) =>
      CompanyContractSchema.parse((await b.get(`/company-contracts/${id}`)).body);
    const activate = (b: TestBrowser, version: number) =>
      b.post(`/company-contracts/${id}/activate`, { version }, chave());
    expect((await seenBy(admin)).activationNeedsOther).toBe(true);
    expect((await seenBy(finance.browser)).activationNeedsOther).toBe(false);
    expectProblem(await activate(admin, 1), 403, 'contract.self_approval');

    // Quem corrige o rascunho dos outros também precisa de outra pessoa.
    const edited = await finance.browser.patch(`/company-contracts/${id}`, {
      version: 1,
      prices: [vaccinePrice('1.00')],
    });
    expectStatus(edited, 200);
    expect(CompanyContractSchema.parse(edited.body)).toMatchObject({ version: 2, activationNeedsOther: true });
    // A última alteração ser do administrador não libera quem mexeu antes.
    expectStatus(await admin.patch(`/company-contracts/${id}`, { version: 2, prices: [vaccinePrice('110.00')] }), 200);
    expectProblem(await activate(finance.browser, 3), 403, 'contract.self_approval');
    expectProblem(await activate(admin, 3), 403, 'contract.self_approval');

    const direct = (data: object) =>
      dbError(
        asApp((tx) => tx.companyContract.update({ where: { id }, data: { version: { increment: 1 }, ...data } })),
      );
    for (const activatedBy of [net.admin.id, finance.id])
      expect(await direct({ status: 'active', activatedAt: new Date(), activatedBy })).toContain(
        'contract_self_approval',
      );
    expect(await direct({ editorIds: [] })).toContain('commerce_identity_immutable');

    const active = await activate(third.browser, 3);
    expectStatus(active, 200);
    expect(CompanyContractSchema.parse(active.body)).toMatchObject({
      status: 'active',
      activationNeedsOther: false,
      activated: { userId: third.id },
    });

    // Rascunho alterado antes da migração, sem a lista: quem alterou continua de fora depois de outra edição.
    const before = await newContract(company.id, { prices: [vaccinePrice()] });
    await inTenant(owner, net.tenantId, (tx) =>
      tx.companyContract.update({
        where: { id: before.id },
        data: { updatedBy: finance.id, version: { increment: 1 } },
      }),
    );
    const path = `/company-contracts/${before.id}`;
    expectProblem(
      await finance.browser.post(`${path}/activate`, { version: 2 }, chave()),
      403,
      'contract.self_approval',
    );
    expectStatus(await admin.patch(path, { version: 2, installments: 2 }), 200);
    expectProblem(
      await finance.browser.post(`${path}/activate`, { version: 3 }, chave()),
      403,
      'contract.self_approval',
    );

    // Contrato ativado pela mesma pessoa antes da regra: continua valendo e encerra normalmente.
    const old = await inTenant(owner, net.tenantId, (tx) =>
      tx.companyContract.create({
        data: {
          tenantId: net.tenantId,
          number: 99,
          companyId: company.id,
          unitId: MCZ(),
          startsOn: new Date('2020-01-01'),
          paymentTermDays: 30,
          status: 'active',
          createdBy: net.admin.id,
          updatedBy: net.admin.id,
          activatedAt: new Date(),
          activatedBy: net.admin.id,
        },
      }),
    );
    const ended = await admin.post(`/company-contracts/${old.id}/end`, { version: 1, reason: 'Fim' }, chave());
    expectStatus(ended, 200);
  });

  it('contrato: cancelamento do rascunho e do ativo sem venda; empresa, unidade e item recusados', async () => {
    const company = await newCompany();
    const draft = await newContract(company.id);
    const cancelled = await admin.post(
      `/company-contracts/${draft.id}/cancel`,
      { version: 1, reason: 'Desistência' },
      chave(),
    );
    expect(CompanyContractSchema.parse(cancelled.body)).toMatchObject({
      status: 'cancelled',
      cancelled: { reason: 'Desistência' },
    });
    const active = await newContract(company.id, { prices: [vaccinePrice()] });
    await activateAsOther(owner, active.id);
    const gone = await admin.post(
      `/company-contracts/${active.id}/cancel`,
      { version: 2, reason: 'Sem vendas' },
      chave(),
    );
    expect(CompanyContractSchema.parse(gone.body).status).toBe('cancelled');

    const body = { companyId: company.id, unitId: MCZ(), startsOn: '2020-01-01', paymentTermDays: 30 };
    const field = async (patch: object) => {
      const res = await admin.post('/company-contracts', { ...body, ...patch }, chave());
      return expectProblem(res, 400, 'validation_failed').errors?.[0]?.path;
    };
    expect(await field({ companyId: '01900000-0000-7000-8000-000000000099' })).toBe('companyId');
    expect(await field({ unitId: '01900000-0000-7000-8000-000000000099' })).toBe('unitId');
    expect(await field({ prices: [vaccinePrice(), { itemKind: 'service', itemId: vaccineId, price: '10.00' }] })).toBe(
      'prices.1.itemId',
    );
    // Empresa desativada não recebe contrato novo.
    expectStatus(await admin.post(`/client-companies/${company.id}/deactivate`, { version: 1 }, chave()), 200);
    expectProblem(await admin.post('/company-contracts', body, chave()), 409, 'company.inactive');
  });

  it('visibilidade: o Gerente lê os contratos das unidades dele; os de outra unidade são inexistentes', async () => {
    const company = await newCompany();
    const here = await newContract(company.id);
    const there = await newContract(company.id, { unitId: SSA() });
    const page = CompanyContractPageSchema.parse((await manager.get('/company-contracts')).body);
    expect(page.items.map((c) => c.id)).toEqual([here.id]);
    expectStatus(await manager.get(`/company-contracts/${here.id}`), 200);
    expectProblem(await manager.get(`/company-contracts/${there.id}`), 404, 'resource.not_found');
    // O administrador da rede vê os dois; o filtro por unidade e por empresa funciona.
    const all = CompanyContractPageSchema.parse((await admin.get(`/company-contracts?companyId=${company.id}`)).body);
    expect(all.items.map((c) => c.id)).toEqual([there.id, here.id]);
    const ssa = CompanyContractPageSchema.parse((await admin.get(`/company-contracts?unitId=${SSA()}`)).body);
    expect(ssa.items.map((c) => c.id)).toEqual([there.id]);
    // Gerir é só de rede.
    expectProblem(
      await manager.post(`/company-contracts/${here.id}/cancel`, { version: 1, reason: 'Gerente' }, chave()),
      403,
      'access.forbidden',
    );
  });

  it('banco: contrato ativo imutável, preços só no rascunho, CNPJ fixo e sem exclusão (sl_app)', async () => {
    const company = await newCompany();
    const contract = await newContract(company.id, { prices: [vaccinePrice()] });
    await activateAsOther(owner, contract.id);
    const id = contract.id;

    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
          UPDATE company_contracts SET payment_term_days = 10, version = version + 1 WHERE id = ${id}::uuid`,
        ),
      ),
    ).toMatch(/contract_invalid_transition/);
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
          UPDATE company_contracts SET status = 'draft', activated_at = NULL, activated_by = NULL,
                 version = version + 1 WHERE id = ${id}::uuid`,
        ),
      ),
    ).toMatch(/contract_invalid_transition/);
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
          INSERT INTO company_contract_prices (tenant_id, contract_id, item_kind, service_id, price)
          VALUES (${net.tenantId}::uuid, ${id}::uuid, 'service', ${serviceId}::uuid, 10)`,
        ),
      ),
    ).toMatch(/contract_invalid_transition/);
    expect(
      await dbError(asApp((tx) => tx.$executeRaw`DELETE FROM company_contract_prices WHERE contract_id = ${id}::uuid`)),
    ).toMatch(/contract_invalid_transition/);
    expect(await dbError(asApp((tx) => tx.$executeRaw`DELETE FROM company_contracts WHERE id = ${id}::uuid`))).toMatch(
      /permission denied/,
    );
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
          UPDATE company_contracts SET status = 'cancelled', cancelled_at = now(), version = version + 1
           WHERE id = ${id}::uuid`,
        ),
      ),
    ).toMatch(/company_contracts_stamps_check/);
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
          UPDATE client_companies SET cnpj = ${cnpjFrom('998887770001')}, version = version + 1
           WHERE id = ${company.id}::uuid`,
        ),
      ),
    ).toMatch(/commerce_identity_immutable/);
    expect(
      await dbError(asApp((tx) => tx.$executeRaw`DELETE FROM client_companies WHERE id = ${company.id}::uuid`)),
    ).toMatch(/permission denied/);
    // A ativação pelo banco também exige preço (rascunho sem preço).
    const empty = await newContract(company.id);
    expect(
      await dbError(
        asApp(
          (tx) => tx.$executeRaw`
          UPDATE company_contracts SET status = 'active', activated_at = now(), activated_by = ${net.admin.id}::uuid,
                 version = version + 1 WHERE id = ${empty.id}::uuid`,
        ),
      ),
    ).toMatch(/contract_prices_required/);
  });
});
