import {
  SupplierPageSchema,
  VACCINE_CARD_GROUPS,
  SupplierSchema,
  VaccinePageSchema,
  VaccineProductSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { gtinValido } from '../support/supplies.js';

const DAY = 86_400_000;
const isoDay = (date: Date, plusDays = 0) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);

describe('M03/M04: catálogo de vacinas e fornecedores (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    // Data base fixa do teste: cada login com MFA avança o relógio, e perto da meia-noite UTC a data
    // mudaria no meio do teste (o mesmo lote com duas validades).
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const events = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));
  const newVaccine = async (name = 'Hepatite B') => {
    const res = await admin.post('/vaccines', { name, abbreviation: 'HB', route: 'intramuscular' }, chave());
    expectStatus(res, 201);
    return VaccineSchema.parse(res.body);
  };
  const productBody = (vaccineId: string, extra: Record<string, unknown> = {}) => ({
    vaccineId,
    manufacturer: 'Fabricante Fictício',
    tradeName: 'Vacina Fictícia 10 doses',
    anvisaRegistration: '1.2345.6789.012-3',
    dosesPerVial: 10,
    vialsPerPack: 1,
    openVialHours: 6,
    ...extra,
  });

  describe('vacinas', () => {
    it('cadastra com chave de idempotência, repete a resposta, recusa nome duplicado (sem acento/caixa) e audita', async () => {
      const key = chave();
      const first = await admin.post('/vaccines', { name: 'Febre Amarela', route: 'subcutaneous' }, key);
      expectStatus(first, 201);
      const again = await admin.post('/vaccines', { name: 'Febre Amarela', route: 'subcutaneous' }, key);
      expect(again.body).toEqual(first.body);
      expect(VaccineSchema.parse(first.body)).toMatchObject({ name: 'Febre Amarela', status: 'active', version: 1 });

      const dup = await admin.post('/vaccines', { name: '  FEBRE amarela ', route: 'oral' }, chave());
      expect(expectProblem(dup, 409, 'catalog.name_duplicate').errors?.[0]?.path).toBe('name');
      expectProblem(await admin.post('/vaccines', { name: 'Sem chave', route: 'oral' }), 400, 'validation_failed');
      expect(await events('vaccine.created')).toHaveLength(1);
    });

    it('nomes que só diferem nos números são vacinas diferentes; a busca por número filtra', async () => {
      await newVaccine('HPV4');
      await newVaccine('HPV9');
      await newVaccine('Pneumocócica 13-valente');
      await newVaccine('Pneumocócica 23-valente');
      const page = VaccinePageSchema.parse((await admin.get('/vaccines?q=13')).body);
      expect(page.items.map((i) => i.name)).toEqual(['Pneumocócica 13-valente']);
      const vazio = VaccinePageSchema.parse((await admin.get(`/vaccines?q=${encodeURIComponent('--')}`)).body);
      expect(vazio.items).toEqual([]);
      const curto = await admin.post('/vaccines', { name: '1.', route: 'oral' }, chave());
      expect(expectProblem(curto, 400, 'validation_failed').errors?.[0]?.path).toBe('name');
    });

    it('lista com busca, edita com a versão, recusa versão velha e alteração vazia; desativa e reativa', async () => {
      const v = await newVaccine('Hepatite B');
      await newVaccine('Tríplice Viral');
      const page = VaccinePageSchema.parse((await admin.get('/vaccines?q=triplice')).body);
      expect(page.items.map((i) => i.name)).toEqual(['Tríplice Viral']);

      let res = await admin.patch(`/vaccines/${v.id}`, { version: 1, name: 'Hepatite B (adulto)' });
      expectStatus(res, 200);
      expect(VaccineSchema.parse(res.body)).toMatchObject({ name: 'Hepatite B (adulto)', version: 2 });
      expectProblem(
        await admin.patch(`/vaccines/${v.id}`, { version: 1, name: 'Outro' }),
        409,
        'resource.version_conflict',
      );
      expectProblem(
        await admin.patch(`/vaccines/${v.id}`, { version: 2, name: 'Hepatite B (adulto)' }),
        400,
        'validation_failed',
      );
      res = await admin.post(`/vaccines/${v.id}/deactivate`, { version: 2 });
      expect(VaccineSchema.parse(res.body)).toMatchObject({ status: 'inactive', version: 3 });
      res = await admin.post(`/vaccines/${v.id}/reactivate`, { version: 3 });
      expect(VaccineSchema.parse(res.body)).toMatchObject({ status: 'active', version: 4 });
      expect(await events('vaccine.deactivated')).toHaveLength(1);
    });

    it('guarda a linha do cartão de vacinas, edita e volta a "Outras vacinas"; o banco aceita só as linhas do contrato', async () => {
      let res = await admin.post(
        '/vaccines',
        { name: 'Pneumocócica conjugada 21-valente', route: 'intramuscular', cardGroup: 'pneumococcal' },
        chave(),
      );
      expectStatus(res, 201);
      const v = VaccineSchema.parse(res.body);
      expect(v.cardGroup).toBe('pneumococcal');
      expect((await newVaccine('Sem linha')).cardGroup).toBeNull();
      expectProblem(
        await admin.post('/vaccines', { name: 'Linha errada', route: 'oral', cardGroup: 'nenhuma' }, chave()),
        400,
        'validation_failed',
      );
      res = await admin.patch(`/vaccines/${v.id}`, { version: 1, cardGroup: 'pneumo23' });
      expect(VaccineSchema.parse(res.body)).toMatchObject({ cardGroup: 'pneumo23', version: 2 });
      res = await admin.patch(`/vaccines/${v.id}`, { version: 2, cardGroup: null });
      expect(VaccineSchema.parse(res.body)).toMatchObject({ cardGroup: null, version: 3 });
      // Linhas cobertas: a ordem não importa; repetir a mesma lista não é alteração.
      res = await admin.patch(`/vaccines/${v.id}`, { version: 3, alsoCovers: ['pneumo23', 'pneumococcal'] });
      expect(VaccineSchema.parse(res.body)).toMatchObject({ alsoCovers: ['pneumo23', 'pneumococcal'], version: 4 });
      expectProblem(
        await admin.patch(`/vaccines/${v.id}`, { version: 4, alsoCovers: ['pneumococcal', 'pneumo23'] }),
        400,
        'validation_failed',
      );
      expectProblem(
        await admin.patch(`/vaccines/${v.id}`, { version: 4, alsoCovers: ['hpv', 'hpv'] }),
        400,
        'validation_failed',
      );
      const criada = (await events('vaccine.created')).find((e) => e.entityId === v.id)!;
      expect(criada.changes).toMatchObject({ cardGroup: 'pneumococcal' });
      expect((await events('vaccine.updated')).map((e) => e.changes)).toEqual([
        { before: { cardGroup: 'pneumococcal' }, after: { cardGroup: 'pneumo23' } },
        { before: { cardGroup: 'pneumo23' }, after: { cardGroup: null } },
        { before: { alsoCovers: [] }, after: { alsoCovers: ['pneumo23', 'pneumococcal'] } },
      ]);
      // CHECK do banco = VACCINE_CARD_GROUPS.
      await inTenant(owner, net.tenantId, async (tx) => {
        for (const group of VACCINE_CARD_GROUPS) {
          await tx.vaccine.update({ where: { id: v.id }, data: { cardGroup: group, version: { increment: 1 } } });
        }
      });
      await expect(
        inTenant(owner, net.tenantId, (tx) =>
          tx.vaccine.update({ where: { id: v.id }, data: { cardGroup: 'outra', version: { increment: 1 } } }),
        ),
      ).rejects.toThrow(/vaccines_card_group_check/);
    });
  });

  describe('apresentações', () => {
    it('multidose exige validade depois de aberto; GTIN único; vacina desativada não recebe apresentação', async () => {
      const v = await newVaccine();
      const sem = await admin.post('/vaccine-products', productBody(v.id, { openVialHours: null }), chave());
      expect(expectProblem(sem, 400, 'validation_failed').errors?.map((e) => e.path)).toContain('openVialHours');

      const gtin = gtinValido('789100031550');
      const ok = await admin.post('/vaccine-products', productBody(v.id, { gtin }), chave());
      expectStatus(ok, 201);
      expect(VaccineProductSchema.parse(ok.body)).toMatchObject({
        anvisaRegistration: '1234567890123',
        gtin,
        storageMinC: 2,
        storageMaxC: 8,
        locked: false,
        vaccineName: v.name,
      });
      const dup = await admin.post('/vaccine-products', productBody(v.id, { gtin, tradeName: 'Outra' }), chave());
      expect(expectProblem(dup, 409, 'catalog.gtin_duplicate').errors?.[0]?.path).toBe('gtin');

      await admin.post(`/vaccines/${v.id}/deactivate`, { version: 1 });
      const inativa = await admin.post('/vaccine-products', productBody(v.id, { tradeName: 'Nova' }), chave());
      expect(expectProblem(inativa, 409, 'catalog.product_inactive').errors?.[0]?.path).toBe('vaccineId');
      const found = await admin.get(`/vaccine-products?q=${gtin.slice(0, 8)}`);
      expect((found.body as { items: unknown[] }).items).toHaveLength(1);
    });

    it('depois do primeiro uso (um lote), fatores e faixa travam; o nome comercial continua editável', async () => {
      const v = await newVaccine();
      const product = VaccineProductSchema.parse(
        (await admin.post('/vaccine-products', productBody(v.id), chave())).body,
      );
      await inTenant(owner, net.tenantId, (tx) =>
        tx.stockLot.create({
          data: { tenantId: net.tenantId, productId: product.id, lotNumber: 'L123', expiresOn: new Date('2099-01-31') },
        }),
      );
      const locked = await admin.patch(`/vaccine-products/${product.id}`, { version: 1, dosesPerVial: 5 });
      expectProblem(locked, 409, 'catalog.locked_after_use');
      const renamed = await admin.patch(`/vaccine-products/${product.id}`, { version: 1, tradeName: 'Novo nome' });
      expect(VaccineProductSchema.parse(renamed.body)).toMatchObject({
        tradeName: 'Novo nome',
        locked: true,
        version: 2,
      });
    });
  });

  describe('fornecedores', () => {
    it('cadastra com CNPJ mascarado; a auditoria e a idempotência não guardam o contato; recusa duplicado', async () => {
      const key = chave();
      const body = {
        cnpj: '11.444.777/0001-61',
        corporateName: 'Distribuidora Fictícia Ltda',
        contactName: 'Pessoa de Contato',
        contactEmail: 'Contato@Exemplo.test',
        contactPhone: '(82) 99999-0000',
        // 0.13.1: AFE e licença saíram do cadastro; os campos antigos são ignorados.
        afeNumber: '1.23456-7',
        licenseValidUntil: isoDay(start, 10),
      };
      const res = await admin.post('/suppliers', body, key);
      expectStatus(res, 201);
      const supplier = SupplierSchema.parse(res.body);
      expect(supplier).toMatchObject({
        cnpj: '11444777000161',
        contactEmail: 'contato@exemplo.test',
        contactPhone: '+5582999990000',
      });
      expect(supplier).not.toHaveProperty('afeNumber');
      expect(supplier).not.toHaveProperty('licenseStatus');
      const again = await admin.post('/suppliers', body, key);
      expect(again.body).toEqual(res.body);

      const [created] = await events('supplier.created');
      const text = JSON.stringify(created?.changes);
      expect(text).not.toContain('Pessoa de Contato');
      expect(text).not.toContain('exemplo.test');
      expect(created?.changes).toMatchObject({ contactFieldsChanged: ['contactName', 'contactEmail', 'contactPhone'] });
      const stored = await inTenant(owner, net.tenantId, (tx) =>
        tx.idempotencyKey.findFirstOrThrow({ where: { path: { endsWith: '/suppliers' } } }),
      );
      expect(stored).toMatchObject({ response: null, createdId: supplier.id });

      expectProblem(
        await admin.post('/suppliers', { ...body, corporateName: 'Outra' }, chave()),
        409,
        'supplier.cnpj_duplicate',
      );

      // A lista não traz o contato (LGPD, 0.4.2); só o detalhe.
      const list = await admin.get('/suppliers');
      const [item] = SupplierPageSchema.parse(list.body).items;
      expect(item).not.toHaveProperty('contactName');
      expect(JSON.stringify(list.body)).not.toContain('Pessoa de Contato');
      expect(SupplierSchema.parse((await admin.get(`/suppliers/${supplier.id}`)).body).contactName).toBe(
        'Pessoa de Contato',
      );
      // Decisão 19: quem abriu o detalhe com o contato fica na auditoria (sem o contato no evento).
      const viewed = await events('supplier.contact_viewed');
      expect(viewed.map((e) => [e.entityId, e.actorUserId])).toEqual([[supplier.id, net.admin.id]]);
      expect(JSON.stringify(viewed)).not.toContain('Pessoa de Contato');
    });

    it('busca pelo nome e pelo CNPJ; edição do contato audita só o nome do campo', async () => {
      const make = async (cnpj: string, corporateName: string) => {
        const res = await admin.post('/suppliers', { cnpj, corporateName }, chave());
        expectStatus(res, 201);
        return SupplierSchema.parse(res.body);
      };
      const primeiro = await make('11444777000161', 'Alfa Distribuidora');
      await make('45723174000110', 'Beta Vacinas');
      const page = (q: string) =>
        admin
          .get(`/suppliers?q=${encodeURIComponent(q)}`)
          .then((r) => SupplierPageSchema.parse(r.body).items.map((s) => s.cnpj));
      expect(await page('alfa')).toEqual(['11444777000161']);
      expect(await page('45723174')).toEqual(['45723174000110']);
      // A edição dos campos que saíram é ignorada: sem campo válido, o pedido é recusado.
      expectProblem(
        await admin.patch(`/suppliers/${primeiro.id}`, { version: 1, licenseValidUntil: '2099-12-31' }),
        400,
        'validation_failed',
      );

      const res = await admin.patch(`/suppliers/${primeiro.id}`, { version: 1, contactName: 'Nova Pessoa' });
      expectStatus(res, 200);
      const [updated] = await events('supplier.updated');
      expect(JSON.stringify(updated?.changes)).not.toContain('Nova Pessoa');
      expect(updated?.changes).toMatchObject({ after: { contactFieldsChanged: ['contactName'] } });
    });

    it('quem não tem a permissão do módulo não lê catálogo nem fornecedores', async () => {
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      expectProblem(await reception.get('/vaccines'), 403, 'access.forbidden');
      expectProblem(await reception.get('/suppliers'), 403, 'access.forbidden');
    });
  });
});
